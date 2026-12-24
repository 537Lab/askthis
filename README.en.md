# AskThis

> Select to ask. Nothing selected? Just type. — a lightweight AI card for your desktop.

While reading, writing or browsing code, press **`⌥⇧D` (macOS) / `Alt+Shift+D` (Windows, Linux)**. No need to open a chat window first.

| Have text to look up? | Have a question to ask? |
| --- | --- |
| **Select text → shortcut → read the answer** | **Select nothing → shortcut → type → `Enter`** |
| Explain a term, translate a passage, understand code | The empty input gets focus; you can also paste text yourself |

In the default automatic mode, no selection means waiting for your input — **not automatically sending old clipboard contents to AI**.

**[Product website](https://537lab.github.io/askthis/en/) · [Download the latest release](https://github.com/537Lab/askthis/releases/latest)** · [Beginner guide](docs/quick-start.md) · [Changelog](CHANGELOG.md) · [Report an issue](https://github.com/537Lab/askthis/issues)

![AskThis v0.1.5 light quick-look card](docs/images/v0.1.5/lookup-light.png)

Bring your own API key and choose your AI service, or use local models through Ollama / LM Studio. No AskThis account or telemetry. **No free cloud credits or built-in ChatGPT / Codex subscription sign-in are included.** Cloud API usage is billed separately by your provider; a web-chat subscription is not API credit.

## v0.5.1 · Reading polish, sharper built-in prompts & cross-platform upgrades

> This page covers **v0.5.1**. Visit [Releases](https://github.com/537Lab/askthis/releases/latest) to download packages for macOS, Windows, and Linux. [Full Changelog](CHANGELOG.md)

- **Local TeX math & steady streaming**: formulas render locally and keep their TeX source when copied in full; streaming preserves scroll position, text selection, and table/code stability; History search highlights and reveals matches inside tables, code and formulas.
- **Pin card, quick switcher & keyboard flow**: pin the popup (`⌘P` / `Ctrl+P`) to write side-by-side; toggle the quick switcher with `⌘K` / `Ctrl+K` (live model search above 8 models); press `⌘1`–`⌘6` (`Ctrl+1`–`6`) for presets and reorder presets in Settings; copy multi-turn threads with `⌘⌥C` / `Ctrl+Alt+C`.
- **Code copy, font zoom & history continuation**: fenced code blocks have language tags and one-click Copy Code; scale font size (`12–18 px`) with `⌘=` / `⌘-` / `⌘0`; use `⌘R` to regenerate, `⌘⇧C` to copy, `⌘,` for Settings; click **Continue in card** in History to resume multi-turn conversations.
- **History search, batch delete & Markdown export**: press `⌘F` / `Ctrl+F` to search across questions, follow-ups, answers, models and prompts; copy Q&A Markdown, export selected conversations, or batch-delete selected entries with confirmation.
- **Resilient providers, streaming usage & on-demand update check**: each provider remembers its last model, handles single-JSON gateways, keeps the last valid answer on failed retries, reports streaming `tok` usage on supported hosts, and checks GitHub Releases on demand in About (zero background telemetry).
- **Cross-platform polish & secret-free backup**: fixed macOS `Option` shortcut recording; Linux tries primary selection first (`wl-paste --primary` on Wayland, `xclip`/`xsel` before `xdotool` on X11); 3-step onboarding and secret-free JSON config import/export.

<details>
<summary>See follow-up and dark-mode cards (v0.1.5 demo screenshots)</summary>

![AskThis v0.1.5 follow-up conversation](docs/images/v0.1.5/follow-up-light.png)

![AskThis v0.1.5 dark quick-look card](docs/images/v0.1.5/lookup-dark.png)

![AskThis v0.1.5 dark code-explanation example](docs/images/v0.1.5/code-dark.png)

</details>

Screenshots show the actual macOS app UI from the v0.1.5 packaged build. Answers come from a local SSE demo service, and header model names are demo labels—not model-performance claims or hardware validation on other platforms. A clipboard source label in a demo does not mean old clipboard text is queried automatically by default. **No-selection typing, selection lookup, multiple providers, streaming and local history logging already existed; they are not new in v0.2.0.**

## One shortcut, two ways to ask

- **Ask about a selection**: capture text from the current app and get an answer in a floating card near your cursor, with follow-ups.
- **Type directly (since v0.1.4)**: with nothing selected, open an empty card with the input focused. Type and press `Enter` to send, `Shift+Enter` for a new line, or `Esc` to close.
- **Your clipboard, your choice**: paste into the input and send, or explicitly choose **Clipboard only** in Settings → General or enable automatic-mode clipboard fallback to query clipboard text directly.
- **Read as it streams**: stop, regenerate, copy, and view collapsible reasoning when the model provides it.
- **Choose models and prompts**: multiple providers, compatible APIs, custom prompts, and 10 built-in presets covering lookup, translation, code explanation, summaries, polishing, plus **ADHD-Friendly Reading**, **Exam-Safe Translation**, **Step-by-Step Hand Trace & Shape Tracking**, and **Humanized Polish** (anti-AI-slop while preserving author voice).
- **Keep it on your desktop**: light / dark themes, Chinese / English UI and local history.

> **Scope:** AskThis handles text, not screenshot recognition / OCR. For images, scanned pages or interfaces with no selectable text, extract the text yourself and paste it in. Selection capture depends on the app and system permissions; it does not work in every application.

## Download & install

Open **[Releases](https://github.com/537Lab/askthis/releases/latest)**, expand **Assets**, and choose your package — not Source code.

| Platform | Which file? | Verification scope |
| --- | --- | --- |
| macOS · Apple silicon | `.dmg` with `arm64` in its name | macOS is the primary validation platform; this does not imply coverage of every chip or OS version |
| macOS · Intel | `.dmg` with `x64` in its name | Same scope; choose the package matching your chip |
| Windows | `setup` installer / `portable` `.exe` | Earlier releases had install, launch and shortcut checks on real hardware; **v0.1.4–v0.1.5 interactions still need hardware re-testing** |
| Linux | `.AppImage` / `.deb` | Builds provided; **not yet tested on real hardware** |

### First launch

- **macOS**: open the `.dmg`, drag AskThis into Applications, then launch it from there. Releases do not have Apple Developer ID signing or notarization, so macOS may block them. Verify the download came from this repository before following the system's Open / Open Anyway prompts. See the [beginner guide](docs/quick-start.md#2-download--install).
- **Windows**: run the installer. If SmartScreen warns, verify the source before choosing **More info → Run anyway**.
- **macOS permissions**: reading a selection requires Accessibility access. Updates may require permission again. If toggling it does not help, remove the old entry, re-add `/Applications/AskThis.app`, enable it, and restart AskThis. Keychain access may also need your confirmation again.

## First use

1. **Launch AskThis.** A manual launch opens Settings; the app then lives in the menu bar / tray.
2. **Connect a model.** In Settings → Providers, select a service, save your API key, click **Fetch models**, and select a model. Configure local services according to their setup.
3. **Try typing first.** Clear any text selection, press `⌥⇧D` / `Alt+Shift+D`, type “Explain recursion in one sentence”, and press `Enter`.
4. **Try a selection.** Select a word in a webpage or document and press the same shortcut. If macOS requests permission, grant it and restart.

### Everyday usage

| What you want | How |
| --- | --- |
| Look up selected text | Select text → shortcut (default automatic mode) |
| Ask a question | No selection → shortcut → type → `Enter` |
| Query text you copied | Open an empty card → paste → `Enter` |
| Always type; never capture a selection | Settings → General → Text capture → Manual input |
| Explicitly read the clipboard | Settings → General → Text capture → Clipboard only |
| Follow up | Type in the bottom input → `Enter` or Send; `Shift+Enter` for a new line |
| Draft the next question | Type while an answer streams; send after completion or stopping, with no automatic queue |
| Copy an answer | Click **Copy** under that answer; the card stays open |
| Read earlier content | Scroll up; **Back to latest** resumes following |
| Close the card | `Esc` or the top-right ✕; during IME composition, handle the candidate first |
| Move Settings on Mac | Drag the top blank strip or the sidebar's **Settings** title |
| Change the shortcut | Settings → Shortcut & Interaction |

## Providers & models

Supports OpenAI, Anthropic, DeepSeek, Google Gemini, OpenRouter, Moonshot (Kimi), Zhipu GLM, SiliconFlow, xAI, Ollama / LM Studio, and custom OpenAI / Anthropic-compatible endpoints.

- **Choose a service, then a model**: use **Fetch models** to check what your account can access. Presets are a starting point; availability is determined by the provider.
- **Reasoning level**: off / low / medium / high / max, mapped per provider. Actual support depends on the model and gateway.
- **Custom endpoints**: enter your provider's API URL (OpenAI-compatible URLs usually end in `/v1`), key and model ID. Compatibility depends on the endpoint's implementation.

<details>
<summary>Reasoning parameter mapping (advanced)</summary>

| Provider | Reasoning parameter |
| --- | --- |
| OpenAI / Gemini / Kimi / GLM / xAI / SiliconFlow | `reasoning_effort` (values mapped per provider) |
| DeepSeek | `reasoning_effort` + `thinking: disabled` when off |
| Anthropic | `output_config.effort` + adaptive thinking |
| OpenRouter | `reasoning: { effort }` |
| Local (Ollama / LM Studio) | Not sent |

</details>

## Privacy & security

- **What is sent**: a captured selection is queried directly. Typed / pasted text is sent with `Enter` or Send, with no concurrent submission while generating. Explicit clipboard mode reads and queries clipboard text.
- **Where it goes**: requests go directly to the model service you configured, not through an AskThis relay. Check your cloud provider's data policy before sending sensitive content.
- **Local storage**: history stays on your machine. API keys are encrypted with OS secure storage; if that storage is unavailable, keys stay in memory rather than silently falling back to plaintext.
- **Custom request headers**: stored in `config.json`, **not encrypted**. Prefer the API key field for credentials.
- **Clipboard and capture**: the default automatic mode does not submit old clipboard text. Enabling **Use clipboard when nothing is selected** opts into querying it when capture finds no selection. Selection capture may simulate Copy and restore previous plain-text clipboard contents; complete restoration of images or other non-text formats is not guaranteed. Choose **Manual input** to avoid selection capture and copy actions.
- **Network**: requests follow the system proxy settings. There is no analytics, crash reporting or telemetry.

## Troubleshooting & platform limits

- **Shortcut does nothing?** Another app may have claimed it. Change it in Settings → Shortcut & Interaction; registration failures are shown there.
- **Empty card when nothing is selected?** This has been the default since v0.1.4. Type or paste, then press `Enter` to send. Old clipboard text is queried directly only if you explicitly choose clipboard mode or enable clipboard fallback.
- **Selected text produces no answer?** The app may not expose readable text, or permission may not be active. Copy manually, open the card and paste. On macOS, also check Accessibility access.
- **Windows / Linux capture?** Windows tries UI Automation first; Linux X11 tries `xclip` / `xsel` primary selection before falling back to `xdotool` (`Ctrl+C` can interrupt a terminal process — use **Manual input** in terminals). Wayland reads primary selection via `wl-paste --primary --no-newline` when available and supported by the desktop; otherwise paste manually or explicitly use clipboard mode. Global shortcuts also depend on the desktop environment.
- **Requests fail behind a proxy?** Enable your proxy app's **system proxy** mode, and check your API key, account balance and model access.

## Building from source

Requirements: Node.js 20.19+ (22 LTS recommended), npm 10+.

```bash
git clone https://github.com/537Lab/askthis.git askthis && cd askthis
npm install
npm run dev          # development (HMR)
npm run test:unit    # no GUI, installed-app launch or global shortcut use
npm run typecheck    # type-check main + renderer
npm run build        # production build into out/
npm run pack:mac     # macOS; use pack:win / pack:linux for Windows / Linux
```

`allowScripts` in `package.json` declares dependencies that need install scripts. If your package manager asks, review them before approving.

<details>
<summary>Project structure</summary>

```text
src/
├── main/        Electron: windows, tray, selection capture, model requests, local storage
├── preload/     contextBridge API (window.api)
├── shared/      Types, provider presets, i18n, defaults
└── renderer/    React: quick-look card and settings
```

</details>

## Documentation & contributing

- [Beginner guide](docs/quick-start.md) · [中文文档](README.md) · [中文新手教程](docs/quick-start.zh-CN.md)
- [Issues](https://github.com/537Lab/askthis/issues) and [PRs](CONTRIBUTING.md) welcome. Windows / Linux hardware reports are especially useful: include your OS, app version, text capture mode and reproduction steps.
- [v0.1.5 bilingual release notes](docs/releases/v0.1.5.md) · [Release scope and verification](docs/releases/verification-v0.1.5.json)
- [Changelog](CHANGELOG.md) · [MITNC-1.0 license](LICENSE)
