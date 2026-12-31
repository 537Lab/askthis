import { app, clipboard, dialog, ipcMain, Menu, nativeTheme, screen, shell } from 'electron'
import os from 'node:os'
import { IPC } from '@shared/ipc'
import { resolveLocale, t, type UiLocale } from '@shared/i18n'
import { MAX_IMAGES, parseImages } from '@shared/images'
import { splitPrompts } from '@shared/presets'
import type {
  ActivatePayload,
  AppConfig,
  AppendSnippetPayload,
  HistoryEntry,
  PlatformInfo,
  QueryEvent,
  ScreenshotPayload
} from '@shared/types'
import { ConfigStore, type ConfigPatch } from './store'
import { HistoryStore } from './services/history'
import { checkLatestRelease } from './services/updater'
import { QuerySession } from './services/session'
import { captureText, type CaptureResult } from './services/selection'
import { captureScreenshot, imageFromClipboard, imageFromFile } from './services/screenshot'
import {
  getAccessibilityStatus,
  openAccessibilitySettings,
  openPrivacySettings,
  promptAccessibility
} from './services/permissions'
import { DEFAULT_APPEND_SHORTCUT } from '@shared/defaults'
import { canRegisterAppendShortcut, getRegisteredShortcut, registerAppendShortcut, registerEscapeGuard, registerShortcut, unregisterAll, unregisterAppendShortcut, unregisterEscapeGuard } from './services/shortcuts'
import { PopupWindow } from './windows/popup'
import { SettingsWindow } from './windows/settings'
import { createTray, destroyTray, refreshTrayMenu, type TrayLabels } from './tray'
import { preloadPath, rendererEntry, isTrustedRendererUrl } from './utils/paths'
import { sleep } from './utils/fs'
import { testProvider, fetchModels } from './ai/client'

/** Config keys the renderer may patch — anything else is dropped. */
const ALLOWED_PATCH_KEYS = new Set([
  'version',
  'locale',
  'theme',
  'launchAtLogin',
  'shortcut',
  'appendShortcut',
  'selectionMode',
  'clipboardFallback',
  'hideOnBlur',
  'windowWidth',
  'maxWindowHeight',
  'popupFontSize',
  'providers',
  'activeProviderId',
  'activeModelId',
  'reasoningLevel',
  'temperature',
  'maxTokens',
  'showReasoning',
  'requestTimeoutSec',
  'prompts',
  'activePromptId',
  'historyEnabled',
  'historyLimit',
  'allowPlaintextSecrets',
  'secrets'
])

function sanitizePatch(patch: ConfigPatch | undefined): ConfigPatch {
  if (!patch || typeof patch !== 'object') return {}
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(patch)) {
    if (ALLOWED_PATCH_KEYS.has(key)) out[key] = value
  }
  return out as ConfigPatch
}

export class AskThisApp {
  private store: ConfigStore
  private history: HistoryStore
  private unsubscribeHistory: (() => void) | null = null
  private popup: PopupWindow
  private settingsWindow: SettingsWindow
  private session: QuerySession | null = null
  private quitting = false
  private escapeGuardActive = false
  private escMonitorTimer: NodeJS.Timeout | null = null
  private popupShownAt = 0
  /** Re-entrancy guard: the hotkey can fire again while capture is in flight. */
  private opening = false
  /** A selection grab or a screenshot started from the card is in flight. */
  private appending = false
  /** The append hotkey belongs to AskThis only while the card is on screen. */
  private appendHotkeyActive = false
  private quickLookGeneration = 0

  constructor() {
    const dir = app.getPath('userData')
    this.store = new ConfigStore(dir)
    this.history = new HistoryStore(dir)
    this.popup = new PopupWindow(
      () => this.store.get(),
      () => this.closePopup(),
      () => this.releasePopup()
    )
    this.settingsWindow = new SettingsWindow()
  }

