// Content script: injected on demand from the popup (activeTab + scripting),
// so it only runs on pages the user explicitly chooses to inspect.
(() => {
if (window.__aiLocatorInspectorLoaded) return;
window.__aiLocatorInspectorLoaded = true;

const HISTORY_KEY = 'locatorHistory';
let currentTheme = 'dark';
let lastSelectedElementInfo = null;

chrome.storage.local.get('theme')
  .then(r => { if (r.theme) currentTheme = r.theme; })
  .catch(() => {});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.theme) {
    currentTheme = changes.theme.newValue || 'dark';
    const panel = document.getElementById('ai-locator-panel');
    if (panel && panel._lastRawLocatorObj) {
      showLocatorPanel(panel._lastRawLocatorObj);
    }
  }
});

function getTheme() {
  return currentTheme;
}

// Escape any page/AI-provided text before it is placed into innerHTML.
function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Build a valid XPath string literal even if the value contains quotes.
function xpathLiteral(value) {
  const str = String(value);
  if (!str.includes('"')) return `"${str}"`;
  if (!str.includes("'")) return `'${str}'`;
  return 'concat(' + str.split('"').map(part => `"${part}"`).join(`, '"', `) + ')';
}

// element.className is an SVGAnimatedString for SVG elements, so read the attribute instead.
function getClassAttr(element) {
  return (element && element.getAttribute && element.getAttribute('class')) || '';
}

function cssEscape(value) {
  return CSS.escape(String(value));
}

function showErrorPanel(message) {
  let panel = document.getElementById('ai-locator-error');
  if (!panel) {
    panel = document.createElement('div');
    panel.id = 'ai-locator-error';
    Object.assign(panel.style, {
      position: 'fixed', bottom: '32px', right: '32px', zIndex: '999999',
      maxWidth: '420px', padding: '14px 40px 14px 16px', borderRadius: '12px',
      background: getTheme() === 'dark' ? '#311b1b' : '#ffebee',
      color: getTheme() === 'dark' ? '#ef9a9a' : '#c62828',
      boxShadow: '0 4px 16px rgba(0,0,0,0.25)', fontFamily: 'Inter, Arial, sans-serif', fontSize: '14px'
    });
    document.body.appendChild(panel);
  }
  panel.textContent = 'AI Locator Inspector: ' + message;
  const close = document.createElement('button');
  close.textContent = '\u00d7';
  Object.assign(close.style, {
    position: 'absolute', top: '6px', right: '10px', background: 'none', border: 'none',
    color: 'inherit', fontSize: '20px', cursor: 'pointer'
  });
  close.onclick = () => panel.remove();
  panel.appendChild(close);
  setTimeout(() => panel.remove(), 10000);
}

chrome.runtime.onMessage.addListener((request) => {
  if (request && request.action === 'startElementSelection') {
    startElementSelection();
  }
});

function startElementSelection() {
  let selectedElement = null;
  let originalOutline = '';

  let hoveredElement = null;

  function handleMouseOver(e) {
    if (selectedElement) return;
    hoveredElement = e.target;
    originalOutline = e.target.style.outline;
    e.target.style.outline = '2px solid #4CAF50';
  }

  function handleMouseOut(e) {
    if (selectedElement) return;
    e.target.style.outline = originalOutline;
  }

  function stopSelection() {
    document.removeEventListener('mouseover', handleMouseOver, true);
    document.removeEventListener('mouseout', handleMouseOut, true);
    document.removeEventListener('click', handleClick, true);
    document.removeEventListener('keydown', handleKeyDown, true);
  }

  // Esc cancels the selection mode.
  function handleKeyDown(e) {
    if (e.key === 'Escape') {
      stopSelection();
      if (hoveredElement) hoveredElement.style.outline = originalOutline;
    }
  }

  function handleClick(e) {
    e.preventDefault();
    e.stopPropagation();
    selectedElement = e.target;
    stopSelection();

    // Check if element is in Shadow DOM
    const shadowInfo = getShadowDOMInfo(selectedElement);

    const elementInfo = {
      tagName: selectedElement.tagName.toLowerCase(),
      id: selectedElement.id,
      className: getClassAttr(selectedElement),
      attributes: Array.from(selectedElement.attributes).map(attr => ({
        name: attr.name,
        value: attr.value.substring(0, 300)
      })),
      text: (selectedElement.textContent || '').trim().substring(0, 500),
      xpath: getXPath(selectedElement),
      // Only plain data can be sent through runtime messaging (no DOM nodes).
      shadowDOM: {
        inShadowDOM: shadowInfo.inShadowDOM,
        shadowPath: shadowInfo.shadowPath,
        hostPath: shadowInfo.hostPath,
        shadowMode: shadowInfo.shadowMode,
        shadowHostTag: shadowInfo.shadowHostTag,
        shadowHostId: shadowInfo.shadowHostId
      }
    };
    lastSelectedElementInfo = elementInfo;

    chrome.runtime.sendMessage({
      action: 'generateLocator',
      elementInfo: elementInfo
    }, response => {
      if (chrome.runtime.lastError) {
        showErrorPanel(chrome.runtime.lastError.message);
      } else if (response && response.locatorObj) {
        showLocatorPanel(response.locatorObj);
      } else {
        showErrorPanel((response && response.error) || 'Locator could not be generated.');
      }
    });

    selectedElement.style.outline = originalOutline;
  }

  document.addEventListener('mouseover', handleMouseOver, true);
  document.addEventListener('mouseout', handleMouseOut, true);
  document.addEventListener('click', handleClick, true);
  document.addEventListener('keydown', handleKeyDown, true);
}

function getXPath(element) {
  // Handle Shadow DOM elements
  if (element.getRootNode && element.getRootNode() !== document) {
    const shadowRoot = element.getRootNode();
    const shadowHost = shadowRoot.host;
    if (shadowHost) {
      const hostXPath = getXPath(shadowHost);
      const shadowPath = getXPathInShadow(element, shadowRoot);
      return `${hostXPath}//shadow-root${shadowPath}`;
    }
  }

  // Dynamic ID pattern detection
  if (!element || element.nodeType !== Node.ELEMENT_NODE) return '';
  if (element === document.documentElement) return '/html';

  if (element.id) {
    const dynamicPattern = detectDynamicPattern(element.id);
    if (dynamicPattern) {
      return dynamicPattern;
    }
    return `//*[@id=${xpathLiteral(element.id)}]`;
  }

  if (element === document.body)
    return '/html/body';

  // Try to generate unique XPath using attributes
  const uniqueXPath = generateUniqueXPath(element);
  if (uniqueXPath) {
    return uniqueXPath;
  }

  // Fallback to index-based path
  if (!element.parentNode) return '';
  let ix = 0;
  const siblings = element.parentNode.childNodes;
  for (let i = 0; i < siblings.length; i++) {
    const sibling = siblings[i];
    if (sibling === element)
      return getXPath(element.parentNode) + '/' + element.tagName.toLowerCase() + '[' + (ix + 1) + ']';
    if (sibling.nodeType === 1 && sibling.tagName === element.tagName)
      ix++;
  }
}

// Yeni fonksiyon: Benzersiz XPath oluşturma
function generateUniqueXPath(element) {
  const tagName = element.tagName.toLowerCase();
  let xpath = `//${tagName}`;
  let conditions = [];

  // Öncelikli özellikler sırası
  const priorityAttributes = [
    'data-testid', 'data-test', 'data-automation', 'id', 'name',
    'data-cy', 'data-qa', 'aria-label', 'title', 'alt', 'value', 'placeholder'
  ];

  // Öncelikli özelliklerden benzersiz olanı bul
  for (const attr of priorityAttributes) {
    const value = element.getAttribute(attr);
    if (value && value.trim()) {
      const testXPath = `//${tagName}[@${attr}=${xpathLiteral(value)}]`;
      if (isUniqueXPath(testXPath)) {
        return testXPath;
      }
      conditions.push(`@${attr}=${xpathLiteral(value)}`);
    }
  }

  // Text content ile benzersizlik kontrolü
  const textContent = element.textContent?.trim();
  if (textContent && textContent.length > 0 && textContent.length < 50) {
    const testXPath = `//${tagName}[text()=${xpathLiteral(textContent)}]`;
    if (isUniqueXPath(testXPath)) {
      return testXPath;
    }

    // Kısmi text match
    const testXPathContains = `//${tagName}[contains(text(),${xpathLiteral(textContent)})]`;
    if (isUniqueXPath(testXPathContains)) {
      return testXPathContains;
    }
    conditions.push(`contains(text(),${xpathLiteral(textContent)})`);
  }

  // Class kombinasyonu ile benzersizlik
  const classAttr = getClassAttr(element).trim();
  if (classAttr) {
    const classes = classAttr.split(/\s+/);

    // En karakteristik class'ları bul (çok yaygın olanları atla)
    const specificClasses = classes.filter(cls => {
      const count = document.getElementsByClassName(cls).length;
      return count < 10; // 10'dan az elemanda bulunan class'lar daha özgün
    });

    if (specificClasses.length > 0) {
      for (let i = 1; i <= Math.min(specificClasses.length, 3); i++) {
        const classConditions = specificClasses.slice(0, i).map(cls => `contains(@class,${xpathLiteral(cls)})`);
        const testXPath = `//${tagName}[${classConditions.join(' and ')}]`;
        if (isUniqueXPath(testXPath)) {
          return testXPath;
        }
      }

      // En az bir specific class ekle
      conditions.push(`contains(@class,${xpathLiteral(specificClasses[0])})`);
    }
  }

  // Parent-child ilişkisi ile benzersizlik
  const parent = element.parentElement;
  if (parent) {
    const parentSignature = getElementSignature(parent);
    if (parentSignature) {
      const testXPath = `${parentSignature}//${tagName}`;
      if (isUniqueXPath(testXPath)) {
        return testXPath;
      }

      // Parent ile kombinasyon
      if (conditions.length > 0) {
        const testXPathCombined = `${parentSignature}//${tagName}[${conditions[0]}]`;
        if (isUniqueXPath(testXPathCombined)) {
          return testXPathCombined;
        }
      }
    }
  }

  // Sibling position ile benzersizlik
  const siblingIndex = getSiblingIndex(element);
  if (siblingIndex > 0) {
    const testXPath = `//${tagName}[${siblingIndex}]`;
    if (isUniqueXPath(testXPath)) {
      return testXPath;
    }
  }

  // Tüm koşulları birleştir
  if (conditions.length > 0) {
    const combinedXPath = `${xpath}[${conditions.slice(0, 3).join(' and ')}]`;
    if (isUniqueXPath(combinedXPath)) {
      return combinedXPath;
    }
  }

  return null; // Benzersiz XPath bulunamadı, fallback kullanılacak
}

