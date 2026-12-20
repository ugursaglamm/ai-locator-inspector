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

// ------------------------------------------------------- local generation

const CARDS = '<div id="shop">' +
  '<div class="card"><h3>Mug</h3><button class="add btn">Add to cart</button></div>' +
  '<div class="card"><h3>Towel</h3><p><button class="add btn">Add to cart</button></p></div>' +
  '</div>';

test('every local locator selects the element; unique ones select only it', () => {
  const doc = dom(CARDS + '<input name="q" aria-label="Search" data-testid="search">');
  for (const element of [doc.querySelectorAll('button')[1], doc.querySelector('input'), doc.querySelector('h3')]) {
    const locators = Core.generateLocalLocators(element);
    const { statuses } = Core.verifyLocators(locators, element);
    assert.ok(locators.unique && locators.unique.length, 'at least one unique XPath');
    assert.ok(statuses.unique.every(s => s === 'exact'), JSON.stringify(locators.unique));
    assert.equal(statuses.css, 'exact');
    for (const [key, status] of Object.entries(statuses)) {
      if (key !== 'unique') assert.ok(['exact', 'ambiguous'].includes(status), `${key}: ${status}`);
    }
  }
});

test('repeated cards are anchored on their heading, positional paths go last', () => {
  const doc = dom(CARDS);
  const unique = Core.generateLocalLocators(doc.querySelectorAll('button')[1]).unique;
  assert.equal(unique[0], '//h3[normalize-space()="Towel"]/ancestor::div[1]//button');
});

test('form fields are anchored on their label', () => {
  const doc = dom('<form><label for="e">Email</label><input id="e" type="email"><label>Name <input type="text"></label></form>');
  assert.ok(Core.generateLocalLocators(doc.getElementById('e')).unique
    .includes('//label[normalize-space()="Email"]/following::input[1]'));
  assert.equal(Core.generateLocalLocators(doc.querySelectorAll('input')[1]).unique[0], '//label[normalize-space()="Name"]//input');
});

test('getUniqueCssSelector prefers stable attributes and skips generated ids', () => {
  const doc = dom('<button id="btn_1700000000123" data-testid="save">Save</button><button>Cancel</button>' +
    '<section id="main"><ul><li>a</li><li>b</li></ul></section>');
  assert.equal(Core.getUniqueCssSelector(doc.querySelector('button')), 'button[data-testid="save"]');
  const li = doc.querySelectorAll('li')[1];
  const selector = Core.getUniqueCssSelector(li);
  assert.equal(doc.querySelectorAll(selector).length, 1);
  assert.equal(doc.querySelector(selector), li);
});

test('attribute values with quotes give valid CSS selectors', () => {
  const doc = dom(`<input placeholder='Say "hi"'><input placeholder="x">`);
  const input = doc.querySelector('input');
  const locators = Core.generateLocalLocators(input);
  assert.equal(Core.verifyLocator('css', locators.css, input).status, 'exact');
});

test('getAbsoluteXPath and getCssPath point at the element', () => {
  const doc = dom(CARDS);
  const button = doc.querySelectorAll('button')[1];
  assert.equal(Core.getAbsoluteXPath(button), '/html/body/div/div[2]/p/button');
  assert.equal(Core.verifyLocator('xpath', Core.getAbsoluteXPath(button), button).status, 'exact');
  assert.equal(Core.verifyLocator('cssPath', Core.getCssPath(button), button).status, 'exact');
});

// ------------------------------------------------------------ verification

test('verifyLocator distinguishes exact, ambiguous, wrong, none and invalid', () => {
  const doc = dom('<p id="a" class="x">1</p><p class="x">2</p><span>3</span>');
  const p = doc.getElementById('a');
  assert.deepEqual(Core.verifyLocator('css', '#a', p), { status: 'exact', count: 1 });
  assert.deepEqual(Core.verifyLocator('class', '.x', p), { status: 'ambiguous', count: 2 });
  assert.deepEqual(Core.verifyLocator('xpath', '//span', p), { status: 'wrong', count: 1 });
  assert.deepEqual(Core.verifyLocator('css', '.missing', p), { status: 'none', count: 0 });
  assert.equal(Core.verifyLocator('xpath', '//[', p).status, 'invalid');
  // An XPath placed under a CSS key is still evaluated as XPath.
  assert.equal(Core.verifyLocator('css', '//p[@id="a"]', p).status, 'exact');
});

test('validateAiLocators keeps only locators that select the element', () => {
  const doc = dom('<p id="a" class="x">1</p><p class="x">2</p>');
  const p = doc.getElementById('a');
  const { accepted, rejected } = Core.validateAiLocators({
    unique: ['//p', '//p[@id="a"]', '//p[3]'],
    class: '.x',
    css: 'span',
    xpath: '//p[@id="a"]',
    id: '#a'
  }, p, ['#a']);
  assert.deepEqual(accepted, { unique: ['//p[@id="a"]'], class: '.x' });
  assert.deepEqual(rejected.map(r => [r.key, r.value]), [['unique', '//p'], ['unique', '//p[3]'], ['css', 'span']]);
  assert.match(rejected[0].reason, /matches 2 elements/);
});

test('XPaths for elements in a shadow tree are kept but marked unverifiable', () => {
  const doc = dom('<my-widget id="w"></my-widget>');
  const root = doc.getElementById('w').attachShadow({ mode: 'open' });
  root.innerHTML = '<button class="ok">Hi</button>';
  const button = root.querySelector('button');
  assert.equal(Core.verifyLocator('xpath', '//*[@id="w"]//shadow-root/button[1]', button).status, 'unverifiable');
  assert.equal(Core.verifyLocator('css', 'button.ok', button).status, 'exact');
  const local = Core.generateLocalLocators(button);
  assert.equal(local.unique[0], '//*[@id="w"]//shadow-root/button[1]');
  assert.equal(Core.verifyLocator('css', local.css, button).status, 'exact');
});
