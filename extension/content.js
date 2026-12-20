// Content script: injected on demand from the popup (activeTab + scripting) into
// the inspected tab and its frames. Locator logic lives in locator-core.js; this
// file handles element selection, messaging and the in-page UI.
//
// The UI is rendered inside a closed Shadow DOM, so the page's CSS cannot change
// it and the page's JavaScript cannot read it. Page and AI text is only ever
// inserted as text (textContent), never as HTML.
(() => {
if (window.__aiLocatorInspectorLoaded) return;
window.__aiLocatorInspectorLoaded = true;

const Core = window.AILocatorCore;
const IS_TOP_FRAME = window === window.top;
const HISTORY_KEY = 'locatorHistory';
const HOVER_OUTLINE = '2px solid #4CAF50';

const FORMAT_NAMES = {
  unique: 'Unique XPath',
  css: 'CSS Selector',
  xpath: 'XPath',
  id: 'ID',
  class: 'Class',
  name: 'Name',
  text: 'Text (XPath)',
  nameAttr: 'Name Attribute',
  dataTestId: 'Data TestId',
  ariaLabel: 'ARIA Label',
  nthChild: 'Nth-Child',
  role: 'Role',
  cssPath: 'CSS Path',
  sibling: 'Sibling',
  customAttr: 'Custom Attribute'
};
const RECOMMENDATION_ORDER = ['unique', 'css', 'id', 'xpath', 'dataTestId', 'ariaLabel', 'name', 'class', 'cssPath', 'text', 'nameAttr', 'nthChild', 'role', 'sibling', 'customAttr'];
const FRAMEWORKS = [
  { id: 'selenium-python', label: 'Selenium (Python)', ext: 'py' },
  { id: 'selenium-java', label: 'Selenium (Java)', ext: 'java' },
  { id: 'playwright-js', label: 'Playwright (JavaScript)', ext: 'js' },
  { id: 'playwright-python', label: 'Playwright (Python)', ext: 'py' },
  { id: 'cypress', label: 'Cypress', ext: 'js' },
  { id: 'webdriverio', label: 'WebDriverIO', ext: 'js' }
];

// Trusted, static SVG markup (never built from page or AI data).
const ICONS = {
  history: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  reselect: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3.22-6.84"/><polyline points="22 2 21 8 15 7"/></svg>',
  ask: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.4 8.4 0 0 1-12.3 7.4L3 21l2.1-5.6A8.5 8.5 0 1 1 21 11.5z"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6"/><path d="M12 16.5h.01"/></svg>',
  test: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3h6"/><path d="M10 3v6L4.5 18.5A1.7 1.7 0 0 0 6 21h12a1.7 1.7 0 0 0 1.5-2.5L14 9V3"/><path d="M7.5 15h9"/></svg>',
  minimize: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M6 12h12"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><path d="M12 15V3"/></svg>',
  expand: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><path d="M21 3l-7 7M3 21l7-7"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
  layers: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="3" y="7" width="14" height="14" rx="3"/><rect x="7" y="3" width="14" height="14" rx="3"/></svg>'
};

const STYLES = `
:host { all: initial; }
.root {
  --bg: #ffffff; --fg: #23272f; --sub: #3a3a3a; --muted: #5f6b7a; --surface: #f3f5f8; --border: #e2e8f0;
  --accent: #4CAF50; --accent-strong: #388e3c; --blue: #2196F3; --danger: #c62828; --danger-bg: #ffebee;
  --shadow: 0 8px 32px rgba(60,60,60,.18), 0 1.5px 6px rgba(60,60,60,.10);
  font-family: Inter, "Segoe UI", Arial, sans-serif; font-size: 14px; line-height: 1.4; color: var(--fg);
}
.root.dark {
  --bg: #181c22; --fg: #f3f6fa; --sub: #bfc8d1; --muted: #a0aec0; --surface: #23272f; --border: #2f3540;
  --danger: #ef9a9a; --danger-bg: #311b1b;
  --shadow: 0 8px 32px rgba(0,0,0,.40), 0 1.5px 6px rgba(0,0,0,.25);
}
*, *::before, *::after { box-sizing: border-box; }
button, select, textarea { font: inherit; color: inherit; }
pre, code { font-family: "Fira Code", "JetBrains Mono", Consolas, monospace; }
svg { display: block; }

.panel { position: fixed; bottom: 32px; right: 32px; width: 480px; max-width: calc(100vw - 32px); max-height: 85vh;
  overflow-y: auto; background: var(--bg); color: var(--fg); border-radius: 18px; box-shadow: var(--shadow); padding: 20px 22px 14px; }
.panel-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 16px; }
.panel-title { font-weight: 700; font-size: 18px; letter-spacing: -.3px; }
.toolbar { display: flex; align-items: center; gap: 2px; }

.icon-btn { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px;
  padding: 0; border: none; background: none; border-radius: 8px; cursor: pointer; color: var(--fg); flex: none; }
.icon-btn:hover { background: var(--surface); }
.icon-btn svg { width: 18px; height: 18px; }
.icon-btn.accent { background: var(--accent); color: #fff; border-radius: 50%; }
.icon-btn.accent:hover { background: var(--accent-strong); }
.icon-btn.ask { color: var(--blue); }
.icon-btn.test { color: var(--accent); }
.icon-btn.copy { color: var(--accent); width: 26px; height: 26px; }
.icon-btn.copied { color: #10B981; }

.frame-note { background: var(--surface); border-left: 3px solid var(--blue); border-radius: 6px; padding: 8px 10px; margin-bottom: 14px; font-size: 13px; }
.frame-note .value { background: var(--bg); margin-top: 4px; }
.frame-row { margin-top: 6px; }
.row { margin-bottom: 14px; }
.row-head { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; flex-wrap: wrap; }
.row-name { font-weight: 600; color: var(--sub); }
.count { font-size: 11.5px; font-weight: 600; padding: 1px 7px; border-radius: 10px; }
.count.ok { color: #2e7d32; background: rgba(76,175,80,.15); }
.count.warn { color: #b26a00; background: rgba(255,152,0,.16); }
.count.none { color: var(--danger); background: rgba(231,76,60,.12); }
.dark .count.ok { color: #81c784; }
.dark .count.warn { color: #ffb74d; }
.badges { margin-left: auto; display: flex; gap: 4px; }
.badge { color: #fff; padding: 2px 6px; border-radius: 4px; font-size: 10.5px; font-weight: 700; letter-spacing: .3px; }
.badge.dynamic { background: #FF9800; } .badge.shadow { background: #9C27B0; }
.badge.recommended { background: #4CAF50; } .badge.stable { background: #2196F3; }
.value { margin: 0; padding: 8px 12px; background: var(--surface); border-radius: 8px; white-space: pre-wrap; word-break: break-all; font-size: 13.5px; }
.empty { color: var(--danger); margin-bottom: 10px; }
.section-title { font-size: 11.5px; font-weight: 700; letter-spacing: .6px; text-transform: uppercase; color: var(--muted); margin: 2px 0 10px; }
.ai-section { border-top: 1px solid var(--border); margin-top: 4px; padding-top: 12px; }
.ai-status { color: var(--muted); font-size: 13px; margin-bottom: 10px; }
.ai-status.error { color: var(--danger); }
.ai-status.loading::after { content: ""; display: inline-block; width: 10px; height: 10px; margin-left: 8px; border-radius: 50%;
  border: 2px solid var(--blue); border-right-color: transparent; vertical-align: -1px; animation: spin .8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.badge.verified { background: #10B981; } .badge.unverified { background: #6B7280; }
.count.unknown { color: var(--muted); background: var(--surface); }
details.rejected { font-size: 12.5px; color: var(--muted); margin-bottom: 8px; }
details.rejected summary { cursor: pointer; }
.rejected-item { margin-top: 6px; }
.rejected-item code { background: var(--surface); padding: 1px 5px; border-radius: 4px; word-break: break-all; }

.popover { position: fixed; bottom: 90px; right: 32px; width: 460px; max-width: calc(100vw - 32px); max-height: 75vh; overflow-y: auto;
  background: var(--bg); color: var(--fg); border-radius: 12px; box-shadow: var(--shadow); padding: 16px; z-index: 1; }
.popover-title { display: flex; align-items: center; justify-content: space-between; font-weight: 700; font-size: 16px; margin-bottom: 10px; }
.hint { color: var(--muted); font-size: 13px; margin-bottom: 10px; }
select, textarea { width: 100%; padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); color: var(--fg); }
textarea { height: 80px; resize: vertical; }
.actions { display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap; }
.btn { display: inline-flex; align-items: center; gap: 6px; padding: 9px 16px; border: none; border-radius: 8px; cursor: pointer;
  font-weight: 600; background: var(--accent); color: #fff; }
.btn:hover { filter: brightness(.95); }
.btn.blue { background: var(--blue); } .btn.gray { background: #6B7280; } .btn.ghost { background: var(--surface); color: var(--fg); }
.btn:disabled { opacity: .6; cursor: wait; }
.btn svg { width: 16px; height: 16px; }
.btn.copied { background: #10B981; }
.result { margin-top: 12px; }
.error-box { color: var(--danger); background: var(--danger-bg); padding: 8px 10px; border-radius: 6px; }
.code { margin: 0; padding: 14px; background: var(--surface); border-radius: 8px; max-height: 320px; overflow: auto;
  white-space: pre-wrap; word-wrap: break-word; font-size: 12.5px; line-height: 1.45; }
.answer { font-size: 14px; line-height: 1.6; max-height: 320px; overflow: auto; }
.answer h4 { margin: 10px 0 2px; color: var(--blue); font-size: 14px; }
.answer pre { background: var(--surface); padding: 10px; border-radius: 6px; overflow-x: auto; white-space: pre-wrap; margin: 6px 0; }
.answer code { background: var(--surface); padding: 1px 5px; border-radius: 4px; font-size: 13px; }
.answer pre code { padding: 0; background: none; }
.answer .li::before { content: "• "; color: var(--muted); }
.answer .gap { height: 6px; }

.overlay { position: fixed; inset: 20px; z-index: 2; display: flex; flex-direction: column; background: var(--bg); color: var(--fg);
  border-radius: 12px; box-shadow: 0 8px 32px rgba(0,0,0,.3); border: 1px solid var(--border); }
.overlay-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 20px; border-bottom: 1px solid var(--border); }
.overlay-title { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 17px; }
.overlay-sub { padding: 10px 20px; border-bottom: 1px solid var(--border); color: var(--muted); font-size: 13px; }
.overlay-body { flex: 1; overflow: auto; padding: 20px; }
.overlay-body .code, .overlay-body .answer { max-height: none; }
.overlay-foot { display: flex; gap: 10px; padding: 14px 20px; border-top: 1px solid var(--border); }
.tag { background: var(--surface); padding: 3px 10px; border-radius: 12px; font-size: 12px; font-weight: 600; }

.mini { position: fixed; bottom: 32px; right: 32px; width: 54px; height: 54px; border-radius: 50%; border: none; background: var(--accent);
  color: #fff; display: flex; align-items: center; justify-content: center; cursor: pointer; box-shadow: 0 2px 10px rgba(0,0,0,.25); }
.mini svg { width: 28px; height: 28px; }

.toast { position: fixed; top: 20px; left: 50%; transform: translateX(-50%); max-width: min(520px, calc(100vw - 32px)); z-index: 3;
  padding: 12px 42px 12px 16px; border-radius: 10px; box-shadow: var(--shadow); background: var(--bg); color: var(--fg); }
.toast.error { background: var(--danger-bg); color: var(--danger); }
.toast .icon-btn { position: absolute; top: 6px; right: 6px; color: inherit; }

.history-row { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
.history-type { font-size: 12px; color: var(--accent); font-weight: 600; min-width: 72px; }
.history-value { flex: 1; min-width: 0; margin: 0; padding: 4px 8px; background: var(--surface); border-radius: 6px;
  overflow-x: auto; white-space: nowrap; font-size: 12.5px; }

@media (max-width: 540px) {
  .panel, .popover, .mini { right: 16px; }
  .panel { bottom: 16px; }
}
`;

let currentTheme = 'dark';
let lastSelectedElementInfo = null;
let lastPanelState = null;
let stopActiveSelection = null;
let uiHost = null;
let uiRoot = null;
let uiContainer = null;

// ---------------------------------------------------------------- theme
chrome.storage.local.get('theme')
  .then(r => { if (r.theme) currentTheme = r.theme; applyTheme(); })
  .catch(() => {});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.theme) {
    currentTheme = changes.theme.newValue || 'dark';
    applyTheme();
  }
});

