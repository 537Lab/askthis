import { useEffect, useState } from 'react'
import type { AccessibilityStatus } from '@shared/types'
import { DEFAULT_APPEND_SHORTCUT, DEFAULT_SHORTCUT } from '@shared/defaults'
import { useT, Section, Row, Button, Kbd } from '../../shared/ui'
import { useSettingsStore } from '../store'

export function InteractionSection(): React.JSX.Element {
  const t = useT()
  const config = useSettingsStore((s) => s.config)!
  const patch = useSettingsStore((s) => s.patch)
  const [recording, setRecording] = useState<'primary' | 'append' | null>(null)
  const [invalidKey, setInvalidKey] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [appendConflict, setAppendConflict] = useState(false)
  const [accStatus, setAccStatus] = useState<AccessibilityStatus | null>(null)
  const currentAppend = config.appendShortcut || DEFAULT_APPEND_SHORTCUT

  /* accessibility status (refresh whenever the window regains focus) */
  useEffect(() => {
    const refresh = (): void => {
      void window.api.app.accessibilityStatus().then(setAccStatus)
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])

  /* shortcut conflict status on mount */
  const refreshShortcutStatus = (): void => {
    void window.api.app.shortcutStatus().then((s) => {
      setConflict(!s.ok)
      setAppendConflict(s.appendOk === false)
    })
  }

  useEffect(() => {
    refreshShortcutStatus()
  }, [])

  const saveShortcut = (shortcut: string): void => {
    void patch({ shortcut }).then(
      (saved) => {
        if (saved.shortcut !== shortcut) setConflict(true)
        else refreshShortcutStatus()
      },
      () => setConflict(false) // The settings store reports persistence errors separately.
    )
  }

  const saveAppendShortcut = (appendShortcut: string): void => {
    void patch({ appendShortcut }).then(
      (saved) => {
        if (saved.appendShortcut !== appendShortcut) setAppendConflict(true)
        else refreshShortcutStatus()
      },
      () => setAppendConflict(false)
    )
  }

  /* shortcut recording */
  useEffect(() => {
    if (!recording) return
    const target = recording
    const onKey = (e: KeyboardEvent): void => {
      if (e.isComposing || e.keyCode === 229) return
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') {
        setRecording(null)
        setInvalidKey(false)
        return
      }
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return
      const accel = buildAccelerator(e)
      if (!accel) {
        setInvalidKey(true)
        return
      }
      setInvalidKey(false)
      setRecording(null)
      if (target === 'append') saveAppendShortcut(accel)
      else saveShortcut(accel)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [recording, patch])

  return (
    <>
      <Section title={t('shortcut.section')}>
        <div className="shortcut-box">
          <div className="shortcut-display">
            {recording === 'primary' ? (
              <span className="recording-hint">{t('shortcut.recording')}</span>
            ) : (
              <Kbd accelerator={config.shortcut} />
            )}
          </div>
          <div className="form-actions">
            {recording === 'primary' ? (
              <Button
                size="sm"
                onClick={() => {
                  setRecording(null)
                  setInvalidKey(false)
                }}
              >
                {t('common.cancel')}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  setInvalidKey(false)
                  setRecording('primary')
                }}
              >
                {t('shortcut.change')}
              </Button>
            )}
            {config.shortcut !== DEFAULT_SHORTCUT ? (
              <Button
                size="sm"
                onClick={() => {
                  setInvalidKey(false)
                  saveShortcut(DEFAULT_SHORTCUT)
                }}
              >
                {t('shortcut.reset')}
              </Button>
            ) : null}
          </div>
        </div>
        {invalidKey ? (
          <Row label={t('shortcut.invalid')}>
            <span className="at-badge at-badge--danger">!</span>
          </Row>
        ) : null}
        {conflict ? (
          <Row label={t('shortcut.conflict')}>
            <span className="at-badge at-badge--danger">!</span>
          </Row>
        ) : null}
      </Section>

      <Section title={t('shortcut.append.section')}>
        <Row label={t('shortcut.append.desc')} />
        <div className="shortcut-box">
          <div className="shortcut-display">
            {recording === 'append' ? (
              <span className="recording-hint">{t('shortcut.recording')}</span>
            ) : (
              <Kbd accelerator={currentAppend} />
            )}
          </div>
          <div className="form-actions">
            {recording === 'append' ? (
              <Button
                size="sm"
                onClick={() => {
                  setRecording(null)
                  setInvalidKey(false)
                }}
              >
                {t('common.cancel')}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  setInvalidKey(false)
                  setRecording('append')
                }}
              >
                {t('shortcut.change')}
              </Button>
            )}
            {currentAppend !== DEFAULT_APPEND_SHORTCUT ? (
              <Button
                size="sm"
                onClick={() => {
                  setInvalidKey(false)
                  saveAppendShortcut(DEFAULT_APPEND_SHORTCUT)
                }}
              >
                {t('shortcut.reset')}
              </Button>
            ) : null}
          </div>
        </div>
        {appendConflict ? (
          <Row label={t('shortcut.append.conflict')}>
            <span className="at-badge at-badge--danger">!</span>
          </Row>
        ) : null}
      </Section>

      {accStatus?.canPrompt ? (
        <Section title={t('interaction.permission')}>
          <Row
            label={t('interaction.permission.accessibility')}
            desc={t('interaction.permission.accessibilityDesc')}
          >
            {accStatus.trusted ? (
              <div className="form-actions">
                <span className="at-badge at-badge--success">
                  {t('interaction.permission.granted')}
                </span>
                <Button size="sm" onClick={() => window.api.app.relaunch()}>
                  {t('interaction.permission.relaunch')}
                </Button>
              </div>
            ) : (
              <div className="form-actions">
                <Button size="sm" variant="primary" onClick={() => window.api.app.promptAccessibility()}>
                  {t('interaction.permission.grant')}
                </Button>
                <Button size="sm" onClick={() => window.api.app.openAccessibilitySettings()}>
                  {t('interaction.permission.openSettings')}
                </Button>
              </div>
            )}
          </Row>
        </Section>
      ) : null}
    </>
  )
}

