import { BrowserWindow, screen, shell } from 'electron'
import type { AppConfig } from '@shared/types'

const INITIAL_HEIGHT = 132

/**
 * The quick-look popup: a frameless, transparent, always-on-top card that
 * appears near the mouse cursor and never steals focus on show.
 */
export class PopupWindow {
  private win: BrowserWindow | null = null
  private userMoved = false
  private pinned = false
  private shown = false
  private contentHeight = INITIAL_HEIGHT
  private heightLimit = 0
  private heightStyle: Promise<string> | null = null
  /** 原生移动通知可能延迟或重复；相同坐标不算用户拖拽。 */
  private expectedOrigin: { x: number; y: number } | null = null

  constructor(
    private getConfig: () => AppConfig,
    private onBlurHide: () => void = () => {},
    private onClosed?: () => void
  ) {}

  get browserWindow(): BrowserWindow | null {
    return this.win
  }

  isPinned(): boolean {
    return this.pinned
  }

  setPinned(pinned: boolean): void {
    this.pinned = pinned
  }

  isVisible(): boolean {
    return !!this.win && this.win.isVisible()
  }

  ensureCreated(rendererUrl: { devUrl?: string; file: string }, preload: string): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win

    const win = new BrowserWindow({
      width: this.getConfig().windowWidth || 480,
      height: INITIAL_HEIGHT,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false, // CSS draws the shadow inside the transparent window
      acceptFirstMouse: true, // first click interacts instead of just focusing
      // macOS: NSPanel — the only window type that reliably joins fullscreen
      // Spaces (Raycast/Alfred-class tools all use panels for this).
      ...(process.platform === 'darwin' ? { type: 'panel' as const } : { autoHideMenuBar: true }),
      webPreferences: {
        preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false
      }
    })

    if (process.platform === 'darwin') {
      // NSPanel + fullscreen collection behaviour provide Space membership.
      // Keep the level below native IME candidate panels (level 20): using
      // screen-saver (1000+) hides Chinese candidates behind our own card.
      win.setAlwaysOnTop(true, 'floating')
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    }

    const syncDisplay = (): void => this.syncConfig()
    screen.on('display-removed', syncDisplay)
    screen.on('display-metrics-changed', syncDisplay)
    win.on('closed', () => {
      screen.removeListener('display-removed', syncDisplay)
      screen.removeListener('display-metrics-changed', syncDisplay)
      this.win = null
      this.shown = false
      this.pinned = false
      this.userMoved = false
      this.expectedOrigin = null
      this.contentHeight = INITIAL_HEIGHT
      this.heightLimit = 0
      this.heightStyle = null
      this.onClosed?.()
    })
    win.webContents.on('did-finish-load', () => {
      this.heightLimit = 0
      this.heightStyle = null
      this.syncConfig()
    })

    // Security: this window never navigates away from its own page.
    // External links open in the default browser instead.
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^(https?:|mailto:)/i.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    win.webContents.on('will-navigate', (event, url) => {
      event.preventDefault()
      if (/^(https?:|mailto:)/i.test(url)) void shell.openExternal(url)
    })
    win.webContents.on('will-redirect', (event) => {
      event.preventDefault()
    })

    // 原生可能重复通知程序移动；只有坐标偏离预期才记录为用户拖拽。
    win.on('moved', () => {
      if (!this.win || this.win.isDestroyed()) return
      const cur = this.win.getBounds()
      if (
        this.expectedOrigin &&
        cur.x === this.expectedOrigin.x &&
        cur.y === this.expectedOrigin.y
      ) {
        return
      }
      this.expectedOrigin = null
      this.userMoved = true
    })

    // 固定状态下忽略失焦自动隐藏，便于对照阅读与输入
    win.on('blur', () => {
      if (this.shown && this.getConfig().hideOnBlur && !this.pinned) this.onBlurHide()
    })