function applyTheme() {
  if (uiContainer) uiContainer.classList.toggle('dark', currentTheme === 'dark');
}

// ------------------------------------------------------------ UI basics
function getUi() {
  if (uiContainer && uiHost.isConnected) return uiContainer;
  uiHost = document.createElement('ai-locator-inspector');
  for (const [prop, value] of Object.entries({
    all: 'initial', position: 'fixed', top: '0', left: '0', width: '0', height: '0', 'z-index': '2147483647'
  })) {
    uiHost.style.setProperty(prop, value, 'important');
  }
  uiRoot = uiHost.attachShadow({ mode: 'closed' });
  // A constructed stylesheet is not affected by the page's Content-Security-Policy.
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLES);
    uiRoot.adoptedStyleSheets = [sheet];
  } catch (e) {
    const style = document.createElement('style');
    style.textContent = STYLES;
    uiRoot.append(style);
  }
  uiContainer = document.createElement('div');
  uiContainer.className = 'root';
  uiRoot.append(uiContainer);
  (document.body || document.documentElement).appendChild(uiHost);
  applyTheme();
  return uiContainer;
}

function q(selector) {
  return uiRoot ? uiRoot.querySelector(selector) : null;
}

// Tiny DOM builder. Strings become text nodes; `icon` inserts one of the trusted ICONS.
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'icon') el.insertAdjacentHTML('afterbegin', ICONS[value]);
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

