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

  // ------------------------------------------------------------------
  // Local (AI-free) locator generation and verification
  // ------------------------------------------------------------------

  const XPATH_KEYS = ['xpath', 'unique', 'text'];
  const TEST_ID_ATTRIBUTES = ['data-testid', 'data-test', 'data-cy', 'data-qa', 'data-automation'];

  // The document or shadow root that contains the element (CSS queries run here).
  function scopeOf(element) {
    const root = element.getRootNode ? element.getRootNode() : null;
    return root && typeof root.querySelectorAll === 'function' ? root : docOf(element);
  }

  function isInShadowTree(element) {
    return scopeOf(element) !== docOf(element);
  }

  // Value for a double-quoted CSS attribute selector.
  function cssString(value) {
    return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\a ');
  }

  function looksLikeXPath(value) {
    return /^\(*\.?\//.test(String(value).trim());
  }

  function isXPathLocator(key, value) {
    return XPATH_KEYS.includes(key) || looksLikeXPath(value);
  }

  function toCssSelector(key, value) {
    if (key === 'id' && !value.startsWith('#')) return `#${cssEscape(value)}`;
    if (key === 'class' && !value.startsWith('.')) return `.${cssEscape(value)}`;
    return value;
  }

  /**
   * Checks a locator against the live page.
   * status: 'exact' (only the target), 'ambiguous' (several, including the target),
   * 'wrong' (does not include the target), 'none' (nothing), 'invalid' (syntax error),
   * 'unverifiable' (XPath for an element inside a shadow tree).
   */
  function verifyLocator(key, value, element) {
    if (!value || typeof value !== 'string') return { status: 'invalid', count: 0 };
    const doc = docOf(element);
    let nodes;
    try {
      if (isXPathLocator(key, value)) {
        if (isInShadowTree(element)) return { status: 'unverifiable', count: null };
        const result = doc.evaluate(value, doc, null, ORDERED_NODE_SNAPSHOT_TYPE, null);
        nodes = [];
        for (let i = 0; i < result.snapshotLength; i++) nodes.push(result.snapshotItem(i));
      } else {
        nodes = Array.from(scopeOf(element).querySelectorAll(toCssSelector(key, value)));
      }
    } catch (e) {
      return { status: 'invalid', count: 0 };
    }
    const count = nodes.length;
    if (count === 0) return { status: 'none', count };
    const includesTarget = nodes.includes(element);
    if (!includesTarget) return { status: 'wrong', count };
    return { status: count === 1 ? 'exact' : 'ambiguous', count };
  }

  // { counts, statuses } for a locator object; arrays ("unique") give arrays.
  function verifyLocators(locators, element) {
    const counts = {};
    const statuses = {};
    for (const [key, value] of Object.entries(locators)) {
      if (Array.isArray(value)) {
        const results = value.map(v => verifyLocator(key, v, element));
        counts[key] = results.map(r => r.count);
        statuses[key] = results.map(r => r.status);
      } else {
        const r = verifyLocator(key, value, element);
        counts[key] = r.count;
        statuses[key] = r.status;
      }
    }
    return { counts, statuses };
  }

  function matchesOnly(selector, element) {
    try {
      const nodes = scopeOf(element).querySelectorAll(selector);
      return nodes.length === 1 && nodes[0] === element;
    } catch (e) {
      return false;
    }
  }

  function nthOfTypeSegment(element) {
    const tag = element.tagName.toLowerCase();
    const parent = element.parentElement;
    if (!parent) return tag;
    const sameTag = Array.from(parent.children).filter(c => c.tagName === element.tagName);
    return sameTag.length > 1 ? `${tag}:nth-of-type(${sameTag.indexOf(element) + 1})` : tag;
  }

  // Full "html > body > ... > tag:nth-of-type(n)" path (inside a shadow tree: from its top).
  function getCssPath(element) {
    const segments = [];
    let current = element;
    while (current && current.nodeType === ELEMENT_NODE) {
      segments.unshift(nthOfTypeSegment(current));
      current = current.parentElement;
    }
    return segments.join(' > ');
  }

  // Shortest reasonable CSS selector that matches only this element.
  function getUniqueCssSelector(element) {
    const tag = element.tagName.toLowerCase();

    if (element.id && !detectDynamicPattern(element.id)) {
      const byId = `#${cssEscape(element.id)}`;
      if (matchesOnly(byId, element)) return byId;
    }

    const attributes = [...TEST_ID_ATTRIBUTES, 'name', 'aria-label', 'placeholder', 'title', 'alt', 'type', 'role'];
    for (const attr of attributes) {
      const value = element.getAttribute(attr);
      if (!value) continue;
      const selector = `${tag}[${attr}="${cssString(value)}"]`;
      if (matchesOnly(selector, element)) return selector;
    }

    const classes = getClassAttr(element).trim().split(/\s+/).filter(Boolean);
    for (let i = 1; i <= Math.min(classes.length, 3); i++) {
      const selector = tag + classes.slice(0, i).map(c => '.' + cssEscape(c)).join('');
      if (matchesOnly(selector, element)) return selector;
    }

    // Walk up until the path becomes unique, anchoring on an ancestor id when possible.
    const segments = [];
    let current = element;
    while (current && current.nodeType === ELEMENT_NODE) {
      if (current !== element && current.id && !detectDynamicPattern(current.id)) {
        const anchored = [`#${cssEscape(current.id)}`, ...segments].join(' > ');
        if (matchesOnly(anchored, element)) return anchored;
      }
      segments.unshift(nthOfTypeSegment(current));
      const selector = segments.join(' > ');
      if (matchesOnly(selector, element)) return selector;
      current = current.parentElement;
    }
    return getCssPath(element);
  }

  // Absolute XPath like /html/body/div[2]/button (index only where needed).
  function getAbsoluteXPath(element) {
    if (isInShadowTree(element)) return '';
    const segments = [];
    let current = element;
    while (current && current.nodeType === ELEMENT_NODE) {
      const tag = current.tagName.toLowerCase();
      const parent = current.parentElement;
      if (parent) {
        const sameTag = Array.from(parent.children).filter(c => c.tagName === current.tagName);
        segments.unshift(sameTag.length > 1 ? `${tag}[${sameTag.indexOf(current) + 1}]` : tag);
      } else {
        segments.unshift(tag);
      }
      current = parent;
    }
    return '/' + segments.join('/');
  }

  function shortText(element) {
    const text = (element.textContent || '').replace(/\s+/g, ' ').trim();
    return text && text.length <= 60 ? text : '';
  }

  const HEADING_SELECTOR = 'h1, h2, h3, h4, h5, h6, legend, label, th, dt, [role="heading"]';

  // Form fields by their visible label: //label[normalize-space()="Email"]/following::input[1]
  function labelAnchoredXPaths(element) {
    const tag = element.tagName.toLowerCase();
    const labels = element.labels ? Array.from(element.labels) : [];
    return labels
      .filter(label => shortText(label))
      .map(label => {
        const text = xpathLiteral(shortText(label));
        // <label>Name <input></label> wraps the field; <label for="x"> sits before it.
        return label.contains(element)
          ? `//label[normalize-space()=${text}]//${tag}`
          : `//label[normalize-space()=${text}]/following::${tag}[1]`;
      });
  }

  // Elements in repeated cards/rows, anchored on the nearest heading inside the same
  // container: //h3[normalize-space()="Towel"]/ancestor::div[1]//button
  function headingAnchoredXPaths(element) {
    const tag = element.tagName.toLowerCase();
    const results = [];
    let container = element.parentElement;
    for (let level = 0; container && level < 4; level++, container = container.parentElement) {
      const heading = Array.from(container.querySelectorAll(HEADING_SELECTOR))
        .find(h => h !== element && !h.contains(element) && shortText(h));
      if (!heading) continue;
      const headingTag = heading.tagName.toLowerCase();
      const containerTag = container.tagName.toLowerCase();
      const between = [];
      for (let p = heading.parentElement; p && p !== container; p = p.parentElement) between.push(p);
      // Ancestor index from the heading up to the container (same tag levels in between count).
      const depth = between.filter(p => p.tagName === container.tagName).length + 1;
      results.push(`//${headingTag}[normalize-space()=${xpathLiteral(shortText(heading))}]/ancestor::${containerTag}[${depth}]//${tag}`);
      break;
    }
    return results;
  }

  /**
   * Locators computed directly from the page, without any AI call.
   * Every value is checked: only selectors that match the element are kept,
   * and "unique" only contains XPaths that match exactly this element.
   */
  function generateLocalLocators(element) {
    const tag = element.tagName.toLowerCase();
    const inShadow = isInShadowTree(element);
    const result = {};
    const exact = (key, value) => verifyLocator(key, value, element).status === 'exact';
    const matchesTarget = (key, value) => ['exact', 'ambiguous'].includes(verifyLocator(key, value, element).status);

    // Unique XPaths: the generator's best, text-based, label/heading-anchored and parent-anchored ones.
    const text = shortText(element);
    const candidates = [getXPath(element)];
    if (!inShadow) {
      if (text) candidates.push(`//${tag}[normalize-space()=${xpathLiteral(text)}]`);
      candidates.push(...labelAnchoredXPaths(element), ...headingAnchoredXPaths(element));
      const parent = element.parentElement;
      const signature = parent ? getElementSignature(parent) : null;
      if (signature) candidates.push(`${signature}//${tag}`);
    }
    let unique = [];
    for (const candidate of candidates) {
      if (!candidate || unique.includes(candidate)) continue;
      // Shadow paths cannot be evaluated with document.evaluate; keep the generated one.
      if (inShadow ? candidate === candidates[0] : exact('unique', candidate)) unique.push(candidate);
    }
    // Position-based paths (div[2]/button[1]) break easily, so they go last.
    // Relative axis steps such as ancestor::div[1] or following::input[1] are fine.
    const isPositional = xpath => /(?<!::)\b[a-z*][\w-]*\[\d+\]/i.test(xpath);
    unique = [...unique.filter(x => !isPositional(x)), ...unique.filter(isPositional)];
    if (unique.length) result.unique = unique.slice(0, 3);

    result.css = getUniqueCssSelector(element);

    if (element.id) result.id = `#${cssEscape(element.id)}`;

    const classes = getClassAttr(element).trim().split(/\s+/).filter(Boolean);
    if (classes.length) result.class = classes.slice(0, 3).map(c => '.' + cssEscape(c)).join('');

    const name = element.getAttribute('name');
    if (name) result.name = `${tag}[name="${cssString(name)}"]`;

    const testIdAttr = TEST_ID_ATTRIBUTES.find(a => element.getAttribute(a));
    if (testIdAttr) result.dataTestId = `[${testIdAttr}="${cssString(element.getAttribute(testIdAttr))}"]`;

    const ariaLabel = element.getAttribute('aria-label');
    if (ariaLabel) result.ariaLabel = `[aria-label="${cssString(ariaLabel)}"]`;

    const role = element.getAttribute('role');
    if (role) result.role = `${tag}[role="${cssString(role)}"]`;

    if (text && !inShadow) result.text = `//${tag}[normalize-space()=${xpathLiteral(text)}]`;

    const absolute = getAbsoluteXPath(element);
    if (absolute) result.xpath = absolute;

    result.cssPath = getCssPath(element);

    // Drop anything that does not even match the element (e.g. odd attribute values).
    for (const [key, value] of Object.entries(result)) {
      if (key !== 'unique' && !matchesTarget(key, value) && !(inShadow && isXPathLocator(key, value))) delete result[key];
    }
    return result;
  }

  const REJECTION_REASONS = {
    invalid: () => 'invalid syntax',
    none: () => 'matches no element',
    wrong: r => `matches ${r.count} other element${r.count === 1 ? '' : 's'}, not the selected one`,
    ambiguous: r => `matches ${r.count} elements, not only the selected one`
  };

  /**
   * Checks every AI locator on the live page.
   * Keeps: exact matches; for non-"unique" keys also ambiguous matches that include
   * the element; XPaths that cannot be checked inside a shadow tree.
   * Drops: invalid, matching nothing, matching other elements; for "unique" anything
   * that is not an exact match. Values already shown (`known`) are skipped.
   */
  function validateAiLocators(raw, element, known = []) {
    const seen = new Set(known);
    const accepted = {};
    const rejected = [];
    for (const [key, value] of Object.entries(normalizeLocators(raw))) {
      for (const candidate of Array.isArray(value) ? value : [value]) {
        if (seen.has(candidate)) continue;
        seen.add(candidate);
        const check = verifyLocator(key, candidate, element);
        const ok = check.status === 'exact' || check.status === 'unverifiable' ||
          (check.status === 'ambiguous' && key !== 'unique');
        if (ok) {
          if (key === 'unique') (accepted.unique = accepted.unique || []).push(candidate);
          else if (!(key in accepted)) accepted[key] = candidate;
        } else {
          const reason = (REJECTION_REASONS[check.status] || REJECTION_REASONS.invalid)(check);
          rejected.push({ key, value: candidate, reason });
        }
      }
    }
    return { accepted, rejected };
  }

  // All locator values of an object, flattened (used to skip duplicates).
  function locatorValues(locators) {
    return Object.values(locators || {}).flatMap(v => (Array.isArray(v) ? v : [v]));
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
    computeMatchCounts,
    verifyLocator,
    verifyLocators,
    getUniqueCssSelector,
    getCssPath,
    getAbsoluteXPath,
    generateLocalLocators,
    validateAiLocators,
    locatorValues
  };

  global.AILocatorCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
