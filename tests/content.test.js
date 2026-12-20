const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..', 'extension');
const CORE_SRC = fs.readFileSync(path.join(ROOT, 'locator-core.js'), 'utf8');
const CONTENT_SRC = fs.readFileSync(path.join(ROOT, 'content.js'), 'utf8');

const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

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

  const page = {
    window,
    document: window.document,
    ui: () => uiRoot,
    emit: message => listener(message),
    sent,
    copied,
    storage,
    // Simulates a user picking an element.
    select: async selector => {
      page.emit({ action: 'startElementSelection' });
      window.document.querySelector(selector).click();
      await tick(5);
    },
    rows: section => [...uiRoot.querySelectorAll(section === 'ai' ? '.ai-section .row' : '.panel > .row')],
    rowByName: (section, name) => page.rows(section).find(r => r.querySelector('.row-name').textContent === name)
  };
  return page;
}

const byLabel = (root, label) => root.querySelector(`[aria-label="${label}"]`);
const localPanel = locators => ({ action: 'showLocatorPanel', local: { locators, counts: {}, statuses: {} }, ai: { status: 'nokey' } });

test('local, verified locators appear immediately, before the AI answers', async () => {
  const ai = deferred();
  const page = loadContent({ onSend: m => (m.action === 'generateLocator' ? ai.promise : {}) });
  await page.select('#buy');

  const unique = page.rowByName('local', 'Unique XPath 1');
  assert.ok(unique, 'local unique XPath row expected');
  // The element has an id, so the id-based XPath is the best local one.
  assert.equal(unique.querySelector('.value').textContent, '//*[@id="buy"]');
  assert.match(unique.textContent, /1 match/);
  assert.match(unique.textContent, /RECOMMENDED/);
  assert.equal(page.rowByName('local', 'CSS Selector').querySelector('.value').textContent, '#buy');
  assert.match(page.ui().querySelector('.ai-section').textContent, /Asking the AI/);

  const last = page.sent.find(m => m.action === 'setLastLocator');
  assert.equal(last.locator, '//*[@id="buy"]');
  ai.resolve({ locatorObj: {} });
});

test('AI locators are checked against the selected element; bad ones are discarded', async () => {
  const page = loadContent({
    onSend: m => (m.action === 'generateLocator'
      ? { locatorObj: {
          unique: ['//button', '//button[text()="Buy"]'],
          css: '<img src=x onerror=alert(1)>',
          xpath: '//iframe'
        } }
      : {})
  });
  await page.select('#buy');
  await tick(5);

  const aiRows = page.rows('ai');
  assert.deepEqual(aiRows.map(r => r.querySelector('.value').textContent), ['//button[text()="Buy"]']);
  assert.match(aiRows[0].textContent, /VERIFIED/);

  const details = page.ui().querySelector('details.rejected');
  assert.match(details.querySelector('summary').textContent, /3 AI suggestions were discarded/);
  assert.match(details.textContent, /\/\/button – Unique XPath: matches 2 elements/);
  assert.match(details.textContent, /invalid syntax/);
  assert.match(details.textContent, /\/\/iframe – XPath: matches 1 other element/);
  // The rejected HTML is shown as text, never parsed.
  assert.equal(page.ui().querySelector('img'), null);
  assert.ok(details.textContent.includes('<img src=x onerror=alert(1)>'));
  // Only one AI request: a verified unique XPath was found.
  assert.equal(page.sent.filter(m => m.action === 'generateLocator').length, 1);
});

test('when no AI unique XPath passes, the AI is asked once more with the reasons', async () => {
  let calls = 0;
  const page = loadContent({
    onSend: m => {
      if (m.action !== 'generateLocator') return {};
      calls++;
      return calls === 1
        ? { locatorObj: { unique: ['//button', '//a'] } }
        // The first value duplicates a local locator and is skipped; the second is new.
        : { locatorObj: { unique: ['//button[normalize-space()="Buy"]', '//button[@data-testid="buy"]', '//button'] } };
    }
  });
  await page.select('#buy');
  await tick(10);

  const requests = page.sent.filter(m => m.action === 'generateLocator');
  assert.equal(requests.length, 2);
  assert.equal(requests[0].feedback, undefined);
  // Arrays created inside jsdom belong to another realm; copy them before comparing.
  assert.deepEqual([...requests[1].feedback].map(f => f.value), ['//button', '//a']);
  assert.match(requests[1].feedback[0].reason, /matches 2 elements/);

  const aiRows = page.rows('ai').map(r => r.querySelector('.value').textContent);
  assert.deepEqual(aiRows, ['//button[@data-testid="buy"]']);
  assert.match(page.ui().querySelector('.ai-section').textContent, /asked once more/);
});

test('without an API key the locators still work and only a hint is shown', async () => {
  const page = loadContent({
    onSend: m => (m.action === 'generateLocator' ? { error: 'Gemini API key is not set.', code: 'NO_KEY' } : {})
  });
  await page.select('#buy');
  await tick(5);
  assert.ok(page.rows('local').length >= 3);
  assert.match(page.ui().querySelector('.ai-section').textContent, /Add an API key/);
  assert.equal(page.ui().querySelector('.toast'), null, 'no error toast');
});

