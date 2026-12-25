import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { localizeError, resolveLocale } from '@shared/i18n'
import { DEFAULT_APPEND_SHORTCUT } from '@shared/defaults'
import { getPromptDescKey } from '@shared/presets'
import { MAX_STAGED_CHARS, composeStagedFollowUp, formatShortcutHint, resolveQuickFollowUpChips } from './staged'
import { usePopupStore, type PopupStatus, type Turn } from './state'
import { LocaleProvider, useT, Button, IconButton, Spinner } from '../shared/ui'
import { CloseIcon, CopyIcon, CheckIcon, MessageIcon, StopIcon, LockIcon, LogoIcon, RefreshIcon, GearIcon, PinIcon } from '../shared/icons'
import { closeOpenFence, formatConversationAsMarkdown } from '../shared/history-export'
import { Markdown } from '../shared/markdown'
import type { CaptureSource, PublicConfig, ReasoningLevel } from '@shared/types'

export function App(): React.JSX.Element {
  const config = usePopupStore((s) => s.config)
  const locale = resolveLocale(config?.locale ?? 'system', navigator.language)
  useEffect(() => {
    const unConfig = window.api.config.onChanged((cfg) => usePopupStore.getState().setConfig(cfg))
    void window.api.config.get().then((cfg) => usePopupStore.getState().setConfig(cfg))
    return unConfig
  }, [])
  return <LocaleProvider locale={locale}><PopupCard /></LocaleProvider>
}

function fitDraft(input: HTMLTextAreaElement, maxHeight: number): void {
  input.style.height = 'auto'
  input.style.height = `${Math.min(input.scrollHeight, maxHeight)}px`
}

