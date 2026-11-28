'use strict';

const {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  shell,
  dialog,
  nativeTheme,
  screen,
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { setDefaultResultOrder } = require('node:dns');

const {
  icloudRoot,
  defaultVaultPath,
  isICloudPath,
  isICloudAvailable,
  ensureVault,
} = require('./icloud.cjs');
const { createFileService } = require('./files.cjs');
const { downloadInstaller } = require('./download.cjs');
const settings = require('./settings.cjs');
const { openExternalLink } = require('./links.cjs');

// Load the Vite dev server only when explicitly asked, otherwise use dist/.
const DEV_URL = process.env.VITE_DEV_SERVER_URL;

/* ------------------------------------------------------------ window state */

const DEFAULT_WIDTH = 1180;
const DEFAULT_HEIGHT = 780;
const MIN_WIDTH = 900;
const MIN_HEIGHT = 560;

/** Wait for a drag/resize to settle: a fullscreen animation also fires 'resize'. */
const GEOMETRY_SETTLE_MS = 250;

/** Normal (non-zoomed, non-fullscreen) geometry; null until we learn it. */
let lastNormalBounds = null;
let geometryTimer = null;

/**
 * Saved geometry is only trusted while a usable part of it still overlaps a
 * display — monitors get unplugged and resolutions change between launches.
 */
function boundsOnScreen(bounds) {
  if (!bounds) return false;

  return screen.getAllDisplays().some(({ workArea }) => {
    const overlapX =
      Math.min(bounds.x + bounds.width, workArea.x + workArea.width) - Math.max(bounds.x, workArea.x);
    const overlapY =
      Math.min(bounds.y + bounds.height, workArea.y + workArea.height) -
      Math.max(bounds.y, workArea.y);
    return overlapX >= 160 && overlapY >= 120;
  });
}

/**
 * Write geometry + flags. Called both on close and after a drag settles.
 *
 * While the window is zoomed or fullscreen the normal bounds are the ones we
 * must keep: macOS also reports intermediate frames while the zoom animates, so
 * only a settled, non-zoomed window is allowed to update them.
 */
function persistWindowGeometry() {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;

  const maximized = win.isMaximized();
  const fullScreen = win.isFullScreen();
  if (!maximized && !fullScreen) lastNormalBounds = win.getBounds();

  settings.write({
    windowBounds: lastNormalBounds,
    windowMaximized: maximized,
    windowFullScreen: fullScreen,
  });
}

/** Debounced save: drag and resize fire many events, zoom animations too. */
function trackWindowGeometry() {
  clearTimeout(geometryTimer);
  geometryTimer = setTimeout(persistWindowGeometry, GEOMETRY_SETTLE_MS);
}

/**
 * Anonymous launch beacon.
 *
 * The id is a random UUID stored in userData, so it identifies the install
 * rather than the person: no hardware, no account, no IP. Users can turn this
 * off in Settings, in which case nothing is ever sent.
 */
// 官网地址：优先运行时环境变量，其次打包时由 scripts/write-site-config.cjs
// 写进 bundle 的 electron/site.generated.json（仓库里不出现线上域名）。
// 以前只读 process.env.SITE_URL，双击启动时它是空的，导致「检查更新」永远失败。
const GENERATED_SITE = (() => {
  try {
    return require('./site.generated.json');
  } catch {
    return {};
  }
})();

/** 开发模式便利：允许直接在本仓库根目录的 .env 里写 KEY=value（该文件不入库）。 */
function readFromDotEnv(key) {
  try {
    const file = path.join(__dirname, '..', '.env');
    const pattern = new RegExp(`^\\s*${key}\\s*=`);
    const line = fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .find((l) => pattern.test(l));
    if (!line) return '';
    return line.split('=').slice(1).join('=').trim().replace(/^['"]|['"]$/g, '');
  } catch {
    return '';
  }
}

const SITE_URL = String(
  process.env.SITE_URL || GENERATED_SITE.siteUrl || readFromDotEnv('SITE_URL') || ''
).replace(/\/+$/, '');
// 联系方式同样是部署配置：打包时由 CONTACT_EMAIL 写进 site.generated.json（仓库里不出现真实邮箱）。
// 开发态（npm run dev）没有那份文件，退回读本机 .env，保证界面与发布包一致。
const CONTACT_EMAIL = String(
  process.env.CONTACT_EMAIL || GENERATED_SITE.contactEmail || readFromDotEnv('CONTACT_EMAIL') || ''
).trim();
const STATS_URL = `${SITE_URL}/api/ping`;
const STATS_DELAY_MS = 5000;

let mainWindow = null;
let files = null;
let vaultDir = '';

/** Numeric semver compare; 1.10.0 > 1.9.0 (a plain string compare would fail). */
function compareVersions(a, b) {
  const left = String(a).split('.').map(Number);
  const right = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    const l = left[i] || 0;
    const r = right[i] || 0;
    if (l > r) return 1;
    if (l < r) return -1;
  }
  return 0;
}

/**
 * Own requests are this app's only outbound traffic, and they used to be brittle on slow
 * dual-stack home networks: no timeout, no retry, and Node's resolver could pick a blackholed
 * IPv6 address. A browser survives the same network because Chromium does Happy Eyeballs.
 * So: prefer IPv4 like curl/Chromium, allow real time, and retry once before giving up.
 */
const REQUEST_TIMEOUT_MS = 15_000;
const REQUEST_ATTEMPTS = 2;
const RETRY_DELAY_MS = 1200;
try {
  setDefaultResultOrder('ipv4first');
} catch {
  // Older runtimes keep their default order; the longer timeout still covers it.
}

/** The error code worth showing a human: Node hides it inside `cause`. */
function networkCode(error) {
  const cause = error && error.cause;
  // undici wraps connection failures in an AggregateError, so the code hides one level deeper.
  const nested = cause && Array.isArray(cause.errors) ? cause.errors[0] : null;
  return String(
    (nested && nested.code) ||
      (cause && cause.code) ||
      (error && error.code) ||
      (error && error.name) ||
      'network',
  );
}

/** Failures carry a machine-readable reason so the UI can stop saying just "check failed". */
function releaseError(message, reason, extra) {
  const error = new Error(message);
  const options = extra || {};
  error.status = options.status || 502;
  error.reason = reason;
  if (options.detail) error.detail = options.detail;
  return error;
}

async function requestWithRetry(url, init) {
  let lastError;
  for (let attempt = 1; attempt <= REQUEST_ATTEMPTS; attempt += 1) {
    try {
      return await fetch(url, { ...(init || {}), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (error) {
      lastError = error;
      if (attempt < REQUEST_ATTEMPTS) await new Promise((done) => setTimeout(done, RETRY_DELAY_MS));
    }
  }
  throw lastError;
}

async function checkLatestRelease() {
  const current = app.getVersion();
  if (!SITE_URL) throw releaseError('no site', 'unconfigured');

  let response;
  try {
    response = await requestWithRetry(`${SITE_URL}/api/release`, {
      headers: { Accept: 'application/json' },
    });
  } catch (error) {
    console.error('[update] request failed:', networkCode(error));
    throw releaseError('network', 'offline', { detail: networkCode(error) });
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw releaseError('bad payload', 'server', { status: response.status });
  }

  if (!response.ok || !payload?.ok || !payload.data?.version) {
    throw releaseError('bad payload', 'server', { status: response.status });
  }

  const latest = String(payload.data.version);
  const hasUpdate = compareVersions(latest, current) > 0;
  return {
    current,
    latest,
    hasUpdate,
    file: hasUpdate ? releaseFileFor(payload.data.files, latest) : null,
  };
}

/**
 * The installer for this machine, from the manifest's `files` map. macOS ships arm64
 * and x64 dmgs; a platform or arch with no published (and hashed) dmg yields `null`, and
 * the update card then says so instead of sending the user to the website.
 */
function releaseFileFor(files, version) {
  if (process.platform !== 'darwin') return null;
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const entry = files?.[arch];
  const size = Number(entry?.size) || 0;
  const sha256 = String(entry?.sha256 || '').toLowerCase();
  if (!entry?.name || size <= 0 || !sha256) return null;
  try {
    const fallback = `/api/download?arch=${encodeURIComponent(arch)}&v=${encodeURIComponent(version)}`;
    return {
      arch,
      name: String(entry.name),
      size,
      sha256,
      url: new URL(entry.url || fallback, SITE_URL).toString(),
    };
  } catch {
    return null;
  }
}

/**
 * Update state machine.
 *
 * `idle` → a check found nothing; `downloading` → the main process is assembling the dmg
 * in parallel ranges; `ready` → the file is in Downloads and its sha256 matched; `failed`
 * → the download (not the check) failed; `unsupported` → this machine has no installer.
 */
const UPDATE_PROGRESS_INTERVAL_MS = 180;

let updateFlow = {
  status: 'idle',
  current: '',
  version: '',
  file: null,
  path: '',
  size: 0,
  received: 0,
  error: '',
};
let updateController = null;
let updateRunning = false;
let updateProgressAt = 0;

function updatePayload() {
  const total = updateFlow.size || updateFlow.file?.size || 0;
  return {
    status: updateFlow.status,
    current: updateFlow.current,
    version: updateFlow.version,
    size: total,
    received: updateFlow.received,
    percent: total ? Math.min(100, Math.floor((updateFlow.received / total) * 100)) : 0,
    path: updateFlow.path,
    error: updateFlow.error,
    name: updateFlow.file?.name || '',
  };
}

function broadcastUpdate(type) {
  const payload = { type, ...updatePayload() };
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('update:event', payload);
  }
}

function cancelUpdateDownload() {
  updateController?.abort();
  updateController = null;
  if (updateFlow.status === 'downloading') {
    updateFlow.status = 'idle';
    updateFlow.received = 0;
  }
}

/**
 * Fetch the dmg in parallel ranges into the Downloads folder. Nothing is installed
 * automatically: the card offers "install now" (mounts the dmg), "show in folder" and
 * "later", so the user keeps the last word.
 */
async function startUpdateDownload() {
  if (updateRunning || updateFlow.status !== 'downloading' || !updateFlow.file) return;

  updateRunning = true;
  const target = updateFlow;
  const controller = new AbortController();
  updateController = controller;
  updateProgressAt = 0;

  const onProgress = (received, total) => {
    target.received = received;
    if (total) target.size = total;
    const now = Date.now();
    if (now - updateProgressAt < UPDATE_PROGRESS_INTERVAL_MS && received < total) return;
    updateProgressAt = now;
    broadcastUpdate('progress');
  };

  try {
    const result = await downloadInstaller({
      ...target.file,
      // Overridable so a sandboxed check never drops a test dmg into the real Downloads.
      dir: process.env.MIAOMIAO_NOTES_DOWNLOAD_DIR || app.getPath('downloads'),
      fetchImpl: (url, init) => fetch(url, init),
      signal: controller.signal,
      onProgress,
    });
    if (updateFlow !== target) return;
    target.path = result.path;
    target.size = result.bytes;
    target.received = result.bytes;
    target.status = 'ready';
    broadcastUpdate('ready');
  } catch (error) {
    if (updateFlow !== target) return;
    if (controller.signal.aborted) {
      target.received = 0;
      broadcastUpdate('cancelled');
      return;
    }
    target.status = 'failed';
    target.error = error.message;
    console.error('[update] download failed:', error);
    broadcastUpdate('failed');
  } finally {
    if (updateController === controller) updateController = null;
    updateRunning = false;
  }
}

/**
 * Surface a check result. A newer version starts downloading immediately; the card
 * carries the progress, and the install choice appears once the dmg is verified.
 */
function publishUpdate(result) {
  // A check that finds nothing must not kill a download that is already in flight for
  // the same version (the manifest can briefly flap while it is being republished).
  if (!result?.hasUpdate) return;

  if (!result.file) {
    cancelUpdateDownload();
    updateFlow = {
      status: 'unsupported',
      current: result.current,
      version: result.latest,
      file: null,
      path: '',
      size: 0,
      received: 0,
      error: '',
    };
    broadcastUpdate('unsupported');
    return;
  }

  // Same release already downloading or finished: only refresh the manifest entry, so a
  // republished digest is picked up without throwing away a finished file.
  if (updateFlow.version === result.latest && ['downloading', 'ready'].includes(updateFlow.status)) {
    updateFlow.file = result.file;
    return;
  }

  if (updateFlow.status === 'downloading') cancelUpdateDownload();
  updateFlow = {
    status: 'downloading',
    current: result.current,
    version: result.latest,
    file: result.file,
    path: '',
    size: result.file.size,
    received: 0,
    error: '',
  };
  broadcastUpdate('available');
  void startUpdateDownload();
}

/**
 * Silent check on launch. A newer version is downloaded to Downloads in the background;
 * the in-app card (not a native dialog, and not the browser) reports progress and offers
 * the install step.
 */
async function checkForUpdatesOnStartup() {
  if (settings.read().autoCheckUpdates === false) return;
  try {
    publishUpdate(await checkLatestRelease());
  } catch {
    // A launch check stays silent when the network is down; the manual check reports.
  }
}

function deviceId() {
  const file = path.join(app.getPath('userData'), 'device.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof parsed?.id === 'string' && parsed.id.length === 36) return parsed.id;
  } catch {
    /* first launch */
  }

  const id = randomUUID();
  try {
    fs.writeFileSync(file, JSON.stringify({ id }), 'utf8');
  } catch (error) {
    console.error('[stats] could not persist device id:', error);
  }
  return id;
}

async function reportLaunch() {
  if (settings.read().telemetry === false) return;

  try {
    await fetch(STATS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device: deviceId() }),
    });
  } catch {
    /* offline is normal; never surface this to the user */
  }
}

/**
 * Vault resolution order: the path the user picked previously, otherwise
 * iCloud when available, otherwise ~/Documents. The result is persisted so a
 * later iCloud sign-in never silently moves the library.
 */
function resolveVaultPath() {
  const saved = settings.read().vaultPath;
  if (typeof saved === 'string' && saved.length > 0) return saved;

  const detected = defaultVaultPath();
  settings.write({ vaultPath: detected });
  return detected;
}

function bootServices() {
  vaultDir = resolveVaultPath();
  const created = ensureVault(vaultDir);
  files = createFileService(vaultDir);
  return { vault: vaultDir, created, icloud: isICloudAvailable() };
}

/**
 * 「开机自启动」落到系统登录项。
 * dev 模式不写系统状态，否则会把 Electron 本体塞进登录项；
 * 系统拒绝时只吞掉错误，不能让设置保存因此失败。
 */
function syncLaunchAtLogin(enabled) {
  if (!app.isPackaged) return;
  try {
    const desired = Boolean(enabled);
    if (app.getLoginItemSettings().openAtLogin !== desired) {
      app.setLoginItemSettings({ openAtLogin: desired });
    }
  } catch {
    /* 用户可能在系统设置里锁定了登录项，忽略即可 */
  }
}

function createWindow() {
  const current = settings.read();
  nativeTheme.themeSource = current.theme;

  // Reopen exactly where the user left it; fall back to the default size when
  // the saved rectangle no longer lands on a display.
  const saved = current.windowBounds && boundsOnScreen(current.windowBounds)
    ? current.windowBounds
    : null;
  lastNormalBounds = saved;
  clearTimeout(geometryTimer);

  mainWindow = new BrowserWindow({
    width: saved?.width ?? DEFAULT_WIDTH,
    height: saved?.height ?? DEFAULT_HEIGHT,
    ...(saved ? { x: saved.x, y: saved.y } : {}),
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    title: '喵喵笔记',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 20 },
    vibrancy: 'sidebar',
    visualEffectState: 'active',
    backgroundColor: '#00000000',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });

  // Restore zoom / fullscreen only once, and only after the first paint: the
  // frame has to exist before macOS runs the animation. A fullscreen window
  // additionally has to be key, so we retry on the first focus as well.
  let revealed = false;
  let modeRestored = false;

  const restoreWindowMode = () => {
    if (modeRestored || !mainWindow || mainWindow.isDestroyed()) return;
    modeRestored = true;
    if (current.windowFullScreen) mainWindow.setFullScreen(true);
    else if (current.windowMaximized) mainWindow.maximize();
  };

  const reveal = () => {
    if (revealed || !mainWindow || mainWindow.isDestroyed()) return;
    revealed = true;
    mainWindow.show();
    setTimeout(restoreWindowMode, 120);
  };

  mainWindow.once('ready-to-show', reveal);
  // Safety net: a hidden window can defer its first paint, and ready-to-show
  // would then never fire — an invisible app is worse than one shown a frame
  // early, since it paints the vibrancy material either way.
  const revealFallback = setTimeout(reveal, 1200);
  mainWindow.once('focus', () => setTimeout(restoreWindowMode, 60));

  // Geometry: debounced while dragging, immediate for mode changes and close so
  // "close the window, open it again" never loses the last position.
  mainWindow.on('resize', trackWindowGeometry);
  mainWindow.on('move', trackWindowGeometry);
  for (const event of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) {
    mainWindow.on(event, persistWindowGeometry);
  }
  mainWindow.on('close', persistWindowGeometry);
  mainWindow.on('closed', () => clearTimeout(revealFallback));

  if (DEV_URL) {
    mainWindow.loadURL(DEV_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // target=_blank / ⌘-click / window.open: never spawn a window, hand it to the OS.
    openExternalLink(shell, url);
    return { action: 'deny' };
  });

  // 渲染进程自己发起的整页跳转（比如没被拦住的链接）会把应用本身导航走，
  // 而应用没有地址栏，用户就回不来了：一律拦下，只交系统浏览器打开。
  // 程序内调用 loadURL/loadFile 不触发这个事件，开发服务器的整页 reload 也不触发。
  mainWindow.webContents.on('will-navigate', (event, url) => {
    event.preventDefault();
    openExternalLink(shell, url);
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

/* ------------------------------------------------------------------ ipc */

function handle(channel, fn) {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (error) {
      const status = error.status || 500;
      if (status >= 500) console.error(`[ipc:${channel}]`, error);
      return {
        ok: false,
        error: error.message || 'unknown error',
        status,
        reason: error.reason || null,
        detail: error.detail || null,
      };
    }
  });
}

function registerIpc() {
  handle('vault:info', () => ({
    path: vaultDir,
    icloudRoot: icloudRoot(),
    available: isICloudAvailable(),
    isICloud: isICloudPath(vaultDir),
  }));

  handle('vault:open', () => shell.openPath(vaultDir));

  handle('vault:choose', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: currentMenuText().chooseVault,
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: vaultDir,
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return result.filePaths[0];
  });

  handle('vault:switch', async (nextPath) => {
    const target = path.resolve(String(nextPath || ''));
    if (!target || target === path.parse(target).root) {
      const error = new Error('invalid vault path');
      error.status = 400;
      throw error;
    }

    const created = ensureVault(target);
    if (!created.ok) {
      const error = new Error(created.error || 'cannot create folder');
      error.status = 400;
      throw error;
    }

    vaultDir = target;
    files = createFileService(target);
    settings.write({ vaultPath: target });

    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('vault:changed', {
        path: target,
        available: isICloudAvailable(),
        isICloud: isICloudPath(target),
      });
    }
    return { path: target };
  });

  handle('settings:get', () => settings.read());
  handle('settings:set', (patch) => {
    const before = settings.read();
    const previous = before.language;
    const next = settings.write(patch || {});
    nativeTheme.themeSource = next.theme;
    if (next.launchAtLogin !== before.launchAtLogin) syncLaunchAtLogin(next.launchAtLogin);
    if (next.language !== previous) buildMenu();
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('settings:changed', next);
    }
    return next;
  });
  handle('app:version', () => ({
    version: app.getVersion(),
    platform: process.platform,
  }));

  // A manual check always reports its outcome; when it finds a release it also starts
  // (or shows) the automatic download, so the button never dead-ends at "go to the site".
  handle('app:check-update', async () => {
    const result = await checkLatestRelease();
    publishUpdate(result);
    // A manual check is also the way back to the card after it was hidden.
    if (updateFlow.status === 'ready') broadcastUpdate('ready');
    else if (updateFlow.status === 'downloading') broadcastUpdate('progress');
    return result;
  });

  handle('update:state', () => updatePayload());

  handle('update:retry', () => {
    if (updateFlow.status !== 'failed' || !updateFlow.file) return updatePayload();
    updateFlow.status = 'downloading';
    updateFlow.received = 0;
    updateFlow.error = '';
    broadcastUpdate('available');
    void startUpdateDownload();
    return updatePayload();
  });

  handle('update:cancel', () => {
    cancelUpdateDownload();
    broadcastUpdate('cancelled');
    return updatePayload();
  });

  handle('update:install', async () => {
    if (updateFlow.status !== 'ready' || !updateFlow.path) {
      throw releaseError('installer not ready', 'not_ready');
    }
    const error = await shell.openPath(updateFlow.path);
    if (error) throw releaseError(error, 'install_failed');
    return updateFlow.path;
  });

  handle('update:show-file', () => {
    if (!updateFlow.path) return false;
    shell.showItemInFolder(updateFlow.path);
    return true;
  });

  handle('app:open-site', () => {
    shell.openExternal(SITE_URL);
    return true;
  });

  // 应用内的 GitHub 入口一律指向作者主页（打赏 / 赞助信息在那里）
  handle('app:open-profile', () => {
    shell.openExternal('https://github.com/onblog');
    return true;
  });

  handle('app:open-email', () => {
    if (!CONTACT_EMAIL) return false;
    shell.openExternal(`mailto:${CONTACT_EMAIL}`);
    return true;
  });

  // 渲染层需要邮箱原文来渲染「邮件」入口；空串表示本次构建没有配置。
  handle('app:site', () => ({ siteUrl: SITE_URL, contactEmail: CONTACT_EMAIL }));

  // 阅读区里点到的链接走这里：校验通过才交给系统浏览器打开，
  // 非法协议（file:、javascript:、自定义 handler）直接拒绝，返回 false。
  handle('app:open-external', (url) => openExternalLink(shell, url));

  handle('settings:reset', () => {
    const next = settings.reset();
    nativeTheme.themeSource = next.theme;
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('settings:changed', next);
    }
    return next;
  });

  handle('notes:tree', () => files.tree());
  handle('notes:list', () => files.list());
  handle('notes:read', (relative) => files.read(relative));
  handle('notes:write', (relative, content) => files.write(relative, content));
  handle('notes:create', (relative, content) => files.create(relative, content));
  handle('notes:mkdir', (relative) => files.mkdir(relative));
  handle('notes:rename', (from, to) => files.rename(from, to));
  handle('notes:remove', (relative) => files.remove(relative));
  handle('notes:search', (query) => files.search(query));

  /**
   * Save a pasted image next to its note, inside a folder named after the note.
   * `工作/周报.md` -> `工作/周报/<timestamp>.png`, and the returned value is the
   * path relative to the note so it can go straight into Markdown.
   */
  handle('notes:save-image', async (notePath, base64, ext) => {
    const allowed = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
    const suffix = allowed.has(String(ext)) ? String(ext) : '.png';

    const relative = String(notePath || '');
    if (!relative.toLowerCase().endsWith('.md')) {
      const error = new Error('save the note first');
      error.status = 400;
      throw error;
    }

    const dir = path.posix.dirname(relative);
    const stem = path.posix.basename(relative, path.posix.extname(relative));
    const folder = dir === '.' ? stem : `${dir}/${stem}`;

    const absoluteDir = path.join(vaultDir, folder);
    await fs.promises.mkdir(absoluteDir, { recursive: true });

    const fileName = `${Date.now()}${suffix}`;
    await fs.promises.writeFile(path.join(absoluteDir, fileName), Buffer.from(String(base64), 'base64'));

    return `${stem}/${fileName}`;
  });

  handle('notes:reveal', (relative) => {
    const target = path.join(files.root, relative);
    shell.showItemInFolder(target);
    return true;
  });

  handle('notes:menu', (relative) => {
    const target = path.join(files.root, relative);
    return new Promise((resolve) => {
      let settled = false;
      const done = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };

      const m = currentMenuText();
      const menu = Menu.buildFromTemplate([
        { label: m.rename, click: () => done('rename') },
        {
          label: m.reveal,
          click: () => {
            shell.showItemInFolder(target);
            done(null);
          },
        },
        { type: 'separator' },
        { label: m.delete, click: () => done('delete') },
      ]);

      menu.popup({ window: mainWindow, callback: () => done(null) });
    });
  });

  handle('dialog:confirm', async ({ title, message, detail, confirmLabel }) => {
    const result = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      buttons: [confirmLabel || currentMenuText().ok, currentMenuText().cancel],
      defaultId: 0,
      cancelId: 1,
      title: title || currentMenuText().app,
      message: message || '',
      detail: detail || '',
    });
    return result.response === 0;
  });
}

