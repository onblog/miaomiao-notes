'use strict';

/**
 * Read images picked in the system file dialog.
 *
 * The picker itself is native (the user asked for that); the main process only turns
 * the chosen paths into base64 for the renderer's existing "save next to the note"
 * path. Unsupported or oversized files are counted and skipped instead of failing the
 * whole selection.
 */

const fs = require('node:fs/promises');
const path = require('node:path');

/** Exactly what the old file input accepted. */
const IMAGE_TYPES = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
]);

/** A pasted screenshot is small; a 40 MB scan is not what "insert image" means. */
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

function mimeOf(file) {
  return IMAGE_TYPES.get(path.extname(String(file || '')).toLowerCase()) || null;
}

/**
 * Resolve `{ images: [{ name, type, base64 }], skipped }`.
 * A file is skipped when the extension is not an image, it disappeared, or it is
 * larger than the limit.
 */
async function readImages(files) {
  const list = Array.isArray(files) ? files : [];
  const images = [];
  let skipped = 0;

  for (const file of list) {
    const target = path.resolve(String(file || ''));
    const type = mimeOf(target);
    if (!type) {
      skipped += 1;
      continue;
    }

    const stat = await fs.stat(target).catch(() => null);
    if (!stat || !stat.isFile() || stat.size <= 0 || stat.size > MAX_IMAGE_BYTES) {
      skipped += 1;
      continue;
    }

    const data = await fs.readFile(target);
    images.push({ name: path.basename(target), type, base64: data.toString('base64') });
  }

  return { images, skipped };
}

module.exports = { readImages };
