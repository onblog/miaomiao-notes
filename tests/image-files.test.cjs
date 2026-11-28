'use strict';

/**
 * The native file dialog hands back arbitrary paths; this module decides what can be
 * inserted. It must keep real images byte-for-byte, skip notes/SVG/missing files, and
 * count the skipped ones so the UI can say so instead of silently dropping them.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { readImages } = require('../electron/image-files.cjs');

const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63fcffff3f0300050001a5f645400000000049454e44ae426082',
  'hex',
);

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'miaomiao-images-'));
  await fs.writeFile(path.join(root, 'shot.png'), PNG);
  await fs.writeFile(path.join(root, 'note.md'), '# hi');
  await fs.writeFile(path.join(root, 'vector.svg'), '<svg/>');

  // Sparse oversized file: readImages must skip it without reading 26 MB.
  const huge = path.join(root, 'huge.png');
  const handle = await fs.open(huge, 'w');
  await handle.truncate(26 * 1024 * 1024);
  await handle.close();

  return root;
}

test('reads supported images and counts everything it skipped', async () => {
  const root = await fixture();
  try {
    const result = await readImages([
      path.join(root, 'shot.png'),
      path.join(root, 'note.md'),
      path.join(root, 'vector.svg'),
      path.join(root, 'huge.png'),
      path.join(root, 'missing.png'),
    ]);

    assert.equal(result.images.length, 1);
    assert.equal(result.images[0].name, 'shot.png');
    assert.equal(result.images[0].type, 'image/png');
    assert.equal(Buffer.from(result.images[0].base64, 'base64').toString('hex'), PNG.toString('hex'));
    assert.equal(result.skipped, 4);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('an empty selection is a no-op, not an error', async () => {
  assert.deepEqual(await readImages([]), { images: [], skipped: 0 });
  assert.deepEqual(await readImages(null), { images: [], skipped: 0 });
});

test('a directory named like an image is skipped', async () => {
  const root = await fixture();
  try {
    const target = path.join(root, 'folder.png');
    await fs.mkdir(target);
    const result = await readImages([target]);
    assert.equal(result.images.length, 0);
    assert.equal(result.skipped, 1);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
