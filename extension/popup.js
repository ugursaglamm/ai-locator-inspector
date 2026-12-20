const DEFAULT_THEME = 'dark';
const PROVIDERS = ['gemini', 'openai', 'claude'];
const KEY_FIELDS = { gemini: 'GEMINI_API_KEY', openai: 'OPENAI_API_KEY', claude: 'CLAUDE_API_KEY' };
const KEY_INPUTS = { GEMINI_API_KEY: 'geminiKey', OPENAI_API_KEY: 'openaiKey', CLAUDE_API_KEY: 'claudeKey' };

// Built-in model choices per provider (the first one is the default).
// "Refresh" can load the full list available to the user's key.
const BUILTIN_MODELS = {
  gemini: [
    { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite' }
  ],
  openai: [
    { id: 'gpt-4o-mini', label: 'GPT-4o mini' },
    { id: 'gpt-4o', label: 'GPT-4o' },
    { id: 'gpt-4.1', label: 'GPT-4.1' },
    { id: 'gpt-4.1-mini', label: 'GPT-4.1 mini' }
  ],
  claude: [
    { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
    { id: 'claude-fable-5-1', label: 'Claude Fable 5.1 (most capable, slower)' }
  ]
};
const CUSTOM_MODEL = '__custom__';
const MODEL_ID_PATTERN = /^[A-Za-z0-9._:\/-]{1,100}$/;

function getProvider() {
  return $('apiProvider').value;
}

function setModelStatus(text) {
  $('modelStatus').textContent = text || '';
}

async function getModelState() {
  const { models, modelLists } = await chrome.storage.local.get(['models', 'modelLists']);
  return {
    models: models && typeof models === 'object' ? models : {},
    modelLists: modelLists && typeof modelLists === 'object' ? modelLists : {}
  };
}

async function saveModel(provider, modelId) {
  const { models } = await getModelState();
  models[provider] = modelId;
  await chrome.storage.local.set({ models });
}

async function renderModelOptions() {
  const provider = getProvider();
  const { models, modelLists } = await getModelState();
  const select = $('modelSelect');
  select.textContent = '';

  // Built-in models first, then any extra models loaded from the provider.
  const seen = new Set();
  const options = [];
  for (const m of [...BUILTIN_MODELS[provider], ...(modelLists[provider] || [])]) {
    if (!m || typeof m.id !== 'string' || seen.has(m.id)) continue;
    seen.add(m.id);
    options.push(m);
  }
  for (const m of options) {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = m.label || m.id;
    opt.title = m.id;
    select.appendChild(opt);
  }
  const custom = document.createElement('option');
  custom.value = CUSTOM_MODEL;
  custom.textContent = 'Custom model…';
  select.appendChild(custom);

  const current = models[provider] || BUILTIN_MODELS[provider][0].id;
  const isCustom = !seen.has(current);
  select.value = isCustom ? CUSTOM_MODEL : current;
  $('customModel').style.display = isCustom ? 'block' : 'none';
  $('customModel').value = isCustom ? current : '';
}

async function refreshModelList() {
  const provider = getProvider();
  const btn = $('refreshModels');
  btn.disabled = true;
  setModelStatus('Loading models…');
  try {
    const response = await chrome.runtime.sendMessage({ action: 'listModels', provider });
    if (!response || response.error) throw new Error(response ? response.error : 'No response');
    const { modelLists } = await getModelState();
    modelLists[provider] = response.models;
    await chrome.storage.local.set({ modelLists });
    await renderModelOptions();
    setModelStatus(`${response.models.length} models loaded from the provider.`);
  } catch (e) {
    setModelStatus('');
    showError(e.message || String(e));
  } finally {
    btn.disabled = false;
  }
}

async function saveCustomModel() {
  const value = $('customModel').value.trim();
  if (!value) return;
  if (!MODEL_ID_PATTERN.test(value)) {
    showError('Invalid model ID.');
    return;
  }
  await saveModel(getProvider(), value);
  setModelStatus(`Using model: ${value}`);
}

function $(id) {
  return document.getElementById(id);
}

function showError(message) {
  const errorDiv = $('errorMessage');
  errorDiv.textContent = message;
  errorDiv.classList.add('show');
  setTimeout(() => errorDiv.classList.remove('show'), 6000);
}

function hideError() {
  $('errorMessage').classList.remove('show');
}

function applyTheme(theme) {
  const isDark = theme === 'dark';
  document.body.classList.toggle('dark', isDark);
  $('themeToggle').checked = isDark;
  $('themeLabel').textContent = isDark ? 'Dark Mode' : 'Light Mode';
  $('toggleBg').style.background = isDark ? '#333' : '#ddd';
  $('toggleKnob').style.left = isDark ? '20px' : '2px';
  $('toggleKnob').style.background = isDark ? '#4CAF50' : '#fff';
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

// The content script is injected on demand (activeTab) instead of running on every page.
async function startSelectionInActiveTab() {
  const tab = await getActiveTab();
  if (!tab || !tab.id || !/^(https?|file):/.test(tab.url || '')) {
    throw new Error('This page cannot be inspected. Open a regular web page (http/https) and try again.');
  }
  await injectContentScripts(tab.id);
  // Without a frameId the message reaches every frame that has the content script.
  await chrome.tabs.sendMessage(tab.id, { action: 'startElementSelection' });
}

const CONTENT_FILES = ['locator-core.js', 'content.js'];

async function injectContentScripts(tabId) {
  try {
    // Frames the extension may not access (other sites without permission) are skipped.
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: CONTENT_FILES });
  } catch (e) {
    await chrome.scripting.executeScript({ target: { tabId }, files: CONTENT_FILES });
  }
}

// Same-site iframes work with activeTab. Iframes from other sites need host
// permission for their origin, which the user can grant here (optional permission).
async function findBlockedFrameOrigins(tab) {
  if (!tab || !tab.id || !/^https?:/.test(tab.url || '')) return [];
  let sources = [];
  try {
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => Array.from(document.querySelectorAll('iframe[src], frame[src]')).map(f => f.src)
    });
    sources = (injection && injection.result) || [];
  } catch (e) {
    return [];
  }
  const pageOrigin = new URL(tab.url).origin;
  const origins = new Set();
  for (const src of sources) {
    try {
      const url = new URL(src);
      if (/^https?:$/.test(url.protocol) && url.origin !== pageOrigin) origins.add(url.origin);
    } catch (e) { /* ignore invalid src */ }
  }
  const missing = [];
  for (const origin of origins) {
    if (!(await chrome.permissions.contains({ origins: [`${origin}/*`] }))) missing.push(origin);
  }
  return missing;
}

