# Changelog

All notable changes to this project will be documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.6.1] - 2026-12-31

### 中文

- **恢复卡片内 5 个原生推理档位**：卡片顶栏与 `⌘K` 快切面板完整恢复「关闭 / 低 / 中 / 高 / 最高」原生档位（移除 `v0.6.0` 的「快 / 标准 / 深入」三档折叠），与设置页和 API 参数严格一致。
- **修复多处快捷键失效与劫持**：安装精简自定义应用菜单，保留 macOS 文本编辑 `Edit` 角色的同时移除 Electron 默认 `View` 菜单对 `⌘R`（重试）、`⌘+`/`⌘-`/`⌘0`（字号）与 `⌘W`（关闭卡片）的劫持；卡片快捷键补齐物理键位 `e.code` 兜底，`⌘1–6` 覆盖完整预设顺序；macOS 新装与「恢复默认」同步使用无字符冲突的 `⌃⇧D` / `⌃⇧A`，快捷键录制器支持 `Shift + 标点`。
- **修复图片上传、贴图与截图全链路**：补齐弹窗图片预览（56×56 缩略图）、消息内图片、附件栏与更多复制菜单样式（解决贴图撑爆输入框的问题）；新增「图片」本地文件选择按钮与全卡片拖拽上传；修复 macOS Finder `⌘C`/`⌘V` 复制图片文件被文件名文本覆盖的缺陷，新增原生剪贴板读图与渐进压缩；修复 macOS 交互框选截图先判权限导致有效截图被丢弃或按 Esc 取消误报缺权限的问题；清晰区分 `VISION_UNSUPPORTED` 与 `IMAGE_TOO_LARGE` 报错。

### English

- **Restored all 5 native reasoning levels in the card**: the card header and `⌘K` quick switcher once again expose all five native levels (`Off / Low / Medium / High / Max`) matching Settings and provider parameters directly.
- **Fixed hijacked and unresponsive shortcuts**: installed a minimal custom Application Menu that preserves macOS Edit roles while removing Electron's default View shortcuts (`⌘R`, `⌘+`/`⌘-`/`⌘0`, `⌘W`) that previously reloaded/zoomed/destroyed the card; hardened in-card shortcuts with `e.code` fallbacks and restored `⌘1–6` across the full prompt order; macOS fresh defaults and Reset now use conflict-free `⌃⇧D` / `⌃⇧A` and the recorder supports `Shift + punctuation`.
- **Fixed image upload, paste, screenshot & styling**: added missing popup CSS for staged 56×56 image thumbnails, turn images, attach bar and menus (preventing large images from pushing the composer off-screen); added a native Image picker button and full-card drag-and-drop; fixed macOS Finder image copy/paste, added native clipboard image reading and progressive compression; fixed macOS interactive screenshot false permission errors on valid captures or Esc cancel; improved `VISION_UNSUPPORTED` and `IMAGE_TOO_LARGE` error classification.

## [0.6.0] - 2026-12-28

### 中文

- **粘贴图片与 macOS 原生框选截图问 AI**：输入框直接 `⌘V` / `Ctrl+V` 粘贴剪贴板图片，或点击截图按钮 / 按 `⌘⇧S`（macOS）调用系统原生交互框选截图提问（公式、图表、扫描件 PDF），支持连续追问；历史记录仅存 `[图片附件]` 占位标记，不存大体积 base64。
- **首次 60 秒即用体验**：保存云端 API 密钥后若当前服务未就绪，自动激活该服务与模型；设置页接入 3 步极简上手引导（第 3 步提供可练手例句）；默认预设随系统语言自动匹配；macOS 新装默认主快捷键改用无系统冲突的 `⌃⇧D`；明确区分无选中文本与 macOS 自动化/辅助功能权限受限。
- **追问说到做到 & 长回答不截断**：多轮追问自动解除首轮格式限制，追问芯片真正生效；收紧代码识别规则，避免含 `let`/`class` 的普通英文误判为代码；流式超时升级为空闲超时，默认输出上限升至 `4096` tokens；默认速查预设支持标准 LaTeX 公式本地渲染。
- **聚焦保护与界面减法**：选区未变且已有回答时再按主快捷键聚焦已有卡片；`⌘⌥C` / `Ctrl+Alt+C` 单轮与多轮均可复制完整 Markdown；固定按钮仅在开启「失焦隐藏」时显示；常驻 5 套高频预设（其余收入预设库），卡片推理档位精简为「快 / 标准 / 深入」，高级参数折叠收纳。

### English