function iconButton(icon, title, onclick, extraClass = '') {
  return h('button', { class: `icon-btn ${extraClass}`.trim(), title, 'aria-label': title, icon, onclick });
}

function textButton(label, onclick, { icon, kind = '' } = {}) {
  return h('button', { class: `btn ${kind}`.trim(), icon, onclick }, h('span', { class: 'label', text: label }));
}

// Text buttons show "Copied!", icon buttons briefly show a check mark.
function markCopied(btn) {
  const label = btn.querySelector('.label');
  if (label && !label.dataset.original) label.dataset.original = label.textContent;
  if (!label && btn._iconHtml === undefined) btn._iconHtml = btn.innerHTML;
  btn.classList.add('copied');
  if (label) label.textContent = 'Copied!';
  else btn.innerHTML = ICONS.check;
  clearTimeout(btn._copiedTimer);
  btn._copiedTimer = setTimeout(() => {
    btn.classList.remove('copied');
    if (label) label.textContent = label.dataset.original;
    else btn.innerHTML = btn._iconHtml;
  }, 1500);
}

async function copyText(text, btn, historyType) {
  try {
    await navigator.clipboard.writeText(text);
    if (btn) markCopied(btn);
    if (historyType) saveLocatorToHistory(historyType, text);
  } catch (e) {
    showToast('Copy failed: ' + (e.message || e), 'error');
  }
}

