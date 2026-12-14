import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { HistoryEntry } from '@shared/types'
import { writeFileAtomic } from '../utils/fs'

// A partially corrupted row must not break search, export or conversation restore.
function isHistoryEntry(value: unknown): value is HistoryEntry {
  if (!value || typeof value !== 'object') return false
  const e = value as Partial<HistoryEntry>
  return typeof e.id === 'string' && e.id.length > 0 &&
    typeof e.ts === 'number' && Number.isFinite(new Date(e.ts).getTime()) &&
    typeof e.question === 'string' && typeof e.answer === 'string' &&
    typeof e.model === 'string' && typeof e.source === 'string' &&
    (e.sessionId == null || typeof e.sessionId === 'string') &&
    (e.promptName == null || typeof e.promptName === 'string') &&
    (e.userContents == null || (Array.isArray(e.userContents) &&
      e.userContents.every(content => typeof content === 'string'))) &&
    (e.startsWithFollowUp == null || typeof e.startsWithFollowUp === 'boolean') &&
    (e.turns == null || (Array.isArray(e.turns) &&
      e.turns.every(turn => typeof turn?.q === 'string' && typeof turn.a === 'string' &&
        (turn.incomplete === undefined || typeof turn.incomplete === 'boolean'))))
}

export class HistoryStore {
  private path: string
  private saved?: HistoryEntry[]
  private listeners = new Set<() => void>()

  constructor(dir: string) {
    this.path = join(dir, 'history.json')
  }

  private get entries(): HistoryEntry[] {
    if (this.saved) return this.saved
    // A failed read must be retried, never cached as an empty history.
    try {
      const raw: unknown = JSON.parse(readFileSync(this.path, 'utf8'))
      this.saved = Array.isArray(raw) ? raw.filter(isHistoryEntry) : []
    } catch (err) {
      if (err instanceof SyntaxError) throw new Error('Invalid history.json')
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      this.saved = []
    }
    return this.saved
  }

  list(limit?: number): HistoryEntry[] {
    return typeof limit === 'number' ? this.entries.slice(0, limit) : [...this.entries]
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  add(entry: HistoryEntry, limit: number): void {
    if (limit <= 0) return
    this.persist([entry, ...this.entries].slice(0, limit))
  }

  /** 按 sessionId 合并更新同会话历史，避免追问或重新生成产生重复记录 */
  upsertBySession(entry: HistoryEntry, limit: number): void {
    if (limit <= 0) return
    const existing = this.entries.find(
      (e) => e.id === entry.id || (entry.sessionId && e.sessionId === entry.sessionId)
    )
    entry = { ...entry, id: existing?.id ?? entry.id }
    const remaining = this.entries.filter(
      (e) => e.id !== entry.id && (!entry.sessionId || e.sessionId !== entry.sessionId)
    )
    this.persist([entry, ...remaining].slice(0, limit))
  }

  /** 删除单条历史记录 */
  remove(id: string): boolean {
    const idx = this.entries.findIndex((e) => e.id === id)
    if (idx < 0) return false
    this.persist(this.entries.toSpliced(idx, 1))
    return true
  }

  removeMany(ids: readonly string[]): string[] {
    const targets = new Set(ids)
    const removed = new Set<string>()
    const remaining = this.entries.filter(({ id }) => {
      if (!targets.has(id)) return true
      removed.add(id)
      return false
    })
    if (removed.size) this.persist(remaining)
    return [...removed]
  }

  clear(): void {
    this.persist([])
  }

  private persist(entries: HistoryEntry[]): void {
    // Only publish changes that will still be present after restarting.
    writeFileAtomic(this.path, JSON.stringify(entries, null, 2), 0o600)
    this.saved = entries
    for (const listener of this.listeners) listener()
  }
}
