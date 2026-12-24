import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { HistoryEntry, HistoryTurn } from '@shared/types'
import { useT, Section, Button, ConfirmButton } from '../../shared/ui'
import { SearchIcon, CopyIcon, CheckIcon, DownloadIcon } from '../../shared/icons'
import { Markdown, renderSafeMarkdown } from '../../shared/markdown'
import { closeOpenFence, formatConversationAsMarkdown, formatHistoryAsMarkdown, getHistoryExportEntries } from '../../shared/history-export'
import { useSettingsStore } from '../store'

export function HistorySection(): React.JSX.Element {
  const t = useT()
  const config = useSettingsStore((s) => s.config)!
  const patch = useSettingsStore((s) => s.patch)
  const [entries, setEntries] = useState<HistoryEntry[]>([])
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string>('')
  const [copy, setCopy] = useState<{ id: string; qa: boolean; label: 'popup.copied' | 'history.copyFailed' }>()
  const [exported, setExported] = useState(false)
  const [selectionMode, setSelectionMode] = useState(false)
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set())
  const [retryLoad, setRetryLoad] = useState<(() => void) | null>(null)
  const [actionError, setActionError] = useState<{ key: string; id?: string }>()
  const adjacentId = useRef('')
  const activeItem = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const turnsRef = useRef<HTMLDivElement>(null)
  const copyTimer = useRef<number | undefined>(undefined)
  const exportTimer = useRef<number | undefined>(undefined)

  useEffect(() => {
    let active = true
    let request = 0
    const refresh = (): void => {
      const current = ++request
      void window.api.history.list()
        .then((list) => {
          if (!active || current !== request) return
          setRetryLoad(null)
          setEntries(list)
          const fallback = adjacentId.current
          setSelectedId((prev) => list.some((entry) => entry.id === prev) ? prev : fallback)
        })
        .catch(() => {
          if (active && current === request) setRetryLoad(() => refresh)
        })
    }
    const onFind = (e: KeyboardEvent): void => {
      if (!searchRef.current || e.isComposing || e.keyCode === 229 || e.altKey || e.shiftKey ||
          !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'f') return
      e.preventDefault()
      searchRef.current.focus()
      searchRef.current.select()
    }
    window.addEventListener('keydown', onFind)
    const unsubscribe = window.api.history.onChanged(refresh)
    refresh()
    return () => {
      active = false
      window.removeEventListener('keydown', onFind)
      unsubscribe()
      window.clearTimeout(copyTimer.current)
      window.clearTimeout(exportTimer.current)
    }
  }, [])

  useEffect(() => {
    const validIds = new Set(entries.map((entry) => entry.id))
    setCheckedIds((prev) => {
      const next = new Set([...prev].filter((id) => validIds.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [entries])

  const q = query.trim().toLowerCase()
  const rendered = useMemo(() => new Map<string, string>(), [entries])
  const filtered = useMemo(() => {
    if (!q) return entries
    // Strip inline delimiters only to narrow the candidates. Verify actual text
    // before matching, so identifiers such as user_id keep their underscores.
    const needle = q.replace(/[*_`~[\]]/g, '')
    const literal = q.match(/[*_`~[\]]+/)?.[0]
    const matchesAnswer = (answer: string): boolean => {
      const raw = answer.toLowerCase()
      if (raw.includes(q)) return true
      if (q.length < 2 || !/[*_`~[]/.test(raw)) return false
      if (literal && !raw.includes(literal)) return false
      let visible = rendered.get(answer)
      if (visible === undefined) {
        const plain = raw.replace(/\]\((?:[^()\n]|\([^()\n]*\))*\)|[*_`~[\]]/g, '')
        if (!plain.includes(needle)) return false
        const template = document.createElement('template')
        template.innerHTML = renderSafeMarkdown(answer)
        for (const br of template.content.querySelectorAll('br')) br.replaceWith('\n')
        visible = template.content.textContent.toLowerCase()
        rendered.set(answer, visible)
      }
      return visible.includes(q)
    }
    return entries.filter((item) => {
      if (item.question.toLowerCase().includes(q)) return true
      if (item.model.toLowerCase().includes(q)) return true
      if (item.promptName?.toLowerCase().includes(q)) return true
      if (matchesAnswer(item.answer)) return true
      return item.turns?.some(
        (turn) => turn.q.toLowerCase().includes(q) || (turn.a !== item.answer && matchesAnswer(turn.a))
      )
    })
  }, [entries, q, rendered])

  const selectedIndex = Math.max(0, filtered.findIndex((e) => e.id === selectedId))
  const selected = filtered[selectedIndex]
  // Anchor refreshes to the displayed result, or its visible neighbor after deletion.
  useLayoutEffect(() => {
    if (selected && selected.id !== selectedId) setSelectedId(selected.id)
    adjacentId.current = filtered[selectedIndex + 1]?.id ?? filtered[selectedIndex - 1]?.id ?? ''
  }, [filtered, selectedIndex, selectedId])

  const qaLabel = copy?.qa && copy.id === selected?.id ? copy.label : 'history.copyQA'
  const copyLabel = copy && !copy.qa && copy.id === selected?.id
    ? copy.label
    : (selected?.turns?.length ?? 0) > 1 ? 'history.copyAnswers' : 'history.copyAnswer'

  // Highlight the rendered text without changing Markdown, selection or keyboard focus.
  useLayoutEffect(() => {
    const turns = turnsRef.current
    if (!turns || !q) return
    const pattern = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
    const matches: Range[] = []
    const walker = document.createTreeWalker(turns, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT
        const el = node as Element
        if (el.matches('.at-code-bar, math')) return NodeFilter.FILTER_REJECT
        return el.matches('.math-inline, .math-block, br, .history-turn__q, .history-turn__a')
          ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
      }
    })
    // Map strings spanning inline styles back to the original text nodes.
    const runs: { node: Text; offset: number }[] = []
    let text = ''
    const flush = (): void => {
      let i = 0
      const at = (index: number) => {
        while (i + 1 < runs.length && runs[i + 1].offset <= index) i++
        return runs[i]
      }
      for (const hit of text.matchAll(pattern)) {
        const end = hit.index + hit[0].length
        const from = at(hit.index), to = at(end - 1)
        const range = new Range()
        range.setStart(from.node, hit.index - from.offset)
        range.setEnd(to.node, end - to.offset)
        matches.push(range)
      }
      text = ''
      runs.length = 0
    }
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node instanceof Text) {
        runs.push({ node, offset: text.length })
        text += node.data
        continue
      }
      flush()
      if (node instanceof HTMLElement && node.title.toLowerCase().includes(q)) {
        const range = new Range()
        // TeX commands can render as symbols. Prefer a matching visible token when possible.
        const token = Array.from(node.querySelectorAll('mi, mn, mo, mtext'))
          .find((el) => el.textContent.toLowerCase().includes(q))
        range.selectNodeContents(token ?? node)
        matches.push(range)
      }
    }
    flush()
    if (!matches.length) return
    CSS.highlights.set('history-match', new Highlight(...matches))
    return () => { CSS.highlights.delete('history-match') }
  }, [q, selected])

  // Background updates refresh highlights without taking over the reading position.
  useLayoutEffect(() => {
    activeItem.current?.scrollIntoView({ block: 'nearest' })
    const turns = turnsRef.current
    const first = CSS.highlights.get('history-match')?.values().next().value
    if (!turns || !(first instanceof Range)) return
    const rect = first.getBoundingClientRect()
    const view = turns.getBoundingClientRect()
    if (rect.top < view.top || rect.bottom > view.bottom) {
      turns.scrollTop += rect.top - view.top - view.height / 3
    }
    const start = first.startContainer
    const element = start instanceof Element ? start : start.parentElement
    // A formula in a wide table may need both scrollers to reveal the match.
    const scrollers = 'pre code, table, .math-inline, .math-block'
    for (let box = element?.closest(scrollers); box; box = box.parentElement?.closest(scrollers)) {
      const hit = first.getBoundingClientRect()
      const bounds = box.getBoundingClientRect()
      if (hit.left < bounds.left || hit.right > bounds.right) {
        box.scrollLeft += hit.left - bounds.left - Math.max(0, (bounds.width - hit.width) / 2)
      }
    }
  }, [q, selected?.id])

  const exportEntries = getHistoryExportEntries(filtered, selectionMode, checkedIds)
  const visibleCheckedIds = selectionMode ? exportEntries.map((item) => item.id) : []
  const allChecked = filtered.length > 0 && visibleCheckedIds.length === filtered.length

  const runAction = async (action: Promise<void | boolean>, key: string, id?: string): Promise<void> => {
    setActionError(undefined)
    try {
      if ((await action) === false) setActionError({ key, id })
    } catch {
      setActionError({ key, id })
    }
  }

  const turnsOf = (entry: HistoryEntry): HistoryTurn[] => {
    if (entry.turns && entry.turns.length > 0) return entry.turns
    return [{ q: entry.question, a: entry.answer }]
  }

  const copyText = async (id: string, text: string, qa = false): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      setCopy({ id, qa, label: 'popup.copied' })
    } catch {
      setCopy({ id, qa, label: 'history.copyFailed' })
    }
    window.clearTimeout(copyTimer.current)
    copyTimer.current = window.setTimeout(() => setCopy(undefined), 1600)
  }

  const exportMarkdown = (): void => {
    if (!exportEntries.length) return
    const md = formatHistoryAsMarkdown(exportEntries)
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `askthis-history-${new Date().toLocaleDateString('sv-SE')}.md`
    a.click()
    URL.revokeObjectURL(url)
    setExported(true)
    window.clearTimeout(exportTimer.current)
    exportTimer.current = window.setTimeout(() => setExported(false), 1600)
  }

  if (retryLoad) {
    return (
      <div className="banner" role="alert">
        {t('history.loadFailed')}{' '}
        <Button size="sm" onClick={retryLoad}>{t('popup.retry')}</Button>
      </div>
    )
  }

  return (
    <>
      <Section title={t('nav.history')}>
        {config.historyLimit === 0 ? (
          <div className="banner" role="status" style={{ margin: 0, borderRadius: 0 }}>
            {t(config.historyEnabled ? 'history.zeroLimitNotice' : 'history.disabledZeroLimitNotice')}
          </div>
        ) : !config.historyEnabled ? (
          <div
            className="banner"
            style={{ margin: 0, borderRadius: 0, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}
          >
            <span>{t('history.disabledNotice')}</span>
            <Button size="sm" variant="primary" onClick={() => void patch({ historyEnabled: true })}>
              {t('general.history.enabled')}
            </Button>
          </div>
        ) : null}
        {actionError && (!actionError.id || actionError.id === selected?.id) ? (
          <div className="banner" role="alert">{t(actionError.key)}</div>
        ) : null}
        <div className="history-toolbar">
          <div className="history-search">
            <SearchIcon size={14} />
            <input
              type="search"
              ref={searchRef}
              className="history-search__input"
              value={query}
              onKeyDown={(e) => {
                if (!selected || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 ||
                    e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
                if (e.key === 'Enter') {
                  e.preventDefault()
                  turnsRef.current?.focus({ preventScroll: true })
                } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                  e.preventDefault()
                  const next = filtered[selectedIndex + (e.key === 'ArrowDown' ? 1 : -1)]
                  if (next) setSelectedId(next.id)
                }
              }}
              placeholder={t('history.search')}
              aria-label={t('history.search')}
              onChange={(e) => {
                setQuery(e.target.value)
                if (e.target.value.trim().toLowerCase() !== q) setCheckedIds(new Set())
              }}
            />
          </div>
          {q ? (
            <span className="at-hint">{filtered.length}/{entries.length}</span>
          ) : null}
          <Button
            size="sm"
            disabled={!selectionMode && filtered.length === 0}
            onClick={() => {
              setSelectionMode((prev) => !prev)
              setCheckedIds(new Set())
              setExported(false)
            }}
          >
            {selectionMode ? t('common.cancel') : t('history.select')}
          </Button>
          <Button size="sm" disabled={exportEntries.length === 0} onClick={exportMarkdown}>
            <DownloadIcon size={12} />
            <span>{exported ? t('history.exported') : t(selectionMode ? 'history.exportSelected' : 'history.exportMarkdown')}</span>
          </Button>
          {!selectionMode ? (
            <ConfirmButton
              label={t('general.history.clear')}
              confirmLabel={t('general.history.clearConfirm', { count: entries.length })}
              cancelLabel={t('common.cancel')}
              disabled={entries.length === 0}
              onConfirm={() => runAction(window.api.history.clear(), 'history.clearFailed')}
            />
          ) : null}
        </div>

        {selectionMode ? (
          <div className="history-selection" role="group" aria-label={t('history.select')}>
            <Button
              size="sm"
              disabled={filtered.length === 0}
              onClick={() => setCheckedIds(allChecked ? new Set() : new Set(filtered.map((item) => item.id)))}
            >
              {t(allChecked ? 'history.clearSelection' : 'history.selectAllFiltered')}
            </Button>
            <span className="at-hint" role="status">
              {t('history.selectedCount')}: {visibleCheckedIds.length}
            </span>
            <ConfirmButton
              key={JSON.stringify(visibleCheckedIds)}
              label={t('history.deleteSelected')}
              confirmLabel={t('history.deleteSelectedConfirm', { count: visibleCheckedIds.length })}
              cancelLabel={t('common.cancel')}
              disabled={!visibleCheckedIds.length}
              onConfirm={() => runAction(
                window.api.history.deleteMany(visibleCheckedIds).then(() => setCheckedIds(new Set())),
                'history.deleteFailed'
              )}
            />
          </div>
        ) : null}

        {entries.length === 0 ? (
          <div className="history-empty">{t('history.empty')}</div>
        ) : filtered.length === 0 ? (
          <div className="history-empty">{t('history.noMatch')}</div>
        ) : (
          <div className="history-layout">
            <div className="history-list">
              {filtered.map((item) => {
                const count = item.turns?.length ?? 1
                return (
                  <div key={item.id} className="history-row">
                    {selectionMode ? (
                      <input
                        type="checkbox"
                        className="history-row__checkbox"
                        aria-label={`${t('history.selectEntry')}: ${item.question}`}
                        checked={checkedIds.has(item.id)}
                        onChange={(e) => {
                          const checked = e.target.checked
                          setCheckedIds((prev) => {
                            const next = new Set(prev)
                            if (checked) next.add(item.id)
                            else next.delete(item.id)
                            return next
                          })
                        }}
                      />
                    ) : null}
                    <button
                      type="button"
                      className={`history-item${item.id === selected?.id ? ' history-item--active' : ''}`}
                      ref={item === selected ? activeItem : null}
                      aria-current={item.id === selected?.id ? 'true' : undefined}
                      onClick={() => setSelectedId(item.id)}
                    >
                      <div className="history-item__q">{item.question}</div>
                      <div className="history-item__meta">
                        <span>{formatTime(item.ts)}</span>
                        {count > 1 ? <span>· {count}</span> : null}
                        {item.model ? <span className="history-item__model">{item.model}</span> : null}
                      </div>
                    </button>
                  </div>
                )
              })}
            </div>

            {selected ? (
              <div key={selected.id} className="history-detail">
                <div className="history-detail__meta">
                  {[selected.promptName, selected.model].filter(Boolean).length ? (
                    <span className="at-hint">{[selected.promptName, selected.model].filter(Boolean).join(' · ')}</span>
                  ) : null}
                  <span className="at-hint" style={{ marginLeft: 'auto' }}>
                    {new Date(selected.ts).toLocaleString()}
                  </span>
                </div>

                <div
                  className="history-detail__turns"
                  ref={turnsRef}
                  tabIndex={0}
                  role="region"
                  aria-label={selected.question}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') searchRef.current?.focus()
                  }}
                >
                  {turnsOf(selected).map((turn, idx) => (
                    <div key={`${selected.id}:${idx}`} className="history-turn">
                      <div className="history-turn__q">{turn.q}</div>
                      <Markdown
                        className="history-turn__a"
                        text={turn.a}
                        copyLabel={t('popup.copyCode')}
                        copiedLabel={t('popup.codeCopied')}
                      />
                      {turn.incomplete ? <div className="at-hint">{t('popup.incomplete')}</div> : null}
                    </div>
                  ))}
                </div>

                <div className="history-detail__actions">
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => void runAction(window.api.history.reopen(selected.id), 'history.reopenFailed', selected.id)}
                  >
                    {t('history.reopen')}
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => {
                      const fullText = turnsOf(selected)
                        .map(({ a }, i, turns) => i === turns.length - 1 ? a : closeOpenFence(a))
                        .join('\n\n---\n\n')
                      void copyText(selected.id, fullText)
                    }}
                  >
                    {copyLabel === 'popup.copied' ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
                    <span role="status">{t(copyLabel)}</span>
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => void copyText(selected.id, formatConversationAsMarkdown(turnsOf(selected)), true)}
                  >
                    <span role="status">{t(qaLabel)}</span>
                  </Button>
                  <span style={{ flex: 1 }} />
                  <ConfirmButton
                    label={t('history.delete')}
                    confirmLabel={t('common.confirmDelete')}
                    cancelLabel={t('common.cancel')}
                    onConfirm={() => runAction(window.api.history.delete(selected.id), 'history.deleteFailed', selected.id)}
                  />
                </div>
              </div>
            ) : null}
          </div>
        )}
      </Section>
    </>
  )
}

function formatTime(ts: number): string {
  const d = new Date(ts)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mi = String(d.getMinutes()).padStart(2, '0')
  return `${mm}-${dd} ${hh}:${mi}`
}
