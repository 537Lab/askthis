import { create } from 'zustand'
import { MAX_IMAGES } from '@shared/images'
import type { ActivatePayload, CaptureSource, ImageAttachment, PublicConfig, QueryEvent, UsageInfo } from '@shared/types'
import { MAX_STAGED_CHARS, QUICK_FOLLOWUP_CHIPS, composeStagedFollowUp, resolveQuickFollowUpChips, type QuickFollowUpChip, type StagedSnippet } from './staged'

export { MAX_STAGED_CHARS, QUICK_FOLLOWUP_CHIPS, composeStagedFollowUp, resolveQuickFollowUpChips, type QuickFollowUpChip, type StagedSnippet }

export type PopupStatus = 'idle' | 'waiting' | 'streaming' | 'done' | 'error'

let nextSnippetId = 0

export interface Turn {
  /** The question of this turn (captured text or follow-up). */
  q: string
  /** Images asked about in this turn. Turns restored from History only carry a text placeholder. */
  images?: ImageAttachment[]
  a: string
  reasoning: string
  error: string | null
  stopped: boolean
  reverted?: boolean
  incomplete: boolean
  elapsedMs: number | null
  usage?: UsageInfo | null
}

export interface PopupStore {
  config: PublicConfig | null
  /** bumped on every activation — lets effects reset per session */
  activationSeq: number
  resumeDraft: boolean
  status: PopupStatus
  question: string
  questionSource: CaptureSource
  truncated: boolean
  needsPermission: boolean
  historySaveFailed: boolean
  turns: Turn[]
  /** Last completed answer to the current question, kept through failed retries. */
  completed: Turn | null
  model: string
  /** Preset of a conversation reopened from History; unset means the global default. */
  promptId?: string
  stagedSnippets: StagedSnippet[]
  /** Images waiting to be sent with the next question. */
  images: ImageAttachment[]
  /** Code of the notice above the input: a rejected attachment or a failed capture. */
  stagedError: string

  setConfig(config: PublicConfig): void
  applyActivate(payload: ActivatePayload): void
  applyEvent(event: Exclude<QueryEvent, { type: 'delta' }>): void
  applyDeltas(items: Array<{ channel: 'text' | 'reasoning'; delta: string }>): void
  addUserTurn(text: string, images?: ImageAttachment[]): void
  appendStagedSnippet(text: string): boolean
  setStagedError(code: string): void
  removeStagedSnippet(id: string): void
  addImage(image: ImageAttachment): void
  removeImage(index: number): void
  /** Drop everything waiting to be sent: snippets, images and their notice. */
  clearStagedSnippets(): void
  clearSessionPrompt(): void
}

function newTurn(q: string, images?: ImageAttachment[]): Turn {
  return {
    q,
    ...(images?.length ? { images } : {}),
    a: '', reasoning: '', error: null, stopped: false, incomplete: false, elapsedMs: null, usage: null
  }
}