/* ============================== accelerator recording ============================== */

export function buildAccelerator(
  e: KeyboardEvent,
  isMac = navigator.platform.toLowerCase().includes('mac')
): string | null {
  if (e.isComposing || e.keyCode === 229) return null
  const mods: string[] = []

  if (isMac) {
    if (e.metaKey) mods.push('CommandOrControl')
    if (e.ctrlKey) mods.push('Control')
  } else {
    if (e.ctrlKey) mods.push('CommandOrControl')
    if (e.metaKey) mods.push('Super')
  }
  if (e.altKey) mods.push('Alt')
  if (e.shiftKey) mods.push('Shift')

  const key = keyName(e)
  if (!key) return null
  if (mods.length === 0) return null
  return [...mods, key].join('+')
}

function keyName(e: KeyboardEvent): string | null {
  const k = e.key
  if (k === 'Shift' || k === 'Control' || k === 'Alt' || k === 'Meta') return null
  // Option can produce a symbol or a dead key. Electron needs ASCII accelerator tokens.
  if (e.altKey || k === 'Dead' || (k.length === 1 && k.charCodeAt(0) > 127)) {
    const code = e.code
    if (/^(Key[A-Z]|Digit[0-9])$/.test(code)) return code.slice(-1)
    if (/^(Space|F([1-9]|1[0-9]|2[0-4]))$/.test(code)) return code
    const punctuation: Record<string, string> = {
      Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
      Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`'
    }
    if (Object.hasOwn(punctuation, code)) return punctuation[code]
  }
  if (k === ' ') return 'Space'
  if (k === 'Enter') return 'Return'
  if (/^F\d{1,2}$/.test(k)) return k
  if (k.length === 1) {
    if (/[a-zA-Z0-9]/.test(k)) return k.toUpperCase()
    const punct: Record<string, string> = {
      ',': 'Comma',
      '.': 'Period',
      '/': 'Slash',
      ';': 'Semicolon',
      "'": 'Quote',
      '[': 'BracketLeft',
      ']': 'BracketRight',
      '\\': 'Backslash',
      '-': 'Minus',
      '=': 'Equal',
      '`': 'Backquote'
    }
    return punct[k] ?? null
  }
  const named: Record<string, string> = {
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
    Insert: 'Insert',
    Delete: 'Delete',
    Backspace: 'Backspace',
    Tab: 'Tab'
  }
  return named[k] ?? null
}
