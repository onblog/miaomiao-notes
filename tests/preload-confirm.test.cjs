'use strict';

/**
 * The confirm dialog is a yes/no question, but the main process answers through the
 * generic `handle()` wrapper ({ ok, data }). Returning that wrapper made the Cancel
 * button truthy, so cancelling a vault switch (or a note deletion) ran anyway.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

/** Load preload.cjs with a fake Electron bridge and capture the exposed API. */
function loadPreload(response) {
  let exposed = null;
  const original = Module._load;

  Module._load = function (request, parent, isMain) {
    if (request === 'electron') {
      return {
        contextBridge: {
          exposeInMainWorld: (_name, api) => {
            exposed = api;
          },
        },
        ipcRenderer: {
          invoke: async () => response,
          on: () => {},
          removeListener: () => {},
        },
      };
    }
    return original.call(this, request, parent, isMain);
  };

  try {
    const entry = require.resolve('../electron/preload.cjs');
    delete require.cache[entry];
    require(entry);
  } finally {
    Module._load = original;
  }

  return exposed;
}

test('confirm resolves false when the main process reports Cancel', async () => {
  const api = loadPreload({ ok: true, data: false });
  assert.equal(await api.dialog.confirm({ message: 'switch vault?' }), false);
});

test('confirm resolves true only for an explicit yes', async () => {
  assert.equal(await loadPreload({ ok: true, data: true }).dialog.confirm({}), true);
});

test('a failed dialog call never counts as confirmation', async () => {
  assert.equal(await loadPreload({ ok: false, error: 'dialog failed' }).dialog.confirm({}), false);
});
