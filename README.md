# 🤖 AI Locator Inspector

[![Chrome Extension](https://img.shields.io/badge/Chrome-Extension_(Manifest_V3)-blue)](#-installation)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![JavaScript](https://img.shields.io/badge/JavaScript-ES6+-yellow)](https://developer.mozilla.org/en-US/docs/Web/JavaScript)

> **Advanced element locator generator with AI assistance for test automation**

An intelligent Chrome extension that helps QA engineers and automation developers generate reliable locators (XPath, CSS Selector, etc.) for web elements with the power of artificial intelligence.

## 🌟 Features

### 🎯 Smart Locator Generation
- **Unique XPath Generation**: Creates highly specific XPath expressions that match only the target element
- **CSS Selector Optimization**: Generates efficient and maintainable CSS selectors
- **Dynamic ID Pattern Recognition**: Automatically detects and handles dynamic IDs with patterns
- **Multiple Locator Types**: Supports XPath, CSS, ID, Class, Name, Data attributes, and more

### 🤖 AI-Powered Assistance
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
- **Shadow DOM Support**: Handles Shadow DOM elements seamlessly
- **Match Count**: Shows how many elements on the page each locator matches
- **Test Code Download**: Copy or download generated test code
- **Copy History**: Keeps the last 10 copied locators
- **Encrypted API key storage** (password-protected, see [API Keys](#api-keys))
- **Light / Dark Theme**

## 🚀 Installation

### Manual Installation
1. Clone this repository:
   ```bash
   git clone https://github.com/ugursaglamm/ai-locator-inspector.git
   ```

2. Open Chrome and navigate to `chrome://extensions/`

3. Enable "Developer mode" in the top-right corner

4. Click "Load unpacked" and select the project directory

5. The extension will appear in your Chrome toolbar

## 🔧 Configuration

### API Keys
AI features need an API key from **Google Gemini**, **OpenAI** or **Anthropic Claude**:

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

- The list contains recommended models for each provider (defaults: `gemini-3.5-flash-lite`, `gpt-4o-mini`, `claude-opus-5-5`).
- Click **↻** to load every model available to your API key directly from the provider.
- Choose **Custom model…** to type any model ID and press Enter.

The choice is saved per provider.

For the built-in Claude models (except Haiku), requests use server-side fallback (`fallbacks: "default"`): if a safety classifier declines a request, it is retried automatically on the fallback model Anthropic recommends.

## 📖 Usage

### Basic Usage
1. **Activate Extension**: Click the extension icon in your Chrome toolbar
2. **Select Element**: Click "Start Element Selection" and hover over any web element (press `Esc` to cancel)
3. **Generate Locators**: Click on the element to generate multiple locator options
4. **Copy & Use**: Copy the desired locator and use it in your test scripts

### AI Assistant
1. **Ask Questions**: Use the AI chat feature to ask questions about elements
2. **Get Suggestions**: Receive intelligent recommendations for better locators
3. **Generate Test Code**: Get ready-to-use code snippets for your framework

## 🏗️ Architecture

### Core Components
- **Content Script** (`content.js`): Handles element selection and DOM interaction (injected only into the tab you inspect)
- **Background Script** (`background.js`): Manages AI API calls and extension lifecycle
- **Popup Interface** (`popup.html/js`): User interface for extension controls

### Key Algorithms
- **Unique XPath Generation**: Algorithm that prioritizes stable attributes
- **Dynamic Pattern Detection**: Regex-based system for identifying dynamic ID patterns
- **Locator Recommendation**: Fixed priority order (unique XPath, CSS, ID, …) decides which locator is highlighted as the recommended one

## 🤝 Contributing

Contributions and bug reports are welcome – open an issue or a pull request.

### Development Setup
```bash
# Clone the repository
git clone https://github.com/ugursaglamm/ai-locator-inspector.git

# Install dependencies (if any)
cd ai-locator-inspector

# Load extension in Chrome for development
# Navigate to chrome://extensions/, enable Developer mode, and load unpacked
```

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

- **On-demand access**: The extension has no access to websites by default. The content script is injected only into the active tab when you click "Start Element Selection" (`activeTab`).
- **What is sent to the AI provider**: Only when you use an AI feature – the selected element's tag, attributes, text (truncated) and XPath; for "Ask AI", your question, the page URL without query string/hash, the title and a short list of buttons/links. Full page HTML is never sent.
- **API keys**: Encrypted at rest with your password (AES-256-GCM) or kept in memory only; sent only to the selected provider over HTTPS (Gemini key is sent in a header, not in the URL). Malware that is running while your keys are unlocked could still read them, so keep your computer clean and set spending limits.
- **No telemetry**: The extension does not collect analytics or send data anywhere else.
- **Safe rendering**: Page content and AI responses are HTML-escaped before being displayed.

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