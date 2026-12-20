// Background service worker: talks to the AI providers.
// API keys are entered by the user in the extension popup and kept in
// chrome.storage.local (private to the extension). They are never bundled
// with the source code.

const GEMINI_MODEL = 'gemini-2.5-flash';
const OPENAI_MODEL = 'gpt-4o-mini';
const CLAUDE_MODEL = 'claude-opus-5-5';
const ANTHROPIC_VERSION = '2026-10-21';
const DEFAULT_API_PROVIDER = 'gemini';
const PROVIDERS = ['gemini', 'openai', 'claude'];

const MAX_TEXT_LENGTH = 500;

async function getSettings() {
  const stored = await chrome.storage.local.get(['GEMINI_API_KEY', 'OPENAI_API_KEY', 'CLAUDE_API_KEY', 'apiProvider']);
  return {
    geminiKey: (stored.GEMINI_API_KEY || '').trim(),
    openaiKey: (stored.OPENAI_API_KEY || '').trim(),
    claudeKey: (stored.CLAUDE_API_KEY || '').trim(),
    provider: PROVIDERS.includes(stored.apiProvider) ? stored.apiProvider : DEFAULT_API_PROVIDER
  };
}

/**
 * Calls the Claude Messages API directly (the extension has no build step, so
 * there is no bundled SDK). The user's own key is used, hence the
 * direct-browser-access header that Anthropic requires for browser origins.
 */
async function callClaude(apiKey, prompt, json) {
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': ANTHROPIC_VERSION,
      'anthropic-beta': 'server-side-fallback-2026-07-01',
      'anthropic-dangerous-direct-browser-access': 'true'
    },
    body: JSON.stringify({
      model: CLAUDE_MODEL,
      max_tokens: 16000,
      output_config: { effort: 'medium' },
      // If a safety classifier declines the request, retry it server-side on
      // the fallback model Anthropic recommends for that refusal category.
      fallbacks: 'default',
      system: json
        ? 'You generate locators for HTML elements. Always answer with valid JSON only.'
        : 'You are an expert web test automation engineer.',
      messages: [{ role: 'user', content: prompt }]
    })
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
  const { geminiKey, openaiKey, claudeKey, provider } = await getSettings();

  if (provider === 'claude') {
    if (!claudeKey) {
      throw new Error('Claude API key is not set. Open the extension popup and add it under "API Settings".');
    }
    return callClaude(claudeKey, prompt, json);
  }

  if (provider === 'openai') {
    if (!openaiKey) {
      throw new Error('OpenAI API key is not set. Open the extension popup and add it under "API Settings".');
    }
    const body = {
      model: OPENAI_MODEL,
      messages: [
        {
          role: 'system',
          content: json
            ? 'You generate locators for HTML elements. Always answer with valid JSON only.'
            : 'You are an expert web test automation engineer.'
        },
        { role: 'user', content: prompt }
      ],
      temperature: 0.2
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
    throw new Error('Gemini API key is not set. Open the extension popup and add it under "API Settings".');
  }
  const body = { contents: [{ parts: [{ text: prompt }] }] };
  if (json) body.generationConfig = { responseMimeType: 'application/json' };

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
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
    generateLocator: () => generateLocator(request.elementInfo).then(async locatorObj => {
      await chrome.storage.session.set({ lastLocator: locatorObj }).catch(() => {});
      return { locatorObj };
    }),
    askAI: () => askAI(request.request, request.pageInfo).then(result => ({ result })),
    generateTestCase: () => generateTestCase(request.framework, request.elementInfo).then(result => ({ result })),
    getLastLocator: () => chrome.storage.session.get('lastLocator').then(r => ({ locatorObj: r.lastLocator || null }))
  };

  const handler = handlers[request?.action];
  if (!handler) return false;

  handler()
    .then(sendResponse)
    .catch(error => {
      console.error(`[AI Locator Inspector] ${request.action} failed:`, error);
      sendResponse({ error: error.message || String(error) });
    });
  return true; // keep the message channel open for the async response
});

async function generateLocator(elementInfo) {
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
XPath: ${truncate(elementInfo.xpath, 500)}${shadowDOMInfo}`;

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

  const prompt = `Create a ${framework} test for this element.
Framework guidance: ${instructions}

Element: ${elementType} with text "${elementText}"
Primary Locator: ${primaryLocator}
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