  start(): void {
    this.setupApplicationMenu()
    this.setupIpc()
    this.applyTheme()
    this.applyLaunchAtLogin(this.store.get().launchAtLogin)
    this.registerHotkey()
    this.setupTray()

    this.store.onChange(() => {
      this.applyTheme()
      this.popup.syncConfig()
      const pub = this.store.getPublic()
      this.popup.send(IPC.ConfigChanged, pub)
      this.settingsWindow.send(IPC.ConfigChanged, pub)
    })
    this.unsubscribeHistory = this.history.onChange(() => {
      this.settingsWindow.send(IPC.HistoryChanged, undefined)
    })

    // Load persisted API keys once the app is fully up (tray + shortcut live),
    // so a keychain authorization prompt can never block startup.
    setTimeout(() => {
      try {
        this.store.initSecrets()
      } catch (err) {
        console.warn('[app] initSecrets failed:', err)
      }
    }, 1200)

    // Surface the Settings window when the user launched the app manually
    // (double-click, Dock, `open` …) so it never looks like "nothing happened".
    // A login-item start stays silent in the background. (Fresh installs are
    // always manual launches, so this also covers the first-run case.)
    const openedAtLogin = app.getLoginItemSettings().wasOpenedAtLogin
    if (this.store.isFirstRun || !openedAtLogin) {
      setTimeout(() => this.openSettings(), 900)
    }

    // Pre-warm the popup so the first hotkey press feels instant.
    setTimeout(() => {
      if (!this.quitting) {
        try {
          this.popup.ensureCreated(rendererEntry('popup'), preloadPath())
        } catch (err) {
          console.warn('[app] pre-warm failed:', err)
        }
      }
    }, 1500)
  }

  shutdown(): void {
    this.quitting = true
    this.unsubscribeHistory?.()
    this.unsubscribeHistory = null
    this.releasePopup()
    destroyTray()
    unregisterAll()
  }

  /* ============================== core flows ============================== */

  async openQuickLook(): Promise<void> {
    if (this.opening || this.quitting) return
    this.opening = true
    try {
      await this.openQuickLookInner()
    } finally {
      this.opening = false
    }
  }

  private async openQuickLookInner(): Promise<void> {
    const generation = ++this.quickLookGeneration
    const cfg = this.store.get()
    const visibleBeforeCapture = this.popup.isVisible()

    // If the popup currently owns keyboard focus (user was typing in it),
    // hand focus back to the previous app before simulating a copy.
    const suspended = visibleBeforeCapture && Boolean(this.popup.browserWindow?.isFocused())
    if (suspended) {
      if (typeof this.popup.suspendForCapture === 'function') this.popup.suspendForCapture()
      else this.popup.hide()
      await sleep(90)
      if (this.quitting || generation !== this.quickLookGeneration) return
    }

    const needsPermission = cfg.selectionMode === 'auto' && process.platform === 'darwin' && !getAccessibilityStatus().trusted
    let capture: CaptureResult = { text: '', source: 'none' }
    if (!needsPermission) {
      try {
        capture = await captureText(cfg.selectionMode, cfg.clipboardFallback)
      } catch (err) {
        console.warn('[app] capture failed:', err)
        capture = { text: '', source: 'none', issue: 'failed' }
      }
    }

    if (this.quitting || generation !== this.quickLookGeneration) return

    // Same selection as the card on screen: go back to it. Asking again would
    // discard the conversation, the draft and any staged snippets.
    const unread = needsPermission || capture.issue
    if (visibleBeforeCapture && !unread && this.session?.isAbout?.(capture.text)) {
      if (suspended && typeof this.popup.resumeAfterCapture === 'function') this.popup.resumeAfterCapture()
      this.focusPopup()
      return
    }
    // A new question starts from a clean card: default height, position and pin.
    if (suspended) this.popup.hide()

    this.session?.dispose()
    const session = new QuerySession(
      {
        store: this.store,
        history: this.history,
        emit: (event: QueryEvent) => this.popup.send(IPC.QueryEvent, event)
      },
      capture
    )
    this.session = session

    const win = this.popup.ensureCreated(rendererEntry('popup'), preloadPath())
    const wasVisible = this.popup.isVisible()
    this.popup.show(wasVisible)

    // No captured text: the user is about to type — give the window focus.
    if (!capture.text) {
      win.show()
      win.focus()
    }
    this.startEscMonitor()

    const payload: ActivatePayload = {
      text: session.sourceText,
      source: capture.source,
      autoQuery: !!capture.text,
      resumeDraft: visibleBeforeCapture && !capture.text,
      needsPermission,
      captureIssue: capture.issue,
      truncated: session.truncated
    }

    const loaded = await this.waitForLoad(win)
    if (this.quitting || this.session !== session || win.isDestroyed() || !this.popup.isVisible()) return
    if (!loaded) {
      this.closePopup()
      win.close()
      return
    }
    this.popup.send(IPC.Activate, payload)
    void session.start()
  }

