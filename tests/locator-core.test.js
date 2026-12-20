const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const Core = require('../extension/locator-core.js');

function dom(html) {
  return new JSDOM(`<!doctype html><html><body>${html}</body></html>`).window.document;
}

const count = (doc, xpath) => Core.getMatchCount('xpath', xpath, doc);

test('escapeHtml escapes markup characters', () => {
  assert.equal(Core.escapeHtml('<img src=x onerror="a(1)">'), '&lt;img src=x onerror=&quot;a(1)&quot;&gt;');
  assert.equal(Core.escapeHtml(null), '');
});

test('xpathLiteral handles both quote types', () => {
  assert.equal(Core.xpathLiteral('abc'), '"abc"');
  assert.equal(Core.xpathLiteral('say "hi"'), `'say "hi"'`);
  assert.equal(Core.xpathLiteral(`it's "x"`), `concat("it's ", '"', "x", '"', "")`);
});

test('getXPath prefers a unique data-testid', () => {
  const doc = dom('<button data-testid="save">Save</button><button>Cancel</button>');
  const xpath = Core.getXPath(doc.querySelector('[data-testid]'));
  assert.equal(xpath, '//button[@data-testid="save"]');
  assert.equal(count(doc, xpath), 1);
});

test('getXPath uses the id, or a pattern for generated ids', () => {
  const doc = dom('<div id="profile"></div><div id="item_1700000000123"></div>');
  assert.equal(Core.getXPath(doc.getElementById('profile')), '//*[@id="profile"]');
  const dynamic = Core.getXPath(doc.getElementById('item_1700000000123'));
  assert.match(dynamic, /starts-with\(@id, "item_"\)/);
  assert.equal(count(doc, dynamic), 1);
});

test('attribute values with quotes still give a valid, unique XPath', () => {
  const doc = dom(`<input placeholder='Say "hello"'><input placeholder="other">`);
  const xpath = Core.getXPath(doc.querySelector('input'));
  assert.equal(count(doc, xpath), 1);
});

test('SVG elements (className is not a string) do not throw', () => {
  const doc = dom('<svg class="icon big"><path class="p"></path></svg><svg class="icon"></svg>');
  const path = doc.querySelector('path');
  assert.doesNotThrow(() => Core.getXPath(path));
  assert.doesNotThrow(() => Core.getElementCSSSelector(path));
  assert.equal(Core.getClassAttr(path), 'p');
});

test('uniqueness is checked against the element\'s own document (iframes)', () => {
  const outer = dom('<button name="go">Go</button><button name="go">Go</button>');
  const inner = dom('<button name="go">Go</button>');
  // In the inner document the name is unique, even though it is not in the outer one.
  assert.equal(Core.getXPath(inner.querySelector('button')), '//button[@name="go"]');
  assert.notEqual(Core.getXPath(outer.querySelector('button')), '//button[@name="go"]');
});

test('falls back to an index-based path that matches exactly one element', () => {
  const doc = dom('<ul><li>a</li><li>a</li></ul><ul><li>a</li><li>a</li></ul>');
  const target = doc.querySelectorAll('li')[3];
  const xpath = Core.getXPath(target);
  assert.equal(count(doc, xpath), 1);
  const result = doc.evaluate(xpath, doc, null, 7, null);
  assert.equal(result.snapshotItem(0), target);
});

test('getElementCSSSelector escapes ids that are not valid identifiers', () => {
  const doc = dom('<div id="1st:item"></div>');
  const selector = Core.getElementCSSSelector(doc.querySelector('div'));
  assert.equal(doc.querySelectorAll(selector).length, 1);
});

test('getElementXPath returns a usable path even when truncated', () => {
  const doc = dom('<div class="aaaaaaaaaa"><div class="bbbbbbbbbb"><div class="cccccccccc"><div class="dddddddddd"><span class="target">x</span></div></div></div></div>');
  const xpath = Core.getElementXPath(doc.querySelector('.target'));
  assert.ok(xpath.startsWith('/'));
  assert.ok(count(doc, xpath) >= 1);
});

test('normalizeLocators accepts fenced JSON and drops empty values', () => {
  const raw = '```json\n{"css": "#a", "xpath": null, "id": "null", "unique": "//a", "name": ""}\n```';
  assert.deepEqual(Core.normalizeLocators(raw), { css: '#a', unique: ['//a'] });
  assert.deepEqual(Core.normalizeLocators({ unique: ['//a', null, 'null', ''], role: 5 }), { unique: ['//a'], role: '5' });
  assert.deepEqual(Core.normalizeLocators('not json'), {});
});

test('getMatchCount handles CSS, XPath, ids, css paths and invalid input', () => {
  const doc = dom('<main><p class="x" id="p1">a</p><p class="x">b</p></main>');
  assert.equal(Core.getMatchCount('css', 'p.x', doc), 2);
  assert.equal(Core.getMatchCount('xpath', '//p', doc), 2);
  assert.equal(Core.getMatchCount('id', 'p1', doc), 1);
  assert.equal(Core.getMatchCount('class', '.x', doc), 2);
  assert.equal(Core.getMatchCount('cssPath', 'html > body > main > p#p1', doc), 1);
  assert.equal(Core.getMatchCount('css', '##invalid', doc), 0);
  assert.equal(Core.getMatchCount('xpath', '//[', doc), 0);
});

test('computeMatchCounts keeps arrays for unique XPaths', () => {
  const doc = dom('<a id="one"></a><a></a>');
  const counts = Core.computeMatchCounts({ css: 'a', unique: ['//a[@id="one"]', '//a'] }, doc);
  assert.deepEqual(counts, { css: 2, unique: [1, 2] });
});

test('buildElementInfo returns plain, size-limited data', () => {
  const doc = dom(`<button data-x="${'v'.repeat(400)}">${'t'.repeat(800)}</button>`);
  const info = Core.buildElementInfo(doc.querySelector('button'));
  assert.equal(info.tagName, 'button');
  assert.equal(info.text.length, 500);
  assert.equal(info.attributes[0].value.length, 300);
  assert.equal(info.shadowDOM.inShadowDOM, false);
  assert.doesNotThrow(() => JSON.stringify(info));
});

test('elements in an open shadow root get a host-based path', () => {
  const doc = dom('<my-widget id="w"></my-widget>');
  const root = doc.getElementById('w').attachShadow({ mode: 'open' });
  root.innerHTML = '<div><button>Hi</button></div>';
  const info = Core.buildElementInfo(root.querySelector('button'));
  assert.equal(info.shadowDOM.inShadowDOM, true);
  assert.equal(info.xpath, '//*[@id="w"]//shadow-root/div[1]/button[1]');
});
