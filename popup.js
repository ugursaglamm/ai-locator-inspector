const DEFAULT_THEME = 'dark';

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
  const gemini = $('geminiKey').value.trim();
  const openai = $('openaiKey').value.trim();
  const updates = {};
  const removals = [];
  if (gemini) updates.GEMINI_API_KEY = gemini; else removals.push('GEMINI_API_KEY');
  if (openai) updates.OPENAI_API_KEY = openai; else removals.push('OPENAI_API_KEY');
  await chrome.storage.local.set(updates);
  if (removals.length) await chrome.storage.local.remove(removals);
  const status = $('settingsStatus');
  status.textContent = 'Saved';
  setTimeout(() => { status.textContent = ''; }, 1500);
  updateKeyHint();
}

async function updateKeyHint() {
  const { GEMINI_API_KEY, OPENAI_API_KEY, apiProvider } =
    await chrome.storage.local.get(['GEMINI_API_KEY', 'OPENAI_API_KEY', 'apiProvider']);
  const provider = apiProvider === 'openai' ? 'openai' : 'gemini';
  const hasKey = provider === 'openai' ? !!OPENAI_API_KEY : !!GEMINI_API_KEY;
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
  const stored = await chrome.storage.local.get(['theme', 'apiProvider', 'GEMINI_API_KEY', 'OPENAI_API_KEY']);

  // Theme
  applyTheme(stored.theme || DEFAULT_THEME);
  $('themeToggle').onchange = async function () {
    const newTheme = this.checked ? 'dark' : 'light';
    applyTheme(newTheme);
    await chrome.storage.local.set({ theme: newTheme }); // content script listens for this change
  };

  // Provider
  $('apiProvider').value = stored.apiProvider === 'openai' ? 'openai' : 'gemini';
  $('apiProvider').onchange = async function () {
    await chrome.storage.local.set({ apiProvider: this.value });
    updateKeyHint();
  };

  // API keys (shown masked, stored only in chrome.storage.local)
  $('geminiKey').value = stored.GEMINI_API_KEY || '';
  $('openaiKey').value = stored.OPENAI_API_KEY || '';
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
