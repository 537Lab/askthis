import { app, clipboard, ipcMain, nativeTheme, screen, shell } from 'electron'
import os from 'node:os'
import { IPC } from '@shared/ipc'
import { resolveLocale, t, type UiLocale } from '@shared/i18n'
import type { ActivatePayload, AppConfig, HistoryEntry, PlatformInfo, QueryEvent } from '@shared/types'
import { ConfigStore, type ConfigPatch } from './store'
import { HistoryStore } from './services/history'
import { checkLatestRelease } from './services/updater'
import { QuerySession } from './services/session'
import { captureText, type CaptureResult } from './services/selection'
import {
  getAccessibilityStatus,
  openAccessibilitySettings,
  promptAccessibility
} from './services/permissions'
import { DEFAULT_APPEND_SHORTCUT } from '@shared/defaults'
import { getRegisteredAppendShortcut, getRegisteredShortcut, registerAppendShortcut, registerEscapeGuard, registerShortcut, unregisterAll, unregisterAppendShortcut, unregisterEscapeGuard } from './services/shortcuts'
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
  private appending = false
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
    this.setupIpc()
    this.applyTheme()
    this.applyLaunchAtLogin(this.store.get().launchAtLogin)
    this.registerHotkey()
    this.registerAppendHotkey()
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
    if (visibleBeforeCapture) {
      const win = this.popup.browserWindow
      if (win?.isFocused()) {
        this.popup.hide()
        await sleep(90)
        if (this.quitting || generation !== this.quickLookGeneration) return
      }
    }

    const needsPermission = cfg.selectionMode === 'auto' && process.platform === 'darwin' && !getAccessibilityStatus().trusted
    let capture: CaptureResult = { text: '', source: 'none' }
    if (!needsPermission) {
      try {
        capture = await captureText(cfg.selectionMode, cfg.clipboardFallback)
      } catch (err) {
        console.warn('[app] capture failed:', err)
      }
    }

    if (this.quitting || generation !== this.quickLookGeneration) return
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
      truncated: session.truncated,
      promptId: cfg.activePromptId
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
    if (needsPermission) return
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
      }
      if (this.quitting || generation !== this.quickLookGeneration) return
      if (!wasSuspended && !this.popup.isVisible()) return
      if (capture.text.trim()) {
        this.popup.send(IPC.PopupAppendSnippet, { text: capture.text, source: capture.source })
      } else {
        this.popup.send(IPC.PopupAppendSnippet, { text: '', source: 'none' })
      }
    } finally {
      if (wasSuspended && !this.quitting && generation === this.quickLookGeneration) {
        this.popup.resumeAfterCapture?.()
      }
      this.appending = false
    }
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

    const cfg = this.store.get()
    if (entry.promptId && entry.promptId !== cfg.activePromptId && cfg.prompts.some((p) => p.id === entry.promptId)) {
      this.store.patch({ activePromptId: entry.promptId })
      this.refreshTray()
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
      promptId: entry.promptId ?? cfg.activePromptId,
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
        if (typeof safe.appendShortcut !== 'string' || !safe.appendShortcut.trim() || safe.appendShortcut === effectivePrimary || !this.registerAppendHotkey(safe.appendShortcut)) {
          delete safe.appendShortcut
          if (!Object.keys(safe).length) return this.store.getPublic()
        }
      }
      try {
        this.store.patch(safe)
      } catch (err) {
        if (safe.shortcut && safe.shortcut !== before.shortcut) this.registerHotkey(before.shortcut)
        if (safe.appendShortcut && safe.appendShortcut !== before.appendShortcut) this.registerAppendHotkey(before.appendShortcut)
        throw err
      }
      const after = this.store.get()
      if (safe.shortcut && after.appendShortcut === after.shortcut) {
        unregisterAppendShortcut()
      }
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
    ipcMain.on(IPC.QuerySend, (e, text: unknown) => {
      if (!this.guardSender(e, 'popup')) return
      if (typeof text === 'string') void this.session?.submit(text)
    })
    ipcMain.on(IPC.QueryFollowUp, (e, text: unknown) => {
      if (!this.guardSender(e, 'popup')) return
      if (typeof text === 'string') void this.session?.submit(text)
    })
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
        appendOk: getRegisteredAppendShortcut() === appendAccel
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

  private registerAppendHotkey(accel = this.store.get().appendShortcut ?? DEFAULT_APPEND_SHORTCUT): boolean {
    const primary = this.store.get().shortcut
    if (!accel || accel === primary) {
      console.warn(`[app] skipped append shortcut "${accel}" (empty or conflicts with primary)`)
      return false
    }
    const ok = registerAppendShortcut(accel, () => {
      void this.appendSelectionToPopup()
    })
    if (!ok) {
      console.warn(`[app] failed to register append shortcut "${accel}" (primary shortcut unaffected)`)
    }
    return ok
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
      prompts: (cfg.prompts ?? []).map((p) => ({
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