- **Image paste & macOS box-screenshot Vision Q&A**: paste clipboard images (`⌘V` / `Ctrl+V`) or capture any screen region (`⌘⇧S` on macOS) to ask multi-turn questions about paper equations, charts, and scanned PDFs via vision-capable models; `history.json` stores lightweight `[image]` placeholders rather than base64 blobs.
- **60-second first-run onboarding**: saving a cloud API key auto-activates that provider when no active service is ready; wired a 3-step quick-start guide with a live practice sentence; default prompt matches OS locale; fresh macOS installs default to conflict-free `⌃⇧D`; clearly distinguishes empty selections from missing macOS Accessibility/Automation permissions.
- **Honest follow-ups & uninterrupted long answers**: follow-up turns lift first-turn format restrictions so contextual chips obey user requests; tightened code heuristics stop normal prose containing `let`/`class` from triggering code chips; streaming timeout resets on every chunk and default `maxTokens` rises to `4096`; lookup prompts enable local LaTeX rendering.
- **Focus safeguard & cleaner UI**: pressing the primary shortcut on an unchanged answered selection focuses the open card; `⌘⌥C` / `Ctrl+Alt+C` copies Markdown for both single- and multi-turn cards; pin button shows only when hide-on-blur is enabled; 5 core presets stay resident with the rest in the library; simplified depth labels and folded advanced settings.

## [0.5.4] - 2026-12-25

### 中文

- **零配置本地模型体验增强**：在设置中为本机 Ollama / LM Studio 等本地服务点击「获取模型列表」时，若当前启用的云端服务尚未配置 API Key，将自动切换启用该本地服务及首个可用模型并明确提示，降低首次上手门槛。
- **未填密钥即时拦截与空选区明确反馈**：测试远程服务商连接时若未填写 API Key，主进程直接返回 `NO_API_KEY`（通过标准 `URL` 主机名判断本地回环，不发无效网络请求）；按 `+ 抓取选区` 未检测到选中文字时在弹窗给出明确提示（下次提问自动清除）。
- **下载页直达便携版**：中英文官网下载区新增 Windows 便携版（`portable-x64.exe`）直链。

### English

- **Zero-friction local model onboarding**: Fetching models for a local provider (Ollama / LM Studio) now automatically activates it with its first returned model when the currently active cloud provider has no API key configured.
- **Fast-fail missing API keys & empty-grab feedback**: Testing a remote provider without an API key now fails fast with `NO_API_KEY` (using canonical `URL` hostname checks for loopback providers); clicking `+ Grab Selection` with no active selection displays a clear inline hint that clears on the next submit.
- **Direct Windows portable download**: Added a direct `portable-x64.exe` download link to both Chinese and English website download sections.

## [0.5.3] - 2026-12-25

### 中文

- **Windows 选区模拟复制稳定性修复**：Windows 模拟复制前主动释放 `Alt` / `Shift` / `Win` 修饰键，避免按 `Alt+Shift+D` 松键稍慢时触发 `Ctrl+Alt+Shift+C` 导致抓空（完整保留剪贴板并发防泄漏保护）。
- **跨平台界面与新手文档同步**：统一非 macOS 提示词快捷键标识为 `Ctrl+1..6`（替代 `^1..6`）；同步更新中英文快速上手指南（`docs/quick-start*.md`）、`README.md` 与英文官网菜单/按钮名称（`Providers` / `Shortcut & Interaction` / `复制` / `重试`），补全 Linux `xclip` / `xsel` / `wl-paste` 说明。

### English

- **Windows selection capture reliability**: Release `Alt` / `Shift` / `Win` modifiers before injecting `Ctrl+C` on Windows so triggering `Alt+Shift+D` never collides into `Ctrl+Alt+Shift+C`, while preserving strict concurrent-clipboard privacy safeguards.
- **Cross-platform UI & docs sync**: Display `Ctrl+1..6` instead of `^1..6` on Windows/Linux prompt shortcuts; aligned Chinese/English quick-start guides, README, and English website labels (`Providers`, `Shortcut & Interaction`, `Copy`, `Retry`) and Linux `xclip`/`xsel`/`wl-paste` notes.

## [0.5.2] - 2026-12-25

### 中文