async function setupFrameNotice() {
  const missing = await findBlockedFrameOrigins(await getActiveTab());
  const notice = $('frameNotice');
  if (!missing.length) {
    notice.style.display = 'none';
    return;
  }
  const sites = missing.map(o => new URL(o).host);
  $('frameNoticeText').textContent = `This page embeds frames from ${sites.length === 1 ? sites[0] : `${sites.length} other sites`}. ` +
    'Allow access to inspect elements inside them.';
  notice.title = sites.join(', ');
  notice.style.display = 'block';
  $('allowFrames').onclick = () => {
    // Must be called directly from the click (user gesture).
    chrome.permissions.request({ origins: missing.map(o => `${o}/*`) })
      .then(granted => {
        if (granted) notice.style.display = 'none';
      })
      .catch(e => showError(e.message || String(e)));
  };
}

// ---------------------------------------------------------------------------
// API key storage
//
// Keys are never written to disk in clear text:
//  * "remembered" keys are encrypted with a password the user chooses
//    (PBKDF2-SHA256 -> AES-256-GCM) and only the ciphertext is stored in
//    chrome.storage.local;
//  * the unlocked keys live in chrome.storage.session, which is kept in memory
//    only, is cleared when the browser closes, and is not readable by web pages
//    or content scripts.
// ---------------------------------------------------------------------------
const VAULT_KEY = 'keyVault';
const MIN_PASSWORD_LENGTH = 8;
const { encryptKeys, decryptKeys } = window.KeyVault; // key-vault.js

async function getSessionKeys() {
  const { keys } = await chrome.storage.session.get('keys');
  return keys && typeof keys === 'object' ? keys : null;
}

async function getVault() {
  const stored = await chrome.storage.local.get(VAULT_KEY);
  return stored[VAULT_KEY] || null;
}

function setSettingsStatus(text, isError) {
  const status = $('settingsStatus');
  status.textContent = text || '';
  status.classList.toggle('error', !!isError);
  if (text) setTimeout(() => { if (status.textContent === text) status.textContent = ''; }, 4000);
}

