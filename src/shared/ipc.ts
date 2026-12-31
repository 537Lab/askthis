/**
 * IPC channel names — single source of truth for main / preload / renderer.
 */

export const IPC = {
  /* config */
  ConfigGet: 'config:get',
  ConfigPatch: 'config:patch',
  ConfigChanged: 'config:changed', // main → renderer
  ConfigTestProvider: 'config:test-provider',
  ConfigFetchModels: 'config:fetch-models',

  /* query flow (popup) */
  Activate: 'popup:activate', // main → renderer
  QueryEvent: 'query:event', // main → renderer
  QuerySend: 'query:send',
  QueryFollowUp: 'query:followup',
  QueryRegenerate: 'query:regenerate',
  QueryStop: 'query:stop',

  /* popup window plumbing */
  PopupCopy: 'popup:copy',
  PopupClose: 'popup:close',
  PopupResize: 'popup:resize',
  PopupQuickSwitch: 'popup:quick-switch',
  PopupSetPinned: 'popup:set-pinned',
  PopupAppendSelection: 'popup:append-selection',
  PopupAppendSnippet: 'popup:append-snippet', // main → renderer
  PopupScreenshot: 'popup:screenshot',
  PopupScreenshotResult: 'popup:screenshot-result', // main → renderer
  PopupPickImages: 'popup:pick-images',
  PopupReadClipboardImage: 'popup:read-clipboard-image',

  /* app */
  AppOpenSettings: 'app:open-settings',
  AppOpenExternal: 'app:open-external',
  AppRelaunch: 'app:relaunch',
  AppPlatformInfo: 'app:platform-info',
  AppAccessibilityStatus: 'app:accessibility-status',
  AppPromptAccessibility: 'app:prompt-accessibility',
  AppOpenAccessibilitySettings: 'app:open-accessibility-settings',
  AppOpenPrivacySettings: 'app:open-privacy-settings',
  AppCheckUpdates: 'app:check-updates',
  AppShortcutStatus: 'app:shortcut-status',

  /* history */
  HistoryList: 'history:list',
  HistoryChanged: 'history:changed', // main → settings
  HistoryReopen: 'history:reopen',
  HistoryDelete: 'history:delete',
  HistoryDeleteMany: 'history:delete-many',
  HistoryClear: 'history:clear'
} as const

export type IpcChannel = (typeof IPC)[keyof typeof IPC]