- 新增 `+ 抓取选区` 多段选区拼装（默认 `⌥⇧A` / `Alt+Shift+A`）、按语境自动变化的 3 个一键追问芯片、实时系统快捷键提示徽章与 `⌘K` 双列全预设快切面板说明。
- 升级内置`去 AI 味润色`（`unslop-zh`）提示词，在 `Humanizer-zh` 基础上融合「人味儿写作（`renwei-writing`）」原则（只做减法少动、保留白描与“呢/吧/了”等手迹语气词、不强行改出对仗金句、不凭空添加时间/地点场景锚点、默做改动处事后自检），保留完整防提示注入、保真与代码/URL/公式原样输出约束；通过 `v6 → v7` 精确匹配迁移自动更新未自定义过的旧版默认文案，完整保留用户编辑与删除记录。
- 新增 4 组面向学习与高效写作的内置提示词预设（现共 10 套开箱预设，`v3 → v6` 逐级无损追加迁移，完整保留用户自定义、排序、模板与删除记录）：`ADHD 友好阅读`（`adhd-read`）、`考场速译防踩坑`（`exam-translate`）、`逐步手算与维度追踪`（`step-trace`）以及受 `Humanizer-zh` 启发且内置防提示注入的`去 AI 味润色`（`unslop-zh`）。
- 新增 16 条中英双语二元 Pass/Fail 提示词评测集与校准工具（`tests/eval/prompt-eval.mjs` + `tests/eval/fixtures.json`），覆盖 `unslop-zh`、`adhd-read`、`exam-translate`、`step-trace` 四组预设，支持 `--offline`（TPR/TNR 校准）与可选 `--live <baseUrl>` 联调冒烟。
- 发布体验与文档打磨：未配置服务商/密钥提示文案补充本机 Ollama 免费运行引导；修正中英文官网与 README 中的纯浅色实机截图描述，全面刷新 `README.en.md` 脱离旧版 `v0.1.5` 图文；新增诚实的竞品对比表（AskThis vs Bob / Easydict / PopClip / 沉浸式翻译 / Raycast）；在下载区直接置顶 macOS Gatekeeper 与 Windows SmartScreen 两步首次打开指南。
- 安全加固：修改服务商 `baseUrl` 跨源或删除服务商时自动吊销对应已存密钥（保留延迟 keychain 初始化）；拦截格式损坏的配置导入（非数组/缺关键字段的 `providers`/`prompts`），避免误清空现有服务商与密钥。
- 稳定性与性能修复：macOS/Windows 剪贴板模拟复制防并发覆盖（`NSPasteboard.changeCount` / Windows `GetClipboardSequenceNumber` 2 次稳定轮询与 5s 超时）；原生关闭弹窗自动中止流式请求并释放 Esc 监听；弹窗启动前同步注册 IPC 订阅防丢首条激活事件；主进程 16ms 流式增量节流与可中断重试等待；历史批量删除严格按当前可见筛选集执行；快捷键替换失败时完整保留旧有效快捷键；深层嵌套 TeX 触发 `RangeError` 时安全回退原始代码而非白屏。

### English

- Added multi-snippet `+ Grab Selection` staging (`⌥⇧A` / `Alt+Shift+A` by default), 3 context-aware quick follow-up chips, live OS-formatted shortcut badges, and two-column `⌘K` quick-switcher preset descriptions.
- Upgraded the built-in `unslop-zh` prompt by fusing `renwei-writing` principles alongside `Humanizer-zh` (minimal subtraction, preserving plain declarative voice and natural particles like `呢/吧/了`, no forced antithetical slogans, no fabricated time/scene anchors, post-edit self-check on changed lines only) while keeping full prompt-injection immunity, fact/fidelity guarantees, and code/URL/formula preservation. Added an exact-match `v6 → v7` migration so untouched defaults update cleanly while custom edits and deletions remain intact.
- Added 4 built-in study & writing prompt presets (10 built-in presets total, via lossless additive migrations `v3 → v6`, preserving all custom edits, order, templates, and deletions): `adhd-read` (ADHD-friendly lossless reader), `exam-translate` (exam-safe translation & formula prerequisites), `step-trace` (step-by-step math & tensor shape trace), and `unslop-zh` (prompt-injection-safe bilingual de-AI-slop editor inspired by `Humanizer-zh`).
- Added a 16-fixture binary Pass/Fail prompt evaluation harness (`tests/eval/prompt-eval.mjs` + `tests/eval/fixtures.json`) covering `unslop-zh`, `adhd-read`, `exam-translate`, and `step-trace` with `--offline` TPR/TNR calibration and optional `--live <baseUrl>` smoke evaluation.
- Launch polish & docs refresh: updated missing-provider/API-key errors to warmly mention local Ollama as a free option; fixed pure-light screenshot alt/caption copy across READMEs and both site locales; refreshed `README.en.md` off stale `v0.1.5` screenshots; added an objective comparison table (AskThis vs Bob / Easydict / PopClip / Immersive Translate / Raycast); promoted unsigned macOS Gatekeeper & Windows SmartScreen 2-step first-open cards directly into Download sections.
- Security hardening: revoke stored API keys on cross-origin provider `baseUrl` edits or provider deletion while preserving deferred keychain initialization; reject malformed `providers`/`prompts` payloads during config import before they can wipe existing providers or keys.
- Stability & performance: guarded simulated clipboard copy against concurrent writes (`NSPasteboard.changeCount` on macOS, 2-poll settle + 5s timeout via `GetClipboardSequenceNumber` on Windows); release popup stream and Esc monitor on native window close; register popup IPC listener synchronously before React mount; added 16ms main-process delta coalescing and `AbortSignal`-aware retry sleep; scoped History batch deletion strictly to visible filtered rows; preserved previous valid shortcut on registration conflict; caught `RangeError` on pathological deeply nested TeX to prevent blank-screen crashes.