function PopupCard(): React.JSX.Element {
  const t = useT()
  const store = usePopupStore()
  const shellRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const switcherButtonRef = useRef<HTMLButtonElement>(null)
  const composingRef = useRef(false)
  const bodyRef = useRef<HTMLDivElement>(null)
  const followingRef = useRef(true)
  const [draft, setDraft] = useState('')
  const [showLatest, setShowLatest] = useState(false)
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [actionError, setActionError] = useState('')
  const [copyNotice, setCopyNotice] = useState<'popup.latestCopied' | 'popup.partialCopied' | 'popup.conversationCopied'>()
  const busy = store.status === 'waiting' || store.status === 'streaming'
  const hasTurns = store.turns.length > 0
  const stagedSnippets = store.stagedSnippets ?? []
  const stagedError = store.stagedError ?? ''
  const stagedErrorText = stagedError === 'STAGED_LIMIT_EXCEEDED'
    ? t('popup.stagedLimitExceeded', { max: MAX_STAGED_CHARS })
    : stagedError === 'EMPTY_SELECTION'
      ? t('popup.emptySelection')
      : stagedError
  const showQuickChips = !busy && hasTurns && store.status === 'done'
  const quickChips = resolveQuickFollowUpChips(store.config?.activePromptId, store.turns[0]?.q ?? store.question)
  const appendKeyHint = formatShortcutHint(store.config?.appendShortcut || DEFAULT_APPEND_SHORTCUT)
  const switchKeyHint = formatShortcutHint('CommandOrControl+K')
  const pinKeyHint = formatShortcutHint('CommandOrControl+P')
  const settingsKeyHint = formatShortcutHint('CommandOrControl+,')
  const copyKeyHint = formatShortcutHint('CommandOrControl+Shift+C')
  const canSend = Boolean(draft.trim() || stagedSnippets.length > 0)
  const cfg = store.config
  const maxH = cfg?.maxWindowHeight ?? 560
  const maxInputHeight = Math.min(108, Math.max(26, maxH - 170))
  const fontSize = cfg?.popupFontSize ?? 14
  const level = cfg?.reasoningLevel
  const activePrompt = cfg?.prompts?.find((p) => p.id === cfg.activePromptId)
  const rawModel = cfg ? cfg.activeModelId : store.model
  const modelText = rawModel + (rawModel && level && level !== 'off' ? ` · ${t(`level.${level}`)}` : '')
  const modelLabel = activePrompt?.name && modelText ? `${activePrompt.name} · ${modelText}` : (activePrompt?.name || modelText)
  const last = store.turns[store.turns.length - 1]
  const keyContext = {
    switcherOpen,
    pinned,
    busy,
    hasTurns,
    lastAnswer: last?.a ?? '',
    prompts: cfg?.prompts ?? [],
    fontSize
  }
  const keyContextRef = useRef(keyContext)
  keyContextRef.current = keyContext
  const closeSwitcher = (): void => {
    setSwitcherOpen(false)
    switcherButtonRef.current?.focus()
  }

  // Grow naturally up to the user's cap. Native positioning/fullscreen behavior
  // stays in PopupWindow; no animated native resizes or focus changes here.
  useEffect(() => {
    const el = shellRef.current
    if (!el) return
    let lastHeight = 0
    let lastWidth = el.clientWidth
    let raf = 0
    const ro = new ResizeObserver(() => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        if (el.clientWidth !== lastWidth) {
          lastWidth = el.clientWidth
          if (inputRef.current) fitDraft(inputRef.current, maxInputHeight)
        }
        const h = el.scrollHeight + 2
        if (Math.abs(h - lastHeight) > 1) {
          lastHeight = h
          window.api.popup.resize(h)
        }
        const body = bodyRef.current
        if (body && followingRef.current) body.scrollTop = body.scrollHeight
      })
    })
    ro.observe(el)
    for (const child of Array.from(el.children)) ro.observe(child)
    if (bodyRef.current) ro.observe(bodyRef.current)
    return () => { ro.disconnect(); if (raf) cancelAnimationFrame(raf) }
  }, [store.activationSeq, maxInputHeight])

  // 收到主进程追加片段后自动点亮固定态，保持视觉状态与主进程保活一致
  useEffect(() => {
    if (stagedSnippets.length > 0 && !pinned) setPinned(true)
  }, [stagedSnippets.length])

  useLayoutEffect(() => {
    if (!store.resumeDraft) {
      setDraft('')
      composingRef.current = false
    }
    followingRef.current = true
    setShowLatest(false)
    setSwitcherOpen(false)
    setPinned(false)
    setActionError('')
    setCopyNotice(undefined)
    usePopupStore.getState().clearStagedSnippets?.()
    // An activation with a completed turn is a history continuation.
    if (!store.question || store.completed) inputRef.current?.focus()
  }, [store.activationSeq])

  useLayoutEffect(() => {
    if (inputRef.current) fitDraft(inputRef.current, maxInputHeight)
  }, [draft, store.activationSeq, maxInputHeight])

  // Starting a question or a retry brings that turn into view. Changing a
  // default without a new request leaves the reader where they were.
  useLayoutEffect(() => {
    if (!busy) return
    followingRef.current = true
    setShowLatest(false)
    if (keyContextRef.current.switcherOpen) closeSwitcher()
  }, [busy])

  // Follow new text only while the reader is at the bottom. Scrolling up is an
  // explicit opt-out; never drag someone away from an earlier answer.
  useLayoutEffect(() => {
    const body = bodyRef.current
    if (!body || !followingRef.current) return
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed && body.contains(selection.anchorNode)) {
      syncFollow()
      return
    }
    body.scrollTop = body.scrollHeight
  }, [store.turns, store.status, draft])

  useEffect(() => {
    let noticeTimer = 0
    const onKey = async (e: KeyboardEvent): Promise<void> => {
      if (e.defaultPrevented || composingRef.current || e.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape') {
        e.preventDefault()
        if (e.repeat) return
        if (keyContextRef.current.switcherOpen) {
          closeSwitcher()
          return
        }
        usePopupStore.getState().clearStagedSnippets?.()
        window.api.popup.close()
        return
      }
      const mod = e.metaKey || e.ctrlKey
      if (!mod) return
      if (!e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k' && usePopupStore.getState().config) {
        e.preventDefault()
        if (e.repeat) return
        if (keyContextRef.current.switcherOpen) closeSwitcher()
        else setSwitcherOpen(true)
        return
      }
      const { turns } = usePopupStore.getState()
      const copyThread = e.altKey && !e.shiftKey && (e.metaKey || !e.getModifierState?.('AltGraph')) &&
        (e.key.toLowerCase() === 'c' || (e.metaKey && e.code === 'KeyC')) && turns.length > 1
      if (e.altKey && !copyThread) return
      if (e.repeat && (copyThread || ['r', 'p', ',', '0'].includes(e.key.toLowerCase()) || /^[1-6]$/.test(e.key) || (e.shiftKey && e.key.toLowerCase() === 'c' && keyContextRef.current.lastAnswer))) {
        e.preventDefault()
        return
      }
      if (e.key === ',') {
        e.preventDefault?.()
        window.api.app?.openSettings?.()
        return
      }
      if (e.key.toLowerCase() === 'r') {
        e.preventDefault?.()
        if (!keyContextRef.current.busy && keyContextRef.current.hasTurns) {
          window.api.popup.regenerate()
        }
        return
      }
      if (copyThread || (e.shiftKey && e.key.toLowerCase() === 'c' && keyContextRef.current.lastAnswer)) {
        e.preventDefault?.()
        setActionError('')
        const { lastAnswer, busy } = keyContextRef.current
        try {
          await window.api.popup.copy(copyThread ? formatConversationAsMarkdown(turns) : lastAnswer)
          window.clearTimeout(noticeTimer)
          setCopyNotice(copyThread ? 'popup.conversationCopied' : busy ? 'popup.partialCopied' : 'popup.latestCopied')
          noticeTimer = window.setTimeout(() => setCopyNotice(undefined), 1600)
        } catch (error) {
          setCopyNotice(undefined)
          setActionError(String(error))
        }
        return
      }
      if (e.key.toLowerCase() === 'p') {
        e.preventDefault?.()
        const next = !keyContextRef.current.pinned
        setPinned(next)
        window.api.popup.setPinned?.(next)
        return
      }
      if (/^[1-6]$/.test(e.key)) {
        const target = keyContextRef.current.prompts[Number(e.key) - 1]
        if (target) {
          e.preventDefault?.()
          setActionError('')
          try {
            await window.api.popup.quickSwitch({
              promptId: target.id,
              requery: keyContextRef.current.hasTurns && !keyContextRef.current.busy
            })
          } catch (error) {
            setActionError(String(error))
          }
        }
        return
      }
      if (e.key === '=' || e.key === '+' || e.key === '-' || e.key === '0') {
        e.preventDefault?.()
        setActionError('')
        const cur = keyContextRef.current.fontSize
        const next = e.key === '0' ? 14 : Math.min(18, Math.max(12, cur + (e.key === '-' ? -1 : 1)))
        try {
          await window.api.popup.quickSwitch({ popupFontSize: next })
        } catch (error) {
          setActionError(String(error))
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.clearTimeout(noticeTimer)
    }
  }, [])

  const syncFollow = (): void => {
    const el = bodyRef.current
    if (!el) return
    // scrollTop can be fractional while the two height values are rounded.
    followingRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 1
    setShowLatest(!followingRef.current)
  }

  const regenerate = useCallback(() => {
    window.api.popup.regenerate()
    inputRef.current?.focus()
  }, [])

  const dispatchFollowUp = (promptText: string, clearDraft: boolean): void => {
    const current = usePopupStore.getState()
    if (composingRef.current || ['waiting', 'streaming'].includes(current.status)) return
    const composed = composeStagedFollowUp(current.stagedSnippets ?? [], promptText)
    if (!composed) return
    if (clearDraft) setDraft('')
    current.clearStagedSnippets?.()
    current.addUserTurn(composed)
    window.api.popup.send(composed)
    inputRef.current?.focus()
  }

  const submit = (): void => {
    dispatchFollowUp(draft, true)
  }

  const sendQuickChip = (promptText: string): void => {
    dispatchFollowUp(promptText, false)
  }

  return (
    <div className={`popup-shell${hasTurns ? '' : ' popup-shell--empty'}`} ref={shellRef} style={{ maxHeight: maxH }} data-status={store.status}>
      <div className="popup-card" style={{ '--popup-font-size': `${fontSize}px` } as React.CSSProperties}>
        <header className="head">
          <div className="head__drag">
            <span className="head__logo"><LogoIcon size={16} /></span>
            <span className="head__brand">AskThis</span>
            {cfg ? (
              <button
                ref={switcherButtonRef}
                type="button"
                className={`head__model head__model--btn${switcherOpen ? ' head__model--open' : ''}`}
                title={modelLabel}
                aria-label={modelLabel}
                aria-expanded={switcherOpen}
                onClick={() => switcherOpen ? closeSwitcher() : setSwitcherOpen(true)}
              >
                <span className="head__model-text">
                  {activePrompt?.name ? <span>{activePrompt.name}</span> : null}
                  {modelText ? <span>{modelText}</span> : null}
                </span>
                <kbd className="head__model-kbd" aria-hidden="true">{switchKeyHint}</kbd>
                <span className="head__model-caret" aria-hidden="true">▾</span>
              </button>
            ) : (
              <span className="head__model" title={modelLabel}>{modelLabel}</span>
            )}
            {copyNotice ? <span className="head__notice" role="status"><CheckIcon size={13} />{t(copyNotice)}</span> : null}
          </div>
          <div className="head__actions">
            <IconButton
              title={`${pinned ? t('popup.unpin') : (cfg && !cfg.hideOnBlur ? t('popup.pin.alwaysOn') : t('popup.pin'))} (${pinKeyHint})`}
              active={pinned}
              pressed={pinned}
              onClick={() => {
                const next = !pinned
                setPinned(next)
                window.api.popup.setPinned?.(next)
              }}
            >
              <PinIcon size={13} />
            </IconButton>
            <IconButton title={`${t('popup.settings')} (${settingsKeyHint})`} onClick={() => window.api.app?.openSettings?.()}><GearIcon size={13} /></IconButton>
            <IconButton title={t('popup.close')} onClick={() => {
              usePopupStore.getState().clearStagedSnippets?.()
              window.api.popup.close()
            }}><CloseIcon size={14} /></IconButton>
          </div>
        </header>

        {switcherOpen && cfg ? (
          <QuickSwitcher
            cfg={cfg}
            canRequery={hasTurns && !busy}
            onClose={closeSwitcher}
          />
        ) : null}

        <div className="body" ref={bodyRef} hidden={!hasTurns && !store.needsPermission}
          style={{ maxHeight: maxH }}
          onScroll={syncFollow}
          onClick={(event) => {
            // Opening a disclosure is a request to read here, even before a scroll event.
            if (!(event.target as Element).closest('.turn__q-toggle, .reason summary')) return
            followingRef.current = false
            requestAnimationFrame(syncFollow)
          }}>
          {store.needsPermission ? <PermissionCard /> : null}
          {store.truncated && hasTurns ? <div className="turn__note turn__note--truncated">{t('popup.truncated')}</div> : null}
          {store.turns.map((turn, i) => (
            <TurnView key={`${store.activationSeq}:${i}`} turn={turn} first={i === 0} onRegenerate={regenerate}
              source={i === 0 ? store.questionSource : null}
              status={i === store.turns.length - 1 ? store.status : undefined} showReasoning={cfg?.showReasoning ?? true} />
          ))}
          {store.historySaveFailed ? <div className="turn__error" role="alert">{t('popup.historySaveFailed')}</div> : null}
          {store.status === 'error' && hasTurns ? (
            <div className="recovery">
              <button type="button" className="at-btn at-btn--sm"
                onMouseDown={(event) => event.preventDefault()} onClick={regenerate}>{t('popup.retry')}</button>
              {needsSettings(last?.error) ? <Button size="sm" onClick={() => window.api.app.openSettings()}>{t('popup.noKey.action')}</Button> : null}
            </div>
          ) : null}
        </div>

        <div className={`composer${hasTurns ? ' composer--conversation' : ''}${draft.length || stagedSnippets.length ? ' composer--draft' : ''}`}>
          <div className="composer__tools">
            {showQuickChips ? (
              <div className="quick-chips" role="group" aria-label={t('popup.followup')}>
                {quickChips.map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    className="quick-chip"
                    disabled={busy}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => sendQuickChip(t(chip.promptKey))}
                  >
                    {t(chip.labelKey)}
                  </button>
                ))}
              </div>
            ) : <span />}
            <button
              type="button"
              className="composer__grab"
              title={t('popup.grabSelection.title', { keys: appendKeyHint })}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setPinned(true)
                window.api.popup.setPinned?.(true)
                window.api.popup.appendSelection?.()
              }}
            >
              <span>{t('popup.grabSelection')}</span>
              {appendKeyHint ? <kbd className="composer__grab-key">{appendKeyHint}</kbd> : null}
            </button>
          </div>
          {stagedSnippets.length > 0 || stagedErrorText ? (
            <div className="staged-bar">
              {stagedSnippets.length > 0 ? (
                <div className="staged-list" role="list">
                  {stagedSnippets.map((snippet, idx) => (
                    <div key={snippet.id} className="staged-pill" role="listitem" title={snippet.text}>
                      <span className="staged-pill__label">{t('popup.snippetLabel', { n: idx + 1 })}</span>
                      <span className="staged-pill__preview">{snippet.text.replace(/\s+/g, ' ').trim()}</span>
                      <button
                        type="button"
                        className="staged-pill__remove"
                        aria-label={t('popup.snippetRemove', { n: idx + 1 })}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => usePopupStore.getState().removeStagedSnippet?.(snippet.id)}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}
              {stagedErrorText ? <div role="alert" className="turn__error staged-error">{stagedErrorText}</div> : null}
            </div>
          ) : null}
          <div className="composer__field">
            <textarea ref={inputRef} className="composer__input" rows={1} value={draft} style={{ maxHeight: maxInputHeight }}
              aria-label={hasTurns ? t('popup.ask.placeholder') : t('popup.placeholder')}
              placeholder={hasTurns ? t('popup.ask.placeholder') : t('popup.placeholder')}
              onChange={(e) => setDraft(e.target.value)}
              onCompositionStart={() => { composingRef.current = true }}
              onCompositionEnd={() => { composingRef.current = false }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !composingRef.current && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
                  e.preventDefault()
                  if (!e.repeat) submit()
                }
              }} />
            {showLatest ? (
              <button className="latest" title={t('popup.latest')} aria-label={t('popup.latest')}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  followingRef.current = true
                  setShowLatest(false)
                  if (bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight
                  inputRef.current?.focus()
                }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3v13m-6-6 6 6 6-6M5 21h14" /></svg>
              </button>
            ) : null}
            {/* A press on Stop must never become a click on Send when a stream ends. */}
            {busy ? (
              <button key="stop" className="composer__action composer__action--stop" aria-label={t('popup.stop')} title={t('popup.stop')}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  window.api.popup.stop()
                  inputRef.current?.focus()
                }}>
                <StopIcon size={13} />
              </button>
            ) : (
              <button key="send" className="composer__action" aria-label={t('popup.send')} title={t('popup.send')} disabled={!canSend}
                onMouseDown={(event) => event.preventDefault()} onClick={submit}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6" /></svg>
              </button>
            )}
          </div>
          {actionError ? <div role="alert" className="turn__error">{actionError}</div> : null}
          <footer className="composer__hints" hidden={hasTurns && !draft.length && !stagedSnippets.length}>
            <span role="status">
              {busy ? (
                t('popup.draftHint')
              ) : (
                <>
                  <kbd>↵</kbd> {t('popup.sendHint')}
                  <span className="hint-secondary"> · <kbd>⇧ ↵</kbd> {t('popup.newline')} · <kbd>{switchKeyHint}</kbd> {t('popup.hint.switch')} · <kbd>{pinKeyHint}</kbd> {t('popup.hint.pin')} · <kbd>{copyKeyHint}</kbd> {t('popup.hint.copy')}</span>
                </>
              )}
            </span>
            <span><kbd>esc</kbd> {t('popup.close')}</span>
          </footer>
        </div>
      </div>
    </div>
  )
}