/* ------------------------------------------------------------------ menu */

const MENU_TEXT = {
  zh: {
    app: '喵喵笔记',
    about: '关于喵喵笔记',
    prefs: '偏好设置…',
    hide: '隐藏喵喵笔记',
    hideOthers: '隐藏其他',
    unhide: '全部显示',
    quit: '退出喵喵笔记',
    file: '文件',
    newNote: '新建笔记',
    rename: '重命名',
    delete: '删除',
    reveal: '在 Finder 中显示',
    chooseVault: '选择笔记库位置',
    close: '关闭窗口',
    edit: '编辑',
    undo: '撤销',
    redo: '重做',
    cut: '剪切',
    copy: '复制',
    paste: '粘贴',
    selectAll: '全选',
    view: '视图',
    reload: '重新加载',
    devtools: '开发者工具',
    actualSize: '实际大小',
    zoomIn: '放大',
    zoomOut: '缩小',
    fullscreen: '全屏',
    window: '窗口',
    minimize: '最小化',
    zoom: '缩放',
    ok: '确定',
    cancel: '取消',
  },
  en: {
    app: 'Miaomiao Notes',
    about: 'About Miaomiao Notes',
    prefs: 'Settings…',
    hide: 'Hide Miaomiao Notes',
    hideOthers: 'Hide Others',
    unhide: 'Show All',
    quit: 'Quit Miaomiao Notes',
    file: 'File',
    newNote: 'New Note',
    rename: 'Rename',
    delete: 'Delete',
    reveal: 'Show in Finder',
    chooseVault: 'Choose Notes Folder',
    close: 'Close Window',
    edit: 'Edit',
    undo: 'Undo',
    redo: 'Redo',
    cut: 'Cut',
    copy: 'Copy',
    paste: 'Paste',
    selectAll: 'Select All',
    view: 'View',
    reload: 'Reload',
    devtools: 'Toggle Developer Tools',
    actualSize: 'Actual Size',
    zoomIn: 'Zoom In',
    zoomOut: 'Zoom Out',
    fullscreen: 'Toggle Full Screen',
    window: 'Window',
    minimize: 'Minimize',
    zoom: 'Zoom',
    ok: 'OK',
    cancel: 'Cancel',
  },
};