## [0.5.1] - 2026-12-22

### 中文

- 优化内置提示词默认行为：`速查（默认）`、`解释代码`与`要点总结`明确默认使用简体中文作答（避免纯英文术语或代码片段意外回复英文，同时保留中译英与用户显式语言指令）；跨领域通用术语优先给出准确的通用定义并区分当前语境用法，避免将单一场景说成唯一用途；修复 `Quick Lookup (English)` 翻译目标语言误写为简体中文的问题。
- 新增一次性安全配置迁移（`v2 → v3`）：老版本升级时自动更新未自定义过的内置提示词默认文案，完整保留所有自定义修改、重命名、模板与删除记录。
- 泛化本地模型服务离线提示文案（`err.LOCAL_SERVER_OFFLINE`），覆盖所有本机兼容服务并提醒检查服务状态与地址/端口，不再仅指向 Ollama / LM Studio。

### English

- Improved built-in prompt defaults: `lookup-zh`, `explain-code`, and `summarize` now explicitly default to Simplified Chinese (preventing English drift on English terms/code while preserving Chinese→English translation and explicit user language requests); general cross-domain terms state their general definition before context-specific usage instead of over-narrowing to one domain; fixed `Quick Lookup (English)` translating non-Chinese text into Simplified Chinese instead of English.
- Added a one-shot exact-match config migration (`v2 → v3`) so existing users with untouched built-in prompts receive the improved defaults on upgrade while all custom edits, renames, templates, and deletions remain intact.
- Broadened the `err.LOCAL_SERVER_OFFLINE` message to cover any local OpenAI/Anthropic-compatible server (not only Ollama / LM Studio) and remind users to verify the URL and port.

## [0.5.0] - 2026-12-15

### 中文

- 回答逐步显示时，阅读位置和选区更稳定。公式在本地排版，复制完整公式可保留 TeX 源码。历史搜索可定位表格、代码和公式中的匹配项。
- 每个服务商分别记住上次选择的模型。兼容部分返回整段 JSON 的网关。重试失败时保留上一次有效回答，历史保存失败会单独提示。
- 在卡片里按 `⌘K` / `Ctrl+K` 切换服务和模型，模型超过 8 个时可实时筛选；按 `⌘⌥C` / `Ctrl+Alt+C` 复制多轮对话。在提示词设置中可调整顺序以指定前 6 个快捷键对应的预设。
- 在历史记录中按 `⌘F` / `Ctrl+F` 搜索、复制问答，或在选择模式确认后批量删除所选对话。在「关于」中可按需检查 GitHub 新版本并自行决定是否下载（零后台遥测）。
- 修复 macOS 上部分 `Option` 组合键无法录入的问题。Linux 优先读取主选区（Wayland 需安装 `wl-paste` 且桌面支持主选区；X11 优先 `xclip` / `xsel` 再回退 `xdotool`）。补全主流兼容服务的流式用量统计和认证/余额错误归类。

### English

- Streaming answers better preserve reading position and text selection. Formulas render locally and retain their TeX source when copied in full. History search reveals matches inside tables, code blocks and formulas.
- Each provider remembers its last selected model. Added compatibility for gateways returning single JSON replies. Failed retries keep the last valid answer, and history save failures are surfaced separately.
- Press `⌘K` / `Ctrl+K` in the card to toggle the quick switcher (with live search above 8 models), and `⌘⌥C` / `Ctrl+Alt+C` to copy a full multi-turn thread. Reorder prompt presets in Settings to assign the first 6 quick-switch shortcuts.
- In History, press `⌘F` / `Ctrl+F` to search, copy Q&A Markdown, or confirm batch deletion of selected entries. In About, check GitHub Releases on demand (zero background telemetry) and choose whether to download.
- Fixed recording of macOS `Option` shortcut combinations. Linux now tries primary selection first (`wl-paste --primary` on Wayland; `xclip`/`xsel` before `xdotool` on X11). Improved streaming token usage totals and authentication/quota error classification for supported providers.

