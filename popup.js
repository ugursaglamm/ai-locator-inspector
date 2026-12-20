const DEFAULT_THEME = 'dark';
const PROVIDERS = ['gemini', 'openai', 'claude'];
const KEY_FIELDS = { gemini: 'GEMINI_API_KEY', openai: 'OPENAI_API_KEY', claude: 'CLAUDE_API_KEY' };
const KEY_INPUTS = { GEMINI_API_KEY: 'geminiKey', OPENAI_API_KEY: 'openaiKey', CLAUDE_API_KEY: 'claudeKey' };

// Built-in model choices per provider (the first one is the default).
// "Refresh" can load the full list available to the user's key.
const BUILTIN_MODELS = {
  gemini: [
    { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
    { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
    { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite' }
  ],
  openai: [
    { id: 'gpt-4o-mini', label: 'GPT-4o mini' },
    { id: 'gpt-4o', label: 'GPT-4o' },
    { id: 'gpt-4.1', label: 'GPT-4.1' },
    { id: 'gpt-4.1-mini', label: 'GPT-4.1 mini' }
  ],
  claude: [
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
    { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (fastest)' },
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
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
  await chrome.tabs.sendMessage(tab.id, { action: 'startElementSelection' });
}

async function saveApiKeys() {
  const updates = {};
  const removals = [];
  for (const [storageKey, inputId] of Object.entries(KEY_INPUTS)) {
    const value = $(inputId).value.trim();
    if (value) updates[storageKey] = value; else removals.push(storageKey);
  }
  await chrome.storage.local.set(updates);
  if (removals.length) await chrome.storage.local.remove(removals);
  const status = $('settingsStatus');
  status.textContent = 'Saved';
  setTimeout(() => { status.textContent = ''; }, 1500);
  updateKeyHint();
}

async function updateKeyHint() {
  const stored = await chrome.storage.local.get([...Object.values(KEY_FIELDS), 'apiProvider']);
  const provider = PROVIDERS.includes(stored.apiProvider) ? stored.apiProvider : 'gemini';
  const hasKey = !!stored[KEY_FIELDS[provider]];
  $('keyHint').style.display = hasKey ? 'none' : 'block';
  if (!hasKey) $('settings').open = true;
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
  const stored = await chrome.storage.local.get(['theme', 'apiProvider', ...Object.keys(KEY_INPUTS)]);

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

  // API keys (shown masked, stored only in chrome.storage.local)
  for (const [storageKey, inputId] of Object.entries(KEY_INPUTS)) {
    $(inputId).value = stored[storageKey] || '';
  }
  $('saveKeys').onclick = () => saveApiKeys().catch(e => showError(e.message));
  updateKeyHint();

  $('startInspection').addEventListener('click', async () => {
    hideError();
    try {
      await startSelectionInActiveTab();
      window.close(); // let the user pick an element on the page
    } catch (e) {
      showError(e.message || String(e));
    }
  });

  chrome.runtime.sendMessage({ action: 'getLastLocator' }, response => {
    if (chrome.runtime.lastError) return;
    const locator = pickRecommendedLocator(response && response.locatorObj);
    if (locator) showLocator(locator);
  });
});
