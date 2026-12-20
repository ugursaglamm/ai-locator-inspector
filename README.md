<p align="center">
  <img src="docs/icon/icon.svg" width="112" height="112" alt="AI Locator Inspector logo">
</p>

<h1 align="center">AI Locator Inspector</h1>

<p align="center">
  <a href="#-installation"><img src="https://img.shields.io/badge/Chrome-Extension_(Manifest_V3)-blue" alt="Chrome Extension (Manifest V3)"></a>
  <a href="https://opensource.org/licenses/MIT"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"></a>
  <a href="https://developer.mozilla.org/en-US/docs/Web/JavaScript"><img src="https://img.shields.io/badge/JavaScript-ES6+-yellow" alt="JavaScript"></a>
  <a href="https://github.com/ugursaglamm/ai-locator-inspector/actions/workflows/test.yml"><img src="https://github.com/ugursaglamm/ai-locator-inspector/actions/workflows/test.yml/badge.svg" alt="Tests"></a>
</p>

> **Advanced element locator generator with AI assistance for test automation**

An intelligent Chrome extension that helps QA engineers and automation developers generate reliable locators (XPath, CSS Selector, etc.) for web elements with the power of artificial intelligence.

## 📸 Screenshots

| Locator panel on a page | Extension popup |
|---|---|
| ![Locator panel showing unique XPath, CSS and other locators with match counts](docs/screenshots/locator-panel.png) | ![Popup with provider and model selection](docs/screenshots/popup.png) |

## 🌟 Features

### 🎯 Smart Locator Generation
- **Works without AI**: Locators are generated on the page instantly – no API key, quota or network needed
- **Every locator is verified**: Each one is checked against the live page; unique XPaths match *only* the selected element
- **Readable anchors**: Uses test ids, labels (`//label[normalize-space()="Email"]/following::input[1]`) and nearby headings for repeated cards, with position-based paths only as a last resort
- **Unique XPath Generation**: Creates highly specific XPath expressions that match only the target element
- **CSS Selector Optimization**: Generates efficient and maintainable CSS selectors
- **Dynamic ID Pattern Recognition**: Automatically detects and handles dynamic IDs with patterns
- **Multiple Locator Types**: Supports XPath, CSS, ID, Class, Name, Data attributes, and more

### 🤖 AI-Powered Assistance
- **Verified AI suggestions**: AI locators are tested on the page before they are shown; those that match nothing, the wrong element or several elements are discarded (with the reason). If none of its unique XPaths pass, the AI gets one retry with that feedback
- **Choose your AI**: Google Gemini, OpenAI or Anthropic Claude – pick the provider and model in the popup
- **Intelligent Suggestions**: AI analyzes element context to suggest the most reliable locators
- **Test Code Generation**: Generates ready-to-use test code for popular frameworks
- **Natural Language Queries**: Ask questions about elements in plain language

### 🛠️ Framework Support
- **Selenium** (Python, Java)
- **Playwright** (JavaScript, Python)
- **Cypress** (JavaScript)
- **WebDriverIO** (JavaScript)