## [0.4.0] - 2026-12-13

### 中文

- 在「设置 → 历史记录」中勾选需要的对话，连同追问一起导出为 Markdown。修改搜索词会清空勾选，打开的历史页会自动刷新。
- 失败后重试保留之前的问答。停止请求会中断等待中的重试。修复部分流式回答丢字、结束后仍等待和空响应误判。
- 改进多屏定位、窗口高度、中文输入和快捷键冲突处理。复制成功后才显示反馈。
- 配置导出不再携带自定义请求头。修复关闭历史期间的问题出现在随后保存的标题里、快速编辑覆盖设置和启动时密钥状态显示不准的问题。

### English

- Select conversations in Settings → History and export them with follow-ups to Markdown. Search changes clear the selection. History refreshes while open.
- Retain earlier turns through failed retries, stop pending retries and handle interrupted or malformed streams more reliably.
- Improve popup placement across displays, Chinese input, shortcut conflicts and clipboard feedback.
- Exclude custom headers from config exports, keep unsaved questions out of later history titles and preserve rapid settings edits.

## [0.3.0] - 2026-11-28

### Added

- **Pin card & history continuation (v0.2.1)**: added a Pin button (`⌘P` / `Ctrl+P`) to keep the card visible on blur and immune to external Esc; added **Continue in card** from the History tab to reopen any multi-turn conversation with full context for further follow-ups.
- **卡片钉住对照与历史回卡续聊（v0.2.1）**：顶栏新增图钉按钮（`⌘P` / `Ctrl+P`）固定卡片，失焦不自动隐藏且免疫外部 Esc；历史记录页支持点击「在卡片中继续」，完整恢复上下文继续追问。
- **Font zoom & instant preset shortcuts (v0.2.1)**: adjust popup answer font size (`12–18 px`) on the fly via `⌘=` / `⌘-` / `⌘0` (or `Ctrl`); switch prompt presets `1–6` directly via `⌘1`–`⌘6` / `Ctrl+1`–`6`.
- **阅读字号缩放与数字键速切预设（v0.2.1）**：支持 `⌘=` / `⌘-` / `⌘0`（Win/Linux 用 `Ctrl`）实时缩放正文字号（12–18 px）并持久化；支持 `⌘1`–`⌘6` 秒切前 6 个提示词预设。
- **Smart error diagnostics, safe retry & token insight (v0.2.2)**: structured diagnostics for `401/403`, `402`, `404`, `429`, `5xx`, local server offline, and network/proxy failures with one-click recovery; automatic single retry (600 ms) on transient `429/5xx`/network errors before any token is received; display token count (`· N tok`) alongside response time and added **Copy Q&A** (`**Q:** / **A:**`).
- **智能错误诊断、安全重试与 Token 洞察（v0.2.2）**：精准区分密钥失效、额度不足、路径/模型 404、限流、上游 5xx、本地模型未启动与代理网络异常并给出引导；未输出首 token 时遇瞬时错误自动轻重试 1 次；耗时旁展示 `tok` 用量并新增「复制问答」Markdown 按钮。
- **Onboarding checklist, history Markdown export & tray prompt switcher (v0.3.0)**: auto-focus Providers on unconfigured first launch with a 3-step checklist; export filtered query history as a clean Markdown file; switch active prompt preset directly from the tray / menu bar menu.
- **首次上手清单、历史导出 Markdown 与托盘预设切换（v0.3.0）**：未配置模型时自动停留在服务页并展示 3 步状态清单；支持将历史记录一键导出为 Markdown 笔记；支持在菜单栏/托盘右键菜单中直接切换提示词预设。

### Changed & Fixed

- **Faster macOS selection capture (v0.2.2)**: `NSPasteboard.changeCount` tracking inside the simulated-copy path reliably captures selections identical to existing clipboard text and exits early when nothing was copied.
- **macOS 模拟复制提速与重复文本修复（v0.2.2）**：通过 `NSPasteboard.changeCount` 精确判断复制是否生效，既能捕获与剪贴板内容相同的选区，也能在无选区时提前结束等待。

### Verification / 验证范围

- Unit tests **64/64**, both TypeScript checks (`node` + `web`), and production build (`electron-vite build`) passed. / 单元测试 **64/64**、主进程与渲染进程类型检查、生产构建全部通过。
- Isolated macOS Electron visual & focus regression (`tests/source_presentation_e2e.py`): **18/18** passed; macOS `arm64` packaged app signed and verified with `codesign --verify --deep --strict`. / macOS 隔离真实 Electron 视觉与焦点回归 **18/18** 通过；macOS `arm64` 打包版完成签名与严格校验。

