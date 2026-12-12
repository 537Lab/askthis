import { globalShortcut } from 'electron'

let current: { accelerator: string; handler: () => void } | null = null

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
}

export function getRegisteredShortcut(): string | null {
  return current?.accelerator ?? null
}