function downloadText(text, framework) {
  const ext = (FRAMEWORKS.find(f => f.id === framework) || {}).ext || 'txt';
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const link = h('a', { href: url, download: `test_case_${Date.now()}.${ext}` });
  getUi().appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

let toastTimer = null;
function showToast(message, kind = 'info', { persistent = false } = {}) {
  q('.toast')?.remove();
  clearTimeout(toastTimer);
  const toast = h('div', { class: `toast ${kind}`, role: kind === 'error' ? 'alert' : 'status' },
    h('span', { text: kind === 'error' ? `AI Locator Inspector: ${message}` : message }),
    iconButton('close', 'Dismiss', () => toast.remove()));
  getUi().appendChild(toast);
  if (!persistent) toastTimer = setTimeout(() => toast.remove(), kind === 'error' ? 10000 : 4000);
}

function hideToast() {
  q('.toast')?.remove();
}

// Only one popover at a time; clicking on the page closes it.
function closePopovers() {
  uiRoot?.querySelectorAll('.popover').forEach(p => p.remove());
}

function togglePopover(id, build) {
  const existing = q(`#${id}`);
  closePopovers();
  if (existing) return;
  const popover = h('div', { class: 'popover', id });
  build(popover);
  getUi().appendChild(popover);
}

document.addEventListener('mousedown', ev => {
  // Clicks inside our UI are retargeted to the host element.
  if (uiRoot && ev.target !== uiHost) closePopovers();
}, true);

// Full-screen viewer shared by the test code and the AI answer.
function openViewer({ title, tag, subtitle, body, copyValue, framework }) {
  q('.overlay')?.remove();
  const overlay = h('div', { class: 'overlay', role: 'dialog', 'aria-label': title });
  const copyBtn = textButton('Copy', () => copyText(copyValue, copyBtn), { icon: 'copy' });
  overlay.append(
    h('div', { class: 'overlay-head' },
      h('div', { class: 'overlay-title' }, title, tag ? h('span', { class: 'tag', text: tag }) : null),
      iconButton('close', 'Close', () => overlay.remove())),
    subtitle ? h('div', { class: 'overlay-sub', text: subtitle }) : null,
    h('div', { class: 'overlay-body' }, body),
    h('div', { class: 'overlay-foot' },
      copyBtn,
      framework ? textButton('Download', () => downloadText(copyValue, framework), { icon: 'download', kind: 'blue' }) : null)
  );
  getUi().appendChild(overlay);
}

// --------------------------------------------------------------- history
// Copy history is kept in extension storage (not in the inspected site's localStorage).
async function saveLocatorToHistory(type, value) {
  if (!value) return;
  try {
    const stored = await chrome.storage.local.get(HISTORY_KEY);
    const history = Array.isArray(stored[HISTORY_KEY]) ? stored[HISTORY_KEY] : [];
    history.unshift({ type, value: String(value), ts: Date.now() });
    await chrome.storage.local.set({ [HISTORY_KEY]: history.slice(0, 10) });
  } catch (e) { /* history is optional */ }
}

async function getLocatorHistory() {
  try {
    const stored = await chrome.storage.local.get(HISTORY_KEY);
    return Array.isArray(stored[HISTORY_KEY]) ? stored[HISTORY_KEY] : [];
  } catch (e) {
    return [];
  }
}

// -------------------------------------------------------------- messaging
function sendToBackground(message) {
  return new Promise(resolve => {
    chrome.runtime.sendMessage(message, response => {
      if (chrome.runtime.lastError) resolve({ error: chrome.runtime.lastError.message });
      else resolve(response || { error: 'No response from the extension.' });
    });
  });
}

function broadcastToFrames(message) {
  chrome.runtime.sendMessage({ action: 'broadcastToTab', message }, () => void chrome.runtime.lastError);
}

// UI messages are always shown by the top frame.
function dispatchToTop(message) {
  if (IS_TOP_FRAME) handleUiMessage(message);
  else chrome.runtime.sendMessage({ action: 'sendToTopFrame', message }, () => void chrome.runtime.lastError);
}

const UI_ACTIONS = ['showLocatorPanel', 'updateAiSuggestions', 'showStatus', 'showError'];

function handleUiMessage(message) {
  switch (message.action) {
    case 'showLocatorPanel':
      if (message.elementInfo) lastSelectedElementInfo = message.elementInfo;
      hideToast();
      showLocatorPanel(message);
      break;
    case 'updateAiSuggestions':
      updateAiSuggestions(message.ai);
      break;
    case 'showStatus':
      showToast(String(message.text || ''), 'info', { persistent: true });
      break;
    case 'showError':
      showToast(String(message.text || 'Unknown error'), 'error');
      break;
  }
}

chrome.runtime.onMessage.addListener(message => {
  if (!message || typeof message.action !== 'string') return;
  if (message.action === 'startElementSelection') startElementSelection();
  else if (message.action === 'stopElementSelection') stopActiveSelection?.();
  else if (IS_TOP_FRAME && UI_ACTIONS.includes(message.action)) handleUiMessage(message);
});

// ------------------------------------------------------------- selection
function eventTarget(e) {
  // composedPath()[0] is the real element inside open shadow roots.
  const path = e.composedPath ? e.composedPath() : [];
  const target = path.length ? path[0] : e.target;
  return target && target.nodeType === Node.ELEMENT_NODE ? target : e.target;
}

function startElementSelection() {
  stopActiveSelection?.();
  if (IS_TOP_FRAME) {
    q('.panel')?.remove();
    q('.mini')?.remove();
    closePopovers();
  }

  let hovered = null;
  let hoveredOutline = '';

  const isOwnUi = target => !!uiHost && target === uiHost;
  const restoreOutline = () => {
    if (hovered) hovered.style.outline = hoveredOutline;
    hovered = null;
  };

  function onMouseOver(e) {
    const target = eventTarget(e);
    if (isOwnUi(target) || target === hovered || !target.style) return;
    restoreOutline();
    hovered = target;
    hoveredOutline = target.style.outline;
    target.style.outline = HOVER_OUTLINE;
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      stop();
      broadcastToFrames({ action: 'stopElementSelection' });
    }
  }

  function onClick(e) {
    const target = eventTarget(e);
    if (isOwnUi(target)) return;
    e.preventDefault();
    e.stopPropagation();
    stop();
    broadcastToFrames({ action: 'stopElementSelection' });
    handleSelectedElement(target);
  }

  function stop() {
    document.removeEventListener('mouseover', onMouseOver, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('blur', restoreOutline);
    restoreOutline();
    stopActiveSelection = null;
  }

  document.addEventListener('mouseover', onMouseOver, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('blur', restoreOutline);
  stopActiveSelection = stop;
}

// Describes the iframe chain of this frame (outermost first). Same-origin parents
// expose window.frameElement; for cross-origin ones the top frame matches by URL/name.
function describeFrame() {
  const chain = [];
  let win = window;
  try {
    while (win !== win.top && win.frameElement) {
      const frameEl = win.frameElement;
      chain.unshift({ xpath: Core.getXPath(frameEl), css: Core.getElementCSSSelector(frameEl) });
      win = win.parent;
    }
  } catch (e) { /* cross-origin parent */ }
  return {
    url: location.origin + location.pathname,
    name: window.name || '',
    chain,
    complete: win === window.top
  };
}

// Everything that needs the element (generation, verification, match counts) runs
// in the frame that owns it; the top frame only renders the results.
async function handleSelectedElement(element) {
  const elementInfo = Core.buildElementInfo(element);
  lastSelectedElementInfo = elementInfo;

  // 1. Instant locators computed and verified on the page – no AI needed.
  const localLocators = Core.generateLocalLocators(element);
  const local = { locators: localLocators, ...Core.verifyLocators(localLocators, element) };
  dispatchToTop({
    action: 'showLocatorPanel',
    local,
    ai: { status: 'loading' },
    frame: IS_TOP_FRAME ? null : describeFrame(),
    elementInfo: { tagName: elementInfo.tagName, text: elementInfo.text }
  });
  const best = pickRecommended(local);
  if (best) chrome.runtime.sendMessage({ action: 'setLastLocator', locator: best.value }, () => void chrome.runtime.lastError);

  // 2. AI suggestions, checked against the same element before they are shown.
  const ai = await requestAiSuggestions(element, elementInfo, Core.locatorValues(localLocators));
  dispatchToTop({ action: 'updateAiSuggestions', ai });
}

/**
 * Asks the AI for locators and keeps only those that really select this element.
 * If none of its "unique" XPaths pass, the AI gets one more try with the reasons.
 */
async function requestAiSuggestions(element, elementInfo, known) {
  const first = await sendToBackground({ action: 'generateLocator', elementInfo });
  if (first.error) return { status: first.code === 'NO_KEY' ? 'nokey' : 'error', message: first.error };

  const firstRound = Core.validateAiLocators(first.locatorObj, element, known);
  const accepted = firstRound.accepted;
  let rejected = firstRound.rejected;
  let retried = false;

  if (!accepted.unique && rejected.some(r => r.key === 'unique')) {
    retried = true;
    const second = await sendToBackground({ action: 'generateLocator', elementInfo, feedback: rejected });
    if (!second.error) {
      const skip = [...known, ...Core.locatorValues(accepted), ...rejected.map(r => r.value)];
      const again = Core.validateAiLocators(second.locatorObj, element, skip);
      for (const [key, value] of Object.entries(again.accepted)) {
        if (key === 'unique') accepted.unique = [...(accepted.unique || []), ...value];
        else if (!(key in accepted)) accepted[key] = value;
      }
      rejected = rejected.concat(again.rejected);
    }
  }
  return { status: 'done', locators: accepted, ...Core.verifyLocators(accepted, element), rejected: rejected.slice(0, 20), retried };
}

// For a cross-origin frame the top frame finds the <iframe> element itself.
function resolveFrameChain(frame) {
  if (!frame) return null;
  const chain = Array.isArray(frame.chain) ? frame.chain.slice() : [];
  if (!frame.complete) {
    const candidates = Array.from(document.querySelectorAll('iframe, frame'));
    const match = candidates.find(f => frame.name && f.name === frame.name) ||
      candidates.find(f => {
        try { return new URL(f.src, location.href).href.startsWith(frame.url); } catch (e) { return false; }
      });
    if (match) chain.unshift({ xpath: Core.getXPath(match), css: Core.getElementCSSSelector(match) });
  }
  return { url: frame.url, chain, complete: frame.complete || chain.length > 0 };
}

// ----------------------------------------------------------------- panel
function countBadge(count) {
  if (count == null) return h('span', { class: 'count unknown', text: 'not checked', title: 'XPath cannot be checked inside a shadow tree' });
  const kind = count === 1 ? 'ok' : count === 0 ? 'none' : 'warn';
  const text = count === 1 ? '1 match' : `${count} matches`;
  return h('span', { class: `count ${kind}`, text, title: 'Elements matched on the page' });
}

function locatorBadges(key, value, { recommended = false, status = null, fromAi = false } = {}) {
  const badges = [];
  if (/starts-with|contains|string-length|substring/.test(value)) badges.push(['dynamic', 'DYNAMIC']);
  if (/shadow-root|\/\/shadow|::shadow/.test(value)) badges.push(['shadow', 'SHADOW']);
  if (recommended) badges.push(['recommended', 'RECOMMENDED']);
  if (fromAi && status === 'exact') badges.push(['verified', 'VERIFIED']);
  if (fromAi && status === 'unverifiable') badges.push(['unverified', 'UNVERIFIED']);
  if (key === 'dataTestId' || key === 'ariaLabel') badges.push(['stable', 'STABLE']);
  return h('span', { class: 'badges' }, badges.map(([cls, text]) => h('span', { class: `badge ${cls}`, text })));
}

function locatorRow(label, value, count, historyType, badges) {
  const copyBtn = iconButton('copy', 'Copy', () => copyText(value, copyBtn, historyType), 'copy');
  return h('div', { class: 'row' },
    h('div', { class: 'row-head' }, h('span', { class: 'row-name', text: label }), copyBtn, countBadge(count), badges),
    h('pre', { class: 'value', text: value }));
}

// First locator (in recommendation order) that matches exactly the selected element.
function pickRecommended(section) {
  if (!section || !section.locators) return null;
  for (const key of RECOMMENDATION_ORDER) {
    const value = section.locators[key];
    const status = section.statuses ? section.statuses[key] : null;
    if (Array.isArray(value)) {
      const index = value.findIndex((v, i) => !status || status[i] === 'exact');
      if (index >= 0) return { key, index, value: value[index] };
    } else if (value && (!status || status === 'exact')) {
      return { key, index: 0, value };
    }
  }
  return null;
}

// Rows for one section (local or AI), in the FORMAT_NAMES order.
function locatorRows(section, { fromAi = false, recommended = null } = {}) {
  const rows = [];
  const locators = section.locators || {};
  const counts = section.counts || {};
  const statuses = section.statuses || {};
  for (const key of Object.keys(FORMAT_NAMES)) {
    if (!(key in locators)) continue;
    const values = Array.isArray(locators[key]) ? locators[key] : [locators[key]];
    values.forEach((value, i) => {
      const multiple = Array.isArray(locators[key]);
      const count = multiple ? (counts[key] || [])[i] : counts[key];
      const status = multiple ? (statuses[key] || [])[i] : statuses[key];
      const label = multiple ? `${FORMAT_NAMES[key]} ${i + 1}` : FORMAT_NAMES[key];
      const isRecommended = !!recommended && recommended.key === key && recommended.index === i;
      rows.push(locatorRow(label, value, count, key, locatorBadges(key, value, { recommended: isRecommended, status, fromAi })));
    });
  }
  return rows;
}

function renderAiSection(ai) {
  const section = h('div', { class: 'ai-section' }, h('div', { class: 'section-title', text: 'AI suggestions' }));
  const status = text => h('div', { class: 'ai-status', text });
  ai = ai || { status: 'loading' };

  if (ai.status === 'loading') {
    section.append(h('div', { class: 'ai-status loading', text: 'Asking the AI for more locators…' }));
  } else if (ai.status === 'nokey') {
    section.append(status('Add an API key in the extension popup to get AI suggestions. The locators above work without one.'));
  } else if (ai.status === 'error') {
    section.append(h('div', { class: 'ai-status error', text: `AI suggestions unavailable: ${ai.message || 'unknown error'}` }));
  } else {
    const rows = locatorRows(ai, { fromAi: true });
    if (rows.length) section.append(...rows);
    else section.append(status('The AI did not find any other locator that matches this element.'));
    if (ai.retried) section.append(status('The first answer did not pass verification, so the AI was asked once more with the reasons.'));
    const rejected = Array.isArray(ai.rejected) ? ai.rejected : [];
    if (rejected.length) {
      section.append(h('details', { class: 'rejected' },
        h('summary', { text: `${rejected.length} AI suggestion${rejected.length === 1 ? ' was' : 's were'} discarded (did not select this element)` }),
        rejected.map(r => h('div', { class: 'rejected-item' },
          h('code', { text: r.value }), ` – ${FORMAT_NAMES[r.key] || r.key}: ${r.reason}`))));
    }
  }
  return section;
}

function updateAiSuggestions(ai) {
  if (!lastPanelState) return;
  lastPanelState.ai = ai;
  q('.ai-section')?.replaceWith(renderAiSection(ai));
}

// Verified locators for test generation: local ones first, AI ones fill the gaps.
function combinedLocators() {
  const local = (lastPanelState && lastPanelState.local.locators) || {};
  const ai = (lastPanelState && lastPanelState.ai && lastPanelState.ai.locators) || {};
  const combined = { ...ai, ...local };
  // A readable unique XPath is better for tests than the absolute /html/body/... path.
  const unique = [...(local.unique || []), ...(ai.unique || [])];
  if (unique.length) combined.xpath = unique[0];
  return combined;
}

function showLocatorPanel({ local, ai, frame } = {}) {
  lastPanelState = {
    local: local || { locators: {}, counts: {}, statuses: {} },
    ai: ai || { status: 'loading' },
    frame: resolveFrameChain(frame)
  };
  const frameInfo = lastPanelState.frame;

  q('.panel')?.remove();
  q('.mini')?.remove();
  closePopovers();

  const panel = h('div', { class: 'panel', role: 'dialog', 'aria-label': 'Found locators' });
  panel.append(h('div', { class: 'panel-header' },
    h('div', { class: 'toolbar' },
      h('span', { class: 'panel-title', text: 'Found Locators' }),
      iconButton('history', 'Copy history', openHistory),
      iconButton('reselect', 'Select another element', selectAnotherElement, 'accent')),
    h('div', { class: 'toolbar' },
      iconButton('ask', 'Ask AI', openAskAi, 'ask'),
      iconButton('test', 'Generate test case', () => openTestCase(combinedLocators, frameInfo), 'test'),
      iconButton('minimize', 'Minimize', minimizePanel),
      iconButton('close', 'Close', () => panel.remove()))
  ));

  if (frameInfo) {
    const note = h('div', { class: 'frame-note' },
      h('div', { text: 'This element is inside an iframe. Switch to the frame first, then use the locators below.' }));
    if (frameInfo.chain.length) {
      frameInfo.chain.forEach((f, i) => {
        const copyBtn = iconButton('copy', 'Copy', () => copyText(f.xpath, copyBtn, 'frame'), 'copy');
        note.append(h('div', { class: 'row-head frame-row' },
          h('span', { class: 'row-name', text: frameInfo.chain.length > 1 ? `Frame ${i + 1}` : 'Frame' }), copyBtn),
          h('pre', { class: 'value', text: f.xpath }));
      });
    } else {
      note.append(h('div', { class: 'hint', text: `Frame URL: ${frameInfo.url}` }));
    }
    panel.append(note);
  }

  const localRows = locatorRows(lastPanelState.local, { recommended: pickRecommended(lastPanelState.local) });
  panel.append(h('div', { class: 'section-title', text: 'Locators (verified on this page)' }));
  if (localRows.length) panel.append(...localRows);
  else panel.append(h('div', { class: 'empty', text: 'No locator could be generated for this element.' }));
  panel.append(renderAiSection(lastPanelState.ai));

  getUi().appendChild(panel);
}

function selectAnotherElement() {
  q('.panel')?.remove();
  startElementSelection();
  broadcastToFrames({ action: 'startElementSelection' });
}

function minimizePanel() {
  const panel = q('.panel');
  if (!panel) return;
  panel.style.display = 'none';
  closePopovers();
  const mini = h('button', {
    class: 'mini', title: 'Show locator panel', 'aria-label': 'Show locator panel', icon: 'layers',
    onclick: () => { panel.style.display = ''; mini.remove(); }
  });
  getUi().appendChild(mini);
}

// --------------------------------------------------------------- history
function openHistory() {
  togglePopover('history', async popover => {
    const list = h('div');
    const clearBtn = iconButton('trash', 'Clear history', async () => {
      try { await chrome.storage.local.remove(HISTORY_KEY); } catch (e) { /* ignore */ }
      list.replaceChildren(h('div', { class: 'hint', text: 'No history yet.' }));
    });
    clearBtn.style.color = 'var(--danger)';
    popover.append(h('div', { class: 'popover-title' }, 'Copy History', clearBtn), list);

    const history = await getLocatorHistory();
    if (!history.length) {
      list.append(h('div', { class: 'hint', text: 'No history yet.' }));
      return;
    }
    for (const item of history) {
      const copyBtn = iconButton('copy', 'Copy', () => copyText(item.value, copyBtn), 'copy');
      list.append(h('div', { class: 'history-row' },
        h('span', { class: 'history-type', text: item.type }),
        h('pre', { class: 'history-value', text: item.value, title: item.value }),
        copyBtn));
    }
  });
}

// ------------------------------------------------------------- test case
// Keep only the code: the largest fenced block if there is one, otherwise the whole answer.
function extractCode(text) {
  const blocks = [...String(text).matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map(m => m[1]);
  if (blocks.length) return blocks.sort((a, b) => b.length - a.length)[0].trim();
  return String(text).trim();
}

function openTestCase(getLocators, frameInfo) {
  togglePopover('test-case', popover => {
    const select = h('select', { 'aria-label': 'Test framework' },
      FRAMEWORKS.map(f => h('option', { value: f.id, text: f.label })));
    const result = h('div', { class: 'result' });
    const generateBtn = textButton('Generate Test Code', generate, { icon: 'test' });

    popover.append(
      h('div', { class: 'popover-title', text: 'Generate Test Case' }),
      h('div', { class: 'hint', text: 'Select a test framework and get automation code for this element:' }),
      select,
      h('div', { class: 'actions' }, generateBtn, textButton('Cancel', () => popover.remove(), { kind: 'ghost' })),
      result
    );

    async function generate() {
      const framework = select.value;
      generateBtn.disabled = true;
      generateBtn.querySelector('.label').textContent = 'Generating…';
      const locators = getLocators();
      const asString = v => (typeof v === 'string' ? v : '');
      const response = await sendToBackground({
        action: 'generateTestCase',
        framework,
        elementInfo: {
          tag: (lastSelectedElementInfo && lastSelectedElementInfo.tagName) || 'element',
          text: ((lastSelectedElementInfo && lastSelectedElementInfo.text) || '').substring(0, 200),
          locators: {
            id: asString(locators.id),
            xpath: asString(locators.xpath),
            css: asString(locators.css),
            class: asString(locators.class)
          },
          frames: frameInfo ? frameInfo.chain.map(f => f.xpath) : []
        }
      });
      generateBtn.disabled = false;
      generateBtn.querySelector('.label').textContent = 'Generate Test Code';

      if (response.error) {
        result.replaceChildren(h('div', { class: 'error-box', text: `Error: ${response.error}` }));
        return;
      }
      const code = extractCode(response.result);
      const frameworkLabel = (FRAMEWORKS.find(f => f.id === framework) || {}).label || framework;
      const copyBtn = textButton('Copy Code', () => copyText(code, copyBtn), { icon: 'copy' });
      result.replaceChildren(
        h('pre', { class: 'code', text: code }),
        h('div', { class: 'actions' },
          copyBtn,
          textButton('Download', () => downloadText(code, framework), { icon: 'download', kind: 'blue' }),
          textButton('Expand', () => openViewer({
            title: 'Test Code', tag: frameworkLabel, body: h('pre', { class: 'code', text: code }), copyValue: code, framework
          }), { icon: 'expand', kind: 'gray' }))
      );
    }
  });
}

// ---------------------------------------------------------------- Ask AI
// Renders a small markdown subset (code blocks, inline code, bold, headings, lists)
// as DOM nodes. Nothing from the answer is ever parsed as HTML.
function renderInline(text) {
  const nodes = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let last = 0;
  let match;
  while ((match = pattern.exec(text))) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const token = match[0];
    nodes.push(token.startsWith('`') ? h('code', { text: token.slice(1, -1) }) : h('strong', { text: token.slice(2, -2) }));
    last = match.index + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function renderAnswer(text) {
  const container = h('div', { class: 'answer' });
  String(text).split(/```[^\n]*\n?([\s\S]*?)```/g).forEach((part, index) => {
    if (index % 2 === 1) {
      container.append(h('pre', {}, h('code', { text: part.replace(/\n$/, '') })));
      return;
    }
    for (const rawLine of part.split('\n')) {
      const line = rawLine.trimEnd();
      if (!line.trim()) { container.append(h('div', { class: 'gap' })); continue; }
      const heading = line.match(/^#{1,6}\s+(.*)$/) || line.match(/^([A-Z][A-Z ]+):$/);
      if (heading) { container.append(h('h4', {}, renderInline(heading[1]))); continue; }
      const item = line.match(/^\s*(?:[-*•]|\d+\.)\s+(.*)$/);
      container.append(h('div', { class: item ? 'li' : 'p' }, renderInline(item ? item[1] : line)));
    }
  });
  return container;
}

function collectPageContext() {
  const selector = 'button, a, input[type="submit"], input[type="button"], [role="button"], .btn, [class*="button"], [class*="btn"]';
  return {
    // Only what the prompt needs: no query string/hash (may contain tokens), no raw HTML.
    url: location.origin + location.pathname,
    title: document.title,
    elements: Array.from(document.querySelectorAll(selector)).slice(0, 50).map(el => ({
      tag: el.tagName.toLowerCase(),
      id: el.id || '',
      class: Core.getClassAttr(el),
      text: (el.textContent || '').trim().substring(0, 100),
      xpath: Core.getElementXPath(el),
      cssSelector: Core.getElementCSSSelector(el)
    }))
  };
}

function openAskAi() {
  togglePopover('ask-ai', popover => {
    const input = h('textarea', {
      placeholder: 'Example: Give me the most reliable XPath for the Add to Cart button',
      'aria-label': 'Your question'
    });
    const result = h('div', { class: 'result' });
    const sendBtn = textButton('Ask AI', send, { icon: 'ask', kind: 'blue' });
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send();
    });

    popover.append(
      h('div', { class: 'popover-title', text: 'Ask AI' }),
      input,
      h('div', { class: 'actions' }, sendBtn, textButton('Cancel', () => popover.remove(), { kind: 'ghost' })),
      result
    );
    setTimeout(() => input.focus(), 0);

    async function send() {
      const question = input.value.trim();
      if (!question || sendBtn.disabled) return;
      sendBtn.disabled = true;
      sendBtn.querySelector('.label').textContent = 'Thinking…';
      const response = await sendToBackground({ action: 'askAI', request: question, pageInfo: collectPageContext() });
      sendBtn.disabled = false;
      sendBtn.querySelector('.label').textContent = 'Ask AI';

      if (response.error) {
        result.replaceChildren(h('div', { class: 'error-box', text: `Error: ${response.error}` }));
        return;
      }
      const answer = String(response.result || '');
      const copyBtn = textButton('Copy', () => copyText(answer, copyBtn), { icon: 'copy' });
      result.replaceChildren(
        renderAnswer(answer),
        h('div', { class: 'actions' },
          copyBtn,
          textButton('Expand', () => openViewer({
            title: 'AI Response', subtitle: `Question: ${question}`, body: renderAnswer(answer), copyValue: answer
          }), { icon: 'expand', kind: 'gray' }))
      );
    }
  });
}

})();