## [0.2.0] - 2026-11-28

### Added

- **In-card quick switcher & Settings shortcut**: click the prompt/model pill in the popup header to switch prompt presets, active provider/model, or reasoning level on the fly and optionally re-run the current lookup without leaving the card; added a direct Settings gear icon in the header.
- **卡片内快速切换与直达设置**：点击弹窗顶栏的提示词/模型标签，即可就地切换提示词预设、服务商与模型、推理强度并一键重新生成，无需离开卡片；顶栏右上角新增设置直达入口。
- **Per-block code copy**: fenced code blocks now show a subtle language label and a one-click Copy Code button (`DOMPurify` still strips non-`language-*` classes, images, scripts, and raw HTML).
- **代码块一键复制**：回答中的代码块新增语言标识与一键复制按钮（`DOMPurify` 仅允许 `<code>` 保留安全的 `language-*` 类名，继续严格拦截图片、脚本与原生 HTML）。
- **Dedicated local History tab**: search across questions, multi-turn follow-ups, answers, models, and prompts; inspect full multi-turn conversations rendered in Markdown; copy answers or delete single entries inline; sessions now aggregate follow-ups and regenerations instead of creating duplicate entries.
- **独立「历史记录」管理视图**：支持按提问、追问、回答、模型与提示词实时搜索；展开查看完整多轮 Markdown 对话，支持复制或单条内联删除；同一会话的追问与重新生成自动聚合更新，不再产生重复条目。
- **Keyboard workflow & long-source folding**: added `⌘,` / `Ctrl+,` (Settings), `⌘R` / `Ctrl+R` (regenerate latest turn, also preventing accidental browser reload), `⌘⇧C` / `Ctrl+Shift+C` (copy latest answer), and Esc-first dismissal of the quick switcher; long captured excerpts fold cleanly at 4 lines while preserving full DOM text.
- **键盘流与长原文折叠**：支持 `⌘,` / `Ctrl+,` 打开设置、`⌘R` / `Ctrl+R` 重新生成（同时拦截浏览器刷新白屏）、`⌘⇧C` / `Ctrl+Shift+C` 复制最新回答，以及 `Esc` 优先收起快切浮层；超长原文默认 4 行折叠并可随时展开，保留完整文本。
- **Settings completeness & config backup**: added API kind selector (`OpenAI compatible` / `Anthropic compatible`), API key visibility toggle, model list search filter and one-click "Set active", inline confirmation replacing `window.confirm`, config JSON export/import (excluding secrets), and one-click diagnostics copy in About.
- **设置完善与配置备份**：模型服务补全接口类型选择、密钥显隐切换、模型列表筛选与一键「设为当前」；全站改用克制的内联二次确认替代浏览器原生弹窗；支持无密钥配置导出/导入及关于页一键复制诊断信息。

### Changed & Fixed

- **Real-time config sync & popup bounds**: `ConfigStore` changes now broadcast `config:changed` to both popup and settings windows and resize/clamp the popup immediately; replaced the `programmaticMoves` counter with coordinate/time-window matching (`expectedOrigin`) so user drags are never swallowed after height changes.
- **配置实时同步与弹窗拖拽修复**：设置变更即时同步至弹窗与设置窗口并按新宽高钳制屏幕边界；将 `programmaticMoves` 计数改为坐标与时间窗比对，彻底解决窗口纵向增长后首次用户拖拽可能被吞掉的问题。
- **AI streaming & protocol hardening**: properly classify mid-stream user aborts (`AbortError`) and timeouts, flush multi-byte UTF-8 decoder buffers at EOF, omit `temperature` when Anthropic adaptive `thinking` is active, parse `reasoning_text`, sanitize custom headers against CRLF and `Content-Type` overrides, normalize `NO_MODEL` and localized `done.incomplete` notices, and coalesce streaming deltas via `requestAnimationFrame`.
- **AI 协议与流式性能加固**：完善流中途取消与超时异常分类，修复流末尾多字节 UTF-8 解码残留，修复 Anthropic 启用 `thinking` 时携带 `temperature` 的兼容问题，过滤自定义请求头 CRLF 与 `Content-Type` 覆盖，将断流提示改为通过 `done.incomplete` 前端本地化，并通过 `requestAnimationFrame` 合批刷新流式输出。
- **Windows & Settings polish**: Windows UIA capture now distinguishes confirmed empty selections (`ASKTHIS_EMPTY`) from unsupported windows (`ASKTHIS_UNKNOWN`) to skip unnecessary `Ctrl+C` polling; hidden the redundant default menu bar on Windows/Linux Settings windows; Settings window background matches dark mode on creation to eliminate white flash.
- **Windows 与跨平台体验优化**：Windows UIA 选区捕获明确区分「确认空选区」与「不支持 UIA」，在支持 UIA 的窗口无选区时跳过无意义的 `Ctrl+C` 等待；Windows/Linux 设置窗隐藏多余默认菜单栏；深色模式下设置窗初始化即匹配深色背景，消除闪烁。

