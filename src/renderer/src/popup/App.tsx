import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { localizeError, resolveLocale } from '@shared/i18n'
import { DEFAULT_APPEND_SHORTCUT } from '@shared/defaults'
import { MAX_IMAGES, withImagePlaceholders } from '@shared/images'
import { getPromptDescKey, splitPrompts } from '@shared/presets'
import { droppedImages, imageUrl, pastedImages, readImage } from './images'
import { MAX_STAGED_CHARS, composeStagedFollowUp, formatShortcutHint, resolveQuickFollowUpChips } from './staged'
import { usePopupStore, type PopupStatus, type Turn } from './state'
import { LocaleProvider, useT, Button, IconButton, Spinner } from '../shared/ui'
import { CloseIcon, CopyIcon, CheckIcon, StopIcon, LockIcon, LogoIcon, RefreshIcon, GearIcon, PinIcon } from '../shared/icons'
import { closeOpenFence, formatConversationAsMarkdown } from '../shared/history-export'
import { Markdown } from '../shared/markdown'
import type { CaptureSource, PromptPreset, PublicConfig, ReasoningLevel, SessionOverrides } from '@shared/types'

const REASONING_LEVELS: readonly ReasoningLevel[] = ['off', 'low', 'medium', 'high', 'max']

/** Saved and copied text shows a placeholder where an image was. */
function questionText({ q, images }: Turn): string {
  return withImagePlaceholders(q, images?.length ?? 0)
}

function conversationMarkdown(turns: readonly Turn[]): string {
  return formatConversationAsMarkdown(turns.map((turn) => ({ ...turn, q: questionText(turn) })))
}

