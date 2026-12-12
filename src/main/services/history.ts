import { join } from 'node:path'
import type { HistoryEntry } from '@shared/types'
import { readJsonSafe, writeFileAtomic } from '../utils/fs'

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
      e.turns.every(turn => typeof turn?.q === 'string' && typeof turn.a === 'string')))
}

export class HistoryStore {
  private path: string
  private entries: HistoryEntry[] = []
  private listeners = new Set<() => void>()

  constructor(dir: string) {
    this.path = join(dir, 'history.json')
    const raw = readJsonSafe<unknown>(this.path)
    this.entries = Array.isArray(raw) ? raw.filter(isHistoryEntry) : []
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
    this.entries.unshift(entry)
    if (this.entries.length > limit) this.entries = this.entries.slice(0, limit)
    this.persist()
  }

  /** 按 sessionId 合并更新同会话历史，避免追问或重新生成产生重复记录 */
  upsertBySession(entry: HistoryEntry, limit: number): void {
    if (limit <= 0) return
    const existing = this.entries.find(
      (e) => e.id === entry.id || (entry.sessionId && e.sessionId === entry.sessionId)
    )
    entry = { ...entry, id: existing?.id ?? entry.id }
    this.entries = this.entries.filter(
      (e) => e.id !== entry.id && (!entry.sessionId || e.sessionId !== entry.sessionId)
    )
    this.entries.unshift(entry)
    if (this.entries.length > limit) this.entries = this.entries.slice(0, limit)
    this.persist()
  }

  /** 删除单条历史记录 */
  remove(id: string): boolean {
    const idx = this.entries.findIndex((e) => e.id === id)
    if (idx < 0) return false
    this.entries.splice(idx, 1)
    this.persist()
    return true
  }

  clear(): void {
    this.entries = []
    this.persist()
  }

  private persist(): void {
    try {
      writeFileAtomic(this.path, JSON.stringify(this.entries, null, 2), 0o600)
    } catch (err) {
      console.warn('[history] persist failed:', err)
    }
    for (const listener of this.listeners) listener()
  }
}