// Element için imza oluştur (parent için kullanım)
function getElementSignature(element) {
  const tagName = element.tagName.toLowerCase();

  if (element.id) {
    return `//*[@id=${xpathLiteral(element.id)}]`;
  }

  // En karakteristik özelliği bul
  const testAttrs = ['data-testid', 'data-test', 'class'];
  for (const attr of testAttrs) {
    const value = element.getAttribute(attr);
    if (value) {
      if (attr === 'class') {
        const classes = value.trim().split(/\s+/);
        const specificClass = classes.find(cls => document.getElementsByClassName(cls).length < 5);
        if (specificClass) {
          return `//${tagName}[contains(@class,${xpathLiteral(specificClass)})]`;
        }
      } else {
        return `//${tagName}[@${attr}=${xpathLiteral(value)}]`;
      }
    }
  }

  return null;
}

// Element'in sibling index'ini bul
function getSiblingIndex(element) {
  const siblings = Array.from(element.parentElement?.children || []);
  const sameTagSiblings = siblings.filter(sibling => sibling.tagName === element.tagName);
  if (sameTagSiblings.length <= 1) return 0;

  return sameTagSiblings.indexOf(element) + 1;
}

// XPath'in benzersiz olup olmadığını kontrol et
function isUniqueXPath(xpath) {
  try {
    const result = document.evaluate(xpath, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
    return result.snapshotLength === 1;
  } catch (e) {
    return false;
  }
}

function getXPathInShadow(element, shadowRoot) {
  if (element === shadowRoot) {
    return '';
  }

  let path = '';
  let current = element;

  while (current && current !== shadowRoot) {
    let tagName = current.tagName.toLowerCase();
    let index = 1;

    // Count siblings with same tag name
    let sibling = current.previousElementSibling;
    while (sibling) {
      if (sibling.tagName.toLowerCase() === tagName) {
        index++;
      }
      sibling = sibling.previousElementSibling;
    }

    path = `/${tagName}[${index}]${path}`;
    current = current.parentElement;
  }

  return path;
}

function detectDynamicPattern(id) {
  // Common dynamic ID patterns
  const patterns = [
    // UUID patterns: abc-123-def-456
    {
      regex: /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i,
      xpath: '//*[contains(@id, "-") and string-length(@id) = 36]',
      description: 'UUID pattern'
    },

    // Timestamp patterns: element_1234567890
    {
      regex: /^(.+)_\d{10,}$/,
      xpath: (match) => `//*[starts-with(@id, ${xpathLiteral(match[1] + '_')}) and string-length(@id) > ${match[1].length + 5}]`,
      description: 'Timestamp pattern'
    },

    // Sequential numbers: button123, item456
    {
      regex: /^([a-zA-Z]+)\d+$/,
      xpath: (match) => `//*[starts-with(@id, ${xpathLiteral(match[1])}) and string-length(@id) > ${match[1].length} and substring(@id, ${match[1].length + 1}) != ""]`,
      description: 'Sequential number pattern'
    },

    // Random hash: element_abc123def
    {
      regex: /^(.+)_[a-f0-9]{6,}$/i,
      xpath: (match) => `//*[starts-with(@id, ${xpathLiteral(match[1] + '_')}) and string-length(@id) > ${match[1].length + 3}]`,
      description: 'Hash pattern'
    },

    // Date patterns: item_20231201
    {
      regex: /^(.+)_\d{8}$/,
      xpath: (match) => `//*[starts-with(@id, ${xpathLiteral(match[1] + '_')}) and string-length(@id) = ${match[1].length + 9}]`,
      description: 'Date pattern'
    },

    // React/Angular generated IDs: react-select-2-option-0
    {
      regex: /^(react-select-)\d+(-option-)\d+$/,
      xpath: (match) => `//*[starts-with(@id, ${xpathLiteral(match[1])}) and contains(@id, ${xpathLiteral(match[2])})]`,
      description: 'React Select pattern'
    }
  ];

  for (let pattern of patterns) {
    const match = id.match(pattern.regex);
    if (match) {

      if (typeof pattern.xpath === 'function') {
        return pattern.xpath(match);
      } else {
        return pattern.xpath;
      }
    }
  }

  return null;
}

function getShadowDOMInfo(element) {
  const info = {
    inShadowDOM: false,
    shadowHost: null,
    shadowRoot: null,
    shadowPath: '',
    hostPath: ''
  };

  if (element.getRootNode && element.getRootNode() !== document) {
    const rootNode = element.getRootNode();
    if (rootNode.host) {
      info.inShadowDOM = true;
      info.shadowRoot = rootNode;
      info.shadowHost = rootNode.host;
      info.shadowPath = getXPathInShadow(element, rootNode);
      info.hostPath = getXPath(rootNode.host);

      // Additional Shadow DOM info
      info.shadowMode = rootNode.mode || 'unknown';
      info.shadowHostTag = rootNode.host.tagName.toLowerCase();
      info.shadowHostId = rootNode.host.id || '';
      info.shadowHostClass = getClassAttr(rootNode.host);
    }
  }

  return info;
}

function parseLocatorObj(rawObj) {
  // If locatorObj is a code block or string, extract JSON
  if (typeof rawObj === 'string') {
    let str = rawObj.trim();
    if (str.startsWith('```json')) {
      str = str.replace(/^```json/, '').replace(/```$/, '').trim();
    } else if (str.startsWith('```')) {
      str = str.replace(/^```/, '').replace(/```$/, '').trim();
    }
    const match = str.match(/\{[\s\S]*\}/);
    if (match) {
      str = match[0];
      str = str.replace(/\r?\n/g, '').replace(/\s{2,}/g, ' ');

      try {
        return JSON.parse(str);
      } catch (e) {
        console.warn('AI locator response could not be parsed:', rawObj);
        return null;
      }
    } else {
      console.warn('AI locator response could not be parsed:', rawObj);
      return null;
    }
  }
  // If locatorObj is an object and contains a code block, parse it
  if (typeof rawObj === 'object' && rawObj !== null) {
    for (const key of Object.keys(rawObj)) {
      if (typeof rawObj[key] === 'string' && rawObj[key].includes('```json')) {
        const inner = parseLocatorObj(rawObj[key]);
        if (inner && typeof inner === 'object') {
          return inner;
        }
      }
    }
    return rawObj;
  }
  return rawObj;
}

function getMatchCount(format, locator) {
  try {
    if (!locator || typeof locator !== 'string') return 0;
    if (format === 'xpath' || format === 'unique' || format === 'text') {
      // For text, treat as XPath
      const result = document.evaluate(locator, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      return result.snapshotLength;
    } else if (format === 'id') {
      const sel = locator.startsWith('#') ? locator : `#${locator}`;
      return document.querySelectorAll(sel).length;
    } else if (format === 'class') {
      const sel = locator.startsWith('.') ? locator : `.${locator}`;
      return document.querySelectorAll(sel).length;
    } else if (format === 'cssPath') {
      // Try to use as a selector, but if it's a full path, extract the last selector
      let sel = locator.trim();
      // Try to extract the last selector after the last '>'
      if (sel.includes('>')) {
        sel = sel.split('>').pop().trim();
      }
      try {
        return document.querySelectorAll(sel).length;
      } catch (e) {
        return 0;
      }
    } else {
      return document.querySelectorAll(locator).length;
    }
  } catch (e) {
    return 0;
  }
}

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

async function clearLocatorHistory() {
  try { await chrome.storage.local.remove(HISTORY_KEY); } catch (e) { /* ignore */ }
}

function showLocatorPanel(rawLocatorObj) {

  const parsed = parseLocatorObj(rawLocatorObj);
  const locatorObj = parsed && typeof parsed === 'object' ? parsed : {};
  let panel = document.getElementById('ai-locator-panel');
  if (!panel) {
    panel = document.createElement('div');
    panel.id = 'ai-locator-panel';
    document.body.appendChild(panel);
  }
  panel._lastRawLocatorObj = rawLocatorObj;
  panel.style.display = 'block';
  const miniIcon = document.getElementById('ai-locator-mini-icon');
  if (miniIcon) miniIcon.style.display = 'none';

  // Normalise AI output: "unique" must be an array of strings, everything else a string.
  for (const key of Object.keys(locatorObj)) {
    const value = locatorObj[key];
    if (key === 'unique') {
      const list = Array.isArray(value) ? value : [value];
      locatorObj.unique = list.filter(v => typeof v === 'string' && v && v !== 'null');
      if (!locatorObj.unique.length) delete locatorObj.unique;
    } else if (value !== null && value !== undefined && typeof value !== 'string') {
      locatorObj[key] = String(value);
    }
  }

  // Theme
  let theme = getTheme();
  const isDark = theme === 'dark';
  const bg = isDark ? '#181c22' : 'white';
  const fg = isDark ? '#f3f6fa' : '#23272f';
  const subfg = isDark ? '#bfc8d1' : '#3a3a3a';
  const border = isDark ? 'none' : 'none';
  const shadow = isDark ? '0 8px 32px rgba(0,0,0,0.32), 0 1.5px 6px rgba(0,0,0,0.18)' : '0 8px 32px rgba(60,60,60,0.18), 0 1.5px 6px rgba(60,60,60,0.10)';
  const prebg = isDark ? '#23272f' : '#f6f8fa';
  const copyColor = isDark ? '#4CAF50' : '#4CAF50';
  const copiedColor = isDark ? '#7fff7f' : '#4CAF50';
  const closeBg = isDark ? '#e74c3c' : '#e74c3c';
  const closeHover = isDark ? '#c0392b' : '#c0392b';

  // Modern panel styles
  panel.style.position = 'fixed';
  panel.style.bottom = '32px';
  panel.style.right = '32px';
  panel.style.zIndex = '999999';
  panel.style.background = bg;
  panel.style.border = border;
  panel.style.borderRadius = '18px';
  panel.style.boxShadow = shadow;
  panel.style.padding = '28px 24px 20px 24px';
  panel.style.width = '480px';
  panel.style.maxWidth = '95vw';
  panel.style.minWidth = '320px';
  panel.style.maxHeight = '90vh';
  panel.style.overflowY = 'auto';
  panel.style.fontFamily = 'Inter, Arial, sans-serif';
  panel.style.color = fg;

  // Minimize button and logic
  let html = '';
  html += `<div style=\"display:flex;align-items:center;justify-content:space-between;margin-bottom:18px;\">`;
  html += `<div style=\"display:flex;align-items:center;gap:8px;\">`;
  html += `<span style=\"font-weight:700;color:${fg};font-size:1.25rem;letter-spacing:-0.5px;\">Found Locators</span>`;
  html += `<button id=\"ai-locator-history\" title=\"Copy History\" style=\"background:none;border:none;padding:2px 4px;cursor:pointer;border-radius:6px;display:flex;align-items:center;transition:background 0.15s;\"><svg width=\"18\" height=\"18\" viewBox=\"0 0 24 24\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\"><path d=\"M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8z\" fill=\"${fg}\"/><path d=\"M12.5 7H11v6l5.25 3.15.75-1.23-4.5-2.67V7z\" fill=\"${fg}\"/></svg></button>`;
  html += `<button id=\"ai-locator-select-another\" title=\"Select Another Element\" style=\"background:#4CAF50;border:none;padding:7px;cursor:pointer;border-radius:50%;box-shadow:0 2px 8px rgba(76,175,80,0.12);display:flex;align-items:center;justify-content:center;transition:background 0.15s;\"><svg width=\"22\" height=\"22\" viewBox=\"0 0 24 24\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\"><path d=\"M21 12a9 9 0 1 1-3.22-6.84\" stroke=\"#fff\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/><polyline points=\"22 2 21 8 15 7\" stroke=\"#fff\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" fill=\"none\"/></svg></button>`;
  html += `</div>`;
  html += `<span style=\"display:flex;gap:10px;align-items:center;\">`;
  html += `<button id=\"ai-locator-ask\" title="Ask AI" style="background:none;border:none;padding:2px 4px;cursor:pointer;border-radius:6px;display:flex;align-items:center;transition:background 0.15s;">` +
          `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">` +
          `<path d="M12 2C17 2 21 6 21 11C21 16 17 20 12 20C10.5 20 9.1 19.6 7.9 18.9L3 20L4.1 15.1C3.4 13.9 3 12.5 3 11C3 6 7 2 12 2Z" fill="#2196F3" stroke="#2196F3" stroke-width="0.5"/>` +
          `<circle cx="8.5" cy="10.5" r="1.5" fill="white"/>` +
          `<circle cx="15.5" cy="10.5" r="1.5" fill="white"/>` +
          `<path d="M8 14C9 15.5 10.5 16 12 16C13.5 16 15 15.5 16 14" stroke="white" stroke-width="1.5" stroke-linecap="round"/>` +
          `<path d="M12 6.5C12.8 6.5 13.5 7.2 13.5 8S12.8 9.5 12 9.5S10.5 8.8 10.5 8S11.2 6.5 12 6.5Z" fill="white"/>` +
          `<circle cx="12" cy="8" r="0.8" fill="#2196F3"/>` +
          `</svg>` +
          `</button>`;
  html += `<button id=\"ai-locator-test-case\" title="Generate Test Case" style="background:none;border:none;padding:2px 4px;cursor:pointer;border-radius:6px;display:flex;align-items:center;transition:background 0.15s;">` +
          `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">` +
          `<path d="M8 2h8c1.1 0 2 .9 2 2v1H6V4c0-1.1.9-2 2-2z" fill="#4CAF50"/>` +
          `<path d="M7 7h10v13c0 1.1-.9 2-2 2H9c-1.1 0-2-.9-2-2V7z" fill="#4CAF50"/>` +
          `<circle cx="12" cy="11" r="1.5" fill="#81C784"/>` +
          `<circle cx="10" cy="14" r="1" fill="#81C784"/>` +
          `<circle cx="14" cy="16" r="1" fill="#81C784"/>` +
          `<circle cx="12" cy="18" r="0.8" fill="#81C784"/>` +
          `<path d="M9 8h6v0.5H9V8z" fill="white"/>` +
          `</svg>` +
          `</button>`;
  html += `<button id=\"ai-locator-minimize\" title=\"Minimize\" style=\"background:none;border:none;padding:4px;cursor:pointer;border-radius:6px;transition:background 0.15s;display:flex;align-items:center;justify-content:center;\"><svg width=\"20\" height=\"20\" viewBox=\"0 0 20 20\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\"><rect x=\"5\" y=\"9\" width=\"10\" height=\"2\" rx=\"1\" fill=\"${fg}\"/></svg></button>`;
  html += `<button id=\"ai-locator-close\" title=\"Close\" style=\"background:none;border:none;padding:4px;cursor:pointer;border-radius:6px;transition:background 0.15s;display:flex;align-items:center;justify-content:center;\"><svg width=\"20\" height=\"20\" viewBox=\"0 0 20 20\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\"><path d=\"M15 5L5 15M5 5l10 10\" stroke=\"${fg}\" stroke-width=\"2\" stroke-linecap=\"round\"/></svg></button>`;
  html += `</span></div>`;
  const formatNames = {
    css: 'CSS Selector',
    xpath: 'XPath',
    id: 'ID',
    class: 'Class',
    name: 'Name',
    unique: 'Unique XPath',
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
  let found = false;
  // Determine the recommended locator key (priority order)
  const recommendationOrder = [
    'unique', 'css', 'id', 'xpath', 'dataTestId', 'ariaLabel', 'name', 'class', 'cssPath', 'text', 'nameAttr', 'nthChild', 'role', 'sibling', 'customAttr'
  ];
  let recommendedKey = null;
  for (const key of recommendationOrder) {
    if (locatorObj && locatorObj[key] && locatorObj[key] !== 'null' && locatorObj[key] !== null) {
      recommendedKey = key;
      break;
    }
  }
  for (const key of Object.keys(formatNames)) {
    if (locatorObj[key] && locatorObj[key] !== 'null' && locatorObj[key] !== null) {
      found = true;

      if (key === 'unique' && Array.isArray(locatorObj[key])) {
        locatorObj[key].forEach((val, idx) => {
          const matchCount = getMatchCount('xpath', val);
          html += `
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:2px;">
              <span style="font-weight:600;color:${subfg};min-width:120px;">Unique XPath ${idx + 1}</span>
              <button id="ai-locator-copy-unique-${idx}" title="Copy" style="background:none;border:none;cursor:pointer;padding:0;margin:0;display:flex;align-items:center;">
                <svg xmlns='http://www.w3.org/2000/svg' width='20' height='20' viewBox='0 0 24 24' fill='none' stroke='${copyColor}' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><rect x='9' y='9' width='13' height='13' rx='2' ry='2'></rect><path d='M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'></path></svg>
              </button>
              <span style="color:#888;font-size:13px;">(${matchCount})</span>
              <span id="ai-locator-msg-unique-${idx}" style="display:none;margin-left:8px;color:${copiedColor};font-weight:600;font-size:13px;">Copied!</span>
            </div>
            <pre id="ai-locator-text-unique-${idx}" style="margin:0 0 14px 0;color:${fg};font-size:15px;font-weight:500;background:${prebg};border-radius:8px;padding:8px 12px;white-space:pre-wrap;overflow-x:auto;">${escapeHtml(val)}</pre>
          `;
        });
      } else {
        const matchCount = getMatchCount(key, locatorObj[key]);

        // Enhanced badge detection
        const locatorValue = locatorObj[key] || '';

        // Check if this is a dynamic pattern (more comprehensive)
        const isDynamic = locatorValue.includes('starts-with') ||
                         locatorValue.includes('contains') ||
                         locatorValue.includes('string-length') ||
                         locatorValue.includes('substring') ||
                         /\[starts-with\(/.test(locatorValue) ||
                         /\[contains\(/.test(locatorValue);

        // Check if this is a shadow DOM locator
        const isShadow = locatorValue.includes('shadow-root') ||
                        locatorValue.includes('//shadow') ||
                        locatorValue.includes('::shadow');

        // Check if this is a recommended locator (ID-based)
        const isRecommended = key === 'id' && locatorValue && !locatorValue.includes('null');

        // Check if this is a stable locator
        const isStable = (key === 'dataTestId' || key === 'ariaLabel') && locatorValue && !locatorValue.includes('null');

        // Generate badges
        let badges = [];
        if (isDynamic) {
          badges.push(`<span style="background:#FF9800;color:#fff;padding:2px 6px;border-radius:4px;font-size:0.7rem;">DYNAMIC</span>`);
        }
        if (isShadow) {
          badges.push(`<span style="background:#9C27B0;color:#fff;padding:2px 6px;border-radius:4px;font-size:0.7rem;">SHADOW</span>`);
        }
        if (isRecommended) {
          badges.push(`<span style="background:#4CAF50;color:#fff;padding:2px 6px;border-radius:4px;font-size:0.7rem;">BEST</span>`);
        }
        if (isStable) {
          badges.push(`<span style="background:#2196F3;color:#fff;padding:2px 6px;border-radius:4px;font-size:0.7rem;">STABLE</span>`);
        }

        const allBadges = badges.join('');

        html += `
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:2px;">
            <div style="display:flex;align-items:center;gap:8px;">
              <span style="font-weight:600;color:${subfg};min-width:120px;">${formatNames[key]}</span>
              <button id="ai-locator-copy-${key}" title="Copy" style="background:none;border:none;cursor:pointer;padding:0;margin:0;display:flex;align-items:center;">
                <svg xmlns='http://www.w3.org/2000/svg' width='20' height='20' viewBox='0 0 24 24' fill='none' stroke='${copyColor}' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><rect x='9' y='9' width='13' height='13' rx='2' ry='2'></rect><path d='M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'></path></svg>
              </button>
              <span style="color:#888;font-size:13px;">(${matchCount})</span>
              <span id="ai-locator-msg-${key}" style="display:none;margin-left:8px;color:${copiedColor};font-weight:600;font-size:13px;">Copied!</span>
            </div>
            <div style="display:flex;align-items:center;gap:4px;">
              ${allBadges}
            </div>
          </div>
          <pre id="ai-locator-text-${key}" style="margin:0 0 14px 0;color:${fg};font-size:15px;font-weight:500;background:${prebg};border-radius:8px;padding:8px 12px;white-space:pre-wrap;overflow-x:auto;">${escapeHtml(locatorObj[key])}</pre>
        `;
      }
    }
  }
  if (!found) {
    html += `<div style=\"color:#e74c3c;\">No locator found or AI response could not be parsed.</div>`;
  }
  // Remove large buttons from the bottom
  panel.innerHTML = html;

  {
    for (const key of Object.keys(formatNames)) {
      if (locatorObj[key] && locatorObj[key] !== 'null' && locatorObj[key] !== null) {
        if (key === 'unique' && Array.isArray(locatorObj[key])) {
          locatorObj[key].forEach((val, idx) => {
            document.getElementById(`ai-locator-copy-unique-${idx}`).onclick = async () => {
              try {
                await navigator.clipboard.writeText(val);
                saveLocatorToHistory('unique', val);
                const msg = document.getElementById(`ai-locator-msg-unique-${idx}`);
                msg.style.display = 'inline';
                setTimeout(() => { msg.style.display = 'none'; }, 1500);
              } catch (e) {
                alert('Copy failed!');
              }
            };
          });
        } else {
          document.getElementById(`ai-locator-copy-${key}`).onclick = async () => {
            try {
              await navigator.clipboard.writeText(locatorObj[key]);
              saveLocatorToHistory(key, locatorObj[key]);
              const msg = document.getElementById(`ai-locator-msg-${key}`);
              msg.style.display = 'inline';
              setTimeout(() => { msg.style.display = 'none'; }, 1500);
            } catch (e) {
              alert('Copy failed!');
            }
          };
        }
      }
    }
  }
  // Add event for select another element
  document.getElementById('ai-locator-select-another').onclick = () => {
    startElementSelection();
    panel.remove();
  };
  document.getElementById('ai-locator-close').onclick = () => {
    panel.remove();
  };
  // Add event for minimize
  document.getElementById('ai-locator-minimize').onclick = () => {
    panel.style.display = 'none';
    let icon = document.getElementById('ai-locator-mini-icon');
    if (!icon) {
      icon = document.createElement('div');
      icon.id = 'ai-locator-mini-icon';
      icon.title = 'Show Locator Panel';
      icon.style.position = 'fixed';
      icon.style.bottom = '32px';
      icon.style.right = '32px';
      icon.style.zIndex = '999999';
      icon.style.width = '54px';
      icon.style.height = '54px';
      icon.style.background = '#4CAF50';
      icon.style.borderRadius = '50%';
      icon.style.boxShadow = '0 2px 8px rgba(76,175,80,0.18)';
      icon.style.display = 'flex';
      icon.style.alignItems = 'center';
      icon.style.justifyContent = 'center';
      icon.style.cursor = 'pointer';
      icon.innerHTML = `<svg width=\"28\" height=\"28\" viewBox=\"0 0 24 24\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\"><rect x=\"3\" y=\"7\" width=\"14\" height=\"14\" rx=\"3\" stroke=\"#fff\" stroke-width=\"2\"/><rect x=\"7\" y=\"3\" width=\"14\" height=\"14\" rx=\"3\" stroke=\"#fff\" stroke-width=\"2\"/></svg>`;
      document.body.appendChild(icon);
    } else {
      icon.style.display = 'flex';
    }
    icon.onclick = () => {
      panel.style.display = 'block';
      icon.style.display = 'none';
    };
  };
  // Add event for history
  document.getElementById('ai-locator-history').onclick = async () => {
    let popup = document.getElementById('ai-locator-history-popup');
    if (popup) { popup.remove(); return; }
    popup = document.createElement('div');
    popup.id = 'ai-locator-history-popup';
    popup.style.position = 'fixed';
    popup.style.bottom = '90px';
    popup.style.right = '32px';
    popup.style.zIndex = '1000000';
    popup.style.background = '#fff';
    popup.style.color = '#23272f';
    popup.style.borderRadius = '12px';
    popup.style.boxShadow = '0 4px 16px rgba(60,60,60,0.18)';
    popup.style.padding = '14px 12px 10px 12px';
    popup.style.minWidth = '340px';
    popup.style.maxWidth = '480px';
    popup.style.maxHeight = '320px';
    popup.style.overflowY = 'auto';
    if (getTheme() === 'dark') {
      popup.style.background = '#23272f';
      popup.style.color = '#f3f6fa';
      popup.style.boxShadow = '0 4px 16px rgba(0,0,0,0.32)';
    }
    const header =
      '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">' +
      '<span style="font-weight:700;font-size:1.08rem;">Copy History</span>' +
      '<button id="ai-locator-history-clear" title="Clear History" style="background:none;border:none;padding:2px 4px;cursor:pointer;border-radius:6px;display:flex;align-items:center;transition:background 0.15s;">' +
      '<svg width="18" height="18" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg"><rect x="4" y="7" width="12" height="9" rx="2" stroke="#e74c3c" stroke-width="2"/><path d="M8 9v4M12 9v4" stroke="#e74c3c" stroke-width="2" stroke-linecap="round"/><path d="M6 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" stroke="#e74c3c" stroke-width="2"/></svg>' +
      '</button></div>';
    const emptyMessage = '<div style="color:#888;font-size:15px;">No history yet.</div>';

    const history = await getLocatorHistory();
    if (!history.length) {
      popup.innerHTML = header + emptyMessage;
    } else {
      popup.innerHTML = header + history.map((h, i) => `<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">
        <span style="font-size:13px;color:#4CAF50;font-weight:600;min-width:60px;">${escapeHtml(h.type)}</span>
        <pre style="margin:0;padding:4px 8px;border-radius:6px;background:${getTheme()==='dark'?'#181c22':'#f6f8fa'};color:inherit;max-width:160px;overflow-x:auto;display:inline-block;">${escapeHtml(h.value)}</pre>
        <button class="ai-locator-history-copy" data-idx="${i}" style="background:none;border:none;cursor:pointer;padding:0;margin:0;display:flex;align-items:center;" title="Copy"><svg xmlns='http://www.w3.org/2000/svg' width='18' height='18' viewBox='0 0 24 24' fill='none' stroke='#4CAF50' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><rect x='9' y='9' width='13' height='13' rx='2' ry='2'></rect><path d='M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'></path></svg></button>
        <span class="ai-locator-history-copied" style="display:none;margin-left:6px;color:#7fff7f;font-weight:600;font-size:13px;">Copied!</span>
      </div>`).join('');
    }
    document.body.appendChild(popup);
    // Copy event
    popup.querySelectorAll('.ai-locator-history-copy').forEach(btn => {
      btn.onclick = async () => {
        const h = history[Number(btn.getAttribute('data-idx'))];
        if (!h) return;
        try {
          await navigator.clipboard.writeText(h.value);
          btn.nextElementSibling.style.display = 'inline';
          setTimeout(() => { btn.nextElementSibling.style.display = 'none'; }, 1500);
        } catch (e) { alert('Copy failed!'); }
      };
    });
    // Clear history (delegated, so it keeps working after re-render)
    popup.addEventListener('click', async (ev) => {
      if (ev.target.closest && ev.target.closest('#ai-locator-history-clear')) {
        await clearLocatorHistory();
        popup.innerHTML = header + emptyMessage;
      }
    });
    // Close popup on outside click
    setTimeout(() => {
      function closePopup(ev) {
        if (!popup.contains(ev.target) && ev.target.id !== 'ai-locator-history') {
          popup.remove();
          document.removeEventListener('mousedown', closePopup);
        }
      }
      document.addEventListener('mousedown', closePopup);
    }, 100);
  };
  // Add event for Test Case generation
  document.getElementById('ai-locator-test-case').onclick = () => {
    let popup = document.getElementById('ai-locator-test-case-popup');
    if (popup) { popup.remove(); return; }

    popup = document.createElement('div');
    popup.id = 'ai-locator-test-case-popup';
    popup.style.position = 'fixed';
    popup.style.bottom = '90px';
    popup.style.right = '32px';
    popup.style.zIndex = '1000000';
    popup.style.background = '#fff';
    popup.style.color = '#23272f';
    popup.style.borderRadius = '12px';
    popup.style.boxShadow = '0 4px 16px rgba(60,60,60,0.18)';
    popup.style.padding = '18px 16px 14px 16px';
    popup.style.minWidth = '420px';
    popup.style.maxWidth = '550px';
    if (getTheme() === 'dark') {
      popup.style.background = '#23272f';
      popup.style.color = '#f3f6fa';
      popup.style.boxShadow = '0 4px 16px rgba(0,0,0,0.32)';
    }

    popup.innerHTML = `
      <div style="font-weight:700;font-size:1.08rem;margin-bottom:12px;">🧪 Generate Test Case</div>
      <div style="margin-bottom:12px;font-size:14px;color:#666;">Select test framework and get automation code for this element:</div>
      <select id="ai-locator-test-framework" style="width:100%;padding:8px;border:1px solid #ddd;border-radius:6px;margin-bottom:12px;background:${getTheme()==='dark'?'#181c22':'#fff'};color:${getTheme()==='dark'?'#f3f6fa':'#23272f'};">
        <option value="selenium-python">Selenium (Python)</option>
        <option value="selenium-java">Selenium (Java)</option>
        <option value="playwright-js">Playwright (JavaScript)</option>
        <option value="playwright-python">Playwright (Python)</option>
        <option value="cypress">Cypress</option>
        <option value="webdriverio">WebDriverIO</option>
      </select>
      <div style="display:flex;gap:8px;">
        <button id="ai-locator-test-generate" style="flex:1;padding:10px;background:#4CAF50;color:#fff;border:none;border-radius:8px;cursor:pointer;font-weight:600;">Generate Test Code</button>
        <button id="ai-locator-test-cancel" style="padding:10px 16px;background:#e0e0e0;color:#333;border:none;border-radius:8px;cursor:pointer;">Cancel</button>
      </div>
      <div id="ai-locator-test-result" style="margin-top:12px;display:none;"></div>
    `;

    document.body.appendChild(popup);

    document.getElementById('ai-locator-test-cancel').onclick = () => popup.remove();
    document.getElementById('ai-locator-test-generate').onclick = async () => {
      const framework = document.getElementById('ai-locator-test-framework').value;
      const generateBtn = document.getElementById('ai-locator-test-generate');
      const resultDiv = document.getElementById('ai-locator-test-result');

      generateBtn.textContent = 'Generating...';
      generateBtn.disabled = true;

              try {
          // Prepare element info for test case generation
          const asString = v => (typeof v === 'string' ? v : '');

          const elementInfo = {
            tag: (lastSelectedElementInfo && lastSelectedElementInfo.tagName) || 'element',
            text: ((lastSelectedElementInfo && lastSelectedElementInfo.text) || '').substring(0, 200),
            locators: {
              id: asString(locatorObj.id),
              xpath: asString(locatorObj.xpath),
              css: asString(locatorObj.css),
              class: asString(locatorObj.class)
            }
          };

        const response = await chrome.runtime.sendMessage({
          action: 'generateTestCase',
          framework: framework,
          elementInfo: elementInfo
        });

        if (!response || response.error) {
          resultDiv.innerHTML = `<div style="color:#e74c3c;padding:8px;background:${getTheme()==='dark'?'#311b1b':'#ffebee'};border-radius:6px;">Error: ${escapeHtml(response ? response.error : 'No response')}</div>`;
                  } else {
            // Clean and format the test code
            let cleanCode = String(response.result || '')
              .replace(/```[\w]*\n?/g, '') // Remove code block markers
              .replace(/```$/g, '')
              .replace(/Key improvements and explanations:[\s\S]*$/i, '') // Remove explanation text
              .replace(/\*\*[^*]*\*\*[\s\S]*$/i, '') // Remove any remaining explanation starting with **
              .replace(/^[\s\S]*?(?=import|package|from|describe|it\(|test\(|def |public class)/i, '') // Keep only code starting from imports/package/class
              .trim();

            resultDiv.innerHTML = `
              <div style="background:${getTheme()==='dark'?'#2d3748':'#ffffff'};padding:20px;border-radius:12px;max-height:500px;overflow-y:auto;border:1px solid ${getTheme()==='dark'?'#4a5568':'#e2e8f0'};">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:16px;">
                  <div style="font-weight:600;color:#4CAF50;font-size:16px;">🧪 Test Code</div>
                  <div style="background:${getTheme()==='dark'?'#4a5568':'#e2e8f0'};color:${getTheme()==='dark'?'#e2e8f0':'#4a5568'};padding:4px 8px;border-radius:12px;font-size:11px;font-weight:500;">${framework.toUpperCase()}</div>
                </div>
                <div style="background:${getTheme()==='dark'?'#1a202c':'#f8fafc'};border:1px solid ${getTheme()==='dark'?'#2d3748':'#e2e8f0'};border-radius:8px;overflow:hidden;">
                  <div style="background:${getTheme()==='dark'?'#2d3748':'#f1f5f9'};padding:8px 12px;border-bottom:1px solid ${getTheme()==='dark'?'#4a5568':'#e2e8f0'};font-size:12px;font-weight:500;color:${getTheme()==='dark'?'#a0aec0':'#64748b'};">
                    📄 Generated Test Code
                  </div>
                  <pre style="margin:0;padding:16px;font-family:'Fira Code', 'JetBrains Mono', 'Consolas', monospace;font-size:12px;line-height:1.4;color:${getTheme()==='dark'?'#e2e8f0':'#1e293b'};overflow-x:auto;white-space:pre-wrap;word-wrap:break-word;">${escapeHtml(cleanCode)}</pre>
                </div>
                <div style="display:flex;gap:10px;margin-top:16px;padding-top:16px;border-top:1px solid ${getTheme()==='dark'?'#4a5568':'#e2e8f0'};">
                  <button id="ai-locator-test-copy" style="padding:10px 20px;background:#4CAF50;color:#fff;border:none;border-radius:8px;cursor:pointer;font-size:14px;font-weight:600;display:flex;align-items:center;gap:6px;transition:background 0.2s;">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" stroke="currentColor" stroke-width="2" fill="none"/>
                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" stroke="currentColor" stroke-width="2" fill="none"/>
                    </svg>
                    Copy Code
                  </button>
                  <button id="ai-locator-test-download" style="padding:10px 20px;background:#2196F3;color:#fff;border:none;border-radius:8px;cursor:pointer;font-size:14px;font-weight:600;display:flex;align-items:center;gap:6px;transition:background 0.2s;">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                      <polyline points="7,10 12,15 17,10" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                      <line x1="12" y1="15" x2="12" y2="3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
                    </svg>
                    Download
                  </button>
                  <button id="ai-locator-test-expand" style="padding:10px 20px;background:#6B7280;color:#fff;border:none;border-radius:8px;cursor:pointer;font-size:14px;font-weight:600;display:flex;align-items:center;gap:6px;transition:background 0.2s;">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <polyline points="15,3 21,3 21,9" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                      <polyline points="9,21 3,21 3,15" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                      <line x1="21" y1="3" x2="14" y2="10" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                      <line x1="3" y1="21" x2="10" y2="14" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                    </svg>
                    Expand
                  </button>
                </div>
              </div>
            `;

          // Copy functionality
          document.getElementById('ai-locator-test-copy').onclick = async () => {
            try {
              await navigator.clipboard.writeText(cleanCode);
              const btn = document.getElementById('ai-locator-test-copy');
              btn.innerHTML = `
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                  <polyline points="20,6 9,17 4,12" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
                Copied!
              `;
              btn.style.background = '#10B981';
              setTimeout(() => {
                btn.innerHTML = `
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2" stroke="currentColor" stroke-width="2" fill="none"/>
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" stroke="currentColor" stroke-width="2" fill="none"/>
                  </svg>
                  Copy Code
                `;
                btn.style.background = '#4CAF50';
              }, 2000);
            } catch (e) { alert('Copy failed!'); }
          };

          // Download functionality
          document.getElementById('ai-locator-test-download').onclick = () => {
            const fileExtensions = {
              'selenium-python': 'py',
              'selenium-java': 'java',
              'playwright-js': 'js',
              'playwright-python': 'py',
              'cypress': 'js',
              'webdriverio': 'js'
            };

            const extension = fileExtensions[framework] || 'txt';
            const filename = `test_case_${Date.now()}.${extension}`;

            const blob = new Blob([cleanCode], { type: 'text/plain' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
          };

          // Expand functionality
          document.getElementById('ai-locator-test-expand').onclick = () => {
            const expandedPopup = document.createElement('div');
            expandedPopup.id = 'ai-locator-test-expanded';
            expandedPopup.style.position = 'fixed';
            expandedPopup.style.top = '20px';
            expandedPopup.style.left = '20px';
            expandedPopup.style.right = '20px';
            expandedPopup.style.bottom = '20px';
            expandedPopup.style.zIndex = '1000001';
            expandedPopup.style.background = getTheme() === 'dark' ? '#1a202c' : '#ffffff';
            expandedPopup.style.borderRadius = '12px';
            expandedPopup.style.boxShadow = '0 8px 32px rgba(0,0,0,0.3)';
            expandedPopup.style.border = `1px solid ${getTheme() === 'dark' ? '#4a5568' : '#e2e8f0'}`;
            expandedPopup.style.display = 'flex';
            expandedPopup.style.flexDirection = 'column';

            expandedPopup.innerHTML = `
              <div style="display:flex;align-items:center;justify-content:space-between;padding:20px;border-bottom:1px solid ${getTheme()==='dark'?'#4a5568':'#e2e8f0'};">
                <div style="display:flex;align-items:center;gap:12px;">
                  <div style="font-weight:600;color:#4CAF50;font-size:18px;">🧪 Test Code</div>
                  <div style="background:${getTheme()==='dark'?'#4a5568':'#e2e8f0'};color:${getTheme()==='dark'?'#e2e8f0':'#4a5568'};padding:6px 12px;border-radius:12px;font-size:12px;font-weight:500;">${framework.toUpperCase()}</div>
                </div>
                <button id="ai-locator-test-close-expanded" style="padding:8px;background:transparent;border:none;cursor:pointer;border-radius:6px;color:${getTheme()==='dark'?'#a0aec0':'#64748b'};transition:background 0.2s;" onmouseover="this.style.background='${getTheme()==='dark'?'#4a5568':'#f1f5f9'}'" onmouseout="this.style.background='transparent'">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <line x1="18" y1="6" x2="6" y2="18" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                    <line x1="6" y1="6" x2="18" y2="18" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                  </svg>
                </button>
              </div>
              <div style="flex:1;overflow:hidden;display:flex;flex-direction:column;">
                <div style="background:${getTheme()==='dark'?'#2d3748':'#f1f5f9'};padding:12px 20px;border-bottom:1px solid ${getTheme()==='dark'?'#4a5568':'#e2e8f0'};font-size:14px;font-weight:500;color:${getTheme()==='dark'?'#a0aec0':'#64748b'};">
                  📄 Generated Test Code - Full View
                </div>
                                  <pre style="flex:1;margin:0;padding:20px;font-family:'Fira Code', 'JetBrains Mono', 'Consolas', monospace;font-size:13px;line-height:1.5;color:${getTheme()==='dark'?'#e2e8f0':'#1e293b'};overflow:auto;white-space:pre-wrap;word-wrap:break-word;background:${getTheme()==='dark'?'#1a202c':'#ffffff'};">${escapeHtml(cleanCode)}</pre>
              </div>
              <div style="display:flex;gap:12px;padding:20px;border-top:1px solid ${getTheme()==='dark'?'#4a5568':'#e2e8f0'};">
                <button id="ai-locator-test-copy-expanded" style="padding:12px 24px;background:#4CAF50;color:#fff;border:none;border-radius:8px;cursor:pointer;font-size:14px;font-weight:600;display:flex;align-items:center;gap:8px;transition:background 0.2s;">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2" stroke="currentColor" stroke-width="2" fill="none"/>
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" stroke="currentColor" stroke-width="2" fill="none"/>
                  </svg>
                  Copy Code
                </button>
                <button id="ai-locator-test-download-expanded" style="padding:12px 24px;background:#2196F3;color:#fff;border:none;border-radius:8px;cursor:pointer;font-size:14px;font-weight:600;display:flex;align-items:center;gap:8px;transition:background 0.2s;">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                    <polyline points="7,10 12,15 17,10" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                    <line x1="12" y1="15" x2="12" y2="3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
                  </svg>
                  Download
                </button>
              </div>
            `;

            document.body.appendChild(expandedPopup);

            // Close expanded view
            document.getElementById('ai-locator-test-close-expanded').onclick = () => {
              expandedPopup.remove();
            };

            // Copy in expanded view
            document.getElementById('ai-locator-test-copy-expanded').onclick = async () => {
              try {
                await navigator.clipboard.writeText(cleanCode);
                const btn = document.getElementById('ai-locator-test-copy-expanded');
                btn.innerHTML = `
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <polyline points="20,6 9,17 4,12" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                  </svg>
                  Copied!
                `;
                btn.style.background = '#10B981';
                setTimeout(() => {
                  btn.innerHTML = `
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" stroke="currentColor" stroke-width="2" fill="none"/>
                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" stroke="currentColor" stroke-width="2" fill="none"/>
                    </svg>
                    Copy Code
                  `;
                  btn.style.background = '#4CAF50';
                }, 2000);
              } catch (e) { alert('Copy failed!'); }
            };

            // Download in expanded view
            document.getElementById('ai-locator-test-download-expanded').onclick = () => {
              const fileExtensions = {
                'selenium-python': 'py',
                'selenium-java': 'java',
                'playwright-js': 'js',
                'playwright-python': 'py',
                'cypress': 'js',
                'webdriverio': 'js'
              };

              const extension = fileExtensions[framework] || 'txt';
              const filename = `test_case_${Date.now()}.${extension}`;

              const blob = new Blob([cleanCode], { type: 'text/plain' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = filename;
              document.body.appendChild(a);
              a.click();
              document.body.removeChild(a);
              URL.revokeObjectURL(url);
            };
          };
        }
        resultDiv.style.display = 'block';
      } catch (error) {
        resultDiv.innerHTML = `<div style="color:#e74c3c;padding:8px;background:${getTheme()==='dark'?'#311b1b':'#ffebee'};border-radius:6px;">Error: ${escapeHtml(error.message)}</div>`;
        resultDiv.style.display = 'block';
      }

      generateBtn.textContent = 'Generate Test Code';
      generateBtn.disabled = false;
    };

    // Close popup on outside click
    setTimeout(() => {
      function closePopup(ev) {
        if (!popup.contains(ev.target) && ev.target.id !== 'ai-locator-test-case') {
          popup.remove();
          document.removeEventListener('mousedown', closePopup);
        }
      }
      document.addEventListener('mousedown', closePopup);
    }, 100);
  };
  // Add event for Ask AI
  document.getElementById('ai-locator-ask').onclick = () => {
    let popup = document.getElementById('ai-locator-ask-popup');
    if (popup) { popup.remove(); return; }
    popup = document.createElement('div');
    popup.id = 'ai-locator-ask-popup';
    popup.style.position = 'fixed';
    popup.style.bottom = '90px';
    popup.style.right = '32px';
    popup.style.zIndex = '1000000';
    popup.style.background = '#fff';
    popup.style.color = '#23272f';
    popup.style.borderRadius = '12px';
    popup.style.boxShadow = '0 4px 16px rgba(60,60,60,0.18)';
    popup.style.padding = '18px 16px 14px 16px';
    popup.style.minWidth = '380px';
    popup.style.maxWidth = '500px';
    if (getTheme() === 'dark') {
      popup.style.background = '#23272f';
      popup.style.color = '#f3f6fa';
      popup.style.boxShadow = '0 4px 16px rgba(0,0,0,0.32)';
    }
    popup.innerHTML = `
      <div style="font-weight:700;font-size:1.08rem;margin-bottom:12px;">Ask AI</div>
      <textarea id="ai-locator-ask-input" placeholder="Example: Give me the most reliable XPath for the Add to Cart button" style="width:100%;height:80px;padding:10px;border:1px solid #ddd;border-radius:8px;font-size:14px;resize:vertical;background:${getTheme()==='dark'?'#181c22':'#fff'};color:${getTheme()==='dark'?'#f3f6fa':'#23272f'};"></textarea>
      <div style="display:flex;gap:8px;margin-top:12px;">
        <button id="ai-locator-ask-send" style="flex:1;padding:10px;background:#2196F3;color:#fff;border:none;border-radius:8px;cursor:pointer;font-weight:600;">Ask AI</button>
        <button id="ai-locator-ask-cancel" style="padding:10px 16px;background:#e0e0e0;color:#333;border:none;border-radius:8px;cursor:pointer;">Cancel</button>
      </div>
      <div id="ai-locator-ask-result" style="margin-top:12px;display:none;"></div>
    `;
    document.body.appendChild(popup);

    document.getElementById('ai-locator-ask-cancel').onclick = () => popup.remove();
    document.getElementById('ai-locator-ask-send').onclick = async () => {
      const input = document.getElementById('ai-locator-ask-input').value.trim();
      if (!input) return;

      const sendBtn = document.getElementById('ai-locator-ask-send');
      const resultDiv = document.getElementById('ai-locator-ask-result');
      sendBtn.textContent = 'Processing...';
      sendBtn.disabled = true;

      try {
        // Gather page context for AI
        // Only send what the prompt needs: no query string/hash (may contain tokens), no raw HTML.
        const pageContext = {
          url: window.location.origin + window.location.pathname,
          title: document.title,
          elements: Array.from(document.querySelectorAll('button, a, input[type="submit"], input[type="button"], [role="button"], .btn, [class*="button"], [class*="btn"]')).slice(0, 50).map(el => ({
            tag: el.tagName.toLowerCase(),
            id: el.id || '',
            class: getClassAttr(el),
            text: el.textContent?.trim().substring(0, 100) || '',
            xpath: getElementXPath(el),
            cssSelector: getElementCSSSelector(el)
          }))
        };

        const response = await chrome.runtime.sendMessage({
          action: 'askAI',
          request: input,
          pageInfo: pageContext
        });

        if (!response || response.error) {
          resultDiv.innerHTML = `<div style="color:#e74c3c;padding:8px;background:${getTheme()==='dark'?'#311b1b':'#ffebee'};border-radius:6px;">Error: ${escapeHtml(response ? response.error : 'No response')}</div>`;
        } else {
          // Escape the AI response first, then apply a tiny markdown subset.
          const codeBlocks = [];
          let cleanResponse = escapeHtml(String(response.result || ''))
            .replace(/```[\s\S]*?```/g, (match) => {
              const code = match.replace(/```\w*\n?/, '').replace(/```$/, '');
              codeBlocks.push(`<pre style="background:${getTheme()==='dark'?'#1a202c':'#f7fafc'};color:${getTheme()==='dark'?'#e2e8f0':'#2d3748'};padding:12px;border-radius:6px;overflow-x:auto;font-family:monospace;margin:8px 0;border:1px solid ${getTheme()==='dark'?'#4a5568':'#e2e8f0'};">${code}</pre>`);
              return `@@CODEBLOCK${codeBlocks.length - 1}@@`;
            }) // Code blocks (kept aside so the other rules don't touch them)
            .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>') // Bold text
            .replace(/\*(.*?)\*/g, '<em>$1</em>') // Italic text
            .replace(/`(.*?)`/g, `<code style="background:${getTheme()==='dark'?'#4a5568':'#e2e8f0'};color:${getTheme()==='dark'?'#68d391':'#2d3748'};padding:2px 6px;border-radius:4px;font-family:monospace;font-size:13px;">$1</code>`) // Inline code
            .replace(/^([A-Z][A-Z\s]+):$/gm, '<div style="font-weight:600;color:#2196F3;margin:12px 0 6px 0;font-size:15px;">$1:</div>') // Section headers
            .replace(/^•\s/gm, '') // Remove bullet points
            .replace(/^-\s/gm, '') // Remove dashes
            .replace(/^\d+\.\s/gm, '') // Remove numbered lists
            .replace(/\n\n/g, '<br><br>') // Double line breaks
            .replace(/\n/g, '<br>') // Single line breaks
            .replace(/@@CODEBLOCK(\d+)@@/g, (m, i) => codeBlocks[Number(i)]);

          resultDiv.innerHTML = `
            <div style="background:${getTheme()==='dark'?'#2d3748':'#ffffff'};padding:16px;border-radius:8px;max-height:350px;overflow-y:auto;border:1px solid ${getTheme()==='dark'?'#4a5568':'#e2e8f0'};">
              <div style="font-weight:600;margin-bottom:12px;color:#2196F3;font-size:14px;">🤖 AI Response:</div>
              <div style="margin:0;font-size:14px;line-height:1.6;font-family:Inter,Arial,sans-serif;color:${getTheme()==='dark'?'#e2e8f0':'#2d3748'};">${cleanResponse.substring(0, 1500)}${cleanResponse.length > 1500 ? '...' : ''}</div>
              <div style="display:flex;gap:8px;margin-top:16px;padding-top:12px;border-top:1px solid ${getTheme()==='dark'?'#4a5568':'#e2e8f0'};">
                <button id="ai-locator-ask-copy" style="padding:8px 16px;background:#4CAF50;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:13px;font-weight:500;">📋 Copy Result</button>
                ${cleanResponse.length > 1500 ? '<button id="ai-locator-ask-full" style="padding:8px 16px;background:#2196F3;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:13px;font-weight:500;">📄 Show Full</button>' : ''}
                <button id="ai-locator-ask-expand" style="padding:8px 16px;background:#6B7280;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:13px;font-weight:500;display:flex;align-items:center;gap:4px;">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <polyline points="15,3 21,3 21,9" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                    <polyline points="9,21 3,21 3,15" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                    <line x1="21" y1="3" x2="14" y2="10" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                    <line x1="3" y1="21" x2="10" y2="14" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                  </svg>
                  Expand
                </button>
              </div>
            </div>
          `;
          document.getElementById('ai-locator-ask-copy').onclick = async () => {
            try {
              await navigator.clipboard.writeText(response.result);
              document.getElementById('ai-locator-ask-copy').innerHTML = '✅ Copied!';
              setTimeout(() => { document.getElementById('ai-locator-ask-copy').innerHTML = '📋 Copy Result'; }, 2000);
            } catch (e) { alert('Copy failed!'); }
          };

          // Ask AI Expand functionality
          document.getElementById('ai-locator-ask-expand').onclick = () => {
            const expandedPopup = document.createElement('div');
            expandedPopup.id = 'ai-locator-ask-expanded';
            expandedPopup.style.position = 'fixed';
            expandedPopup.style.top = '20px';
            expandedPopup.style.left = '20px';
            expandedPopup.style.right = '20px';
            expandedPopup.style.bottom = '20px';
            expandedPopup.style.zIndex = '1000001';
            expandedPopup.style.background = getTheme() === 'dark' ? '#1a202c' : '#ffffff';
            expandedPopup.style.borderRadius = '12px';
            expandedPopup.style.boxShadow = '0 8px 32px rgba(0,0,0,0.3)';
            expandedPopup.style.border = `1px solid ${getTheme() === 'dark' ? '#4a5568' : '#e2e8f0'}`;
            expandedPopup.style.display = 'flex';
            expandedPopup.style.flexDirection = 'column';

            expandedPopup.innerHTML = `
              <div style="display:flex;align-items:center;justify-content:space-between;padding:20px;border-bottom:1px solid ${getTheme()==='dark'?'#4a5568':'#e2e8f0'};">
                <div style="display:flex;align-items:center;gap:12px;">
                  <div style="font-weight:600;color:#2196F3;font-size:18px;">🤖 AI Response</div>
                  <div style="background:${getTheme()==='dark'?'#4a5568':'#e2e8f0'};color:${getTheme()==='dark'?'#e2e8f0':'#4a5568'};padding:6px 12px;border-radius:12px;font-size:12px;font-weight:500;">FULL VIEW</div>
                </div>
                <button id="ai-locator-ask-close-expanded" style="padding:8px;background:transparent;border:none;cursor:pointer;border-radius:6px;color:${getTheme()==='dark'?'#a0aec0':'#64748b'};transition:background 0.2s;" onmouseover="this.style.background='${getTheme()==='dark'?'#4a5568':'#f1f5f9'}'" onmouseout="this.style.background='transparent'">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <line x1="18" y1="6" x2="6" y2="18" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                    <line x1="6" y1="6" x2="18" y2="18" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                  </svg>
                </button>
              </div>
              <div style="flex:1;overflow:hidden;display:flex;flex-direction:column;">
                <div style="background:${getTheme()==='dark'?'#2d3748':'#f1f5f9'};padding:12px 20px;border-bottom:1px solid ${getTheme()==='dark'?'#4a5568':'#e2e8f0'};font-size:14px;font-weight:500;color:${getTheme()==='dark'?'#a0aec0':'#64748b'};">
                  💬 Question: "${escapeHtml(input)}"
                </div>
                <div style="flex:1;padding:20px;overflow:auto;font-size:15px;line-height:1.7;font-family:Inter,Arial,sans-serif;color:${getTheme()==='dark'?'#e2e8f0':'#2d3748'};background:${getTheme()==='dark'?'#1a202c':'#ffffff'};">${cleanResponse}</div>
              </div>
              <div style="display:flex;gap:12px;padding:20px;border-top:1px solid ${getTheme()==='dark'?'#4a5568':'#e2e8f0'};">
                <button id="ai-locator-ask-copy-expanded" style="padding:12px 24px;background:#4CAF50;color:#fff;border:none;border-radius:8px;cursor:pointer;font-size:14px;font-weight:600;display:flex;align-items:center;gap:8px;transition:background 0.2s;">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2" stroke="currentColor" stroke-width="2" fill="none"/>
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" stroke="currentColor" stroke-width="2" fill="none"/>
                  </svg>
                  Copy Response
                </button>
              </div>
            `;

            document.body.appendChild(expandedPopup);

            // Close expanded view
            document.getElementById('ai-locator-ask-close-expanded').onclick = () => {
              expandedPopup.remove();
            };

            // Copy in expanded view
            document.getElementById('ai-locator-ask-copy-expanded').onclick = async () => {
              try {
                await navigator.clipboard.writeText(response.result);
                const btn = document.getElementById('ai-locator-ask-copy-expanded');
                btn.innerHTML = `
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <polyline points="20,6 9,17 4,12" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                  </svg>
                  Copied!
                `;
                btn.style.background = '#10B981';
                setTimeout(() => {
                  btn.innerHTML = `
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" stroke="currentColor" stroke-width="2" fill="none"/>
                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" stroke="currentColor" stroke-width="2" fill="none"/>
                    </svg>
                    Copy Response
                  `;
                  btn.style.background = '#4CAF50';
                }, 2000);
              } catch (e) { alert('Copy failed!'); }
            };
          };
          if (cleanResponse.length > 1500) {
            const showFull = () => {
              resultDiv.innerHTML = `
                <div style="background:${getTheme()==='dark'?'#2d3748':'#ffffff'};padding:16px;border-radius:8px;max-height:450px;overflow-y:auto;border:1px solid ${getTheme()==='dark'?'#4a5568':'#e2e8f0'};">
                  <div style="font-weight:600;margin-bottom:12px;color:#2196F3;font-size:14px;">🤖 AI Response (Full):</div>
                  <div style="margin:0;font-size:14px;line-height:1.6;font-family:Inter,Arial,sans-serif;color:${getTheme()==='dark'?'#e2e8f0':'#2d3748'};">${cleanResponse}</div>
                  <div style="display:flex;gap:8px;margin-top:16px;padding-top:12px;border-top:1px solid ${getTheme()==='dark'?'#4a5568':'#e2e8f0'};">
                    <button id="ai-locator-ask-copy-full" style="padding:8px 16px;background:#4CAF50;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:13px;font-weight:500;">📋 Copy Result</button>
                    <button id="ai-locator-ask-collapse" style="padding:8px 16px;background:#666;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:13px;font-weight:500;">🔼 Collapse</button>
                  </div>
                </div>
              `;
              document.getElementById('ai-locator-ask-copy-full').onclick = async () => {
                try {
                  await navigator.clipboard.writeText(response.result);
                  document.getElementById('ai-locator-ask-copy-full').innerHTML = '✅ Copied!';
                  setTimeout(() => { document.getElementById('ai-locator-ask-copy-full').innerHTML = '📋 Copy Result'; }, 2000);
                } catch (e) { alert('Copy failed!'); }
              };
              document.getElementById('ai-locator-ask-collapse').onclick = () => {
                // Re-render collapsed version
                resultDiv.innerHTML = `
                  <div style="background:${getTheme()==='dark'?'#2d3748':'#ffffff'};padding:16px;border-radius:8px;max-height:350px;overflow-y:auto;border:1px solid ${getTheme()==='dark'?'#4a5568':'#e2e8f0'};">
                    <div style="font-weight:600;margin-bottom:12px;color:#2196F3;font-size:14px;">🤖 AI Response:</div>
                    <div style="margin:0;font-size:14px;line-height:1.6;font-family:Inter,Arial,sans-serif;color:${getTheme()==='dark'?'#e2e8f0':'#2d3748'};">${cleanResponse.substring(0, 1500)}...</div>
                    <div style="display:flex;gap:8px;margin-top:16px;padding-top:12px;border-top:1px solid ${getTheme()==='dark'?'#4a5568':'#e2e8f0'};">
                      <button id="ai-locator-ask-copy-collapsed" style="padding:8px 16px;background:#4CAF50;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:13px;font-weight:500;">📋 Copy Result</button>
                      <button id="ai-locator-ask-full-again" style="padding:8px 16px;background:#2196F3;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:13px;font-weight:500;">📄 Show Full</button>
                    </div>
                  </div>
                `;
                // Re-bind events
                document.getElementById('ai-locator-ask-copy-collapsed').onclick = async () => {
                  try {
                    await navigator.clipboard.writeText(response.result);
                    document.getElementById('ai-locator-ask-copy-collapsed').innerHTML = '✅ Copied!';
                    setTimeout(() => { document.getElementById('ai-locator-ask-copy-collapsed').innerHTML = '📋 Copy Result'; }, 2000);
                  } catch (e) { alert('Copy failed!'); }
                };
                document.getElementById('ai-locator-ask-full-again').onclick = showFull;
              };
            };
            document.getElementById('ai-locator-ask-full').onclick = showFull;
          }
        }
        resultDiv.style.display = 'block';
      } catch (error) {
        resultDiv.innerHTML = `<div style="color:#e74c3c;padding:8px;background:${getTheme()==='dark'?'#311b1b':'#ffebee'};border-radius:6px;">Error: ${escapeHtml(error.message)}</div>`;
        resultDiv.style.display = 'block';
      }

      sendBtn.textContent = 'Ask AI';
      sendBtn.disabled = false;
    };

    // Close popup on outside click
    setTimeout(() => {
      function closePopup(ev) {
        if (!popup.contains(ev.target) && ev.target.id !== 'ai-locator-ask') {
          popup.remove();
          document.removeEventListener('mousedown', closePopup);
        }
      }
      document.addEventListener('mousedown', closePopup);
    }, 100);
  };
}

// Helper function to generate XPath for an element
function getElementXPath(element) {
  if (element.id) {
    return `//*[@id=${xpathLiteral(element.id)}]`;
  }

  let path = '';
  let current = element;

  while (current && current.nodeType === Node.ELEMENT_NODE) {
    let selector = current.nodeName.toLowerCase();

    const classAttr = getClassAttr(current).trim();
    if (classAttr) {
      const classes = classAttr.split(/\s+/).slice(0, 2);
      selector += `[contains(@class,${xpathLiteral(classes[0])})]`;
    }

    path = '/' + selector + path;
    current = current.parentNode;

    if (path.length > 100) break; // Prevent overly long XPaths
  }

  return path || '//*';
}

// Helper function to generate CSS selector for an element
function getElementCSSSelector(element) {
  if (element.id) {
    return `#${cssEscape(element.id)}`;
  }

  let selector = element.tagName.toLowerCase();

  const classAttr = getClassAttr(element).trim();
  if (classAttr) {
    const classes = classAttr.split(/\s+/).slice(0, 3);
    selector += '.' + classes.map(cssEscape).join('.');
  }

  // Add attribute selectors for common attributes
  const typeAttr = element.getAttribute('type');
  if (typeAttr) {
    selector += `[type="${cssEscape(typeAttr)}"]`;
  }
  const testId = element.getAttribute('data-testid');
  if (testId) {
    selector += `[data-testid="${cssEscape(testId)}"]`;
  }

  return selector;
}

})();
