const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..', 'extension');
const CORE_SRC = fs.readFileSync(path.join(ROOT, 'locator-core.js'), 'utf8');
const CONTENT_SRC = fs.readFileSync(path.join(ROOT, 'content.js'), 'utf8');

const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

// Runs locator-core.js + content.js in a jsdom page with a fake chrome API.
function loadContent({ storage = { theme: 'dark' }, onSend = () => ({}) } = {}) {
  const dom = new JSDOM(
    '<!doctype html><html><body>' +
    '<button id="buy" data-testid="buy">Buy</button><button>Other</button>' +
    '<iframe name="pay" src="https://pay.example/frame"></iframe>' +
    '</body></html>',
    { runScripts: 'outside-only', url: 'https://shop.example/cart?token=SECRET#frag' }
  );
  const { window } = dom;

  // Capture the closed shadow root so the test can look inside the UI.
  let uiRoot = null;
  const attachShadow = window.Element.prototype.attachShadow;
  window.Element.prototype.attachShadow = function (init) {
    const root = attachShadow.call(this, init);
    if (this.tagName === 'AI-LOCATOR-INSPECTOR') uiRoot = root;
    return root;
  };

  const sent = [];
  const copied = [];
  let listener = null;
  window.chrome = {
    storage: {
      local: {
        get: async key => (typeof key === 'string' ? { [key]: storage[key] } : { ...storage }),
        set: async obj => { Object.assign(storage, obj); },
        remove: async key => { delete storage[key]; }
      },
      onChanged: { addListener() {} }
    },
    runtime: {
      lastError: undefined,
      sendMessage: (message, callback) => {
        sent.push(message);
        const result = onSend(message);
        if (callback) Promise.resolve(result).then(callback);
      },
      onMessage: { addListener: fn => { listener = fn; } }
    }
  };
  Object.defineProperty(window.navigator, 'clipboard', {
    value: { writeText: async text => { copied.push(text); } }
  });

  window.eval(CORE_SRC);
  window.eval(CONTENT_SRC);

  return {
    window,
    document: window.document,
    ui: () => uiRoot,
    emit: message => listener(message),
    sent,
    copied,
    storage
  };
}

const byLabel = (root, label) => root.querySelector(`[aria-label="${label}"]`);

test('locator panel renders AI values as text, never as HTML', async () => {
  const page = loadContent();
  page.emit({
    action: 'showLocatorPanel',
    locatorObj: {
      css: '<img src=x onerror=alert(1)>',
      unique: ['//button[@data-testid="buy"]'],
      xpath: '//button'
    }
  });
  const ui = page.ui();
  assert.ok(ui, 'UI should be inside a shadow root');
  assert.equal(ui.querySelector('img'), null);
  assert.ok(ui.textContent.includes('<img src=x onerror=alert(1)>'));
  // Nothing leaks into the page's own DOM.
  assert.equal(page.document.querySelectorAll('.panel, img').length, 0);
});

test('match counts and the recommended badge are shown', () => {
  const page = loadContent();
  page.emit({ action: 'showLocatorPanel', locatorObj: { unique: ['//button[@data-testid="buy"]'], xpath: '//button', css: '<bad' } });
  const rows = [...page.ui().querySelectorAll('.row')];
  const rowText = name => rows.find(r => r.querySelector('.row-name').textContent === name).textContent;
  assert.match(rowText('Unique XPath 1'), /1 match/);
  assert.match(rowText('Unique XPath 1'), /RECOMMENDED/);
  assert.match(rowText('XPath'), /2 matches/);
  assert.match(rowText('CSS Selector'), /0 matches/);
});

test('the panel follows the theme', () => {
  const dark = loadContent({ storage: { theme: 'dark' } });
  dark.emit({ action: 'showLocatorPanel', locatorObj: { css: '#buy' } });
  return tick().then(() => {
    assert.ok(dark.ui().querySelector('.root').classList.contains('dark'));
  });
});

test('copying a locator writes to the clipboard and saves history', async () => {
  const page = loadContent({ storage: {} });
  page.emit({ action: 'showLocatorPanel', locatorObj: { css: '#buy' } });
  page.ui().querySelector('.row .icon-btn.copy').click();
  await tick(5);
  assert.deepEqual(page.copied, ['#buy']);
  assert.equal(page.storage.locatorHistory[0].value, '#buy');
  assert.equal(page.storage.locatorHistory[0].type, 'css');
});

test('elements inside an iframe show the frame locator and use the frame\'s counts', () => {
  const page = loadContent();
  page.emit({
    action: 'showLocatorPanel',
    locatorObj: { css: '#card' },
    counts: { css: 1 },
    frame: { url: 'https://pay.example/frame', name: 'pay', chain: [], complete: false }
  });
  const note = page.ui().querySelector('.frame-note');
  assert.ok(note, 'frame note expected');
  assert.match(note.textContent, /inside an iframe/);
  assert.match(note.textContent, /\/\/iframe\[@name="pay"\]/);
  // #card does not exist in the top document; the count must come from the frame.
  assert.match(page.ui().querySelector('.row').textContent, /1 match/);
});