async function quickSwitch(patch: SessionOverrides & { popupFontSize?: number; requery?: boolean }): Promise<PublicConfig> {
  const next = await window.api.popup.quickSwitch(patch)
  // An explicit choice replaces the preset a reopened conversation came with.
  if (patch.promptId) usePopupStore.getState().clearSessionPrompt?.()
  return next
}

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
  const [copyNotice, setCopyNotice] = useState<'popup.latestCopied' | 'popup.partialCopied' | 'popup.markdownCopied' | 'popup.conversationCopied'>()
  const [focused, setFocused] = useState(() => (typeof document.hasFocus === 'function' ? document.hasFocus() : true))
  const [dragging, setDragging] = useState(false)
  const busy = store.status === 'waiting' || store.status === 'streaming'
  const hasTurns = store.turns.length > 0
  const stagedSnippets = store.stagedSnippets ?? []
  const images = store.images ?? []
  const hasStaged = stagedSnippets.length > 0 || images.length > 0
  const notice = stagedNotice(store.stagedError ?? '', t)
  const isMac = (navigator.platform ?? '').toLowerCase().includes('mac')
  const activePromptId = store.config?.prompts?.some((p) => p.id === store.promptId) ? store.promptId! : store.config?.activePromptId ?? ''
  const showQuickChips = !busy && hasTurns && store.status === 'done'
  const quickChips = resolveQuickFollowUpChips(activePromptId, store.turns[0]?.q ?? store.question)
  const screenshotKeyHint = formatShortcutHint('Command+Shift+S')
  const appendKeyHint = formatShortcutHint(store.config?.appendShortcut || DEFAULT_APPEND_SHORTCUT)
  const switchKeyHint = formatShortcutHint('CommandOrControl+K')
  const pinKeyHint = formatShortcutHint('CommandOrControl+P')
  const settingsKeyHint = formatShortcutHint('CommandOrControl+,')
  const copyKeyHint = formatShortcutHint('CommandOrControl+Shift+C')
  const canSend = Boolean(draft.trim() || hasStaged)
  const cfg = store.config
  // Pinning only matters while losing focus would hide the card.
  const canPin = cfg?.hideOnBlur ?? false
  const maxH = cfg?.maxWindowHeight ?? 560
  const maxInputHeight = Math.min(108, Math.max(26, maxH - 170))
  const fontSize = cfg?.popupFontSize ?? 14
  const level = cfg?.reasoningLevel
  const activePrompt = cfg?.prompts?.find((p) => p.id === activePromptId)
  const { resident, library } = splitPrompts(cfg?.prompts ?? [], activePromptId, resolveLocale(cfg?.locale ?? 'system', navigator.language))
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
    prompts: [...resident, ...library],
    canPin,
    isMac,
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

  useEffect(() => {
    if (images.length > 0) inputRef.current?.focus()
  }, [images.length])

  useEffect(() => {
    const sync = (): void => setFocused(document.hasFocus())
    window.addEventListener('focus', sync)
    window.addEventListener('blur', sync)
    return () => {
      window.removeEventListener('focus', sync)
      window.removeEventListener('blur', sync)
    }
  }, [])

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
      const key = e.key.toLowerCase()
      const code = e.code ?? ''
      if (!e.altKey && !e.shiftKey && (key === 'k' || code === 'KeyK') && usePopupStore.getState().config) {
        e.preventDefault()
        if (e.repeat) return
        if (keyContextRef.current.switcherOpen) closeSwitcher()
        else setSwitcherOpen(true)
        return
      }
      if (keyContextRef.current.isMac && e.metaKey && e.shiftKey && !e.altKey && (key === 's' || code === 'KeyS')) {
        e.preventDefault()
        if (!e.repeat) window.api.popup.takeScreenshot()
        return
      }
      const { turns } = usePopupStore.getState()
      const copyThread = e.altKey && !e.shiftKey && (e.metaKey || !e.getModifierState?.('AltGraph')) &&
        (key === 'c' || (e.metaKey && code === 'KeyC')) && (turns.length > 1 || Boolean(turns[0]?.a))
      if (e.altKey && !copyThread) return
      const isComma = !e.shiftKey && (e.key === ',' || code === 'Comma')
      const isRegen = !e.shiftKey && (key === 'r' || code === 'KeyR')
      const isPin = !e.shiftKey && (key === 'p' || code === 'KeyP')
      const isCopyLatest = e.shiftKey && (key === 'c' || code === 'KeyC') && Boolean(keyContextRef.current.lastAnswer)
      const digitMatch = !e.shiftKey
        ? (/^[1-6]$/.test(e.key) ? Number(e.key) : /^Digit([1-6])$/.test(code) ? Number(code.slice(5)) : 0)
        : 0
      const isZoomReset = !e.shiftKey && (e.key === '0' || code === 'Digit0' || code === 'Numpad0')
      const isZoomIn = e.key === '=' || e.key === '+' || code === 'Equal' || code === 'NumpadAdd'
      const isZoomOut = !e.shiftKey && (e.key === '-' || code === 'Minus' || code === 'NumpadSubtract')
      if (e.repeat && (copyThread || isRegen || isPin || isComma || isZoomReset || digitMatch > 0 || isCopyLatest)) {
        e.preventDefault()
        return
      }
      if (isComma) {
        e.preventDefault?.()
        window.api.app?.openSettings?.()
        return
      }
      if (isRegen) {
        e.preventDefault?.()
        if (!keyContextRef.current.busy && keyContextRef.current.hasTurns) {
          window.api.popup.regenerate()
        }
        return
      }
      if (copyThread || isCopyLatest) {
        e.preventDefault?.()
        setActionError('')
        const { lastAnswer, busy } = keyContextRef.current
        try {
          await window.api.popup.copy(copyThread ? conversationMarkdown(turns) : lastAnswer)
          window.clearTimeout(noticeTimer)
          setCopyNotice(copyThread
            ? (turns.length > 1 ? 'popup.conversationCopied' : 'popup.markdownCopied')
            : busy ? 'popup.partialCopied' : 'popup.latestCopied')
          noticeTimer = window.setTimeout(() => setCopyNotice(undefined), 1600)
        } catch (error) {
          setCopyNotice(undefined)
          setActionError(String(error))
        }
        return
      }
      if (isPin) {
        e.preventDefault?.()
        if (!keyContextRef.current.canPin) return
        const next = !keyContextRef.current.pinned
        setPinned(next)
        window.api.popup.setPinned?.(next)
        return
      }
      if (digitMatch > 0) {
        const target = keyContextRef.current.prompts[digitMatch - 1]
        if (target) {
          e.preventDefault?.()
          setActionError('')
          try {
            await quickSwitch({
              promptId: target.id,
              requery: keyContextRef.current.hasTurns && !keyContextRef.current.busy
            })
          } catch (error) {
            setActionError(String(error))
          }
        }
        return
      }
      if (isZoomIn || isZoomOut || isZoomReset) {
        e.preventDefault?.()
        setActionError('')
        const cur = keyContextRef.current.fontSize
        const next = isZoomReset ? 14 : Math.min(18, Math.max(12, cur + (isZoomOut ? -1 : 1)))
        try {
          await quickSwitch({ popupFontSize: next })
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
    const attached = current.images?.length ? current.images : undefined
    if (!composed && !attached) return
    if (clearDraft) setDraft('')
    current.clearStagedSnippets?.()
    current.addUserTurn(composed, attached)
    window.api.popup.send(composed, attached)
    inputRef.current?.focus()
  }

  const attachFiles = async (files: File[], allowClipboardFallback = false): Promise<void> => {
    const seq = usePopupStore.getState().activationSeq
    let triedNativeClipboard = false
    for (const file of files) {
      let image = await readImage(file)
      if (!image && allowClipboardFallback && !triedNativeClipboard && window.api.popup.readClipboardImage) {
        triedNativeClipboard = true
        image = await window.api.popup.readClipboardImage().catch(() => null)
      }
      const current = usePopupStore.getState()
      // Decoding outlived this card; do not attach to the next question.
      if (current.activationSeq !== seq) return
      if (image) current.addImage(image)
      else current.setStagedError('IMAGE_INVALID')
    }
  }

  const pickImages = async (): Promise<void> => {
    const seq = usePopupStore.getState().activationSeq
    const res = await window.api.popup.pickImages?.().catch(() => null)
    const current = usePopupStore.getState()
    if (!res || current.activationSeq !== seq) return
    for (const img of res.images) current.addImage(img)
    if (res.invalid && !res.images.length) current.setStagedError('IMAGE_INVALID')
  }

  const submit = (): void => {
    dispatchFollowUp(draft, true)
  }

  const sendQuickChip = (promptText: string): void => {
    dispatchFollowUp(promptText, false)
  }

  return (
    <div
      className={`popup-shell${hasTurns ? '' : ' popup-shell--empty'}`}
      ref={shellRef}
      style={{ maxHeight: maxH }}
      data-status={store.status}
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
          e.preventDefault()
          if (!dragging) setDragging(true)
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragging(false)
        }
      }}
      onDrop={(e) => {
        setDragging(false)
        const files = droppedImages(e.dataTransfer)
        if (!files.length) return
        e.preventDefault()
        void attachFiles(files)
      }}
    >
      <div
        className={`popup-card${dragging ? ' popup-card--dragging' : ''}`}
        style={{ '--popup-font-size': `${fontSize}px` } as React.CSSProperties}
      >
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
                {focused ? <kbd className="head__model-kbd" aria-hidden="true">{switchKeyHint}</kbd> : null}
                <span className="head__model-caret" aria-hidden="true">▾</span>
              </button>
            ) : (
              <span className="head__model" title={modelLabel}>{modelLabel}</span>
            )}
            {copyNotice ? <span className="head__notice" role="status"><CheckIcon size={13} />{t(copyNotice)}</span> : null}
          </div>
          <div className="head__actions">
            {canPin ? (
              <IconButton
                title={`${pinned ? t('popup.unpin') : t('popup.pin')} (${pinKeyHint})`}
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
            ) : null}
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
            activePromptId={activePromptId}
            resident={resident}
            library={library}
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

        <div className={`composer${hasTurns ? ' composer--conversation' : ''}${draft.length || hasStaged ? ' composer--draft' : ''}`}>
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
            <div className="composer__attach">
              <button
                type="button"
                className="composer__attach-btn"
                title={t('popup.uploadImage.title')}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void pickImages()}
              >
                {t('popup.uploadImage')}
              </button>
              {isMac ? (
                <button
                  type="button"
                  className="composer__attach-btn"
                  title={t('popup.screenshot.title', { keys: screenshotKeyHint })}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => window.api.popup.takeScreenshot()}
                >
                  {t('popup.screenshot')}
                </button>
              ) : null}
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
          </div>
          {hasStaged || notice ? (
            <div className="staged-bar">
              {images.length > 0 ? (
                <div className="staged-list" role="list">
                  {images.map((image, idx) => (
                    <div key={idx} className="staged-image" role="listitem">
                      <img src={imageUrl(image)} alt={t('popup.imageLabel', { n: idx + 1 })} />
                      <button
                        type="button"
                        className="staged-pill__remove"
                        aria-label={t('popup.imageRemove', { n: idx + 1 })}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => usePopupStore.getState().removeImage(idx)}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}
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
              {notice ? <div role="alert" className="turn__error staged-error">{notice.text}</div> : null}
              {notice?.action ? (
                <div className="permission__actions">
                  <Button size="sm" variant="primary" onClick={notice.action.run}>{notice.action.label}</Button>
                </div>
              ) : null}
            </div>
          ) : null}
          <div className="composer__field">
            <textarea ref={inputRef} className="composer__input" rows={1} value={draft} style={{ maxHeight: maxInputHeight }}
              aria-label={hasTurns ? t('popup.ask.placeholder') : t('popup.placeholder')}
              placeholder={hasTurns ? t('popup.ask.placeholder') : t('popup.placeholder')}
              onChange={(e) => setDraft(e.target.value)}
              onPaste={(e) => {
                const files = pastedImages(e.clipboardData)
                if (files.length) {
                  e.preventDefault()
                  void attachFiles(files, true)
                  return
                }
                const plain = (e.clipboardData?.getData?.('text/plain') ?? '').trim()
                if (!plain && window.api.popup.readClipboardImage) {
                  const seq = usePopupStore.getState().activationSeq
                  void window.api.popup.readClipboardImage().then((img) => {
                    const current = usePopupStore.getState()
                    if (img && current.activationSeq === seq) current.addImage(img)
                  }).catch(() => {})
                }
              }}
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
          <footer className="composer__hints" hidden={!focused || (hasTurns && !draft.length && !hasStaged)}>
            <span role="status">
              {busy ? (
                t('popup.draftHint')
              ) : (
                <>
                  <kbd>↵</kbd> {t('popup.sendHint')}
                  <span className="hint-secondary"> · <kbd>⇧ ↵</kbd> {t('popup.newline')} · <kbd>{switchKeyHint}</kbd> {t('popup.hint.switch')}{canPin ? <> · <kbd>{pinKeyHint}</kbd> {t('popup.hint.pin')}</> : null} · <kbd>{copyKeyHint}</kbd> {t('popup.hint.copy')}</span>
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

/** Explain why something could not be attached or read, with the one step that fixes it. */
function stagedNotice(
  code: string,
  t: ReturnType<typeof useT>
): { text: string; action?: { label: string; run: () => void } } | null {
  switch (code) {
    case '':
      return null
    case 'STAGED_LIMIT_EXCEEDED':
      return { text: t('popup.stagedLimitExceeded', { max: MAX_STAGED_CHARS }) }
    case 'EMPTY_SELECTION':
      return { text: t('popup.emptySelection') }
    case 'IMAGE_LIMIT':
      return { text: t('popup.imageLimit', { max: MAX_IMAGES }) }
    case 'IMAGE_INVALID':
      return { text: t('popup.imageInvalid') }
    case 'SCREENSHOT_PERMISSION':
      return {
        text: t('err.SCREENSHOT_PERMISSION'),
        action: { label: t('popup.openScreenRecording'), run: () => window.api.app.openPrivacySettings('screen-recording') }
      }
    case 'SCREENSHOT_FAILED':
      return { text: t('err.SCREENSHOT_FAILED') }
    case 'capture.accessibility':
      return {
        text: t('popup.capture.accessibility'),
        action: { label: t('interaction.permission.openSettings'), run: () => window.api.app.openAccessibilitySettings() }
      }
    case 'capture.automation':
      return {
        text: t('popup.capture.automation'),
        action: { label: t('popup.openAutomation'), run: () => window.api.app.openPrivacySettings('automation') }
      }
    case 'capture.timeout':
      return { text: t('popup.capture.timeout') }
    default:
      return { text: t('popup.capture.failed') }
  }
}

function QuickSwitcher({
  cfg,
  activePromptId,
  resident,
  library,
  canRequery,
  onClose
}: {
  cfg: PublicConfig
  activePromptId: string
  resident: PromptPreset[]
  library: PromptPreset[]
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
  const apply = async (patch: Parameters<typeof quickSwitch>[0], closeAfter = false): Promise<void> => {
    const seq = ++switchSeq.current
    setSwitchError('')
    try {
      const next = await quickSwitch(patch)
      if (seq !== switchSeq.current) return
      usePopupStore.getState().setConfig(next)
      if (closeAfter) onClose()
    } catch (error) {
      if (seq === switchSeq.current) setSwitchError(String(error))
    }
  }
  const promptChip = (p: PromptPreset): React.JSX.Element => {
    const descKey = getPromptDescKey(p.id)
    const desc = descKey ? t(descKey) : undefined
    const active = p.id === activePromptId
    return (
      <button
        key={p.id}
        type="button"
        title={desc}
        aria-pressed={active}
        className={`switcher__chip${active ? ' switcher__chip--active' : ''}`}
        onClick={() => apply({ promptId: p.id, requery: canRequery }, true)}
      >
        <span className="switcher__chip-name">{p.name}</span>
        {desc ? <span className="switcher__chip-desc">{desc}</span> : null}
      </button>
    )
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
          {resident.map(promptChip)}
        </div>
        {library.length ? (
          <details className="switcher__library">
            <summary className="switcher__label">{t('prompts.library')}</summary>
            <div className="switcher__chips">{library.map(promptChip)}</div>
          </details>
        ) : null}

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
            {REASONING_LEVELS.map((lv) => {
              const active = cfg.reasoningLevel === lv
              return (
                <button
                  key={lv}
                  type="button"
                  aria-pressed={active}
                  className={`switcher__seg${active ? ' switcher__seg--active' : ''}`}
                  onClick={() => apply({ reasoningLevel: lv })}
                >
                  {t(`level.${lv}`)}
                </button>
              )
            })}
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
  const { q, images, a, reasoning, error, stopped, incomplete, elapsedMs, usage } = turn
  const question = questionText(turn)
  const isLast = status !== undefined
  const active = status === 'waiting' || status === 'streaming'
  const [copied, setCopied] = useState<'answer' | 'qa' | 'thread' | null>(null)
  const [copyError, setCopyError] = useState('')
  const [sourceExpanded, setSourceExpanded] = useState(false)
  const copyTimer = useRef<number | undefined>(undefined)
  const copySeq = useRef(0)
  const copyMenu = useRef<HTMLDetailsElement>(null)
  const copy = async (text: string, kind: 'answer' | 'qa' | 'thread'): Promise<void> => {
    const seq = ++copySeq.current
    window.clearTimeout(copyTimer.current)
    setCopied(null)
    setCopyError('')
    try {
      await window.api.popup.copy(text)
      if (seq !== copySeq.current) return
      setCopied(kind)
      copyTimer.current = window.setTimeout(() => {
        setCopied(null)
        if (copyMenu.current) copyMenu.current.open = false
      }, 1600)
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
      {images?.length ? (
        <div className="turn__images">
          {images.map((image, i) => <img key={i} src={imageUrl(image)} alt={t('popup.imageLabel', { n: i + 1 })} />)}
        </div>
      ) : null}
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
        {(a && question) || (isLast && !first) ? (
          <details className="copy-more" ref={copyMenu}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || !event.currentTarget.open) return
              // Esc closes this menu first; the card stays open.
              event.preventDefault()
              event.currentTarget.open = false
            }}>
            <summary className="turn__action" aria-label={t('popup.copyMore')} title={t('popup.copyMore')}>⋯</summary>
            <div className="copy-more__menu">
              {a && question ? (
                <button
                  className="turn__action"
                  aria-label={t('popup.copyMarkdown')}
                  onClick={() => copy(`**Q:**\n\n${closeOpenFence(question)}\n\n**A:**\n\n${closeOpenFence(a)}`, 'qa')}
                >
                  {copied === 'qa' ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
                  <span>{copied === 'qa' ? t('popup.markdownCopied') : t('popup.copyMarkdown')}</span>
                </button>
              ) : null}
              {isLast && !first ? (
                <button className="turn__action" aria-label={t('popup.copyConversation')}
                  onClick={() => copy(conversationMarkdown(usePopupStore.getState().turns), 'thread')}>
                  {copied === 'thread' ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
                  <span>{copied === 'thread' ? t('popup.conversationCopied') : t('popup.copyConversation')}</span>
                </button>
              ) : null}
            </div>
          </details>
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