// Older versions stored keys unencrypted in chrome.storage.local: move them into
// memory and delete the clear-text copy.
async function migrateLegacyKeys() {
  const legacy = await chrome.storage.local.get(Object.keys(KEY_INPUTS));
  const found = {};
  for (const k of Object.keys(KEY_INPUTS)) if (legacy[k]) found[k] = legacy[k];
  if (!Object.keys(found).length) return false;
  const current = (await getSessionKeys()) || {};
  await chrome.storage.session.set({ keys: { ...found, ...current } });
  await chrome.storage.local.remove(Object.keys(KEY_INPUTS));
  return true;
}

async function refreshKeyUi() {
  const keys = await getSessionKeys();
  const vault = await getVault();
  const locked = !keys && !!vault;

  $('unlockRow').style.display = locked ? 'flex' : 'none';
  $('keyFields').style.display = locked ? 'none' : 'block';
  $('saveKeys').style.display = locked ? 'none' : 'inline-block';
  $('lockBtn').style.display = keys && vault ? 'inline-block' : 'none';
  $('forgetBtn').style.display = keys || vault ? 'inline-block' : 'none';
  $('forgetBtn').textContent = 'Forget keys';
  $('forgetBtn').dataset.armed = '';
  $('passwordLabel').textContent = vault
    ? 'Password (enter it again to save changes)'
    : 'Password (encrypts the keys so they are remembered safely)';

  for (const [storageKey, inputId] of Object.entries(KEY_INPUTS)) {
    $(inputId).value = keys ? keys[storageKey] || '' : '';
  }
  await updateKeyHint();
}

async function saveApiKeys() {
  const keys = {};
  for (const [storageKey, inputId] of Object.entries(KEY_INPUTS)) {
    const value = $(inputId).value.trim();
    if (value) keys[storageKey] = value;
  }
  if (!Object.keys(keys).length) throw new Error('Enter at least one API key.');

  const password = $('keyPassword').value;
  const vault = await getVault();

  if (password) {
    if (password.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`Use a password with at least ${MIN_PASSWORD_LENGTH} characters.`);
    }
    if (vault) await decryptKeys(vault, password); // must match the existing password
    $('saveKeys').disabled = true;
    try {
      await chrome.storage.local.set({ [VAULT_KEY]: await encryptKeys(keys, password) });
    } finally {
      $('saveKeys').disabled = false;
    }
    await chrome.storage.session.set({ keys });
    setSettingsStatus('Saved (encrypted)');
  } else if (vault) {
    throw new Error('Enter your password to save changes to the remembered keys.');
  } else {
    await chrome.storage.session.set({ keys });
    setSettingsStatus('Kept in memory only. Set a password to remember them.');
  }
  $('keyPassword').value = '';
  await refreshKeyUi();
}

async function unlockKeys() {
  const vault = await getVault();
  if (!vault) return;
  const password = $('unlockPassword').value;
  if (!password) throw new Error('Enter your password.');
  $('unlockBtn').disabled = true;
  try {
    const keys = await decryptKeys(vault, password);
    await chrome.storage.session.set({ keys });
  } finally {
    $('unlockBtn').disabled = false;
  }
  $('unlockPassword').value = '';
  await refreshKeyUi();
}

async function lockKeys() {
  await chrome.storage.session.remove('keys');
  await refreshKeyUi();
}

async function forgetKeys() {
  const btn = $('forgetBtn');
  if (!btn.dataset.armed) {
    btn.dataset.armed = '1';
    btn.textContent = 'Click again to confirm';
    setTimeout(() => { btn.dataset.armed = ''; btn.textContent = 'Forget keys'; }, 4000);
    return;
  }
  await chrome.storage.session.remove('keys');
  await chrome.storage.local.remove([VAULT_KEY, ...Object.keys(KEY_INPUTS)]);
  await refreshKeyUi();
  setSettingsStatus('All keys removed');
}

async function updateKeyHint() {
  const { apiProvider } = await chrome.storage.local.get('apiProvider');
  const provider = PROVIDERS.includes(apiProvider) ? apiProvider : 'gemini';
  const keys = await getSessionKeys();
  const vault = await getVault();
  const hasKey = !!(keys && keys[KEY_FIELDS[provider]]);
  const hint = $('keyHint');
  if (hasKey) {
    hint.style.display = 'none';
    return;
  }
  hint.textContent = !keys && vault
    ? 'Your API keys are locked. Unlock them in API Settings below.'
    : 'Locators work without a key. Add one in API Settings below for AI suggestions, Ask AI and test code.';
  hint.style.display = 'block';
  $('settings').open = true;
}