  private waitForLoad(win: Electron.BrowserWindow): Promise<boolean> {
    const { webContents } = win
    if (!webContents.isLoading()) return Promise.resolve(true)
    return new Promise((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout>
      const finish = (loaded: boolean): void => {
        if (settled) return
        settled = true
        webContents.removeListener('did-finish-load', success)
        webContents.removeListener('did-fail-load', fail)
        win.removeListener('closed', closed)
        clearTimeout(timer)
        resolve(loaded)
      }
      const success = (): void => finish(true)
      const fail = (_event: Electron.Event, _code: number, _description: string, _url: string, isMainFrame: boolean): void => {
        if (isMainFrame) finish(false)
      }
      const closed = (): void => finish(false)
      webContents.once('did-finish-load', success)
      webContents.on('did-fail-load', fail)
      win.once('closed', closed)
      // safety net: never hang forever on a broken load
      timer = setTimeout(() => finish(false), 5000)
    })
  }

  /** 卡片可见时显式抓取当前选区并追加到待发送片段栏；自动保活不因失焦隐藏，绝不自动发送请求 */
  async appendSelectionToPopup(): Promise<void> {
    if (this.appending || this.opening || this.quitting) return
    if (!this.popup.isVisible()) return
    const cfg = this.store.get()
    const needsPermission = cfg.selectionMode === 'auto' && process.platform === 'darwin' && !getAccessibilityStatus().trusted
    if (needsPermission) {
      this.sendSnippet({ text: '', source: 'none', issue: 'accessibility' })
      return
    }
    this.appending = true
    const generation = this.quickLookGeneration
    const win = this.popup.browserWindow
    const wasSuspended = Boolean(win?.isFocused())
    // 用户显式追加多段选区时自动保活，避免切回原文划第二段时卡片因失焦被隐藏
    this.popup.setPinned?.(true)
    try {
      if (wasSuspended) {
        this.popup.suspendForCapture?.()
        await sleep(90)
      }
      if (this.quitting || generation !== this.quickLookGeneration) return
      if (!wasSuspended && !this.popup.isVisible()) return
      let capture: CaptureResult = { text: '', source: 'none' }
      try {
        capture = await captureText(cfg.selectionMode, cfg.clipboardFallback)
      } catch (err) {
        console.warn('[app] append capture failed:', err)
        capture = { text: '', source: 'none', issue: 'failed' }
      }
      if (this.quitting || generation !== this.quickLookGeneration) return
      if (!wasSuspended && !this.popup.isVisible()) return
      if (capture.text.trim()) this.sendSnippet({ text: capture.text, source: capture.source })
      else this.sendSnippet({ text: '', source: 'none', issue: capture.issue })
    } finally {
      if (wasSuspended && !this.quitting && generation === this.quickLookGeneration) {
        this.popup.resumeAfterCapture?.()
      }
      this.appending = false
    }
  }

  private sendSnippet(payload: AppendSnippetPayload): void {
    this.popup.send(IPC.PopupAppendSnippet, payload)
  }

  /** macOS: hide the card, let the user frame an area, then attach it to the draft. */
  private async takeScreenshot(): Promise<void> {
    if (process.platform !== 'darwin' || this.appending || this.opening || this.quitting) return
    if (!this.popup.isVisible()) return
    this.appending = true
    const generation = this.quickLookGeneration
    let result: ScreenshotPayload | null = null
    try {
      this.popup.suspendForCapture()
      // The screenshot tool cancels with Esc, so it must not reach our own guard.
      this.evaluateEscGuard()
      await sleep(120)
      result = await captureScreenshot()
    } catch (err) {
      console.warn('[app] screenshot failed:', err)
      result = { error: 'SCREENSHOT_FAILED' }
    } finally {
      this.appending = false
    }
    // The card was closed or reused meanwhile; its new owner decides what to show.
    if (this.quitting || generation !== this.quickLookGeneration) return
    this.popup.resumeAfterCapture()
    this.focusPopup()
    if (result) this.popup.send(IPC.PopupScreenshotResult, result)
  }