test('AI errors are shown inside the AI section, not as a blocking error', async () => {
  const page = loadContent({
    onSend: m => (m.action === 'generateLocator' ? { error: 'Gemini API quota/rate limit exceeded.' } : {})
  });
  await page.select('#buy');
  await tick(5);
  assert.match(page.ui().querySelector('.ai-status.error').textContent, /quota\/rate limit exceeded/);
  assert.ok(page.rows('local').length >= 3);
});

test('page values are rendered as text, never as HTML', () => {
  const page = loadContent();
  page.emit(localPanel({ css: '<img src=x onerror=alert(1)>', unique: ['//button[@data-testid="buy"]'] }));
  const ui = page.ui();
  assert.ok(ui, 'UI should be inside a shadow root');
  assert.equal(ui.querySelector('img'), null);
  assert.ok(ui.textContent.includes('<img src=x onerror=alert(1)>'));
  assert.equal(page.document.querySelectorAll('.panel, img').length, 0, 'nothing leaks into the page DOM');
});

test('the panel follows the theme', async () => {
  const page = loadContent({ storage: { theme: 'dark' } });
  page.emit(localPanel({ css: '#buy' }));
  await tick();
  assert.ok(page.ui().querySelector('.root').classList.contains('dark'));
});

test('copying a locator writes to the clipboard and saves history', async () => {
  const page = loadContent({ storage: {} });
  page.emit(localPanel({ css: '#buy' }));
  page.ui().querySelector('.row .icon-btn.copy').click();
  await tick(5);
  assert.deepEqual(page.copied, ['#buy']);
  assert.equal(page.storage.locatorHistory[0].value, '#buy');
  assert.equal(page.storage.locatorHistory[0].type, 'css');
});

test('elements inside an iframe show the frame locator and the frame\'s own counts', () => {
  const page = loadContent();
  page.emit({
    action: 'showLocatorPanel',
    local: { locators: { css: '#card' }, counts: { css: 1 }, statuses: { css: 'exact' } },
    ai: { status: 'loading' },
    frame: { url: 'https://pay.example/frame', name: 'pay', chain: [], complete: false }
  });
  const note = page.ui().querySelector('.frame-note');
  assert.match(note.textContent, /inside an iframe/);
  assert.match(note.textContent, /\/\/iframe\[@name="pay"\]/);
  // #card does not exist in the top document; the count comes from the frame.
  assert.match(page.rowByName('local', 'CSS Selector').textContent, /1 match/);
});

test('AI suggestions from an iframe update the open panel', () => {
  const page = loadContent();
  page.emit({ ...localPanel({ css: '#card' }), ai: { status: 'loading' } });
  page.emit({
    action: 'updateAiSuggestions',
    ai: { status: 'done', locators: { unique: ['//input[@name="card"]'] }, counts: { unique: [1] }, statuses: { unique: ['exact'] }, rejected: [] }
  });
  assert.deepEqual(page.rows('ai').map(r => r.querySelector('.value').textContent), ['//input[@name="card"]']);
});

test('Escape cancels selection without sending anything', async () => {
  const page = loadContent();
  page.emit({ action: 'startElementSelection' });
  page.document.dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  page.document.getElementById('buy').click();
  await tick(5);
  assert.equal(page.sent.some(m => m.action === 'generateLocator'), false);
});

test('Ask AI renders markdown safely and does not send the query string', async () => {
  const answer = 'RECOMMENDED LOCATOR:\n**Best:** `//button[@id="buy"]`\n<script>alert(1)</script>\n```\ncy.get("#buy")\n```';
  const page = loadContent({ onSend: m => (m.action === 'askAI' ? { result: answer } : {}) });
  page.emit(localPanel({ css: '#buy' }));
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

test('test case generation uses verified locators, keeps only the code and sends frame info', async () => {
  const reply = 'Here you go:\n```python\nimport pytest\ndef test_buy(**kwargs):\n    pass\n```\nExplanation **here**';
  const page = loadContent({ onSend: m => (m.action === 'generateTestCase' ? { result: reply } : {}) });
  page.emit({
    action: 'showLocatorPanel',
    local: { locators: { css: '#card', unique: ['//input[@id="card"]'], xpath: '/html/body/input' }, counts: {}, statuses: {} },
    ai: { status: 'done', locators: { id: '#card' }, counts: {}, statuses: {}, rejected: [] },
    frame: { url: 'https://pay.example/frame', name: 'pay', chain: [], complete: false }
  });
  const ui = page.ui();
  byLabel(ui, 'Generate test case').click();
  [...ui.querySelectorAll('.btn')].find(b => b.textContent.includes('Generate Test Code')).click();
  await tick(5);

  const request = page.sent.find(m => m.action === 'generateTestCase');
  assert.equal(request.elementInfo.locators.xpath, '//input[@id="card"]', 'readable unique XPath instead of the absolute path');
  assert.equal(request.elementInfo.locators.id, '#card', 'AI locator fills the gap');
  assert.deepEqual([...request.elementInfo.frames], ['//iframe[@name="pay"]']);
  assert.equal(ui.querySelector('pre.code').textContent, 'import pytest\ndef test_buy(**kwargs):\n    pass');
});

test('minimize hides the panel and the mini button restores it', () => {
  const page = loadContent();
  page.emit(localPanel({ css: '#buy' }));
  const ui = page.ui();
  byLabel(ui, 'Minimize').click();
  assert.equal(ui.querySelector('.panel').style.display, 'none');
  ui.querySelector('.mini').click();
  assert.equal(ui.querySelector('.panel').style.display, '');
  assert.equal(ui.querySelector('.mini'), null);
});