function pickRecommendedLocator(locatorObj) {
  if (!locatorObj || typeof locatorObj !== 'object') return null;
  const order = ['unique', 'css', 'id', 'xpath', 'dataTestId', 'ariaLabel', 'name', 'class'];
  for (const key of order) {
    const value = locatorObj[key];
    if (Array.isArray(value) && value.length && typeof value[0] === 'string') return value[0];
    if (typeof value === 'string' && value && value !== 'null') return value;
  }
  return null;
}

function showLocator(locator) {
  const resultDiv = $('result');
  resultDiv.textContent = '';

  const title = document.createElement('div');
  title.className = 'locator-title';
  title.textContent = 'Last Locator';

  const pre = document.createElement('pre');
  pre.className = 'locator-pre';
  pre.textContent = locator;

  const copyBtn = document.createElement('button');
  copyBtn.className = 'copy-btn';
  copyBtn.title = 'Copy';
  copyBtn.innerHTML = "<svg xmlns='http://www.w3.org/2000/svg' width='22' height='22' viewBox='0 0 24 24' fill='none' stroke='#4CAF50' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><rect x='9' y='9' width='13' height='13' rx='2' ry='2'></rect><path d='M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'></path></svg>";
  const copyMsg = document.createElement('span');
  copyMsg.className = 'copy-msg';
  copyMsg.textContent = 'Copied!';
  copyBtn.appendChild(copyMsg);

  copyBtn.onclick = async () => {
    try {
      await navigator.clipboard.writeText(locator);
      copyBtn.classList.add('copied');
      copyMsg.style.display = 'inline';
      setTimeout(() => {
        copyBtn.classList.remove('copied');
        copyMsg.style.display = 'none';
      }, 1500);
    } catch (e) {
      showError('Copy failed!');
    }
  };

  resultDiv.append(title, pre, copyBtn);
}

document.addEventListener('DOMContentLoaded', async () => {
  const stored = await chrome.storage.local.get(['theme', 'apiProvider']);

  // Theme
  applyTheme(stored.theme || DEFAULT_THEME);
  $('themeToggle').onchange = async function () {
    const newTheme = this.checked ? 'dark' : 'light';
    applyTheme(newTheme);
    await chrome.storage.local.set({ theme: newTheme }); // content script listens for this change
  };

  // Provider
  $('apiProvider').value = PROVIDERS.includes(stored.apiProvider) ? stored.apiProvider : 'gemini';
  $('apiProvider').onchange = async function () {
    await chrome.storage.local.set({ apiProvider: this.value });
    setModelStatus('');
    updateKeyHint();
    renderModelOptions();
  };

  // Model
  await renderModelOptions();
  $('modelSelect').onchange = async function () {
    setModelStatus('');
    if (this.value === CUSTOM_MODEL) {
      $('customModel').style.display = 'block';
      $('customModel').focus();
      return;
    }
    $('customModel').style.display = 'none';
    await saveModel(getProvider(), this.value);
  };
  $('customModel').addEventListener('keydown', e => {
    if (e.key === 'Enter') saveCustomModel().catch(err => showError(err.message));
  });
  $('customModel').addEventListener('change', () => saveCustomModel().catch(err => showError(err.message)));
  $('refreshModels').onclick = () => refreshModelList();

  // API keys: encrypted at rest, unlocked copy kept in memory only
  const migrated = await migrateLegacyKeys();
  $('saveKeys').onclick = () => saveApiKeys().catch(e => showError(e.message));
  $('unlockBtn').onclick = () => unlockKeys().catch(e => showError(e.message));
  $('unlockPassword').addEventListener('keydown', e => {
    if (e.key === 'Enter') unlockKeys().catch(err => showError(err.message));
  });
  $('lockBtn').onclick = () => lockKeys().catch(e => showError(e.message));
  $('forgetBtn').onclick = () => forgetKeys().catch(e => showError(e.message));
  await refreshKeyUi();
  if (migrated) {
    $('settings').open = true;
    setSettingsStatus('Old unencrypted keys were moved to memory. Set a password and Save to remember them.');
  }

  $('startInspection').addEventListener('click', async () => {
    hideError();
    try {
      await startSelectionInActiveTab();
      window.close(); // let the user pick an element on the page
    } catch (e) {
      showError(e.message || String(e));
    }
  });

  setupFrameNotice().catch(() => {});

  chrome.runtime.sendMessage({ action: 'getLastLocator' }, response => {
    if (chrome.runtime.lastError) return;
    const locator = pickRecommendedLocator(response && response.locatorObj);
    if (locator) showLocator(locator);
  });
});