  /** Open a native image file picker without letting hideOnBlur dismiss the card. */
  private async pickImages(): Promise<{ images: import('@shared/types').ImageAttachment[]; invalid: boolean }> {
    if (this.appending || this.opening || this.quitting || !this.popup.isVisible()) {
      return { images: [], invalid: false }
    }
    this.appending = true
    const generation = this.quickLookGeneration
    const wasPinned = this.popup.isPinned()
    this.popup.setPinned(true)
    this.disableEscapeGuard('file-picker')
    let filePaths: string[] = []
    try {
      const result = await dialog.showOpenDialog({
        properties: ['openFile', 'multiSelections'],
        filters: [
          { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tiff', 'tif', 'heic', 'heif'] }
        ]
      })
      if (!result.canceled) filePaths = result.filePaths.slice(0, MAX_IMAGES)
    } catch (err) {
      console.warn('[app] pickImages dialog failed:', err)
    } finally {
      this.appending = false
      if (!this.quitting && generation === this.quickLookGeneration) {
        this.popup.setPinned(wasPinned)
        this.focusPopup()
      }
    }
    if (!filePaths.length || this.quitting || generation !== this.quickLookGeneration) {
      return { images: [], invalid: false }
    }
    const images: import('@shared/types').ImageAttachment[] = []
    let invalid = false
    for (const filePath of filePaths) {
      const img = await imageFromFile(filePath)
      if (img) images.push(img)
      else invalid = true
    }
    return { images, invalid }
  }

  /**
   * Custom minimal Application Menu: preserves native macOS Edit shortcuts
   * (Cmd+C/V/X/A/Z) while removing Electron's default View menu items
   * (Reload Cmd+R, ZoomIn Cmd+=, ZoomOut Cmd+-, Actual Size Cmd+0) that
   * otherwise hijack AskThis's own in-card shortcuts.
   */
  private setupApplicationMenu(): void {
    if (typeof Menu?.setApplicationMenu !== 'function') return
    if (process.platform !== 'darwin') {
      Menu.setApplicationMenu(null)
      return
    }
    if (typeof Menu?.buildFromTemplate !== 'function') return
    const loc = this.locale()
    const template: Electron.MenuItemConstructorOptions[] = [
      {
        label: app.name || 'AskThis',
        submenu: [
          { role: 'about' },
          { type: 'separator' },
          {
            label: t(loc, 'tray.settings'),
            accelerator: 'CmdOrCtrl+,',
            click: () => this.openSettings()
          },
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' }
        ]
      },
      {
        label: 'Edit',
        submenu: [
          { role: 'undo' },
          { role: 'redo' },
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'delete' },
          { role: 'selectAll' }
        ]
      },
      {
        label: 'Window',
        submenu: [
          { role: 'minimize' },
          {
            label: t(loc, 'popup.close'),
            accelerator: 'CmdOrCtrl+W',
            click: (_item, focusedWindow) => {
              if (focusedWindow && focusedWindow === this.popup.browserWindow) {
                this.closePopup()
              } else {
                focusedWindow?.close()
              }
            }
          }
        ]
      }
    ]
    Menu.setApplicationMenu(Menu.buildFromTemplate(template))
  }

  private focusPopup(): void {
    const win = this.popup.browserWindow
    win?.show()
    win?.focus()
    this.startEscMonitor()
  }

  private releasePopup(): void {
    this.quickLookGeneration++
    this.stopEscMonitor()
    this.session?.dispose()
    this.session = null
  }

  private closePopup(): void {
    this.releasePopup()
    this.popup.hide()
  }

  /** 从历史记录重新在速查卡片中打开对话以便继续追问 */
  private async reopenHistoryEntry(entry: HistoryEntry): Promise<boolean> {
    ++this.quickLookGeneration
    const win = this.popup.ensureCreated(rendererEntry('popup'), preloadPath())
    const wasVisible = this.popup.isVisible()
    // A saved snapshot can lag behind the live answer and has no draft.
    if (wasVisible && this.session?.id === (entry.sessionId || entry.id) && !win.webContents.isLoading()) {
      win.show()
      win.focus()
      this.startEscMonitor()
      return true
    }

    this.session?.dispose()
    const session = QuerySession.fromHistory(
      {
        store: this.store,
        history: this.history,
        emit: (event: QueryEvent) => this.popup.send(IPC.QueryEvent, event)
      },
      entry
    )
    this.session = session

    this.popup.show(wasVisible)
    win.show()
    win.focus()
    this.startEscMonitor()

    const turns =
      entry.turns && entry.turns.length > 0
        ? entry.turns
        : [{ q: entry.question, a: entry.answer }]
    const payload: ActivatePayload = {
      text: entry.question,
      source: session.source,
      autoQuery: false,
      // The conversation keeps its own preset; the global default stays as it is.
      promptId: entry.promptId,
      restoredTurns: turns,
      restoredModel: entry.model
    }
    const loaded = await this.waitForLoad(win)
    if (this.session !== session || win.isDestroyed() || !this.popup.isVisible()) return false
    if (!loaded) {
      this.closePopup()
      this.popup.close()
      return false
    }
    this.popup.send(IPC.Activate, payload)
    return true
  }

