const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'extension', 'background.js'), 'utf8');

// Loads background.js in a sandbox with fake chrome.* and fetch.
function loadBackground({ provider = 'gemini', models, keys = {} } = {}) {
  const requests = [];
  const sentToTabs = [];
  const responses = [];
  let messageListener = null;

  const chrome = {
    runtime: { id: 'ext-id', onMessage: { addListener: fn => { messageListener = fn; } } },
    storage: {
      local: { get: async () => ({ apiProvider: provider, models }) },
      session: {
        get: async key => (key === 'keys' ? { keys } : {}),
        set: async () => {}
      }
    },
    tabs: { sendMessage: async (...args) => { sentToTabs.push(args); } }
  };
  const fetch = async (url, init = {}) => {
    requests.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
    const next = responses.shift();
    if (!next) throw new Error('No mock response queued for ' + url);
    return { ok: next.status < 400, status: next.status, json: async () => next.body };
  };

  const context = vm.createContext({ chrome, fetch, console, URL, setTimeout });
  vm.runInContext(SOURCE + '\n;this.__api = { callLLM, listModels, generateLocator, generateTestCase, relayToTab };', context);

  return {
    api: context.__api,
    chrome,
    requests,
    sentToTabs,
    respond: (status, body) => responses.push({ status, body }),
    send: (request, sender = { id: 'ext-id', tab: { id: 7 } }) => new Promise(resolve => {
      const keepOpen = messageListener(request, sender, resolve);
      if (!keepOpen) resolve(undefined);
    })
  };
}

const claudeText = text => ({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }] });

test('Claude: default model is Haiku 5.5 with effort and no fallback', async () => {
  const bg = loadBackground({ provider: 'claude', keys: { CLAUDE_API_KEY: 'fake-claude-key' } });
  bg.respond(200, claudeText('hello'));
  assert.equal(await bg.api.callLLM('hi'), 'hello');
  const { url, init, body } = bg.requests[0];
  assert.equal(url, 'https://api.anthropic.com/v1/messages');
  assert.equal(body.model, 'claude-haiku-5-5');
  assert.deepEqual(JSON.parse(JSON.stringify(body.output_config)), { effort: 'medium' });
  assert.equal('fallbacks' in body, false);
  assert.equal('temperature' in body, false);
  assert.equal(init.headers['x-api-key'], 'fake-claude-key');
  assert.equal(init.headers['anthropic-dangerous-direct-browser-access'], 'true');
});

test('Claude: Sonnet/Opus get server-side fallback, custom models a minimal request', async () => {
  for (const model of ['claude-sonnet-5-5', 'claude-opus-5-5']) {
    const bg = loadBackground({ provider: 'claude', models: { claude: model }, keys: { CLAUDE_API_KEY: 'k' } });
    bg.respond(200, claudeText('ok'));
    await bg.api.callLLM('x');
    assert.equal(bg.requests[0].body.fallbacks, 'default');
    assert.equal(bg.requests[0].init.headers['anthropic-beta'], 'server-side-fallback-2026-07-01');
  }
  const bg = loadBackground({ provider: 'claude', models: { claude: 'claude-haiku-4-5' }, keys: { CLAUDE_API_KEY: 'k' } });
  bg.respond(200, claudeText('ok'));
  await bg.api.callLLM('x');
  assert.equal(bg.requests[0].body.model, 'claude-haiku-4-5');
  assert.equal('output_config' in bg.requests[0].body, false);
  assert.equal('fallbacks' in bg.requests[0].body, false);
});

test('Claude: refusal, bad key and overload give clear errors', async () => {
  const bg = loadBackground({ provider: 'claude', keys: { CLAUDE_API_KEY: 'k' } });
  bg.respond(200, { stop_reason: 'refusal', content: [] });
  await assert.rejects(bg.api.callLLM('x'), /declined/);
  bg.respond(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
  await assert.rejects(bg.api.callLLM('x'), /key was rejected/);
  bg.respond(529, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } });
  await assert.rejects(bg.api.callLLM('x'), /overloaded/);
});

test('missing or locked key gives a helpful error and makes no request', async () => {
  const bg = loadBackground({ provider: 'gemini', keys: {} });
  await assert.rejects(bg.api.callLLM('x'), /add \(or unlock\) it/);
  assert.equal(bg.requests.length, 0);
});