test('selecting an element sends its info and opens the panel', async () => {
  const page = loadContent({
    onSend: message => (message.action === 'generateLocator' ? { locatorObj: { css: '#buy' } } : {})
  });
  page.emit({ action: 'startElementSelection' });
  const buy = page.document.getElementById('buy');
  buy.dispatchEvent(new page.window.MouseEvent('mouseover', { bubbles: true }));
  assert.equal(buy.style.outline, '2px solid #4CAF50');
  buy.click();
  await tick(5);

  const request = page.sent.find(m => m.action === 'generateLocator');
  assert.equal(request.elementInfo.tagName, 'button');
  assert.equal(request.elementInfo.id, 'buy');
  assert.equal(buy.style.outline, '', 'hover outline is removed');
  assert.ok(page.sent.some(m => m.action === 'broadcastToTab' && m.message.action === 'stopElementSelection'),
    'other frames are told to stop selecting');
  assert.ok(page.ui().querySelector('.panel'));
});

test('Escape cancels selection without sending anything', async () => {
  const page = loadContent();
  page.emit({ action: 'startElementSelection' });
  page.document.dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  page.document.getElementById('buy').click();
  await tick(5);
  assert.equal(page.sent.some(m => m.action === 'generateLocator'), false);
});

test('AI errors are shown in a toast', async () => {
  const page = loadContent({
    onSend: message => (message.action === 'generateLocator' ? { error: 'Gemini API key is not set.' } : {})
  });
  page.emit({ action: 'startElementSelection' });
  page.document.getElementById('buy').click();
  await tick(5);
  assert.match(page.ui().querySelector('.toast.error').textContent, /Gemini API key is not set/);
});

test('Ask AI renders markdown safely and does not send the query string', async () => {
  const answer = 'RECOMMENDED LOCATOR:\n**Best:** `//button[@id="buy"]`\n<script>alert(1)</script>\n```\ncy.get("#buy")\n```';
  const page = loadContent({ onSend: message => (message.action === 'askAI' ? { result: answer } : {}) });
  page.emit({ action: 'showLocatorPanel', locatorObj: { css: '#buy' } });
  const ui = page.ui();
  byLabel(ui, 'Ask AI').click();
  ui.querySelector('textarea').value = 'best locator for buy?';
  [...ui.querySelectorAll('.btn')].find(b => b.textContent.includes('Ask AI')).click();
  await tick(5);

  const request = page.sent.find(m => m.action === 'askAI');
  assert.equal(request.pageInfo.url, 'https://shop.example/cart');
  assert.ok(!JSON.stringify(request).includes('SECRET'));

  const rendered = ui.querySelector('.answer');
  assert.equal(rendered.querySelector('script'), null);
  assert.ok(rendered.textContent.includes('<script>alert(1)</script>'));
  assert.equal(rendered.querySelector('strong').textContent, 'Best:');
  assert.equal(rendered.querySelector('pre code').textContent, 'cy.get("#buy")');
  assert.equal(rendered.querySelector('h4').textContent, 'RECOMMENDED LOCATOR');
});

test('test case generation keeps only the code and sends frame info', async () => {
  const reply = 'Here you go:\n```python\nimport pytest\ndef test_buy(**kwargs):\n    pass\n```\nExplanation **here**';
  const page = loadContent({ onSend: message => (message.action === 'generateTestCase' ? { result: reply } : {}) });
  page.emit({
    action: 'showLocatorPanel',
    locatorObj: { css: '#card', xpath: '//input' },
    counts: { css: 1, xpath: 1 },
    frame: { url: 'https://pay.example/frame', name: 'pay', chain: [], complete: false }
  });
  const ui = page.ui();
  byLabel(ui, 'Generate test case').click();
  [...ui.querySelectorAll('.btn')].find(b => b.textContent.includes('Generate Test Code')).click();
  await tick(5);

  const request = page.sent.find(m => m.action === 'generateTestCase');
  assert.deepEqual([...request.elementInfo.frames], ['//iframe[@name="pay"]']);
  assert.equal(ui.querySelector('pre.code').textContent, 'import pytest\ndef test_buy(**kwargs):\n    pass');
});

test('minimize hides the panel and the mini button restores it', () => {
  const page = loadContent();
  page.emit({ action: 'showLocatorPanel', locatorObj: { css: '#buy' } });
  const ui = page.ui();
  byLabel(ui, 'Minimize').click();
  assert.equal(ui.querySelector('.panel').style.display, 'none');
  ui.querySelector('.mini').click();
  assert.equal(ui.querySelector('.panel').style.display, '');
  assert.equal(ui.querySelector('.mini'), null);
});
