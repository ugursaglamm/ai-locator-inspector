// Locator generation logic shared by the content script and the unit tests.
// Pure DOM logic: no Chrome APIs and no UI. Every function works on the
// document that owns the given element, so it also works inside iframes.
(function (global) {
  'use strict';

  const ELEMENT_NODE = 1;
  const ORDERED_NODE_SNAPSHOT_TYPE = 7;

  // Attributes that usually make the most stable locators, in priority order.
  const PRIORITY_ATTRIBUTES = [
    'data-testid', 'data-test', 'data-automation', 'id', 'name',
    'data-cy', 'data-qa', 'aria-label', 'title', 'alt', 'value', 'placeholder'
  ];

  // Escape any page/AI-provided text before it is placed into HTML.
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

  // CSS.escape with a fallback for environments that lack it (e.g. jsdom).
  function cssEscape(value) {
    const str = String(value);
    if (global.CSS && typeof global.CSS.escape === 'function') return global.CSS.escape(str);
    let out = '';
    for (let i = 0; i < str.length; i++) {
      const ch = str.charAt(i);
      const code = str.charCodeAt(i);
      if (code === 0) { out += '�'; continue; }
      if ((code >= 1 && code <= 31) || code === 127 ||
          (i === 0 && code >= 48 && code <= 57) ||
          (i === 1 && code >= 48 && code <= 57 && str.charCodeAt(0) === 45)) {
        out += '\\' + code.toString(16) + ' ';
        continue;
      }
      if (i === 0 && code === 45 && str.length === 1) { out += '\\' + ch; continue; }
      if (code >= 128 || code === 45 || code === 95 ||
          (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
        out += ch;
        continue;
      }
      out += '\\' + ch;
    }
    return out;
  }

  function docOf(node) {
    return (node && node.ownerDocument) || global.document;
  }

  function countXPath(xpath, doc) {
    const result = doc.evaluate(xpath, doc, null, ORDERED_NODE_SNAPSHOT_TYPE, null);
    return result.snapshotLength;
  }

  // True if the XPath matches exactly one node in the document.
  function isUniqueXPath(xpath, doc) {
    try {
      return countXPath(xpath, doc || global.document) === 1;
    } catch (e) {
      return false;
    }
  }

  function getXPathInShadow(element, shadowRoot) {
    if (element === shadowRoot) return '';

    let path = '';
    let current = element;
    while (current && current !== shadowRoot) {
      const tagName = current.tagName.toLowerCase();
      let index = 1;
      // Count previous siblings with the same tag name
      let sibling = current.previousElementSibling;
      while (sibling) {
        if (sibling.tagName.toLowerCase() === tagName) index++;
        sibling = sibling.previousElementSibling;
      }
      path = `/${tagName}[${index}]${path}`;
      current = current.parentElement;
    }
    return path;
  }

  // Recognise generated IDs and return a pattern-based XPath for them.
  function detectDynamicPattern(id) {
    const patterns = [
      // UUID: 3f2b8c1e-1234-4cde-9abc-0123456789ab
      {
        regex: /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i,
        xpath: () => '//*[contains(@id, "-") and string-length(@id) = 36]'
      },
      // Timestamp suffix: element_1234567890
      {
        regex: /^(.+)_\d{10,}$/,
        xpath: m => `//*[starts-with(@id, ${xpathLiteral(m[1] + '_')}) and string-length(@id) > ${m[1].length + 5}]`
      },
      // Sequential number suffix: button123, item456
      {
        regex: /^([a-zA-Z]+)\d+$/,
        xpath: m => `//*[starts-with(@id, ${xpathLiteral(m[1])}) and string-length(@id) > ${m[1].length} and substring(@id, ${m[1].length + 1}) != ""]`
      },
      // Random hash suffix: element_abc123def
      {
        regex: /^(.+)_[a-f0-9]{6,}$/i,
        xpath: m => `//*[starts-with(@id, ${xpathLiteral(m[1] + '_')}) and string-length(@id) > ${m[1].length + 3}]`
      },
      // Date suffix: item_20231201
      {
        regex: /^(.+)_\d{8}$/,
        xpath: m => `//*[starts-with(@id, ${xpathLiteral(m[1] + '_')}) and string-length(@id) = ${m[1].length + 9}]`
      },
      // React Select generated IDs: react-select-2-option-0
      {
        regex: /^(react-select-)\d+(-option-)\d+$/,
        xpath: m => `//*[starts-with(@id, ${xpathLiteral(m[1])}) and contains(@id, ${xpathLiteral(m[2])})]`
      }
    ];

    for (const pattern of patterns) {
      const match = String(id).match(pattern.regex);
      if (match) return pattern.xpath(match);
    }
    return null;
  }

  // Short, reasonably specific XPath for a parent element (used as an anchor).
  function getElementSignature(element) {
    const doc = docOf(element);
    const tagName = element.tagName.toLowerCase();

    if (element.id) return `//*[@id=${xpathLiteral(element.id)}]`;

    for (const attr of ['data-testid', 'data-test', 'class']) {
      const value = element.getAttribute(attr);
      if (!value) continue;
      if (attr === 'class') {
        const specificClass = value.trim().split(/\s+/)
          .find(cls => doc.getElementsByClassName(cls).length < 5);
        if (specificClass) return `//${tagName}[contains(@class,${xpathLiteral(specificClass)})]`;
      } else {
        return `//${tagName}[@${attr}=${xpathLiteral(value)}]`;
      }
    }
    return null;
  }

  // 1-based position among siblings with the same tag, or 0 if it is the only one.
  function getSiblingIndex(element) {
    const siblings = Array.from((element.parentElement && element.parentElement.children) || []);
    const sameTag = siblings.filter(s => s.tagName === element.tagName);
    if (sameTag.length <= 1) return 0;
    return sameTag.indexOf(element) + 1;
  }

  // Try increasingly specific strategies until an XPath matches only this element.
  function generateUniqueXPath(element) {
    const doc = docOf(element);
    const tagName = element.tagName.toLowerCase();
    const conditions = [];

    // 1. Stable attributes
    for (const attr of PRIORITY_ATTRIBUTES) {
      const value = element.getAttribute(attr);
      if (value && value.trim()) {
        const candidate = `//${tagName}[@${attr}=${xpathLiteral(value)}]`;
        if (isUniqueXPath(candidate, doc)) return candidate;
        conditions.push(`@${attr}=${xpathLiteral(value)}`);
      }
    }

    // 2. Short text content (exact, then partial)
    const text = element.textContent ? element.textContent.trim() : '';
    if (text && text.length < 50) {
      const exact = `//${tagName}[text()=${xpathLiteral(text)}]`;
      if (isUniqueXPath(exact, doc)) return exact;
      const partial = `//${tagName}[contains(text(),${xpathLiteral(text)})]`;
      if (isUniqueXPath(partial, doc)) return partial;
      conditions.push(`contains(text(),${xpathLiteral(text)})`);
    }

    // 3. Combinations of the less common classes
    const classAttr = getClassAttr(element).trim();
    if (classAttr) {
      const specificClasses = classAttr.split(/\s+/)
        .filter(cls => doc.getElementsByClassName(cls).length < 10);
      if (specificClasses.length > 0) {
        for (let i = 1; i <= Math.min(specificClasses.length, 3); i++) {
          const classConditions = specificClasses.slice(0, i).map(cls => `contains(@class,${xpathLiteral(cls)})`);
          const candidate = `//${tagName}[${classConditions.join(' and ')}]`;
          if (isUniqueXPath(candidate, doc)) return candidate;
        }
        conditions.push(`contains(@class,${xpathLiteral(specificClasses[0])})`);
      }
    }

    // 4. Anchored to a distinctive parent
    const parent = element.parentElement;
    if (parent) {
      const parentSignature = getElementSignature(parent);
      if (parentSignature) {
        const candidate = `${parentSignature}//${tagName}`;
        if (isUniqueXPath(candidate, doc)) return candidate;
        if (conditions.length > 0) {
          const combined = `${parentSignature}//${tagName}[${conditions[0]}]`;
          if (isUniqueXPath(combined, doc)) return combined;
        }
      }
    }

    // 5. Position among same-tag siblings
    const siblingIndex = getSiblingIndex(element);
    if (siblingIndex > 0) {
      const candidate = `//${tagName}[${siblingIndex}]`;
      if (isUniqueXPath(candidate, doc)) return candidate;
    }

    // 6. All collected conditions together
    if (conditions.length > 0) {
      const combined = `//${tagName}[${conditions.slice(0, 3).join(' and ')}]`;
      if (isUniqueXPath(combined, doc)) return combined;
    }

    return null; // caller falls back to an index-based path
  }

  function getXPath(element) {
    if (!element || element.nodeType !== ELEMENT_NODE) return '';
    const doc = docOf(element);

    // Elements inside an (open) shadow root: host path + path inside the shadow tree
    const root = element.getRootNode ? element.getRootNode() : doc;
    if (root !== doc && root.host) {
      return `${getXPath(root.host)}//shadow-root${getXPathInShadow(element, root)}`;
    }

    if (element === doc.documentElement) return '/html';

    if (element.id) {
      return detectDynamicPattern(element.id) || `//*[@id=${xpathLiteral(element.id)}]`;
    }

    if (element === doc.body) return '/html/body';

    const uniqueXPath = generateUniqueXPath(element);
    if (uniqueXPath) return uniqueXPath;

    // Fallback: index-based path from the closest ancestor
    const parent = element.parentNode;
    if (!parent) return '';
    let index = 0;
    for (const sibling of parent.childNodes) {
      if (sibling === element) {
        return `${getXPath(parent)}/${element.tagName.toLowerCase()}[${index + 1}]`;
      }
      if (sibling.nodeType === ELEMENT_NODE && sibling.tagName === element.tagName) index++;
    }
    return '';
  }

  function getShadowDOMInfo(element) {
    const info = { inShadowDOM: false, shadowPath: '', hostPath: '' };
    const doc = docOf(element);
    const root = element.getRootNode ? element.getRootNode() : doc;
    if (root !== doc && root.host) {
      info.inShadowDOM = true;
      info.shadowPath = getXPathInShadow(element, root);
      info.hostPath = getXPath(root.host);
      info.shadowMode = root.mode || 'unknown';
      info.shadowHostTag = root.host.tagName.toLowerCase();
      info.shadowHostId = root.host.id || '';
    }
    return info;
  }

  // Plain data describing the element, safe to send through runtime messaging.
  function buildElementInfo(element) {
    return {
      tagName: element.tagName.toLowerCase(),
      id: element.id || '',
      className: getClassAttr(element),
      attributes: Array.from(element.attributes).map(attr => ({
        name: attr.name,
        value: attr.value.substring(0, 300)
      })),
      text: (element.textContent || '').trim().substring(0, 500),
      xpath: getXPath(element),
      shadowDOM: getShadowDOMInfo(element)
    };
  }

  // Simple XPath (id, or tag + first class per level) used as page context for "Ask AI".
  function getElementXPath(element) {
    if (element.id) return `//*[@id=${xpathLiteral(element.id)}]`;

    const segments = [];
    let current = element;
    let truncated = false;
    while (current && current.nodeType === ELEMENT_NODE) {
      let selector = current.nodeName.toLowerCase();
      const classAttr = getClassAttr(current).trim();
      if (classAttr) selector += `[contains(@class,${xpathLiteral(classAttr.split(/\s+/)[0])})]`;
      segments.unshift(selector);
      current = current.parentNode;
      if (segments.join('/').length > 100) { truncated = true; break; }
    }
    if (!segments.length) return '//*';
    // A truncated path does not start at the root, so make it relative.
    return (truncated ? '//' : '/') + segments.join('/');
  }

  // Simple CSS selector (id, or tag + classes + type/data-testid).
  function getElementCSSSelector(element) {
    if (element.id) return `#${cssEscape(element.id)}`;

    let selector = element.tagName.toLowerCase();
    const classAttr = getClassAttr(element).trim();
    if (classAttr) selector += '.' + classAttr.split(/\s+/).slice(0, 3).map(cssEscape).join('.');
    const typeAttr = element.getAttribute('type');
    if (typeAttr) selector += `[type="${cssEscape(typeAttr)}"]`;
    const testId = element.getAttribute('data-testid');
    if (testId) selector += `[data-testid="${cssEscape(testId)}"]`;
    return selector;
  }

  // Accepts the AI answer as an object or as a (possibly fenced) JSON string.
  function parseLocatorObj(raw) {
    if (typeof raw === 'string') {
      const str = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
      const match = str.match(/\{[\s\S]*\}/);
      if (!match) return null;
      try {
        return JSON.parse(match[0]);
      } catch (e) {
        return null;
      }
    }
    if (raw && typeof raw === 'object') {
      // Some models wrap the JSON in a fenced block inside a single field.
      for (const value of Object.values(raw)) {
        if (typeof value === 'string' && value.includes('```json')) {
          const inner = parseLocatorObj(value);
          if (inner && typeof inner === 'object') return inner;
        }
      }
      return raw;
    }
    return null;
  }

  // "unique" becomes an array of strings, every other value a string; empty/null values are dropped.
  function normalizeLocators(raw) {
    const parsed = parseLocatorObj(raw);
    const result = {};
    if (!parsed || typeof parsed !== 'object') return result;
    for (const [key, value] of Object.entries(parsed)) {
      if (key === 'unique') {
        const list = (Array.isArray(value) ? value : [value])
          .filter(v => typeof v === 'string' && v.trim() && v !== 'null');
        if (list.length) result.unique = list;
      } else if (value !== null && value !== undefined && value !== 'null' && String(value).trim()) {
        result[key] = typeof value === 'string' ? value : String(value);
      }
    }
    return result;
  }

  // How many elements a locator matches in the given document (0 if it is invalid).
  function getMatchCount(format, locator, doc) {
    doc = doc || global.document;
    if (!locator || typeof locator !== 'string') return 0;
    try {
      if (format === 'xpath' || format === 'unique' || format === 'text') {
        return countXPath(locator, doc);
      }
      if (format === 'id') {
        return doc.querySelectorAll(locator.startsWith('#') ? locator : `#${cssEscape(locator)}`).length;
      }
      if (format === 'class') {
        return doc.querySelectorAll(locator.startsWith('.') ? locator : `.${cssEscape(locator)}`).length;
      }
      if (format === 'cssPath') {
        // A full "html > body > ..." path: check its last segment if the full path is invalid.
        try {
          return doc.querySelectorAll(locator).length;
        } catch (e) {
          return doc.querySelectorAll(locator.split('>').pop().trim()).length;
        }
      }
      return doc.querySelectorAll(locator).length;
    } catch (e) {
      return 0;
    }
  }

  function computeMatchCounts(locators, doc) {
    const counts = {};
    for (const [key, value] of Object.entries(locators)) {
      counts[key] = Array.isArray(value)
        ? value.map(v => getMatchCount('xpath', v, doc))
        : getMatchCount(key, value, doc);
    }
    return counts;
  }

  const api = {
    escapeHtml,
    xpathLiteral,
    getClassAttr,
    cssEscape,
    isUniqueXPath,
    getXPathInShadow,
    detectDynamicPattern,
    getElementSignature,
    getSiblingIndex,
    generateUniqueXPath,
    getXPath,
    getShadowDOMInfo,
    buildElementInfo,
    getElementXPath,
    getElementCSSSelector,
    parseLocatorObj,
    normalizeLocators,
    getMatchCount,
    computeMatchCounts
  };

  global.AILocatorCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