test('Gemini: selected model goes into the URL, key into a header', async () => {
  const bg = loadBackground({ provider: 'gemini', models: { gemini: 'gemini-3.5-flash-lite' }, keys: { GEMINI_API_KEY: 'g' } });
  bg.respond(200, { candidates: [{ content: { parts: [{ text: 'ok' }] } }] });
  await bg.api.callLLM('x');
  assert.equal(bg.requests[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
  assert.equal(bg.requests[0].init.headers['x-goog-api-key'], 'g');
  assert.ok(!bg.requests[0].url.includes('key='));
});

test('an invalid stored model id falls back to the default', async () => {
  const bg = loadBackground({ provider: 'gemini', models: { gemini: '../evil"model' }, keys: { GEMINI_API_KEY: 'g' } });
  bg.respond(200, { candidates: [{ content: { parts: [{ text: 'ok' }] } }] });
  await bg.api.callLLM('x');
  assert.match(bg.requests[0].url, /models\/gemini-3\.5-flash-lite:generateContent$/);
});

test('OpenAI: chosen model, no fixed temperature', async () => {
  const bg = loadBackground({ provider: 'openai', models: { openai: 'gpt-4.1' }, keys: { OPENAI_API_KEY: 'o' } });
  bg.respond(200, { choices: [{ message: { content: 'ok' } }] });
  await bg.api.callLLM('x');
  assert.equal(bg.requests[0].body.model, 'gpt-4.1');
  assert.equal('temperature' in bg.requests[0].body, false);
});

test('generateLocator parses JSON answers', async () => {
  const bg = loadBackground({ provider: 'claude', keys: { CLAUDE_API_KEY: 'k' } });
  bg.respond(200, claudeText('```json\n{"css":"#a","unique":["//*[@id=\\"a\\"]"]}\n```'));
  const locators = await bg.api.generateLocator({ tagName: 'button', id: 'a', attributes: [], text: 'Go', xpath: '//*[@id="a"]' });
  assert.equal(locators.css, '#a');
  assert.equal(locators.unique[0], '//*[@id="a"]');
});

test('generateTestCase tells the model to switch into iframes', async () => {
  const bg = loadBackground({ provider: 'claude', keys: { CLAUDE_API_KEY: 'k' } });
  bg.respond(200, claudeText('code'));
  await bg.api.generateTestCase('cypress', {
    tag: 'button', text: 'Pay', locators: { css: '#pay' }, frames: ['//iframe[@id="checkout"]']
  });
  const prompt = bg.requests[0].body.messages[0].content;
  assert.match(prompt, /inside an iframe/);
  assert.match(prompt, /Frame 1 XPath: \/\/iframe\[@id="checkout"\]/);
});

test('listModels filters out non-text models', async () => {
  const bg = loadBackground({ keys: { OPENAI_API_KEY: 'o', GEMINI_API_KEY: 'g', CLAUDE_API_KEY: 'c' } });
  bg.respond(200, { data: [{ id: 'gpt-4.1' }, { id: 'text-embedding-3-small' }, { id: 'gpt-4o-realtime-preview' }, { id: 'o3-mini' }, { id: 'whisper-1' }] });
  assert.deepEqual((await bg.api.listModels('openai')).map(m => m.id), ['gpt-4.1', 'o3-mini']);
  bg.respond(200, { models: [
    { name: 'models/gemini-3.5-flash-lite', displayName: 'Gemini 3.5 Flash-Lite', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] }
  ] });
  assert.deepEqual((await bg.api.listModels('gemini')).map(m => m.id), ['gemini-3.5-flash-lite']);
  bg.respond(200, { data: [{ id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5' }] });
  assert.deepEqual((await bg.api.listModels('claude')).map(m => m.label), ['Claude Haiku 5.5']);
});

test('frame relay only forwards known UI messages within the sender tab', async () => {
  const bg = loadBackground();
  const ok = await bg.send({ action: 'sendToTopFrame', message: { action: 'showLocatorPanel', locatorObj: {} } });
  assert.deepEqual({ ...ok }, { ok: true });
  assert.equal(bg.sentToTabs[0][0], 7);
  assert.equal(bg.sentToTabs[0][2].frameId, 0);

  await bg.send({ action: 'broadcastToTab', message: { action: 'stopElementSelection' } });
  assert.equal(bg.sentToTabs[1].length, 2); // no frameId: every frame

  const blocked = await bg.send({ action: 'broadcastToTab', message: { action: 'generateLocator' } });
  assert.match(blocked.error, /not allowed/);
  const noTab = await bg.send({ action: 'broadcastToTab', message: { action: 'stopElementSelection' } }, { id: 'ext-id' });
  assert.match(noTab.error, /only available to content scripts/);
});

test('messages from other extensions are ignored', async () => {
  const bg = loadBackground({ provider: 'gemini', keys: { GEMINI_API_KEY: 'g' } });
  const result = await bg.send({ action: 'askAI', request: 'x', pageInfo: { elements: [] } }, { id: 'someone-else' });
  assert.equal(result, undefined);
  assert.equal(bg.requests.length, 0);
});

test('a missing key is reported with the NO_KEY code', async () => {
  const bg = loadBackground({ provider: 'claude', keys: {} });
  const response = await bg.send({ action: 'generateLocator', elementInfo: { tagName: 'a', attributes: [] } });
  assert.equal(response.code, 'NO_KEY');
  assert.match(response.error, /API key is not set/);
});

test('verification feedback is included in the retry prompt', async () => {
  const bg = loadBackground({ provider: 'claude', keys: { CLAUDE_API_KEY: 'k' } });
  bg.respond(200, claudeText('{"css":"#a"}'));
  await bg.api.generateLocator(
    { tagName: 'button', attributes: [], text: 'Go', xpath: '//button' },
    [{ key: 'unique', value: '//button', reason: 'matches 2 elements, not only the selected one' }]
  );
  const prompt = bg.requests[0].body.messages[0].content;
  assert.match(prompt, /PREVIOUS ATTEMPT FAILED VERIFICATION/);
  assert.match(prompt, /- unique: \/\/button -> matches 2 elements/);
});

test('setLastLocator stores only the given verified locator', async () => {
  const stored = [];
  const bg = loadBackground();
  bg.chrome.storage.session.set = async obj => { stored.push(obj); };
  await bg.send({ action: 'setLastLocator', locator: '//*[@id="buy"]' });
  assert.equal(stored[0].lastLocator.unique[0], '//*[@id="buy"]');
});
