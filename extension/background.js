// Background service worker: talks to the AI providers.
// API keys are entered by the user in the extension popup. They are encrypted
// with the user's password at rest and kept unlocked only in memory
// (chrome.storage.session). They are never bundled with the source code.

// Default model per provider. The user can pick another one in the popup.
const DEFAULT_MODELS = {
  gemini: 'gemini-3.5-flash-lite',
  openai: 'gpt-4o-mini',
  claude: 'claude-haiku-5-5' // fast and low-cost; larger models can be picked in the popup
};

// Request options for Claude models this extension knows. Models not listed
// here (e.g. typed in as a custom model) get a minimal request so that older
// models which reject these parameters keep working.
const CLAUDE_MODEL_OPTIONS = {
  'claude-fable-5-1': { effort: 'medium', fallbacks: true },
  'claude-opus-5-5': { effort: 'medium', fallbacks: true },
  'claude-sonnet-5-5': { effort: 'medium', fallbacks: true },
  'claude-haiku-5-5': { effort: 'medium', fallbacks: false } // no server-side fallback for Haiku 5.5
};

const MODEL_ID_PATTERN = /^[A-Za-z0-9._:\/-]{1,100}$/;
const ANTHROPIC_VERSION = '2026-10-21';
const DEFAULT_API_PROVIDER = 'gemini';
const PROVIDERS = ['gemini', 'openai', 'claude'];

const MAX_TEXT_LENGTH = 500;

// Locators still work without a key; the content script shows a hint instead of an error.
function missingKeyError(providerName) {
  const error = new Error(`${providerName} API key is not set. Open the extension popup and add (or unlock) it under "API Settings".`);
  error.code = 'NO_KEY';
  return error;
}

async function getSettings() {
  const stored = await chrome.storage.local.get(['apiProvider', 'models']);
  // Unlocked API keys live in memory only (chrome.storage.session); the popup
  // fills them after the user unlocks or enters them.
  const { keys: sessionKeys } = await chrome.storage.session.get('keys');
  const keys = sessionKeys && typeof sessionKeys === 'object' ? sessionKeys : {};
  const provider = PROVIDERS.includes(stored.apiProvider) ? stored.apiProvider : DEFAULT_API_PROVIDER;
  const chosen = stored.models && typeof stored.models[provider] === 'string' ? stored.models[provider].trim() : '';
  return {
    model: MODEL_ID_PATTERN.test(chosen) ? chosen : DEFAULT_MODELS[provider],
    geminiKey: String(keys.GEMINI_API_KEY || '').trim(),
    openaiKey: String(keys.OPENAI_API_KEY || '').trim(),
    claudeKey: String(keys.CLAUDE_API_KEY || '').trim(),
    provider
  };
}

/**
 * Calls the Claude Messages API directly (the extension has no build step, so
 * there is no bundled SDK). The user's own key is used, hence the
 * direct-browser-access header that Anthropic requires for browser origins.
 */
function claudeHeaders(apiKey) {
  return {
    'Content-Type': 'application/json',
    'x-api-key': apiKey,
    'anthropic-version': ANTHROPIC_VERSION,
    'anthropic-dangerous-direct-browser-access': 'true'
  };
}

async function callClaude(apiKey, model, prompt, json) {
  const options = CLAUDE_MODEL_OPTIONS[model];
  const headers = claudeHeaders(apiKey);
  const body = {
    model,
    max_tokens: 16000,
    system: json
      ? 'You generate locators for HTML elements. Always answer with valid JSON only.'
      : 'You are an expert web test automation engineer.',
    messages: [{ role: 'user', content: prompt }]
  };
  if (options) {
    body.output_config = { effort: options.effort };
    if (options.fallbacks) {
      // If a safety classifier declines the request, retry it server-side on
      // the fallback model Anthropic recommends for that refusal category.
      headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
      body.fallbacks = 'default';
    }
  }
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers,
    body: JSON.stringify(body)
  });
  const data = await parseJsonResponse(response, 'Claude');

  if (data.stop_reason === 'refusal') {
    throw new Error('Claude declined this request. Try rephrasing it or switch to another provider.');
  }
  // The response may also contain thinking blocks; keep only the text.
  const text = (data.content || [])
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('');
  if (!text) throw new Error('Unexpected Claude API response.');
  if (data.stop_reason === 'max_tokens') {
    console.warn('[AI Locator Inspector] Claude response hit max_tokens and may be incomplete.');
  }
  return text;
}

