const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const EXT = path.join(__dirname, '..', 'extension');
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? [full, ...walk(full)] : [full];
  });
}

test('every file referenced by the manifest exists', () => {
  const referenced = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon)
  ];
  for (const file of referenced) assert.ok(fs.existsSync(path.join(EXT, file)), `missing ${file}`);
});

test('scripts injected and loaded by the popup exist', () => {
  const popupJs = fs.readFileSync(path.join(EXT, 'popup.js'), 'utf8');
  const injected = popupJs.match(/CONTENT_FILES = \[([^\]]+)\]/)[1].match(/'([^']+)'/g).map(s => s.slice(1, -1));
  assert.deepEqual(injected, ['locator-core.js', 'content.js']);
  const popupHtml = fs.readFileSync(path.join(EXT, 'popup.html'), 'utf8');
  const scripts = [...popupHtml.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]);
  for (const file of [...injected, ...scripts]) assert.ok(fs.existsSync(path.join(EXT, file)), `missing ${file}`);
});

test('no file or folder name starts with "_" (Chrome refuses to load the extension)', () => {
  const bad = walk(EXT).filter(file => path.basename(file).startsWith('_'));
  assert.deepEqual(bad, []);
});

test('all extension scripts are valid JavaScript', () => {
  for (const file of walk(EXT).filter(f => f.endsWith('.js'))) {
    assert.doesNotThrow(() => new vm.Script(fs.readFileSync(file, 'utf8'), { filename: file }), file);
  }
});

test('permissions stay minimal', () => {
  assert.deepEqual(manifest.permissions.sort(), ['activeTab', 'scripting', 'storage']);
  assert.equal(manifest.content_scripts, undefined, 'no content script on every page');
  assert.equal(manifest.web_accessible_resources, undefined, 'nothing exposed to web pages');
  for (const host of manifest.host_permissions) assert.match(host, /^https:\/\/(generativelanguage\.googleapis\.com|api\.openai\.com|api\.anthropic\.com)\/\*$/);
});

test('package.json and manifest versions match', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.equal(pkg.version, manifest.version);
});