### Verification / 验证范围

- Unit tests **55/55**, both TypeScript checks (`node` + `web`), and production build (`electron-vite build`) passed. / 单元测试 **55/55**、主进程与渲染进程类型检查、生产构建全部通过。
- Isolated macOS Electron visual & focus regression (`tests/source_presentation_e2e.py`): **18/18** passed; macOS packaged `arm64` build ad-hoc signed and verified with `codesign --verify --deep --strict`. / macOS 隔离真实 Electron 视觉与焦点回归 **18/18** 通过；macOS `arm64` 打包版完成 ad-hoc 签名并严格校验通过。
- Windows UIA empty-selection handling is covered by unit tests; Windows and Linux hardware re-verification remains pending. / Windows UIA 空选区逻辑已覆盖单测，Windows 与 Linux 真机复验待补充。

## [0.1.5] - 2026-11-04

See the [bilingual release notes](docs/releases/v0.1.5.md) and [verification summary](docs/releases/verification-v0.1.5.json).

详见[双语 Release 说明](docs/releases/v0.1.5.md)与[验收摘要](docs/releases/verification-v0.1.5.json)。

### Added

- Multiline drafts with `Shift+Enter`, an explicit Send action, and an editable draft during generation. Sending remains explicit after completion or stopping; no queue or concurrent request is added.
- 多行草稿支持 `Shift+Enter` 换行与发送按钮；生成中仍可编辑下一问，完成或停止后再主动发送，不增加队列或并发请求。
- Respect reading position during streams: scrolling up pauses following; “Back to latest” resumes it.
- 流式回答尊重阅读位置：向上滚动后暂停跟随，点「回到最新」恢复。

### Changed

- A more readable quick-look hierarchy with a compact single-line follow-up entry. Keyboard help appears for a draft; focus alone does not resize the popup. Source text wraps on the answer's reading edge without decorative boxes or accent rails; input focus uses a neutral thin border.
- 改进速查阅读层级，保留紧凑单行追问入口，草稿出现时再显示键盘提示，仅聚焦不撑高窗口。原文沿答案阅读边缘自然换行，移除装饰框与强调线，输入焦点改为中性细边框。
- Per-answer Copy keeps the conversation open instead of closing the card; Regenerate stays with the latest turn and preserves drafts.
- 复制改为每条答案独立操作，复制后保留卡片；重新生成属于最后一轮，保留已有草稿。
- Adopted the approved B2 “Dialogue a” identity across the application icon, popup header, settings and native tray, preserving the approved SVG geometry.
- 采用已确认的 B2「对话 a」标志，统一应用图标、弹窗标题栏、设置页与原生托盘，保留已确认 SVG 几何。
- Updated both READMEs, beginner guides and release scope to distinguish v0.1.5 improvements from existing selection lookup, no-selection input (v0.1.4), providers, streaming and local history.
- 同步中英文 README、新手文档与发布范围，区分 v0.1.5 改进和已有的选区查询、无选区输入（v0.1.4）、服务商、流式回答及本机历史。

### Fixed

- Ship native tray/icon resources at their runtime paths; use the macOS template mark and the matching full-color tray icon on Windows/Linux.
- 修正原生托盘与图标资源的打包路径；macOS 使用单色模板标志，Windows/Linux 使用同款彩色应用图标。
- Preserve regeneration after stopping before the first answer token, or after an empty / reasoning-only completion. Small-window drafts scroll internally instead of clipping controls.
- 首个正文 token 前停止、空正文 / 仅思考过程完成后仍可重新生成；小窗口中的多行草稿内部滚动，避免裁掉操作控件。
- macOS: lower the popup from `screen-saver` to `floating` so native IME candidates are not hidden, retaining NSPanel, fullscreen-Space visibility and non-activating selection reveal. This round's separate packaged native checks cover system Pinyin / Shuangpin on desktop and fullscreen, not all IMEs.
- macOS：将弹窗由 `screen-saver` 降至 `floating`，避免挡住候选栏；保留 NSPanel、全屏 Space 可见性与选区查询非激活唤出。本轮独立打包版原生回归覆盖桌面 / 全屏下的系统拼音与双拼，不泛化到全部输入法。
- macOS Settings: restore window dragging through the top 30 px blank strip and sidebar title without turning form controls into drag areas.
- macOS 设置窗：通过顶部 30 px 空白区和侧栏标题恢复拖动，不将表单控件变成拖动区。

