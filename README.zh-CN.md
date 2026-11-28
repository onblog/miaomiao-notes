<div align="center">

<img src="site/public/assets/icon-v2.png" width="112" alt="喵喵笔记" />

<h1>喵喵笔记 · Miaomiao Notes</h1>

<p><strong>一只喵喵的本地 Markdown 笔记应用</strong><br />
<sub>A cute, local-first Markdown notes app for macOS</sub></p>

<p>
  <a href="https://notes.wordtk.com"><img src="https://img.shields.io/badge/下载-Download-ff7a45?style=for-the-badge" alt="下载" /></a>
  <img src="https://img.shields.io/badge/macOS-12%2B-1f2328?style=for-the-badge&logo=apple&logoColor=white" alt="macOS 12+" />
  <img src="https://img.shields.io/badge/iCloud-Drive-3b82f6?style=for-the-badge&logo=icloud&logoColor=white" alt="iCloud Drive" />
  <img src="https://img.shields.io/badge/license-AGPL--3.0--only-6b7280?style=for-the-badge" alt="AGPL-3.0-only" />
</p>

<p>
  <a href="README.md">🇺🇸 English</a> ·
  <a href="https://notes.wordtk.com/stats">📊 使用数据</a>
</p>

</div>

---

<img src="site/public/assets/screenshot.png" alt="喵喵笔记界面" />

<img src="site/public/assets/screenshot-dark.png" alt="喵喵笔记界面 dark theme" />

## 为什么又做一个笔记软件？

因为笔记应该是**文件**，而不是别人数据库里的一行记录。

- 三栏布局参考 macOS 备忘录：文件夹 → 笔记 → 内容
- 每条笔记都是 iCloud Drive 里的普通 `.md` 文件，多台 Mac 免费同步
- 没有账号、没有服务器、没有订阅——完全免费，不需要登录
- 界面刻意做小做暖——一套认真打磨的主题，而不是二十套凑数的皮肤

## 功能

| 模块 | 说明 |
| --- | --- |
| 布局 | 文件夹栏、笔记栏、编辑区，原生 macOS 窗口；位置、尺寸、最大化与全屏都会记住，关掉再开还是原样 |
| 编辑 | CodeMirror 6、Markdown 语法着色（代码块按语言逐 token 上色、行内代码独立字色、有序/无序列表标记分色）、代码块右上角一键自动换行（全局生效并持久化）、实时预览（⌘E）、五种 macOS 自带正文字体（苹方 / 宋体 / 楷体 / 圆体 / 冬青黑） |
| 格式 | 自绘「段落 / 格式」两个菜单：标题、段落、引用、有序/无序/任务列表、表格、代码块、公式块、分割线、内容目录、YAML Front Matter、加粗/斜体/删除线/行内代码/内联公式/超链接/脚注。有选区按选中的行，没选区按当前行；同一条命令再点一次即取消，⌘Z 一步撤销 |
| 存储 | 普通 `.md` 文件；有 iCloud 用 iCloud，没有则用 `~/Documents` |
| 同步 | 依赖 macOS 自带 iCloud Drive，不引入额外服务 |
| 安全 | 原子写入、`.trash` 软删除、iCloud 冲突检测 |
| 界面 | 中英双语、深浅两套主题，编辑区右上角两个图标按钮可一键切换；设置项即时生效、自动保存 |
| 更新 | 设置里手动检查，另外每天最多静默检查一次；发现新版本自动下载到「下载」目录，校验 sha256 后才落盘 |

## 环境要求

- macOS 12 及以上（Apple Silicon 或 Intel）
- iCloud Drive 可选——没有它，笔记库会放在 `~/Documents/MiaomiaoNotes`

## 安装

