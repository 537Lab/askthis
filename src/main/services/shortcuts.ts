import { globalShortcut } from 'electron'

let current: { accelerator: string; handler: () => void } | null = null
let currentAppend: { accelerator: string; handler: () => void } | null = null

/** Register the single global hotkey. Returns false when the combo is taken. */
export function registerShortcut(accelerator: string, handler: () => void): boolean {
  if (current?.accelerator === accelerator) {
    current.handler = handler
    return true
  }
  const registration = { accelerator, handler }
  try {
    if (!globalShortcut.register(accelerator, () => registration.handler())) return false
  } catch {
    return false
  }
  if (current) globalShortcut.unregister(current.accelerator)
  current = registration
  return true
}

/**
 * While the popup is visible, Esc must close it even when the popup does not
 * own keyboard focus (the common case — we show it without stealing focus).
 */
export function registerEscapeGuard(handler: () => void): boolean {
  try {
    return globalShortcut.register('Escape', handler)
  } catch {
    return false
  }
}

export function unregisterEscapeGuard(): void {
  try {
    globalShortcut.unregister('Escape')
  } catch {
    /* ignore */
  }
}

export function unregisterAll(): void {
  try {
    globalShortcut.unregisterAll()
  } catch {
    /* ignore */
  }
  current = null
  currentAppend = null
}

/** Register the append-selection hotkey while the card is visible, independently of the primary shortcut. */
export function registerAppendShortcut(accelerator: string, handler: () => void): boolean {
  if (!accelerator || current?.accelerator === accelerator) return false
  if (currentAppend?.accelerator === accelerator) {
    currentAppend.handler = handler
    return true
  }
  const registration = { accelerator, handler }
  try {
    if (!globalShortcut.register(accelerator, () => registration.handler())) return false
  } catch {
    return false
  }
  if (currentAppend) globalShortcut.unregister(currentAppend.accelerator)
  currentAppend = registration
  return true
}

/**
 * The append hotkey is held only while the card is visible, so settings check
 * availability by claiming the combo for an instant.
 */
export function canRegisterAppendShortcut(accelerator: string): boolean {
  if (currentAppend?.accelerator === accelerator) return true
  if (!accelerator || current?.accelerator === accelerator) return false
  try {
    if (!globalShortcut.register(accelerator, () => {})) return false
    globalShortcut.unregister(accelerator)
    return true
  } catch {
    return false
  }
}

export function unregisterAppendShortcut(): void {
  if (!currentAppend) return
  try {
    globalShortcut.unregister(currentAppend.accelerator)
  } catch {
    /* ignore */
  }
  currentAppend = null
}

export function getRegisteredAppendShortcut(): string | null {
  return currentAppend?.accelerator ?? null
}

export function getRegisteredShortcut(): string | null {
  return current?.accelerator ?? null
}