### 🔧 Advanced Features
- **iframe Support**: Select elements inside iframes; the panel shows the frame locator to switch into first
- **Shadow DOM Support**: Generates host-based paths for elements inside open shadow roots
- **Isolated UI**: The panel lives in a closed Shadow DOM, so page styles can't break it and page scripts can't read it
- **Match Count**: Shows how many elements on the page each locator matches
- **Test Code Download**: Copy or download generated test code
- **Copy History**: Keeps the last 10 copied locators
- **Encrypted API key storage** (password-protected, see [API Keys](#api-keys))
- **Light / Dark Theme**

## 🚀 Installation

### Option 1: Download the ready-made zip (recommended)
1. Go to the [latest release](https://github.com/ugursaglamm/ai-locator-inspector/releases/latest) and download `ai-locator-inspector-vX.Y.Z.zip`
2. **Extract** it to a folder you will keep (Chrome cannot install the zip directly)
3. Open `chrome://extensions/` and turn on **Developer mode** (top right)
4. Click **Load unpacked** and select the extracted folder (the one that contains `manifest.json`)

**Updating:** extract the new zip over the same folder and click the reload icon on the extension card. Settings and encrypted API keys are kept.

### Option 2: From source
1. Clone this repository:
   ```bash
   git clone https://github.com/ugursaglamm/ai-locator-inspector.git
   ```
2. Open `chrome://extensions/` and enable **Developer mode**
3. Click **Load unpacked** and select the **`extension`** folder inside the project

## 🔧 Configuration

### API Keys
Locator generation works **without** an API key. AI suggestions, "Ask AI" and test code generation need a key from **Google Gemini**, **OpenAI** or **Anthropic Claude**:

1. Click the extension icon and open **API Settings**.
2. Paste your key(s).
3. *(Recommended)* Enter a password (8+ characters) and click **Save**. The keys are encrypted with it and remembered; you enter the password once per browser session to **Unlock** them.
   Without a password, keys are kept in memory only and disappear when the browser closes.
4. Choose the provider from the dropdown.

How keys are protected:
- With a password, only an **AES-256-GCM** encrypted blob (key derived with PBKDF2-SHA-256, 600,000 iterations) is written to disk – never the clear-text key.
- Unlocked keys live only in `chrome.storage.session` (memory, cleared when the browser closes, not readable by web pages).
- **Lock** clears them from memory; **Forget keys** deletes everything.
- They are not part of the source code and are sent only to the provider you selected.

> ⚠️ Never commit API keys to the repository. Use a strong password and set a spending limit on each key in the provider's dashboard.

### Choosing a Model
Pick the model right under the provider dropdown in the popup:

- The list contains recommended models for each provider (defaults: `gemini-3.5-flash-lite`, `gpt-4o-mini`, `claude-haiku-5-5`). The defaults are fast, low-cost models; pick a larger one (e.g. Claude Sonnet 5.5 / Opus 5.5) if you need better test code.
- Click **↻** to load every model available to your API key directly from the provider.
- Choose **Custom model…** to type any model ID and press Enter.

The choice is saved per provider.

For Claude Sonnet, Opus and Fable, requests use server-side fallback (`fallbacks: "default"`): if a safety classifier declines a request, it is retried automatically on the fallback model Anthropic recommends.

## 📖 Usage

### Basic Usage
1. **Activate Extension**: Click the extension icon in your Chrome toolbar
2. **Select Element**: Click "Start Element Selection" and hover over any web element (press `Esc` to cancel)
3. **Generate Locators**: Click on the element – verified locators appear immediately, AI suggestions are added below them a moment later
4. **Copy & Use**: Copy the desired locator and use it in your test scripts

### Elements inside iframes
- **Same-site iframes** work automatically.
- **Iframes from other sites** (payment widgets, embedded forms, …): the popup shows an **Allow frames** button for that page. It asks Chrome for access to *only those sites*; you can revoke it any time in `chrome://extensions`.
- The panel shows the iframe's locator. Switch into the frame in your test before using the element locators (generated test code does this for you).

### AI Assistant
1. **Ask Questions**: Use the AI chat feature to ask questions about elements
2. **Get Suggestions**: Receive intelligent recommendations for better locators
3. **Generate Test Code**: Get ready-to-use code snippets for your framework

## 🏗️ Architecture

### Project Layout
```
extension/   the Chrome extension itself (load this folder in Chrome)
tests/       unit tests (node --test + jsdom)
docs/        screenshots and the icon source (SVG)
```

### Core Components
- **Locator Core** (`extension/locator-core.js`): Pure locator logic (XPath/CSS generation, match counting) – no Chrome APIs, unit-tested
- **Content Script** (`extension/content.js`): Element selection, frame messaging and the in-page panel (closed Shadow DOM); injected only into the tab you inspect
- **Background Script** (`extension/background.js`): AI provider calls, model listing and message relay between frames
- **Popup Interface** (`extension/popup.html/js`): Provider/model selection, API key settings, start button
- **Key Vault** (`extension/key-vault.js`): Password-based encryption of the API keys (Web Crypto)

### Key Algorithms
- **Unique XPath Generation**: Algorithm that prioritizes stable attributes
- **Dynamic Pattern Detection**: Regex-based system for identifying dynamic ID patterns
- **Verification**: Every locator (local or AI) is evaluated on the live page and must select the chosen element
- **Locator Recommendation**: The first locator in a fixed priority order (unique XPath, CSS, ID, …) that matches exactly the selected element is highlighted

## 🤝 Contributing

Contributions and bug reports are welcome – open an issue or a pull request.

### Development Setup
```bash
# Clone the repository
git clone https://github.com/ugursaglamm/ai-locator-inspector.git

cd ai-locator-inspector

# Run the tests (Node.js 20+; jsdom is only a dev dependency, not part of the extension)
npm install
npm test

# Load extension in Chrome for development
# Navigate to chrome://extensions/, enable Developer mode, and load unpacked -> select the extension/ folder
```

### Releasing
1. Bump `version` in `extension/manifest.json` and `package.json` (a test checks that they match)
2. Commit, then tag and push: `git tag v1.7.0 && git push origin v1.7.0`
3. GitHub Actions runs the tests, zips the `extension/` folder and publishes the release with install notes

Tests live in `tests/` and run automatically on every push via GitHub Actions. They cover locator generation, the AI provider requests, key encryption, and the panel/popup behaviour (including HTML-escaping of page and AI content).

### Code Style
- Use ES6+ features
- Follow consistent naming conventions
- Add comments for complex logic
- Test thoroughly across different websites

## 📊 Technical Specifications

### Browser Support
- ✅ Chrome 102+ (Manifest V3, `storage.session` is required)
- Other Chromium-based browsers should work but are not tested
- ⚠️ Firefox is not supported yet

### Requirements
- An API key for at least one provider (Gemini, OpenAI or Claude)
- Locator generation time depends on the AI provider and model you choose

## 🛡️ Privacy & Security

- **On-demand access**: The extension has no access to websites by default. The content script is injected only into the active tab when you click "Start Element Selection" (`activeTab`). Access to other sites' iframes is requested per site, only when you click **Allow frames**.
- **What is sent to the AI provider**: Only when you use an AI feature – the selected element's tag, attributes, text (truncated) and XPath; for "Ask AI", your question, the page URL without query string/hash, the title and a short list of buttons/links. Full page HTML is never sent.
- **API keys**: Encrypted at rest with your password (AES-256-GCM) or kept in memory only; sent only to the selected provider over HTTPS (Gemini key is sent in a header, not in the URL). Malware that is running while your keys are unlocked could still read them, so keep your computer clean and set spending limits.
- **No telemetry**: The extension does not collect analytics or send data anywhere else.
- **Safe rendering**: Page content and AI responses are inserted as text, never as HTML, inside a closed Shadow DOM that the page cannot access.

## 🚀 Roadmap

Planned ideas (no dates):
- [ ] Firefox support
- [ ] Visual locator generation
- [ ] Batch element processing
- [ ] Custom locator patterns
- [ ] Locator history export

## 📄 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

## 🙏 Acknowledgments

- Anthropic for Claude API
- OpenAI for GPT API
- Google for Gemini API
- Chrome Extension developers community
- Test automation community feedback

## 📞 Support

- **Issues**: [GitHub Issues](https://github.com/ugursaglamm/ai-locator-inspector/issues)

## 🌟 Show Your Support

If this project helps you, please consider:
- ⭐ Starring the repository
- 🐛 Reporting bugs
- 💡 Suggesting new features
- 🤝 Contributing code

---

**Made with ❤️ for the Test Automation Community** 