function QuickSwitcher({
  cfg,
  canRequery,
  onClose
}: {
  cfg: PublicConfig
  canRequery: boolean
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  const dialogRef = useRef<HTMLDivElement>(null)
  const switchSeq = useRef(0)
  const [filter, setFilter] = useState('')
  const providers = cfg.providers ?? []
  const showFilter = providers.reduce((count, p) => count + p.models.length, 0) > 8
  const query = showFilter ? filter.trim().toLowerCase() : ''
  const visible = query ? providers.map((p) => ({
    ...p,
    models: p.models.filter((m) => [p.id, p.name, m.id].some((value) => value.toLowerCase().includes(query)))
  })).filter((p) => p.models.length) : providers
  const [switchError, setSwitchError] = useState('')
  useEffect(() => {
    dialogRef.current?.querySelector<HTMLElement>(showFilter ? 'input' : 'button, select')?.focus()
    return () => { ++switchSeq.current }
  }, [])
  const modelValue = `${cfg.activeProviderId}::${cfg.activeModelId}`
  const apply = async (patch: Parameters<typeof window.api.popup.quickSwitch>[0], closeAfter = false): Promise<void> => {
    const seq = ++switchSeq.current
    setSwitchError('')
    try {
      const next = await window.api.popup.quickSwitch(patch)
      if (seq !== switchSeq.current) return
      usePopupStore.getState().setConfig(next)
      if (closeAfter) onClose()
    } catch (error) {
      if (seq === switchSeq.current) setSwitchError(String(error))
    }
  }

  return (
    <>
      <div className="switcher-backdrop" onClick={onClose} />
      <div className="switcher" ref={dialogRef} role="dialog" aria-modal="true" aria-label={t('popup.switcher.prompt')}
        onKeyDown={(e) => {
          if (e.key !== 'Tab') return
          const controls = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input, select:not(:disabled)'))
          const first = controls[0]
          const last = controls[controls.length - 1]
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
        }}>
        <div className="switcher__caption">
          <span className="switcher__label">{t('popup.switcher.prompt')}</span>
          {canRequery ? <span>{t('popup.switcher.instant')}</span> : null}
        </div>
        <div className="switcher__chips" role="group" aria-label={t('popup.switcher.prompt')}>
          {(cfg.prompts ?? []).map((p) => {
            const descKey = getPromptDescKey(p.id)
            const desc = descKey ? t(descKey) : undefined
            return (
              <button
                key={p.id}
                type="button"
                title={desc}
                aria-pressed={p.id === cfg.activePromptId}
                className={`switcher__chip${p.id === cfg.activePromptId ? ' switcher__chip--active' : ''}`}
                onClick={() => apply({ promptId: p.id, requery: canRequery }, true)}
              >
                <span className="switcher__chip-name">{p.name}</span>
                {desc ? <span className="switcher__chip-desc">{desc}</span> : null}
              </button>
            )
          })}
        </div>

        <div className="switcher__caption">
          <label className="switcher__label" htmlFor="popup-model-select">{t('popup.switcher.model')}</label>
          <span>{t('popup.switcher.saved')}</span>
        </div>
        {showFilter ? (
          <input className="at-input switcher__filter" type="search" value={filter}
            aria-label={t('popup.switcher.filterModels')} placeholder={t('popup.switcher.filterModels')}
            onChange={(e) => setFilter(e.target.value)} />
        ) : null}
        <select
          id="popup-model-select"
          aria-label={t('popup.switcher.model')}
          className="at-select switcher__select"
          value={modelValue}
          onChange={(e) => {
            const raw = e.target.value
            const idx = raw.indexOf('::')
            if (idx <= 0) return
            apply({ providerId: raw.slice(0, idx), modelId: raw.slice(idx + 2) })
          }}
        >
          {query && !visible.some((p) => p.id === cfg.activeProviderId && p.models.some((m) => m.id === cfg.activeModelId)) ? (
            <option value={modelValue} disabled>{visible.length ? t('popup.switcher.model') : t('popup.switcher.noMatch')}</option>
          ) : null}
          {visible.map((p) => (
            <optgroup key={p.id} label={p.name}>
              {p.models.length ? (
                p.models.map((m) => (
                  <option key={`${p.id}::${m.id}`} value={`${p.id}::${m.id}`}>
                    {m.id}
                  </option>
                ))
              ) : (
                <option value={`${p.id}::`} disabled>—</option>
              )}
            </optgroup>
          ))}
        </select>

        <div className="switcher__row">
          <span className="switcher__label">{t('popup.switcher.reasoning')}</span>
          <div className="switcher__segments" role="group" aria-label={t('popup.switcher.reasoning')}>
            {(['off', 'low', 'medium', 'high', 'max'] as ReasoningLevel[]).map((lv) => (
              <button
                key={lv}
                type="button"
                aria-pressed={lv === cfg.reasoningLevel}
                className={`switcher__seg${cfg.reasoningLevel === lv ? ' switcher__seg--active' : ''}`}
                onClick={() => apply({ reasoningLevel: lv })}
              >
                {t(`level.${lv}`)}
              </button>
            ))}
          </div>
        </div>
        {switchError ? <div role="alert" className="turn__error">{switchError}</div> : null}

        {canRequery ? (
          <div className="switcher__foot">
            <Button size="sm" variant="primary" onClick={() => apply({ requery: true }, true)}>
              <RefreshIcon size={11} />
              <span>{t('popup.switcher.requery')}</span>
            </Button>
          </div>
        ) : null}
      </div>
    </>
  )
}

const TurnView = memo(function TurnView({ turn, first, source, status, showReasoning, onRegenerate }: {
  turn: Turn
  first: boolean
  source: CaptureSource | null
  status?: PopupStatus
  showReasoning: boolean
  onRegenerate: () => void
}): React.JSX.Element {
  const t = useT()
  const copyKeyHint = formatShortcutHint('CommandOrControl+Shift+C')
  const { q, a, reasoning, error, stopped, incomplete, elapsedMs, usage } = turn
  const isLast = status !== undefined
  const active = status === 'waiting' || status === 'streaming'
  const [copied, setCopied] = useState<'answer' | 'qa' | 'thread' | null>(null)
  const [copyError, setCopyError] = useState('')
  const [sourceExpanded, setSourceExpanded] = useState(false)
  const copyTimer = useRef<number | undefined>(undefined)
  const copySeq = useRef(0)
  const copy = async (text: string, kind: 'answer' | 'qa' | 'thread'): Promise<void> => {
    const seq = ++copySeq.current
    window.clearTimeout(copyTimer.current)
    setCopied(null)
    setCopyError('')
    try {
      await window.api.popup.copy(text)
      if (seq !== copySeq.current) return
      setCopied(kind)
      copyTimer.current = window.setTimeout(() => setCopied(null), 1600)
    } catch (error) {
      if (seq === copySeq.current) setCopyError(String(error))
    }
  }
  const waiting = active && !a ? <span className="waiting" role="status"><Spinner size={12} />{t('popup.thinking')}</span> : null
  const reasonBox = useRef<HTMLDivElement>(null)
  const followReason = useRef(true)
  useLayoutEffect(() => {
    const box = reasonBox.current
    if (box && followReason.current && box.parentElement?.hasAttribute('open')) box.scrollTop = box.scrollHeight
  }, [reasoning])
  const sourceText = useRef<HTMLDivElement>(null)
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const el = sourceText.current
    if (!el || sourceExpanded) return
    const measure = (): void => setClipped(el.scrollHeight > el.clientHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [q, sourceExpanded])
  const totalTokens =
    usage?.totalTokens ??
    (usage?.promptTokens != null || usage?.completionTokens != null
      ? (usage?.promptTokens ?? 0) + (usage?.completionTokens ?? 0)
      : undefined)
  const stats = elapsedMs == null ? '' : formatMs(elapsedMs) +
    (totalTokens != null && totalTokens > 0 ? ` · ${totalTokens} tok` : '')
  useEffect(() => {
    setCopied(null)
    setCopyError('')
    return () => { ++copySeq.current; window.clearTimeout(copyTimer.current) }
  }, [a])
  return (
    <section className={`turn${first ? ' turn--first' : ''}`}>
      {q ? <div className="turn__q">
        <div className="turn__q-meta">
          <span className="turn__q-badge">{first ? t(`popup.source.${source && source !== 'none' ? source : 'manual'}`) : t('popup.followup')}</span>
          {clipped ? (
            <button type="button" className="turn__q-toggle" aria-expanded={sourceExpanded} onClick={() => setSourceExpanded((v) => !v)}>
              {sourceExpanded ? t('popup.collapseSource') : t('popup.expandSource')}
            </button>
          ) : null}
        </div>
        <div ref={sourceText} className={`turn__q-text${sourceExpanded ? '' : ' turn__q-text--clamped'}`}>{q}</div>
      </div> : null}
      {showReasoning && reasoning ? <details className="reason" onToggle={(event) => {
        const box = reasonBox.current
        if (event.currentTarget.open && waiting && box) {
          followReason.current = true
          box.scrollTop = box.scrollHeight
        }
      }}>
        <summary>{waiting ?? t('popup.reasoning')}</summary>
        <div className="reason__body" ref={reasonBox} onScroll={({ currentTarget: box }) => {
          followReason.current = box.scrollHeight - box.clientHeight - box.scrollTop <= 1
        }}>{reasoning}</div>
      </details> : waiting}
      {a ? (
        <Markdown
          className="turn__a"
          streaming={active}
          // Hold a split fence marker until the next chunk or completion.
          text={active ? a.replace(/\n(?:`{1,2}|~{1,2})$/, '\n') : a}
          onCopyCode={window.api.popup.copy}
          copyLabel={t('popup.copyCode')}
          copiedLabel={t('popup.codeCopied')}
        />
      ) : null}
      {active && a ? <div className="cursor" role="status"><Spinner size={12} />{t('popup.answering')}</div> : null}
      {error ? <div className="turn__error" role="alert">{localizeError(error, t)}</div> : null}
      {turn.reverted ? <div className="turn__note">{t('popup.previousAnswer')}</div> : null}
      {incomplete ? <div className="turn__note">{t('popup.incomplete')}</div> : null}
      {stopped ? <div className="turn__note">{t('err.ABORTED')}</div> : null}
      {!active && (a || status === 'done') ? <div className="turn__actions">
        {a ? (
          <button className="turn__action" aria-label={t('popup.copy')} title={`${t('popup.copy')} (${copyKeyHint})`} onClick={() => copy(a, 'answer')}>
            {copied === 'answer' ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
            <span>{copied === 'answer' ? t('popup.copied') : t('popup.copy')}</span>
          </button>
        ) : null}
        {a && q ? (
          <button
            className="turn__action"
            aria-label={t('popup.copyMarkdown')}
            onClick={() => copy(`**Q:**\n\n${closeOpenFence(q)}\n\n**A:**\n\n${closeOpenFence(a)}`, 'qa')}
          >
            {copied === 'qa' ? <CheckIcon size={12} /> : <MessageIcon size={12} />}
            <span>{copied === 'qa' ? t('popup.markdownCopied') : t('popup.copyMarkdown')}</span>
          </button>
        ) : null}
        {isLast && !first ? (
          <button className="turn__action turn__action--thread" aria-label={t('popup.copyConversation')}
            onClick={() => copy(formatConversationAsMarkdown(usePopupStore.getState().turns), 'thread')}>
            {copied === 'thread' ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
            <span>{copied === 'thread' ? t('popup.conversationCopied') : t('popup.copyConversation')}</span>
          </button>
        ) : null}
        {isLast && !error ? (
          <button className="turn__action" aria-label={t('popup.regenerate')}
            onMouseDown={(event) => event.preventDefault()} onClick={onRegenerate}>
            <RefreshIcon size={12} /><span>{t('popup.regenerate')}</span>
          </button>
        ) : null}
        {stats ? <span className="turn__time" title={stats}>{stats}</span> : null}
      </div> : null}
      {copyError ? <div role="alert" className="turn__error">{copyError}</div> : null}
    </section>
  )
})

function PermissionCard(): React.JSX.Element {
  const t = useT()
  return (
    <div className="permission">
      <div className="permission__title"><LockIcon size={14} /><span>{t('interaction.permission.accessibility')}</span></div>
      <p className="permission__desc">{t('interaction.permission.accessibilityDesc')}</p>
      <div className="permission__actions">
        <Button size="sm" variant="primary" onClick={() => window.api.app.promptAccessibility()}>{t('interaction.permission.grant')}</Button>
        <Button size="sm" onClick={() => window.api.app.openAccessibilitySettings()}>{t('interaction.permission.openSettings')}</Button>
        <Button size="sm" onClick={() => window.api.app.relaunch()}>{t('interaction.permission.relaunch')}</Button>
      </div>
    </div>
  )
}

function needsSettings(msg: string | null | undefined): boolean {
  return (
    msg === 'NO_PROVIDER' ||
    msg === 'NO_MODEL' ||
    msg === 'NO_API_KEY' ||
    msg === 'AUTH_FAILED' ||
    msg === 'INSUFFICIENT_QUOTA' ||
    msg === 'ENDPOINT_OR_MODEL_NOT_FOUND'
  )
}
function formatMs(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`
}
