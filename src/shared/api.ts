import type {
  AccessibilityStatus,
  ActivatePayload,
  AppendSnippetPayload,
  FetchModelsResult,
  HistoryEntry,
  ImageAttachment,
  PlatformInfo,
  PublicConfig,
  QueryEvent,
  ScreenshotPayload,
  SessionOverrides,
  TestResult,
  UpdateCheckResult
} from './types'

export interface ShortcutStatus {
  accelerator: string
  ok: boolean
  appendAccelerator?: string
  appendOk?: boolean
}

/** macOS privacy panes the card can open for a one-step fix. */
export type PrivacyPane = 'automation' | 'screen-recording'

/** The API surface exposed to the popup window (quick-look card). */
export interface PopupApi {
  config: {
    get(): Promise<PublicConfig>
    onChanged(cb: (config: PublicConfig) => void): () => void
  }
  popup: {
    onActivate(cb: (payload: ActivatePayload) => void): () => void
    onQueryEvent(cb: (event: QueryEvent) => void): () => void
    send(text: string, images?: ImageAttachment[]): void
    followUp(text: string, images?: ImageAttachment[]): void
    regenerate(): void
    stop(): void
    copy(text: string): Promise<void>
    close(): void
    resize(height: number): void
    setPinned(pinned: boolean): void
    appendSelection(): void
    onAppendSnippet(cb: (payload: AppendSnippetPayload) => void): () => void
    /** macOS only: hide the card, select an area, and attach the result. */
    takeScreenshot(): void
    onScreenshot(cb: (payload: ScreenshotPayload) => void): () => void
    /** Open a native file picker for images while keeping the card alive. */
    pickImages(): Promise<{ images: ImageAttachment[]; invalid: boolean }>
    /** Read a native OS clipboard image (handles macOS TIFF/HEIC/PNG). */
    readClipboardImage(): Promise<ImageAttachment | null>
    quickSwitch(patch: SessionOverrides & { popupFontSize?: number; requery?: boolean }): Promise<PublicConfig>
  }
  app: {
    openSettings(): void
    openExternal(url: string): void
    relaunch(): void
    platformInfo(): Promise<PlatformInfo>
    accessibilityStatus(): Promise<AccessibilityStatus>
    promptAccessibility(): void
    openAccessibilitySettings(): void
    openPrivacySettings(pane: PrivacyPane): void
  }
}

/** The API surface exposed to the settings window — the only page allowed
 *  to mutate configuration (privileged handlers also re-check the sender). */
export interface SettingsApi {
  config: {
    get(): Promise<PublicConfig>
    patch(patch: Record<string, unknown>): Promise<PublicConfig>
    onChanged(cb: (config: PublicConfig) => void): () => void
    testProvider(providerId: string, model?: string): Promise<TestResult>
    fetchModels(providerId: string): Promise<FetchModelsResult>
  }
  app: {
    openSettings(): void
    openExternal(url: string): void
    relaunch(): void
    platformInfo(): Promise<PlatformInfo>
    accessibilityStatus(): Promise<AccessibilityStatus>
    promptAccessibility(): void
    openAccessibilitySettings(): void
    checkUpdates(): Promise<UpdateCheckResult>
    shortcutStatus(): Promise<ShortcutStatus>
  }
  history: {
    list(limit?: number): Promise<HistoryEntry[]>
    onChanged(cb: () => void): () => void
    reopen(id: string): Promise<boolean>
    delete(id: string): Promise<void>
    deleteMany(ids: string[]): Promise<number>
    clear(): Promise<void>
  }
}

/**
 * Union of both page surfaces. The preload script exposes only the subset
 * matching the page it runs in (`window.api` on the popup has no `config.patch`).
 */
export type RendererApi = PopupApi & SettingsApi