### Verification / 验证范围

- Unit tests **36/36**, both TypeScript checks and the production build passed. / 单测 **36/36**、主进程与界面类型检查、生产构建通过。
- Current packaged Mac native checks: **25/25** IME / desktop / real-fullscreen checks and **6/6** Settings-drag checks. IME coverage is system Pinyin / Shuangpin only. / 当前打包版 Mac 原生回归：输入法、桌面与真实全屏 **25/25**，设置窗拖动 **6/6**；输入法范围仅系统拼音 / 双拼。
- Windows v0.1.4–v0.1.5 interactions need hardware re-testing; Linux is not hardware-validated. / Windows v0.1.4–v0.1.5 交互待真机复验；Linux 未真机验收。
- [Verification summary / 验收摘要](docs/releases/verification-v0.1.5.json). Current app screenshots use local demo answers, not online-model performance results. / 新版实际界面截图使用本地示例回答，不是线上模型性能测试。

## [0.1.4] - 2026-10-26

### Added

- No-selection input: use the same shortcut (`Alt+Shift+D` / `⌥⇧D`) to open an empty, focused input card, type a question and press Enter to send; Esc closes the card.
- 无选区直接输入：沿用同一快捷键打开空白卡片，输入框自动聚焦，键入后按 Enter 发送，Esc 关闭。

### Changed

- Automatic capture now queries selected text when available and otherwise waits for typed or pasted input, rather than submitting old clipboard contents. Explicit Clipboard only mode remains available.
- 自动模式有选区就查询，未获取选区时等待输入或手动粘贴，不再自动提交旧剪贴板；仍保留显式「仅使用剪贴板」模式。
- Refreshed the Chinese and English homepages and beginner guides with download guidance, the two input flows, upgrade notes, privacy boundaries and platform verification scope. No OCR / screenshot recognition is included; the new interactions still need Windows / Linux hardware validation.
- 完善中英文首页与新手教程：补充下载指引、两种提问流程、升级说明、隐私边界及平台验证范围。当前不含 OCR / 截图识字；新交互仍需 Windows / Linux 真机验证。

## [0.1.3] - 2026-10-13

### Fixed

- Popup: the quick-look card now appears over macOS fullscreen apps — verified end-to-end in a real fullscreen Space. The fix combines: an NSPanel window type (`type: 'panel'`), the `screen-saver` level with `relativeLevel` 1, re-asserting the overlay behaviour on every reveal, and `moveTop()` after showing. Previously the card only ever appeared on the desktop Space while a fullscreen app was active

  Historical implementation note: v0.1.5 replaces the high window level with `floating` to preserve IME candidate visibility while retaining the fullscreen-Space mechanism. / 历史实现说明：v0.1.5 保留全屏 Space 机制，但将过高窗口层级改为 `floating`，避免遮挡输入法候选栏。

## [0.1.2] - 2026-10-11

### Fixed

- Popup: Esc no longer closes the card while an IME composition is active (e.g. pinyin candidate selection)
- Popup: with "Show reasoning" off, the thinking phase keeps showing the progress indicator instead of a blank card
- Popup: a notice is now shown when captured text was truncated, avoiding silent cut-offs
- Settings: clearing query history asks for confirmation first
- Settings: Esc closes the "Add provider" modal

## [0.1.1] - 2026-10-10

### Fixed

- Launching the app manually now surfaces the settings window instead of appearing to do nothing; login-item starts stay silent in the background
- macOS: re-opening the app from the Dock/Finder brings the settings window to front

### Changed

- Security hardening: all renderer permission requests are denied; raw server error details stay in the local log only
- e2e default trigger synced to the default shortcut (Alt+Shift+D)

## [0.1.0] - 2026-10-09

### Added

- Global hotkey (default `Alt+Shift+D` / `⌥⇧D`) to look up selected text or clipboard content in any app
- Quick-look popup with streaming answers, follow-up questions and a full conversation flow
- Multi-provider support: OpenAI, Anthropic, DeepSeek, Google Gemini, OpenRouter, Moonshot, Zhipu, SiliconFlow, xAI, Ollama, LM Studio, plus custom OpenAI/Anthropic-compatible endpoints
- Reasoning level control (off / low / medium / high / max) mapped per provider
- Built-in prompt presets (quick lookup, translation, code explanation, summarization, polishing) with full customization
- Settings window (general, providers, prompts, shortcut & interaction, about) with light/dark themes and zh/en UI
- Local history, stored on device only; API keys encrypted with the OS keychain
- Cross-platform support: macOS, Windows, Linux
