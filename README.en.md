# AskThis

> Select to ask. Nothing selected? Just type. — a lightweight AI card for your desktop.

While reading, writing or browsing code, press **`⌥⇧D` (macOS) / `Alt+Shift+D` (Windows, Linux)**. No need to open a chat window first.

| Have text to look up? | Have a question to ask? |
| --- | --- |
| **Select text → shortcut → read the answer** | **Select nothing → shortcut → type → `Enter`** |
| Explain a term, translate a passage, understand code | The empty input gets focus; you can also paste text yourself |

In the default automatic mode, no selection means waiting for your input — **not automatically sending old clipboard contents to AI**.

**[Product website](https://537lab.github.io/askthis/en/) · [Download the latest release](https://github.com/537Lab/askthis/releases/latest)** · [Beginner guide](docs/quick-start.md) · [Changelog](CHANGELOG.md) · [Report an issue](https://github.com/537Lab/askthis/issues)

![AskThis pure-light quick-look card with contextual follow-up chips](docs/images/v0.5.1/lookup-chips.png)

Bring your own API key and choose your AI service, or run local models through Ollama / LM Studio for free. AskThis is open source, requires no account, uses no third-party relay, and includes zero telemetry. Keys live in your OS keychain. **No free cloud credits or built-in ChatGPT / Codex subscription sign-in are included.** Cloud API usage is billed separately by your provider; a web-chat subscription is not API credit.

## v0.5.3 · Contextual follow-ups, multi-snippet staging & 10-preset quick switcher

> This page covers **v0.5.3**. Visit [Releases](https://github.com/537Lab/askthis/releases/latest) to download packages for macOS, Windows, and Linux. [Full Changelog](CHANGELOG.md)

- **Select to ask + context-aware 3-chip follow-ups**: automatically offers 3 tailored one-click follow-up chips based on what you're looking at (vocabulary: 2 example sentences / synonym contrast / common pitfalls; code: walk line by line / edge cases / minimal example; math derivation: plug in numbers / counterexample / comparison table).
- **`+ Grab Selection ⌥⇧A` multi-snippet staging**: click the blue button in the card footer or press `⌥⇧A` (`Alt+Shift+A` on Windows/Linux) to queue scattered prompts, conditions, or code blocks as `[Snippet 1]`, `[Snippet 2]`, and send them together in one shot.
- **Local offline LaTeX & steady reading**: formulas render locally with zero external CDN and copy cleanly as TeX source; streaming preserves scroll position, text selection, and table/code stability; History search highlights and reveals matches inside tables, code, and formulas.
- **`⌘K` two-column quick switcher (10 built-in presets)**: press `⌘K` / `Ctrl+K` to toggle prompts, model, and reasoning effort (with live search above 8 models). Includes Quick Lookup (Chinese & English), Translate, Explain Code, Summarize, Polish, **ADHD-Friendly Reading**, **Exam-Safe Translation** (plain-language decoding + formula prerequisites), **Step-by-Step Hand Trace** (dimension checks + cheat-sheet summary), and **Humanized Polish** (`unslop-zh`, blending fidelity-first de-AI-slop with natural author voice). Re-answer immediately or reorder presets in Settings.
- **Pin card, live shortcut hints & full keyboard flow**: OS-formatted live shortcut hints appear on buttons and tooltips; pin the popup (`⌘P` / `Ctrl+P`) to write side-by-side; press `⌘1`–`⌘6` (`Ctrl+1`–`6`) for the first 6 presets; copy multi-turn threads with `⌘⌥C` / `Ctrl+Alt+C`; fenced code blocks include language tags and one-click Copy Code; scale font size (`12–18 px`) with `⌘=` / `⌘-` / `⌘0`; use `⌘R` to regenerate, `⌘⇧C` to copy, `⌘,` for Settings; click **Continue in card** in History to resume multi-turn conversations.
- **History management, friendly onboarding & cross-platform polish**: press `⌘F` / `Ctrl+F` to search across questions, follow-ups, answers, models, and prompts, copy Q&A Markdown, export selected threads, or batch-delete visible filtered rows with confirmation; missing-key cards warmly guide you to enter your own API key or connect local Ollama for free; each provider remembers its last model, keeps the last valid answer on failed retries, displays streaming `tok` usage, and supports on-demand GitHub Release checks (zero telemetry); Linux tries primary selection first (`wl-paste --primary` on Wayland, `xclip`/`xsel` before `xdotool` on X11).

<details>
<summary>See pure-light captures: multi-snippet math, ⌘K quick switcher & code explanation (compiled renderer demo)</summary>

![AskThis pure-light step-by-step math with offline LaTeX and staged snippets](docs/images/v0.5.1/staged-math.png)

![AskThis pure-light ⌘K two-column quick switcher showing all 10 built-in presets](docs/images/v0.5.1/quick-switcher.png)

![AskThis pure-light code explanation card with code-specific follow-up chips](docs/images/v0.5.1/dark-code.png)

</details>

All four screenshots are **pure-light 2× captures** of the compiled Electron renderer (captured on `v0.5.1` with isolated demo payloads and no UI redrawing; `v0.5.3` updates onboarding hints, docs, and release packaging). Header model names like `gpt-5.4-mini` are demo labels—not online model benchmarks or hardware validation on other platforms. A dark theme is also available in Settings. Historical `v0.1.5` screenshots remain archived under `docs/images/v0.1.5/`.

## One shortcut, two ways to ask

- **Ask about a selection**: capture text from the current app and get an answer in a floating card near your cursor, with follow-ups.
- **Type directly (since v0.1.4)**: with nothing selected, open an empty card with the input focused. Type and press `Enter` to send, `Shift+Enter` for a new line, or `Esc` to close.
- **Your clipboard, your choice**: paste into the input and send, or explicitly choose **Clipboard only** in Settings → General or enable automatic-mode clipboard fallback to query clipboard text directly.
- **Read as it streams**: stop, regenerate, copy, and view collapsible reasoning when the model provides it.
- **Choose models and prompts**: multiple providers, compatible APIs, custom prompts, and 10 built-in presets covering lookup, translation, code explanation, summaries, polishing, plus **ADHD-Friendly Reading**, **Exam-Safe Translation**, **Step-by-Step Hand Trace & Shape Tracking**, and **Humanized Polish** (anti-AI-slop while preserving author voice).
- **Keep it on your desktop**: light / dark themes, Chinese / English UI and local history.

> **Scope:** AskThis handles text, not screenshot recognition / OCR. For images, scanned pages or interfaces with no selectable text, extract the text yourself and paste it in. Selection capture depends on the app and system permissions; it does not work in every application.

## Honest Comparison

Every tool shines at a different job—pick the one that fits your daily workflow:

| Feature | **AskThis** | Bob | Easydict | PopClip | Immersive Translate | Raycast |
| --- | --- | --- | --- | --- | --- | --- |
| **Platforms** | **macOS / Win / Linux** | macOS | macOS | macOS | Browser extension (primary) | macOS (Win expanding) |
| **License & Cost** | **Open source (MITNC-1.0) · Free BYOK + local Ollama, no subscription or telemetry** | Commercial paid (App Store) | Open source · BYOK / free built-in engines | Paid one-time | Freemium subscription · BYOK supported | Freemium (AI needs Pro or extension BYOK) |
| **No-selection typing** | **Yes** (blank card waits for input; never silently sends old clipboard) | Manual input window | Manual input window | Selection-driven | Page/document-driven | Launcher prompt |
| **Multi-snippet staging** | **`+ Grab Selection` across pages into one prompt** | No native staging | No native staging | Single selection | Not applicable | Manual copy/paste |
| **Context-aware follow-ups** | **3 tailored one-click chips per context** | Single-shot lookup focus | Single-shot lookup focus | Extension-dependent | Bilingual overlay focus | Custom commands |
| **Offline LaTeX math** | **Local rendering; copy preserves TeX source** | Not primary focus | Not primary focus | Not primary focus | Not primary focus | Extension-dependent |
| **OCR / full-page translation** | No OCR or full-page translation | Strong OCR & translation | Strong OCR & dictionaries | Extension-dependent | Strong full-page web & PDF | Not primary focus |

> If you need screenshot OCR or full-page bilingual web/PDF translation, Bob, Easydict, and Immersive Translate are excellent tools. If you want a **cross-platform desktop card that stages scattered snippets, renders LaTeX offline, and runs BYOK / local Ollama with zero subscription or telemetry**, AskThis fills that gap.

## Download & install

Open **[Releases](https://github.com/537Lab/askthis/releases/latest)**, expand **Assets**, and choose your package for `v0.5.3` — not Source code.

| Platform | Which file? | Verification scope |
| --- | --- | --- |
| macOS · Apple silicon | `AskThis-0.5.3-arm64.dmg` | macOS is the primary hardware-verified platform; this does not imply coverage of every chip or OS version |
| macOS · Intel | `AskThis-0.5.3-x64.dmg` | Same scope; choose the package matching your chip |
| Windows | `AskThis-0.5.3-setup-x64.exe` / `setup-arm64.exe` / `portable-x64.exe` | CI smoke-tested; earlier releases were hardware-checked, **v0.5.3 interactions await hardware re-verification** |
| Linux | `AskThis-0.5.3-x64.AppImage` / `.deb` | CI smoke-tested; **not yet verified on real hardware** |

> ### First Open (unsigned open-source builds · 2 quick steps)
>
> Releases are not yet signed with an Apple Developer ID or Windows EV certificate, so your OS may show a security prompt on first launch. Confirm the download came from `537Lab/askthis` Releases, then follow the 2 steps below (**no need to disable OS protections**):
>
> - **macOS (Gatekeeper)**
>   1. Open the `.dmg`, drag AskThis into **Applications**, and try opening it once.
>   2. Go to **System Settings → Privacy & Security → Open Anyway**. If macOS still blocks it, run in Terminal:
>      ```bash
>      xattr -dr com.apple.quarantine /Applications/AskThis.app
>      ```
> - **Windows (SmartScreen)**
>   1. Run the downloaded installer (`setup`) or portable executable (`portable`).
>   2. If SmartScreen appears, click **More info → Run anyway**.
>
> **macOS permissions**: reading selected text requires Accessibility access. Updates may invalidate the old entry—remove it, re-add `/Applications/AskThis.app`, enable it, and restart AskThis. Keychain access may also need your confirmation again.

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

- **Shortcut does nothing, or macOS `Option+Shift` types `Å` / `Î`?** If `Option+Shift+letter` is claimed by another app or fails to register, macOS passes the keystroke to the input method. Open **Settings → Shortcut & Interaction** and switch to a character-free combo (such as **`⌃⇧D`** for lookup, **`⌃⇧A`** for append selection, or **`⌃⌥Q`**) and test it immediately. You can also click the **menu bar icon** as a backup; once the card is open, the blue **`+ Grab Selection`** button always works directly.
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
- [GitHub Releases](https://github.com/537Lab/askthis/releases) · [Changelog](CHANGELOG.md) · [MITNC-1.0 license](LICENSE)