  /**
   * Esc handling that never breaks other apps:
   * a global Esc shortcut is registered ONLY while the user's attention is
   * plausibly on the popup — the mouse is near it, it is focused, or it was
   * just shown. Otherwise Esc passes through to the frontmost app untouched.
   */
  private startEscMonitor(): void {
    this.popupShownAt = Date.now()
    this.setAppendHotkey(true)
    this.evaluateEscGuard()
    if (!this.escMonitorTimer) {
      this.escMonitorTimer = setInterval(() => this.evaluateEscGuard(), 180)
    }
  }

  private stopEscMonitor(): void {
    if (this.escMonitorTimer) {
      clearInterval(this.escMonitorTimer)
      this.escMonitorTimer = null
    }
    this.disableEscapeGuard()
    this.setAppendHotkey(false)
  }

  private evaluateEscGuard(): void {
    const win = this.popup.browserWindow
    if (!win || win.isDestroyed() || !this.popup.isVisible()) {
      this.disableEscapeGuard()
      return
    }
    const cursor = screen.getCursorScreenPoint()
    const b = win.getBounds()
    const margin = 28
    const near =
      cursor.x >= b.x - margin &&
      cursor.x <= b.x + b.width + margin &&
      cursor.y >= b.y - margin &&
      cursor.y <= b.y + b.height + margin
    const focused = win.isFocused()
    const pinned = this.popup.isPinned?.() ?? false
    const justShown = Date.now() - this.popupShownAt < 2500
    // A focused renderer handles Esc itself, including IME composition guards.
    // Global shortcuts bypass that handler and would swallow IME cancellation.
    // 卡片已固定时不注册全局 Esc 守卫，防止外部误关对照卡片
    const should = !focused && !pinned && (near || justShown)
    const why = `near=${near} focused=${focused} justShown=${justShown} cursor=(${cursor.x},${cursor.y}) bounds=(${b.x},${b.y},${b.width}x${b.height})`
    if (should && !this.escapeGuardActive) this.enableEscapeGuard(why)
    else if (!should && this.escapeGuardActive) this.disableEscapeGuard(why)
  }

  private enableEscapeGuard(reason = ''): void {
    if (this.escapeGuardActive) return
    this.escapeGuardActive = registerEscapeGuard(() => {
      // Focus, pinning and pointer position may change between monitor ticks.
      this.evaluateEscGuard()
      if (this.escapeGuardActive) this.closePopup()
    })
    console.log(`[esc] guard on: ${this.escapeGuardActive} — ${reason}`)
  }

  private disableEscapeGuard(reason = ''): void {
    if (!this.escapeGuardActive) return
    unregisterEscapeGuard()
    this.escapeGuardActive = false
    console.log(`[esc] guard off — ${reason}`)
  }

  openSettings(): void {
    this.settingsWindow.open({
      ...rendererEntry('settings'),
      preload: preloadPath()
    })
  }

  /* ============================== setup helpers ============================== */

  /**
   * IPC trust boundary: only frames that are exactly our own renderer pages
   * may call privileged handlers. Defence in depth — a foreign or compromised
   * page must never reach a privileged channel.
   */
  private guardSender(
    event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent,
    page?: 'popup' | 'settings'
  ): boolean {
    const url = event.senderFrame?.url ?? ''
    if (isTrustedRendererUrl(url, page)) return true
    console.warn('[ipc] blocked message from untrusted frame:', url.slice(0, 120))
    return false
  }