function currentMenuText() {
  return MENU_TEXT[settings.read().language === 'en' ? 'en' : 'zh'];
}

function buildMenu() {
  const m = currentMenuText();

  const template = [
    {
      label: m.app,
      submenu: [
        { role: 'about', label: m.about },
        { type: 'separator' },
        {
          label: m.prefs,
          accelerator: 'CmdOrCtrl+,',
          click: () => mainWindow?.webContents.send('menu:open-settings'),
        },
        { type: 'separator' },
        { role: 'hide', label: m.hide },
        { role: 'hideOthers', label: m.hideOthers },
        { role: 'unhide', label: m.unhide },
        { type: 'separator' },
        { role: 'quit', label: m.quit },
      ],
    },
    {
      label: m.file,
      submenu: [
        {
          label: m.newNote,
          accelerator: 'CmdOrCtrl+N',
          click: () => mainWindow?.webContents.send('menu:new-note'),
        },
        {
          label: m.reveal,
          click: () => shell.openPath(vaultDir),
        },
        { type: 'separator' },
        { role: 'close', label: m.close },
      ],
    },
    {
      label: m.edit,
      submenu: [
        { role: 'undo', label: m.undo },
        { role: 'redo', label: m.redo },
        { type: 'separator' },
        { role: 'cut', label: m.cut },
        { role: 'copy', label: m.copy },
        { role: 'paste', label: m.paste },
        { role: 'selectAll', label: m.selectAll },
      ],
    },
    {
      label: m.view,
      submenu: [
        { role: 'reload', label: m.reload },
        { role: 'toggleDevTools', label: m.devtools },
        { type: 'separator' },
        { role: 'resetZoom', label: m.actualSize },
        { role: 'zoomIn', label: m.zoomIn },
        { role: 'zoomOut', label: m.zoomOut },
        { type: 'separator' },
        { role: 'togglefullscreen', label: m.fullscreen },
      ],
    },
    {
      label: m.window,
      submenu: [
        { role: 'minimize', label: m.minimize },
        { role: 'zoom', label: m.zoom },
      ],
    },
  ];

  app.setAboutPanelOptions({
    applicationName: m.app,
    applicationVersion: app.getVersion(),
    copyright: '© 2026 Martin',
    credits: CONTACT_EMAIL ? `Martin\n${CONTACT_EMAIL}` : 'Martin',
    authors: ['Martin'],
  });

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.setName('喵喵笔记');

app.whenReady().then(() => {
  // 让系统登录项与应用内的开关保持一致（自愈：外部被关掉时按设置补回）
  syncLaunchAtLogin(settings.read().launchAtLogin);
  bootServices();
  registerIpc();
  buildMenu();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });

  // Delay so the window paints first; failures stay silent.
  setTimeout(reportLaunch, STATS_DELAY_MS);
  setTimeout(checkForUpdatesOnStartup, 8000);
});

app.on('window-all-closed', () => {
  // macOS 默认保留进程；只有用户在设置里勾选后才退出。
  if (process.platform !== 'darwin' || settings.read().quitOnAllWindowsClosed) {
    app.quit();
  }
});

process.on('uncaughtException', (error) => {
  console.error('[main] uncaught exception:', error);
});