export const usePopupStore = create<PopupStore>((set) => ({
  config: null,
  activationSeq: 0,
  resumeDraft: false,
  status: 'idle',
  question: '',
  questionSource: 'none',
  truncated: false,
  needsPermission: false,
  historySaveFailed: false,
  turns: [],
  completed: null,
  model: '',
  stagedSnippets: [],
  images: [],
  stagedError: '',

  setConfig: (config) => set({ config }),

  applyActivate: (payload) =>
    set((s) => {
      const restored = payload.restoredTurns?.length
        ? payload.restoredTurns.map((t) => ({
            ...newTurn(t.q),
            a: t.a,
            incomplete: !!t.incomplete
          }))
        : null
      const resumeDraft = !!payload.resumeDraft && !s.turns.length && s.needsPermission === !!payload.needsPermission
      return {
        activationSeq: s.activationSeq + 1,
        resumeDraft,
        status: restored
          ? 'done'
          : payload.needsPermission
            ? 'error'
            : payload.autoQuery
              ? 'waiting'
              : 'idle',
        question: payload.text,
        questionSource: payload.source,
        truncated: !!payload.truncated,
        needsPermission: !!payload.needsPermission,
        historySaveFailed: false,
        turns: restored ?? (payload.text && !payload.needsPermission ? [newTurn(payload.text)] : []),
        completed: restored?.at(-1) ?? null,
        model: payload.restoredModel ?? '',
        promptId: payload.promptId,
        stagedSnippets: resumeDraft ? s.stagedSnippets : [],
        images: resumeDraft ? s.images : [],
        stagedError: payload.captureIssue ? `capture.${payload.captureIssue}` : ''
      }
    }),

  appendStagedSnippet: (text) => {
    const normalized = text.trim()
    if (!normalized) return false
    let accepted = false
    set((s) => {
      const currentChars = s.stagedSnippets.reduce((sum, item) => sum + item.text.length, 0)
      if (currentChars + normalized.length > MAX_STAGED_CHARS) {
        return { stagedError: 'STAGED_LIMIT_EXCEEDED' }
      }
      accepted = true
      return {
        stagedSnippets: [...s.stagedSnippets, { id: `snippet-${++nextSnippetId}`, text: normalized }],
        stagedError: ''
      }
    })
    return accepted
  },

  setStagedError: (code) => set({ stagedError: code }),

  removeStagedSnippet: (id) =>
    set((s) => ({
      stagedSnippets: s.stagedSnippets.filter((item) => item.id !== id),
      stagedError: ''
    })),

  addImage: (image) =>
    set((s) => s.images.length < MAX_IMAGES
      ? { images: [...s.images, image], stagedError: '' }
      : { stagedError: 'IMAGE_LIMIT' }),

  removeImage: (index) =>
    set((s) => ({ images: s.images.filter((_, i) => i !== index), stagedError: '' })),

  clearStagedSnippets: () => set({ stagedSnippets: [], images: [], stagedError: '' }),

  clearSessionPrompt: () => set({ promptId: undefined }),

  addUserTurn: (text, images) =>
    set((s) => ({
      turns: [...s.turns, newTurn(text, images)],
      completed: null,
      status: 'waiting',
      stagedError: ''
    })),

  applyEvent: (event) =>
    set((s) => {
      const turns = [...s.turns]
      const idx = turns.length - 1
      const last: Turn | null = idx >= 0 ? { ...turns[idx] } : null

      switch (event.type) {
        case 'start': {
          if (last) turns[idx] = newTurn(last.q, last.images)
          return { status: 'streaming', model: event.model, turns }
        }
        case 'done': {
          if (last) {
            last.elapsedMs = event.elapsedMs
            last.incomplete = !!event.incomplete
            last.usage = event.usage ?? null
            turns[idx] = last
          }
          // A successful write saves all pending turns. A skipped write changes nothing.
          return { status: 'done', turns, completed: last, historySaveFailed: event.historySaveFailed ?? s.historySaveFailed }
        }
        case 'aborted':
        case 'error': {
          if (last) {
            const turn = s.completed
              ? { ...s.completed, reverted: true }
              : event.restoredPartial
                ? { ...newTurn(last.q, last.images), a: event.restoredPartial, reverted: true }
                : last
            if (!turn.a.trim()) turn.a = ''
            if (event.type === 'error') turn.error = event.message
            else turn.stopped = true
            turns[idx] = turn
          }
          return { status: event.type === 'error' ? 'error' : 'done', turns }
        }
      }
    }),

  applyDeltas: (items) =>
    set((s) => {
      if (!s.turns.length) return s
      const turns = [...s.turns]
      const idx = turns.length - 1
      const last = { ...turns[idx] }
      for (const item of items) {
        if (item.channel === 'text') last.a += item.delta
        else last.reasoning += item.delta
      }
      turns[idx] = last
      return { turns }
    })
}))
