import { shell, systemPreferences } from 'electron'
import type { PrivacyPane } from '@shared/api'
import type { AccessibilityStatus } from '@shared/types'

const PRIVACY_PANES: Record<PrivacyPane, string> = {
  automation: 'Privacy_Automation',
  'screen-recording': 'Privacy_ScreenCapture'
}

export function getAccessibilityStatus(): AccessibilityStatus {
  if (process.platform !== 'darwin') return { trusted: true, canPrompt: false }
  return {
    trusted: systemPreferences.isTrustedAccessibilityClient(false),
    canPrompt: true
  }
}

/** Asks macOS to show the native "grant accessibility" prompt (once). */
export function promptAccessibility(): void {
  if (process.platform === 'darwin') {
    systemPreferences.isTrustedAccessibilityClient(true)
  }
}

/** `pane` comes from the renderer, so unknown values are ignored. */
export function openPrivacySettings(pane: unknown): void {
  if (process.platform !== 'darwin' || typeof pane !== 'string' || !Object.hasOwn(PRIVACY_PANES, pane)) return
  void shell.openExternal(
    `x-apple.systempreferences:com.apple.preference.security?${PRIVACY_PANES[pane as PrivacyPane]}`
  )
}

export function openAccessibilitySettings(): void {
  if (process.platform === 'darwin') {
    shell.openExternal(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
    )
  }
}