  private setupIpc(): void {
    /* config */
    ipcMain.handle(IPC.ConfigGet, (e) => {
      if (!this.guardSender(e)) return
      // Settings may open before the deferred keychain read. Its first snapshot
      // determines whether to show provider onboarding.
      if (isTrustedRendererUrl(e.senderFrame!.url, 'settings')) this.store.initSecrets()
      return this.store.getPublic()
    })

    ipcMain.handle(IPC.ConfigPatch, (e, patch: ConfigPatch) => {
      if (!this.guardSender(e, 'settings')) return
      const safe = sanitizePatch(patch)
      // secrets may only reference providers that actually exist
      if (safe.secrets) {
        const ids = new Set(this.store.get().providers.map((p) => p.id))
        for (const key of Object.keys(safe.secrets)) {
          if (!ids.has(key)) delete safe.secrets[key]
        }
      }
      const before = this.store.get()
      if ('shortcut' in safe) {
        if (typeof safe.shortcut !== 'string' || !safe.shortcut.trim() || !this.registerHotkey(safe.shortcut)) {
          delete safe.shortcut
          if (!Object.keys(safe).length) return this.store.getPublic()
        }
      }
      if ('appendShortcut' in safe) {
        const effectivePrimary = safe.shortcut ?? before.shortcut
        if (typeof safe.appendShortcut !== 'string' || !safe.appendShortcut.trim() || safe.appendShortcut === effectivePrimary || !canRegisterAppendShortcut(safe.appendShortcut)) {
          delete safe.appendShortcut
          if (!Object.keys(safe).length) return this.store.getPublic()
        }
      }
      try {
        this.store.patch(safe)
      } catch (err) {
        if (safe.shortcut && safe.shortcut !== before.shortcut) this.registerHotkey(before.shortcut)
        throw err
      }
      const after = this.store.get()
      if (this.appendHotkeyActive && (safe.shortcut || safe.appendShortcut)) this.setAppendHotkey(true)
      if (before.launchAtLogin !== after.launchAtLogin) this.applyLaunchAtLogin(after.launchAtLogin)
      if (
        before.locale !== after.locale ||
        before.launchAtLogin !== after.launchAtLogin ||
        before.activePromptId !== after.activePromptId ||
        before.prompts !== after.prompts
      ) {
        this.refreshTray()
      }
      return this.store.getPublic()
    })

    ipcMain.handle(IPC.ConfigTestProvider, async (e, providerId: string, model?: string) => {
      if (!this.guardSender(e, 'settings')) return { ok: false, message: 'blocked' }
      const provider = this.store.get().providers.find((p) => p.id === providerId)
      if (!provider) return { ok: false, message: 'Provider not found' }
      const m = model?.trim() || provider.lastModelId || provider.models[0]?.id
      if (!m) return { ok: false, message: 'No model selected' }
      const apiKey = this.store.getApiKey(providerId)
      const isLocal = (() => {
        try {
          const host = new URL(provider.baseUrl.trim()).hostname.toLowerCase()
          return host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
        } catch {
          return false
        }
      })()
      if (!apiKey && !isLocal) {
        return { ok: false, message: 'NO_API_KEY' }
      }
      return testProvider(provider, apiKey, m)
    })

    ipcMain.handle(IPC.ConfigFetchModels, async (e, providerId: string) => {
      if (!this.guardSender(e, 'settings')) return { ok: false, models: [], message: 'blocked' }
      const provider = this.store.get().providers.find((p) => p.id === providerId)
      if (!provider) return { ok: false, models: [], message: 'Provider not found' }
      return fetchModels(provider, this.store.getApiKey(providerId))
    })

    /* history */
    ipcMain.handle(IPC.HistoryList, (e, limit?: number) => {
      if (!this.guardSender(e, 'settings')) return []
      return this.history.list(limit)
    })
    ipcMain.handle(IPC.HistoryReopen, async (e, id: unknown) => {
      if (!this.guardSender(e, 'settings')) return false
      if (typeof id !== 'string' || !id) return false
      const entry = this.history.list().find((item) => item.id === id)
      if (!entry) return false
      return this.reopenHistoryEntry(entry)
    })
    ipcMain.handle(IPC.HistoryDelete, (e, id: unknown) => {
      if (!this.guardSender(e, 'settings')) return
      if (typeof id === 'string' && id && this.history.remove(id)) this.session?.forgetHistory(id)
    })
    ipcMain.handle(IPC.HistoryDeleteMany, (e, ids: unknown) => {
      if (!this.guardSender(e, 'settings')) return 0
      if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string' && id.length > 0)) return 0
      const removed = this.history.removeMany(ids)
      for (const id of removed) this.session?.forgetHistory(id)
      return removed.length
    })
    ipcMain.handle(IPC.HistoryClear, (e) => {
      if (!this.guardSender(e, 'settings')) return
      this.history.clear()
      this.session?.forgetHistory()
    })

    /* popup flow */
    ipcMain.handle(IPC.PopupQuickSwitch, (e, rawPayload: unknown) => {
      if (!this.guardSender(e, 'popup')) return
      const payload =
        rawPayload && typeof rawPayload === 'object' ? (rawPayload as Record<string, unknown>) : {}
      const nextPatch: ConfigPatch = {}
      const cfg = this.store.get()

      if (typeof payload.providerId === 'string') {
        const targetProvider = cfg.providers.find((p) => p.id === payload.providerId)
        if (targetProvider) {
          nextPatch.activeProviderId = targetProvider.id
          if (typeof payload.modelId !== 'string') {
            nextPatch.activeModelId = targetProvider.lastModelId ?? targetProvider.models[0]?.id ?? ''
          }
        }
      }
      if (typeof payload.modelId === 'string' && payload.modelId.trim()) {
        nextPatch.activeModelId = payload.modelId.trim()
      }
      if (typeof payload.promptId === 'string') {
        if (cfg.prompts.some((p) => p.id === payload.promptId)) {
          nextPatch.activePromptId = payload.promptId
        }
      }
      if (
        typeof payload.reasoningLevel === 'string' &&
        ['off', 'low', 'medium', 'high', 'max'].includes(payload.reasoningLevel)
      ) {
        nextPatch.reasoningLevel = payload.reasoningLevel as AppConfig['reasoningLevel']
      }
      if (typeof payload.popupFontSize === 'number' && Number.isFinite(payload.popupFontSize)) {
        nextPatch.popupFontSize = Math.min(18, Math.max(12, Math.round(payload.popupFontSize)))
      }

      if (Object.keys(nextPatch).length > 0) {
        this.store.patch(nextPatch)
        if (nextPatch.activePromptId) this.refreshTray()
      }
      // Picking a preset in the card ends the one a restored conversation came with.
      if (nextPatch.activePromptId && this.session) this.session.promptId = undefined
      if (payload.requery === true && this.session) {
        void this.session.requeryWithCurrentConfig(nextPatch.activePromptId !== undefined)
      }
      return this.store.getPublic()
    })
    ipcMain.on(IPC.PopupSetPinned, (e, pinned: unknown) => {
      if (!this.guardSender(e, 'popup')) return
      this.popup.setPinned(Boolean(pinned))
      this.evaluateEscGuard()
    })
    ipcMain.on(IPC.PopupAppendSelection, (e) => {
      if (!this.guardSender(e, 'popup')) return
      void this.appendSelectionToPopup()
    })
    ipcMain.on(IPC.PopupScreenshot, (e) => {
      if (!this.guardSender(e, 'popup')) return
      void this.takeScreenshot()
    })
    ipcMain.handle(IPC.PopupPickImages, (e) => {
      if (!this.guardSender(e, 'popup')) return { images: [], invalid: false }
      return this.pickImages()
    })
    ipcMain.handle(IPC.PopupReadClipboardImage, (e) => {
      if (!this.guardSender(e, 'popup')) return null
      return imageFromClipboard()
    })
    for (const channel of [IPC.QuerySend, IPC.QueryFollowUp]) {
      ipcMain.on(channel, (e, text: unknown, rawImages: unknown) => {
        if (!this.guardSender(e, 'popup')) return
        const images = parseImages(rawImages)
        if (typeof text === 'string' && images) void this.session?.submit(text, images)
      })
    }
    ipcMain.on(IPC.QueryRegenerate, (e) => {
      if (!this.guardSender(e, 'popup')) return
      void this.session?.regenerate()
    })
    ipcMain.on(IPC.QueryStop, (e) => {
      if (!this.guardSender(e, 'popup')) return
      this.session?.stop()
    })
    ipcMain.handle(IPC.PopupCopy, (e, text: unknown) => {
      if (!this.guardSender(e, 'popup') || typeof text !== 'string') throw new Error('Invalid copy request')
      return clipboard.writeText(text)
    })
    ipcMain.on(IPC.PopupClose, (e) => {
      if (!this.guardSender(e, 'popup')) return
      this.closePopup()
    })
    ipcMain.on(IPC.PopupResize, (e, height: unknown) => {
      if (!this.guardSender(e, 'popup')) return
      if (typeof height === 'number' && Number.isFinite(height)) this.popup.setHeight(height)
    })

    /* app */
    ipcMain.on(IPC.AppOpenSettings, (e) => {
      if (!this.guardSender(e)) return
      this.openSettings()
    })
    ipcMain.on(IPC.AppOpenExternal, (e, url: unknown) => {
      if (!this.guardSender(e)) return
      if (typeof url === 'string' && /^https?:\/\//i.test(url)) void shell.openExternal(url)
    })
    ipcMain.on(IPC.AppRelaunch, (e) => {
      if (!this.guardSender(e)) return
      app.relaunch()
      app.exit(0)
    })
    ipcMain.handle(IPC.AppCheckUpdates, (e) => {
      if (!this.guardSender(e, 'settings')) return { ok: false, status: 'error', currentVersion: app.getVersion(), error: 'blocked' }
      return checkLatestRelease(app.getVersion())
    })
    ipcMain.handle(IPC.AppPlatformInfo, (e): PlatformInfo => {
      if (!this.guardSender(e)) {
        return {
          platform: process.platform,
          arch: process.arch,
          appVersion: app.getVersion(),
          electronVersion: process.versions.electron,
          osVersion: ''
        }
      }
      return {
        platform: process.platform,
        arch: process.arch,
        appVersion: app.getVersion(),
        electronVersion: process.versions.electron,
        osVersion: `${os.type()} ${os.release()}`
      }
    })
    ipcMain.handle(IPC.AppAccessibilityStatus, (e) => {
      if (!this.guardSender(e)) return { trusted: false, canPrompt: false }
      return getAccessibilityStatus()
    })
    ipcMain.on(IPC.AppPromptAccessibility, (e) => {
      if (!this.guardSender(e)) return
      promptAccessibility()
    })
    ipcMain.on(IPC.AppOpenAccessibilitySettings, (e) => {
      if (!this.guardSender(e)) return
      openAccessibilitySettings()
    })
    ipcMain.on(IPC.AppOpenPrivacySettings, (e, pane: unknown) => {
      if (!this.guardSender(e)) return
      openPrivacySettings(pane)
    })
    ipcMain.handle(IPC.AppShortcutStatus, (e) => {
      if (!this.guardSender(e, 'settings')) {
        return { accelerator: '', ok: false, appendAccelerator: '', appendOk: false }
      }
      const cfg = this.store.get()
      const appendAccel = cfg.appendShortcut ?? DEFAULT_APPEND_SHORTCUT
      return {
        accelerator: cfg.shortcut,
        ok: getRegisteredShortcut() === cfg.shortcut,
        appendAccelerator: appendAccel,
        appendOk: canRegisterAppendShortcut(appendAccel)
      }
    })
  }

  private registerHotkey(accel = this.store.get().shortcut): boolean {
    const ok = registerShortcut(accel, () => {
      void this.openQuickLook()
    })
    if (!ok) {
      console.warn(`[app] failed to register shortcut "${accel}"`)
    }
    return ok
  }

  /** Claim the append hotkey while the card is shown, and give it back to other apps afterwards. */
  private setAppendHotkey(active: boolean): void {
    if (!active) {
      if (this.appendHotkeyActive) unregisterAppendShortcut()
      this.appendHotkeyActive = false
      return
    }
    this.appendHotkeyActive = true
    const { shortcut, appendShortcut: accel = DEFAULT_APPEND_SHORTCUT } = this.store.get()
    if (accel === shortcut) {
      unregisterAppendShortcut()
      return
    }
    if (!registerAppendShortcut(accel, () => void this.appendSelectionToPopup())) {
      console.warn(`[app] failed to register append shortcut "${accel}" (primary shortcut unaffected)`)
    }
  }

  private applyTheme(): void {
    const theme = this.store.get().theme
    nativeTheme.themeSource = theme === 'system' ? 'system' : theme
  }

  private applyLaunchAtLogin(enabled: boolean): void {
    try {
      if (process.platform === 'darwin' || process.platform === 'win32') {
        app.setLoginItemSettings({ openAtLogin: enabled })
      }
    } catch (err) {
      console.warn('[app] failed to set login item:', err)
    }
  }

  private locale(): UiLocale {
    return resolveLocale(this.store.get().locale, app?.getLocale?.() ?? 'zh-CN')
  }

  private trayOptions(): Parameters<typeof createTray>[0] {
    const loc = this.locale()
    const cfg = this.store.get()
    const labels: TrayLabels = {
      open: t(loc, 'tray.open'),
      prompts: t(loc, 'tray.prompts'),
      settings: t(loc, 'tray.settings'),
      launchAtLogin: t(loc, 'tray.launchAtLogin'),
      quit: t(loc, 'tray.quit'),
      tip: t(loc, 'tray.tip')
    }
    return {
      labels,
      onOpen: () => void this.openQuickLook(),
      onSettings: () => this.openSettings(),
      prompts: splitPrompts(cfg.prompts ?? [], cfg.activePromptId, loc).resident.map((p) => ({
        id: p.id,
        name: p.name,
        active: p.id === cfg.activePromptId
      })),
      onSelectPrompt: (id: string) => {
        this.store.patch({ activePromptId: id })
        this.refreshTray()
      },
      onToggleLaunchAtLogin: () => {
        const next = !this.store.get().launchAtLogin
        this.store.patch({ launchAtLogin: next })
        this.applyLaunchAtLogin(next)
        this.refreshTray()
      },
      onQuit: () => {
        this.quitting = true
        app.quit()
      },
      getLaunchAtLogin: () => this.store.get().launchAtLogin
    }
  }

  private setupTray(): void {
    createTray(this.trayOptions())
  }

  private refreshTray(): void {
    refreshTrayMenu(this.trayOptions())
  }
}