    this.win = win
    if (rendererUrl.devUrl) {
      void win.loadURL(`${rendererUrl.devUrl}/popup.html`)
      if (process.env.ASKTHIS_DEVTOOLS) {
        win.webContents.openDevTools({ mode: 'detach' })
      }
    } else {
      void win.loadFile(rendererUrl.file)
    }
    return win
  }

  /** Keep both the native window and its scrollable card within the work area. */
  private applyBounds(bounds: Electron.Rectangle, area: Electron.Rectangle): void {
    if (!this.win || this.win.isDestroyed()) return
    const width = Math.min(bounds.width, Math.max(1, area.width - 24))
    const heightLimit = Math.min(this.getConfig().maxWindowHeight || 560, Math.max(1, area.height - 16))
    const height = Math.min(bounds.height, heightLimit)
    const marginX = Math.min(12, Math.floor((area.width - width) / 2))
    const marginY = Math.min(8, Math.floor((area.height - height) / 2))
    const x = Math.max(area.x + marginX, Math.min(bounds.x, area.x + area.width - width - marginX))
    const y = Math.max(area.y + marginY, Math.min(bounds.y, area.y + area.height - height - marginY))
    void this.updateHeightLimit(heightLimit)
    const current = this.win.getBounds()
    if (x === current.x && y === current.y && width === current.width && height === current.height) return
    this.expectedOrigin = { x, y }
    this.win.setBounds({ x, y, width, height })
  }

  private async updateHeightLimit(limit: number): Promise<void> {
    const win = this.win!
    if (win.webContents.isLoadingMainFrame() || this.heightLimit === limit) return
    this.heightLimit = limit
    const previous = this.heightStyle
    const next = win.webContents.insertCSS(`.popup-shell { max-height: ${limit}px !important; }`)
    this.heightStyle = next
    try {
      await next
      if (previous) {
        const key = await previous
        if (!win.isDestroyed()) await win.webContents.removeInsertedCSS(key)
      }
    } catch (err) {
      if (!win.isDestroyed()) console.warn('[popup] work-area height style failed:', err)
    }
  }

  /** 配置变更时同步窗口宽度与最大高度，并保持在屏幕工作区内 */
  syncConfig(): void {
    if (!this.win || this.win.isDestroyed()) return
    const cfg = this.getConfig()
    const width = cfg.windowWidth || 480
    const b = this.win.getBounds()
    const display = screen.getDisplayMatching(b)
    this.applyBounds({ ...b, width, height: this.contentHeight }, display.workArea)
  }

  /** Position near the mouse, clamped to the display's work area. */
  position(): void {
    if (!this.win || this.win.isDestroyed()) return
    const cfg = this.getConfig()
    const width = cfg.windowWidth || 480
    const cursor = screen.getCursorScreenPoint()
    const display = screen.getDisplayNearestPoint(cursor)
    const area = display.workArea
    this.applyBounds({ x: cursor.x + 16, y: cursor.y + 20, width, height: this.contentHeight }, area)
  }

  /** Show without stealing focus from the app the user is working in. */
  show(existingPosition: boolean): void {
    if (!this.win || this.win.isDestroyed()) return
    this.pinned = false
    if (!existingPosition || !this.userMoved) this.position()
    else this.syncConfig()
    this.shown = true
    if (process.platform === 'darwin') {
      // Re-assert overlay behaviour before every reveal: macOS can reset the
      // window's collection behaviour after hide/show cycles or Space changes,
      // which silently breaks "show over fullscreen apps" until reapplied.
      this.win.setAlwaysOnTop(true, 'floating')
      this.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    }
    this.win.showInactive()
    this.win.moveTop()
  }

  setHeight(height: number): void {
    this.contentHeight = Math.round(Math.max(height, 96))
    this.syncConfig()
  }

  hide(): void {
    this.contentHeight = INITIAL_HEIGHT
    this.shown = false
    this.userMoved = false
    this.pinned = false
    this.win?.hide()
  }

  /** 固定卡片抓取选区前临时隐藏，不重置固定状态、位置和高度 */
  suspendForCapture(): void {
    if (!this.win || this.win.isDestroyed()) return
    this.shown = false
    this.win.hide()
  }

  /** 抓取结束后以非抢焦点方式恢复卡片，保留原会话与固定状态 */
  resumeAfterCapture(): void {
    if (!this.win || this.win.isDestroyed()) return
    this.shown = true
    if (process.platform === 'darwin') {
      this.win.setAlwaysOnTop(true, 'floating')
      this.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    }
    this.win.showInactive()
    this.win.moveTop()
  }

  close(): void {
    this.win?.close()
  }

  send(channel: string, payload?: unknown): void {
    if (this.win && !this.win.isDestroyed()) {
      this.win.webContents.send(channel, payload)
    }
  }
}