去 **[notes.wordtk.com](https://notes.wordtk.com)** 下载最新版，打开 dmg
把应用拖进「应用程序」即可。

构建用的是一次性自签名身份（不是 Apple 开发者证书，也没有做 Apple 公证），所以首次打开可能被系统拦一次：点「完成」后到「系统设置 → 隐私与安全性」点「仍要打开」（macOS 14 及更早可右键图标 → 打开）。这个身份跨版本稳定，升级 App 后已授予的系统权限不会失效。

## 本地开发

```bash
npm install
npm run dev            # Vite + Electron 热更新
npm run start          # 构建一次后启动 Electron
npm run sign:identity  # 每台构建机执行一次：创建并导入稳定签名身份
npm run dist           # 打包 arm64 + x64；没证书时回退 ad-hoc 并警告
npm run dist:release   # 正式发布：缺证书直接失败，不允许 ad-hoc
npm run clean          # 手动清理 release/，只保留当前版本
```

macOS 签名在 `after-pack` 里完成：优先用稳定的自签名身份，只有构建机没导入时才回退 ad-hoc。私钥放在仓库外 `~/.config/miaomiao-notes-signing/`，请自行备份——丢失等于换身份，用户要重新授权一轮。

官网域名只有一个来源：`site/site.config.json` 里的 `siteUrl`。它是**刻意提交进仓库**的
——公开域名属于标识（不是凭据），写进仓库才能让 clone 下来即可构建出正确的站点与 App。
所有需要域名的产物都读这一处：canonical、Open Graph、sitemap、robots.txt，以及烘焙进
App 安装包、供「检查更新」使用的 origin。

Fork 或自托管不必改文件，用环境变量（或本地已 gitignore 的 `.env`）覆盖即可：

```bash
SITE_URL=https://your-site.example npm run dist
CONTACT_EMAIL=you@example.com   # 可选：关于面板里的邮箱入口，不配置就隐藏
```

拿不到域名时 `npm run dist` 会直接拒绝打包，避免发出「检查更新永远失败」的版本。

「检查更新」的请求策略：15 秒超时 + 失败重试一次，并把 DNS 解析顺序钉成 `ipv4first`。
慢速双栈网络里 IPv6 的 AAAA 记录常常黑洞，浏览器靠 Happy Eyeballs 会立刻回落 IPv4，
而 Node 的 `fetch` 会一直等到超时——表现为「浏览器能打开官网，App 却检查失败」。
失败时面板会写清原因（没配置官网 / 网络不可达 / 服务器异常），不再一律「检查失败」。

发现新版本时不再跳浏览器：App 直接从同一来源用多路 HTTP Range 下载 dmg，按清单校验长度与
sha256 无误后才改名落进「下载」目录。右下角更新卡片显示进度，安装（挂载 dmg）仍然由你点一下。

## 笔记存在哪

```
~/Library/Mobile Documents/com~apple~CloudDocs/MiaomiaoNotes/   # 有 iCloud
~/Documents/MiaomiaoNotes/                                      # 没有 iCloud
```

路径在首次启动时确定一次并存进设置，所以之后登录 iCloud 也不会突然换位置。
随时可以在 **设置 → 存储** 里改，改的只是指向，不会移动或删除任何文件。

## iCloud 冲突怎么处理

iCloud 是最终一致同步。同一篇笔记在两台 Mac 上编辑、且还没同步回来时，iCloud 会生成 `笔记 2.md` 这样的副本。喵喵笔记的做法是：

- 写入前后都检测冲突副本
- 在编辑区顶部给出黄色提示条
- **绝不自动合并**——静默合并丢数据的概率，比让人手动处理高得多

## 隐私

- 应用只发送一条匿名启动信号（随机设备 ID），别的什么都不发
- 不存 IP、不存 UA、不存硬件信息
- 开关在 **设置 → 行为 → 匿名使用统计**
- 官网没有统计、没有广告、没有 Cookie、没有第三方请求

## 项目结构

```
electron/      主进程：窗口、笔记库路径、文件读写、原生菜单、IPC
src/           渲染进程：三栏 UI、CodeMirror 编辑器、Markdown 预览
src/styles/    设计变量与主题（换肤只需新增一个 [data-theme] 块）
build/         应用图标源文件（SVG + 生成的 icns）
site/          官网：Cloudflare Worker + 静态资源
```

渲染进程不直接碰文件系统，所有能力都通过 `contextBridge` 暴露的窄接口，
并且开启了 `contextIsolation` 与 sandbox。

## 开源协议

双轨授权：

- **开源** —— [AGPL-3.0-only](LICENSE)。可自由使用、修改、自行部署。
  如果你分发修改后的版本，或把它作为网络服务对外提供，AGPL 要求你同样公开对应源码。
- **商业授权** —— 如果 AGPL 不适合你的产品（例如要发布闭源衍生版本），
  可购买商业授权，联系 **hello@wordtk.com**。

「喵喵笔记 / Miaomiao Notes」名称与猫脸图标不在开源授权范围内。
