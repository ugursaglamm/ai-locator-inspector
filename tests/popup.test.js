const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..', 'extension');
const HTML = fs.readFileSync(path.join(ROOT, 'popup.html'), 'utf8');
const VAULT_SRC = fs.readFileSync(path.join(ROOT, 'key-vault.js'), 'utf8');
const POPUP_SRC = fs.readFileSync(path.join(ROOT, 'popup.js'), 'utf8');

const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, timeout = 15000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error('Timed out waiting for condition');
    await tick(20);
  }
}

function storageArea(data) {
  return {
    data,
    get: async keys => {
      const list = keys == null ? Object.keys(data) : Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const k of list) if (k in data) out[k] = JSON.parse(JSON.stringify(data[k]));
      return out;
    },
    set: async obj => { Object.assign(data, JSON.parse(JSON.stringify(obj))); },
    remove: async keys => { for (const k of Array.isArray(keys) ? keys : [keys]) delete data[k]; }
  };
}

// Loads popup.html + key-vault.js + popup.js in jsdom with a fake chrome API.
async function loadPopup({ local = {}, session = {}, frameSources = [], granted = [] } = {}) {
  const dom = new JSDOM(HTML, { runScripts: 'outside-only', url: 'chrome-extension://test/popup.html' });
  const { window } = dom;
  Object.defineProperty(window, 'crypto', { value: globalThis.crypto });
  const permissionRequests = [];
  window.chrome = {
    storage: { local: storageArea(local), session: storageArea(session) },
    tabs: { query: async () => [{ id: 1, url: 'https://shop.example/cart' }], sendMessage: async () => {} },
    scripting: { executeScript: async () => [{ result: frameSources }] },
    permissions: {
      contains: async ({ origins }) => origins.every(o => granted.includes(o)),
      request: async ({ origins }) => { permissionRequests.push(origins); return true; }
    },
    runtime: { lastError: undefined, sendMessage: (message, cb) => { if (cb) cb({}); return Promise.resolve({}); } }
  };
  window.eval(VAULT_SRC);
  window.eval(POPUP_SRC);
  window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
  await tick(20);
  const $ = id => window.document.getElementById(id);
  return { window, $, local, session, permissionRequests };
}

test('keys saved with a password are stored only encrypted', async () => {
  const popup = await loadPopup();
  const { $ } = popup;
  assert.equal($('keyHint').style.display, 'block');

  $('geminiKey').value = 'fake-gemini-key-1234';
  $('keyPassword').value = 'correct horse battery';
  $('saveKeys').click();
  await until(() => popup.local.keyVault);
  await until(() => $('settingsStatus').textContent);

  assert.ok(!JSON.stringify(popup.local).includes('fake-gemini-key'), 'no clear-text key on disk');
  assert.equal(popup.session.keys.GEMINI_API_KEY, 'fake-gemini-key-1234');
  assert.equal($('settingsStatus').textContent, 'Saved (encrypted)');
  assert.equal($('keyPassword').value, '', 'password field is cleared');
});

test('lock, wrong password and unlock', async () => {
  const popup = await loadPopup();
  const { $ } = popup;
  $('geminiKey').value = 'fake-gemini-unlock-key';
  $('keyPassword').value = 'correct horse battery';
  $('saveKeys').click();
  await until(() => popup.local.keyVault && popup.session.keys);

  $('lockBtn').click();
  await until(() => $('unlockRow').style.display === 'flex');
  assert.equal(popup.session.keys, undefined);
  assert.equal($('saveKeys').style.display, 'none');

  $('unlockPassword').value = 'wrong password';
  $('unlockBtn').click();
  await until(() => $('errorMessage').classList.contains('show'));
  assert.equal($('errorMessage').textContent, 'Wrong password.');
  assert.equal(popup.session.keys, undefined);

  $('unlockPassword').value = 'correct horse battery';
  $('unlockBtn').click();
  await until(() => popup.session.keys);
  assert.equal(popup.session.keys.GEMINI_API_KEY, 'fake-gemini-unlock-key');
  assert.equal($('geminiKey').value, 'fake-gemini-unlock-key');
});

test('without a password nothing is written to disk', async () => {
  const popup = await loadPopup();
  const { $ } = popup;
  $('claudeKey').value = 'fake-claude-memory-only';
  $('saveKeys').click();
  await until(() => popup.session.keys);
  assert.equal(popup.local.keyVault, undefined);
  assert.ok(!JSON.stringify(popup.local).includes('fake-claude'));
});

test('short passwords are rejected', async () => {
  const popup = await loadPopup();
  const { $ } = popup;
  $('geminiKey').value = 'fake-short-pw-key';
  $('keyPassword').value = 'short';
  $('saveKeys').click();
  await until(() => $('errorMessage').classList.contains('show'));
  assert.match($('errorMessage').textContent, /at least 8/);
  assert.equal(popup.local.keyVault, undefined);
});

test('old clear-text keys are moved to memory and deleted from disk', async () => {
  const popup = await loadPopup({ local: { GEMINI_API_KEY: 'fake-legacy-key' } });
  await until(() => popup.session.keys);
  assert.equal(popup.session.keys.GEMINI_API_KEY, 'fake-legacy-key');
  assert.equal('GEMINI_API_KEY' in popup.local, false);
});

test('Claude model list defaults to Haiku 5.5', async () => {
  const popup = await loadPopup({ local: { apiProvider: 'claude' } });
  await until(() => popup.$('modelSelect').options.length > 0);
  assert.equal(popup.$('modelSelect').value, 'claude-haiku-5-5');
});

test('cross-site iframes: the popup offers to request their origin', async () => {
  const popup = await loadPopup({
    frameSources: ['https://pay.example/widget', 'https://shop.example/same-site', 'about:blank', 'https://ads.example/x'],
    granted: ['https://ads.example/*']
  });
  await until(() => popup.$('frameNotice').style.display === 'block');
  assert.match(popup.$('frameNoticeText').textContent, /pay\.example/);
  popup.$('allowFrames').click();
  await tick(5);
  // Arrays created inside jsdom belong to another realm; copy them before comparing.
  assert.deepEqual(popup.permissionRequests.map(origins => [...origins]), [['https://pay.example/*']]);
  await until(() => popup.$('frameNotice').style.display === 'none');
});

test('no notice when the page has no cross-site frames', async () => {
  const popup = await loadPopup({ frameSources: ['https://shop.example/inner'] });
  await tick(30);
  assert.equal(popup.$('frameNotice').style.display, 'none');
});