function truncate(value, max = MAX_TEXT_LENGTH) {
  const str = value == null ? '' : String(value);
  return str.length > max ? str.slice(0, max) + '…' : str;
}

/**
 * Sends a prompt to the selected provider and returns the raw text answer.
 * @param {string} prompt
 * @param {{ json?: boolean }} options
 */
async function callLLM(prompt, { json = false } = {}) {
  const { geminiKey, openaiKey, claudeKey, provider, model } = await getSettings();

  if (provider === 'claude') {
    if (!claudeKey) {
      throw missingKeyError('Claude');
    }
    return callClaude(claudeKey, model, prompt, json);
  }

  if (provider === 'openai') {
    if (!openaiKey) {
      throw missingKeyError('OpenAI');
    }
    const body = {
      model,
      messages: [
        {
          role: 'system',
          content: json
            ? 'You generate locators for HTML elements. Always answer with valid JSON only.'
            : 'You are an expert web test automation engineer.'
        },
        { role: 'user', content: prompt }
      ]
    };
    if (json) body.response_format = { type: 'json_object' };

    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${openaiKey}`
      },
      body: JSON.stringify(body)
    });
    const data = await parseJsonResponse(response, 'OpenAI');
    const text = data.choices?.[0]?.message?.content;
    if (!text) throw new Error('Unexpected OpenAI API response.');
    return text;
  }

  if (!geminiKey) {
    throw missingKeyError('Gemini');
  }
  const body = { contents: [{ parts: [{ text: prompt }] }] };
  if (json) body.generationConfig = { responseMimeType: 'application/json' };

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // Send the key in a header instead of the URL so it does not end up in logs.
        'x-goog-api-key': geminiKey
      },
      body: JSON.stringify(body)
    }
  );
  const data = await parseJsonResponse(response, 'Gemini');
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error('Unexpected Gemini API response.');
  return text;
}

async function parseJsonResponse(response, providerName) {
  let data;
  try {
    data = await response.json();
  } catch (e) {
    throw new Error(`${providerName} API returned an invalid response (HTTP ${response.status}).`);
  }
  if (!response.ok || data.error) {
    const message = data?.error?.message || `HTTP ${response.status}`;
    if (response.status === 529) {
      throw new Error(`${providerName} API is temporarily overloaded. Please try again shortly.`);
    }
    if (/quota|billing|rate|credit balance/i.test(message) || response.status === 429) {
      throw new Error(`${providerName} API quota/rate limit exceeded. Please try again later.`);
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error(`${providerName} API key was rejected. Please check it in the popup settings.`);
    }
    throw new Error(`${providerName} API error: ${message}`);
  }
  return data;
}

function extractJson(text) {
  let str = String(text).trim();
  str = str.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try {
    return JSON.parse(str);
  } catch (e) {
    const match = str.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        return JSON.parse(match[0]);
      } catch (e2) { /* fall through */ }
    }
  }
  return null;
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  // Only accept messages coming from this extension's own pages/content scripts.
  if (sender.id !== chrome.runtime.id) return false;

  const handlers = {
    generateLocator: () => generateLocator(request.elementInfo, request.feedback).then(locatorObj => ({ locatorObj })),
    // The content script stores the best *verified* locator for the popup.
    setLastLocator: () => {
      const locator = typeof request.locator === 'string' ? request.locator.slice(0, 2000) : '';
      return chrome.storage.session.set({ lastLocator: locator ? { unique: [locator] } : null }).then(() => ({ ok: true }));
    },
    askAI: () => askAI(request.request, request.pageInfo).then(result => ({ result })),
    generateTestCase: () => generateTestCase(request.framework, request.elementInfo).then(result => ({ result })),
    listModels: () => listModels(request.provider).then(models => ({ models })),
    // Content scripts in different frames of the same tab talk to each other through here.
    broadcastToTab: () => relayToTab(sender, request.message),
    sendToTopFrame: () => relayToTab(sender, request.message, 0),
    getLastLocator: () => chrome.storage.session.get('lastLocator').then(r => ({ locatorObj: r.lastLocator || null }))
  };

  const handler = handlers[request?.action];
  if (!handler) return false;

  handler()
    .then(sendResponse)
    .catch(error => {
      if (error.code !== 'NO_KEY') console.error(`[AI Locator Inspector] ${request.action} failed:`, error);
      sendResponse({ error: error.message || String(error), code: error.code });
    });
  return true; // keep the message channel open for the async response
});

// Messages a content script may relay to the other frames of its own tab.
const RELAYABLE_ACTIONS = ['startElementSelection', 'stopElementSelection', 'showLocatorPanel', 'updateAiSuggestions', 'showStatus', 'showError'];

async function relayToTab(sender, message, frameId) {
  const tabId = sender.tab && sender.tab.id;
  if (tabId == null) throw new Error('Relay is only available to content scripts.');
  if (!message || !RELAYABLE_ACTIONS.includes(message.action)) throw new Error('Message type not allowed.');
  try {
    if (frameId === undefined) await chrome.tabs.sendMessage(tabId, message);
    else await chrome.tabs.sendMessage(tabId, message, { frameId });
  } catch (e) {
    // The receivers do not send a response; that is not an error.
  }
  return { ok: true };
}

/**
 * Fetches the text-generation models available to the user's key, so the
 * popup can offer an up-to-date list.
 */
async function listModels(provider) {
  if (!PROVIDERS.includes(provider)) throw new Error('Unknown provider: ' + provider);
  const settings = await getSettings();
  const key = { gemini: settings.geminiKey, openai: settings.openaiKey, claude: settings.claudeKey }[provider];
  if (!key) throw new Error('Save an API key for this provider first.');

  if (provider === 'claude') {
    const response = await fetch('https://api.anthropic.com/v1/models?limit=100', { headers: claudeHeaders(key) });
    const data = await parseJsonResponse(response, 'Claude');
    return (data.data || []).map(m => ({ id: m.id, label: m.display_name || m.id }));
  }

  if (provider === 'openai') {
    const response = await fetch('https://api.openai.com/v1/models', { headers: { Authorization: `Bearer ${key}` } });
    const data = await parseJsonResponse(response, 'OpenAI');
    return (data.data || [])
      .map(m => m.id)
      .filter(id => /^(gpt-|o\d|chatgpt-)/.test(id))
      .filter(id => !/(audio|realtime|transcribe|tts|image|search|embedding|instruct)/.test(id))
      .sort()
      .map(id => ({ id, label: id }));
  }

  const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', {
    headers: { 'x-goog-api-key': key }
  });
  const data = await parseJsonResponse(response, 'Gemini');
  return (data.models || [])
    .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map(m => ({ id: String(m.name || '').replace(/^models\//, ''), label: m.displayName || m.name }))
    .filter(m => m.id && /gemini/i.test(m.id));
}

// Second round: tell the model which of its locators failed on the live page and why.
function feedbackSection(feedback) {
  if (!Array.isArray(feedback) || !feedback.length) return '';
  const lines = feedback.slice(0, 8)
    .filter(f => f && typeof f.value === 'string')
    .map(f => `- ${truncate(f.key, 30)}: ${truncate(f.value, 300)} -> ${truncate(f.reason, 120)}`);
  if (!lines.length) return '';
  return `

PREVIOUS ATTEMPT FAILED VERIFICATION ON THE LIVE PAGE:
${lines.join('\n')}
Return corrected locators that match ONLY this element. Do not repeat the failed ones.`;
}

async function generateLocator(elementInfo, feedback) {
  if (!elementInfo) throw new Error('No element information received.');

  let shadowDOMInfo = '';
  if (elementInfo.shadowDOM && elementInfo.shadowDOM.inShadowDOM) {
    shadowDOMInfo = `
SHADOW DOM DETECTED:
- Element is inside Shadow DOM
- Shadow Host: ${elementInfo.shadowDOM.shadowHostTag}${elementInfo.shadowDOM.shadowHostId ? ` id="${elementInfo.shadowDOM.shadowHostId}"` : ''}
- Shadow Mode: ${elementInfo.shadowDOM.shadowMode}
- Shadow Path: ${elementInfo.shadowDOM.shadowPath}
- Host Path: ${elementInfo.shadowDOM.hostPath}`;
  }

  const prompt = `Generate different locator formats for the following HTML element and ONLY return pure JSON as shown below. Do not include code blocks, markdown, explanations, or anything else. Only return JSON:
{
  "css": "...", // CSS selector
  "xpath": "...", // XPath (use dynamic patterns if ID is dynamic)
  "id": "...", // CSS selector (with #)
  "class": "...", // CSS selector (with .)
  "name": "...", // CSS selector (input[name='...'])
  "unique": ["...", "..."], // One or more highly unique XPath expressions that match ONLY this element (as an array)
  "text": "...", // XPath (//*[text()='...'])
  "nameAttr": "...", // CSS selector (input[name='...'])
  "dataTestId": "...", // CSS selector ([data-testid='...'])
  "ariaLabel": "...", // CSS selector ([aria-label='...'])
  "nthChild": "...", // CSS selector (ul > li:nth-child(3))
  "role": "...", // CSS selector ([role='...'])
  "cssPath": "...", // CSS path (html > body > div > ...)
  "sibling": "...", // CSS selector (label + input)
  "customAttr": "..." // CSS selector ([custom-attr='...'])
}
Use null for formats that do not apply to this element.

SPECIAL HANDLING RULES:
1. DYNAMIC IDs: If the ID contains patterns like timestamps, UUIDs, or sequential numbers, use XPath with starts-with(), contains(), or string-length() functions instead of exact match.
2. SHADOW DOM: If element is in Shadow DOM, prefix locators with shadow host information and use shadow-root syntax.
3. STABILITY: Prioritize stable attributes over dynamic ones.
4. UNIQUENESS PRIORITY: Always verify mental uniqueness before suggesting XPath:
   - Avoid generic tags without attributes (//div, //span)
   - Prefer specific attributes like data-testid, id, name over generic classes
   - Combine multiple attributes when single ones might not be unique
   - Use text content only when it's specific and unlikely to change

UNIQUE XPATH EXAMPLES:
- Good: //button[@data-testid="submit-btn" and contains(@class,"primary")]
- Good: //div[@id="user-profile"]//span[contains(text(),"Email:")]
- Bad: //button[1] (position-based, fragile)
- Bad: //div[@class="container"] (likely not unique)

Rules:
- For CSS selector, use tag, #id, and .class. Example: a#cat.list-group-item
- For XPath, use standard XPath format. If ID is dynamic, use pattern-based XPath like //*[starts-with(@id, "prefix_")]
- For ID, prefix with #. If dynamic, use pattern-based approach.
- For Class, prefix with .
- For the "unique" key, generate 2-3 highly reliable and unique XPath expressions that match ONLY this element on the page. Use these strategies in order of preference:
  1. Combine multiple unique attributes (data-testid + class, id + text, etc.)
  2. Use parent-child relationships with unique parent identifiers
  3. Utilize text content with attribute combinations
  4. Employ sibling relationships or position-based selectors only as last resort
  Return as an array and ensure each XPath matches exactly 1 element.
- For "text", use XPath with exact or partial text match.
- For Shadow DOM elements, include shadow-root path information.
- Only return pure JSON, do not include code blocks or explanations.

Element details:
Tag: ${truncate(elementInfo.tagName, 50)}
ID: ${truncate(elementInfo.id, 200)}
Class: ${truncate(elementInfo.className, 300)}
Attributes: ${truncate(JSON.stringify(elementInfo.attributes || []), 2000)}
Text: ${truncate(elementInfo.text)}
XPath: ${truncate(elementInfo.xpath, 500)}${shadowDOMInfo}${feedbackSection(feedback)}`;

  const text = await callLLM(prompt, { json: true });
  const locators = extractJson(text);
  if (!locators || typeof locators !== 'object') {
    throw new Error('AI response could not be parsed as JSON.');
  }
  return locators;
}

async function askAI(userRequest, pageInfo) {
  if (!userRequest || !pageInfo) throw new Error('Missing question or page information.');
  const elements = Array.isArray(pageInfo.elements) ? pageInfo.elements : [];

  const prompt = `You are an expert web automation engineer analyzing this webpage:

URL: ${truncate(pageInfo.url, 300)}
Title: ${truncate(pageInfo.title, 200)}

USER REQUEST: "${truncate(userRequest, 1000)}"

AVAILABLE ELEMENTS ON PAGE (Total: ${elements.length} elements):
${elements.map((el, i) => `
${i + 1}. ${String(el.tag || '').toUpperCase()}${el.id ? ` id="${el.id}"` : ''}${el.class ? ` class="${String(el.class).split(' ').slice(0, 2).join(' ')}"` : ''}
   Text: "${truncate(el.text, 100)}"
   XPath: ${el.xpath}
   CSS: ${el.cssSelector}
`).join('')}

IMPORTANT: Only reference element numbers that exist in the list above (1-${elements.length}).

Please provide a clear and practical response in this format:

RECOMMENDED LOCATOR:
[Provide the best locator - XPath, CSS, or ID]

WHY THIS WORKS:
[Brief explanation of why this locator is reliable]

ALTERNATIVE OPTIONS:
[If needed, provide 1-2 backup locators]

Keep the response conversational and under 200 words. Focus on giving working solutions that can be copied and used immediately.`;

  return callLLM(prompt);
}

const FRAMEWORK_INSTRUCTIONS = {
  'selenium-python': 'Python with Selenium WebDriver - Use pytest structure, WebDriverWait, Page Object Model patterns, and proper exception handling',
  'selenium-java': 'Java with Selenium WebDriver - Use TestNG/JUnit, WebDriverWait, Page Factory pattern, and Maven/Gradle structure',
  'playwright-js': 'JavaScript with Playwright - Use modern async/await, built-in waits, auto-waiting features, and @playwright/test structure',
  'playwright-python': 'Python with Playwright - Use built-in assertions, auto-waiting, and pytest-playwright structure',
  'cypress': 'JavaScript with Cypress - Use cy commands, built-in waits, chainable syntax, and Cypress best practices with proper selectors',
  'webdriverio': 'JavaScript with WebDriverIO - Use modern async/await, built-in waits, page objects, and Mocha/Jasmine test structure'
};

async function generateTestCase(framework, elementInfo) {
  const instructions = FRAMEWORK_INSTRUCTIONS[framework];
  if (!instructions) throw new Error('Unsupported test framework: ' + framework);
  if (!elementInfo || !elementInfo.locators) throw new Error('No element information received.');

  const locators = elementInfo.locators;
  const isUsable = v => typeof v === 'string' && v.trim() && v !== 'null';
  const elementType = String(elementInfo.tag || 'element').toLowerCase();
  const elementText = truncate(elementInfo.text, 200);

  const primaryLocator =
    [locators.id, locators.css, locators.xpath, locators.class].find(isUsable) || '';

  const frames = Array.isArray(elementInfo.frames)
    ? elementInfo.frames.filter(f => typeof f === 'string' && f).map(f => truncate(f, 300))
    : [];
  const frameLines = frames.map((f, i) => `- Frame ${i + 1} XPath: ${f}`).join('\n');
  const frameInstructions = frames.length
    ? `\nThe element is inside ${frames.length > 1 ? 'nested iframes' : 'an iframe'}. ` +
      `Switch into ${frames.length > 1 ? 'these frames in order (outermost first)' : 'this frame'} ` +
      `before locating the element, and switch back afterwards:\n${frameLines}`
    : '';

  const prompt = `Create a ${framework} test for this element.
Framework guidance: ${instructions}

Element: ${elementType} with text "${elementText}"
Primary Locator: ${primaryLocator}${frameInstructions}
Available Locators:
${isUsable(locators.id) ? `- ID: ${locators.id}` : ''}
${isUsable(locators.class) ? `- Class: ${locators.class}` : ''}
${isUsable(locators.css) ? `- CSS: ${locators.css}` : ''}
${isUsable(locators.xpath) ? `- XPath: ${locators.xpath}` : ''}

Requirements:
- Define locators as variables at the top
- Use proper ${framework} syntax and best practices
- Include necessary imports and setup
- Write one focused test method with assertions
- Add proper waits and error handling
- Verify element interaction with assertions
- Maximum 50 lines total
- Use the most reliable locator available

Generate clean, production-ready test code.`;

  return callLLM(prompt);
}
