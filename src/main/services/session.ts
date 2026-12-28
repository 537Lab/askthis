import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { MAX_INPUT_CHARS } from '@shared/constants'
import { FOLLOW_UP_RULE } from '@shared/defaults'
import { withImagePlaceholders } from '@shared/images'
import { LOCAL_PROVIDER_URL, outputTokenBudget } from '@shared/presets'
import type { CaptureSource, ChatMessage, HistoryEntry, HistoryTurn, ImageAttachment, PromptPreset, QueryEvent } from '@shared/types'
import type { ConfigStore } from '../store'
import type { HistoryStore } from './history'
import { AIError, streamChat } from '../ai/client'
import type { CaptureResult } from './selection'

interface SessionHistoryTurn extends HistoryTurn {
  /** The user message actually sent, including any applied template. */
  userContent: string
}

interface SessionQuestion {
  content: string
  display: string
  /** Held in memory for this conversation only; history stores a placeholder. */
  images: ImageAttachment[]
  initial: boolean
  /** The user picked a preset for this very turn, so its format rules do apply. */
  presetApplied: boolean
  /** Offsets before this turn; retries must not infer them from array tails. */
  messageIndex: number
  historyIndex: number
  forgotten?: boolean
  /** Unfinished turn, kept only for a live follow-up. */
  partial?: { content: string; answer?: string }
}

function userMessage(content: string, images: ImageAttachment[]): ChatMessage {
  return images.length ? { role: 'user', content, images } : { role: 'user', content }
}

export interface SessionDeps {
  store: ConfigStore
  history: HistoryStore
  emit: (event: QueryEvent) => void
}

/**
 * One quick-look conversation: first question + follow-ups.
 * Owns the request lifecycle (streaming, abort, retries) and the
 * message history for context.
 */
export class QuerySession {
  readonly id: string
  readonly source: CaptureSource
  readonly sourceText: string
  /** Preset of a conversation resumed from history. Unset means the global default. */
  promptId?: string

  private messages: ChatMessage[] = []
  private controller: AbortController | null = null
  private seq = 0
  private currentReqId = ''
  private disposed = false
  private started = false
  private historyRowId?: string
  private startsWithFollowUp = false
  private readonly fromClipboardFallback: boolean
  private rawTextLength: number
  /** The latest question and the completed context preceding it. */
  private currentQuestion: SessionQuestion | null = null
  /** 已完成轮次的原始提问与回答，用于按会话聚合持久化历史 */
  private historyTurns: SessionHistoryTurn[] = []

  constructor(
    private deps: SessionDeps,
    capture: CaptureResult,
    sessionId?: string
  ) {
    this.id = sessionId || randomUUID()
    this.source = capture.source
    this.fromClipboardFallback = capture.source === 'clipboard' && deps.store.get().selectionMode !== 'clipboard'
    this.rawTextLength = capture.text.length
    this.sourceText =
      capture.text.length > MAX_INPUT_CHARS ? capture.text.slice(0, MAX_INPUT_CHARS) : capture.text
  }

  /** 从历史记录恢复可继续追问的会话上下文 */
  static fromHistory(deps: SessionDeps, entry: HistoryEntry): QuerySession {
    const turns =
      entry.turns && entry.turns.length > 0
        ? entry.turns
        : [{ q: entry.question, a: entry.answer }]
    const source: CaptureSource =
      !entry.startsWithFollowUp && (entry.source === 'selection' || entry.source === 'clipboard')
        ? entry.source
        : 'none'
    const initialText = entry.question || turns[0]?.q || ''
    const session = new QuerySession(
      deps,
      { text: initialText, source },
      entry.sessionId || entry.id
    )
    session.historyRowId = entry.id
    session.promptId = entry.promptId
    session.started = true
    session.startsWithFollowUp = Boolean(entry.startsWithFollowUp)
    session.historyTurns = turns.map((t, index) => ({
      ...t,
      userContent: entry.userContents?.[index] ?? t.q
    }))
    for (const [index, t] of turns.entries()) {
      if (t.q) {
        const initial = index === 0 && !entry.startsWithFollowUp && t.q === initialText
        const content = session.historyTurns[index].userContent
        session.currentQuestion = {
          content,
          display: t.q,
          images: [],
          presetApplied: false,
          initial,
          messageIndex: session.messages.length,
          historyIndex: index
        }
        session.messages.push({ role: 'user', content })
      }
      if (t.a) session.messages.push({ role: 'assistant', content: t.a })
    }
    return session
  }

  get truncated(): boolean {
    return this.rawTextLength > MAX_INPUT_CHARS
  }

  /** True when an answered question is already on the card and `captured` is what it started from. */
  isAbout(captured: string): boolean {
    return this.started && this.messages.some((m) => m.role === 'assistant') && captured.slice(0, MAX_INPUT_CHARS) === this.sourceText
  }

  /** Kick off automatically when text was captured. */
  async start(): Promise<void> {
    if (!this.sourceText) return
    this.started = true
    await this.run(this.wrap(this.sourceText), this.sourceText)
  }

  /** User typed something manually (no capture) — becomes the first question. */
  async submit(text: string, images: ImageAttachment[] = []): Promise<void> {
    const t = text.trim()
    if (!t && !images.length) return
    if (!this.started) {
      this.started = true
      await this.run(this.wrap(t), t, undefined, images)
    } else {
      const question = this.currentQuestion
      if (question?.partial) {
        this.messages.push(userMessage(question.partial.content, question.images))
        if (question.partial.answer) this.messages.push({ role: 'assistant', content: question.partial.answer })
      }
      await this.run(t, t, undefined, images)
    }
  }

  async regenerate(): Promise<void> {
    if (this.disposed || !this.currentQuestion) return
    const question = this.currentQuestion
    await this.run(question.content, question.display, question)
  }

  /** 在快速切换模型/提示词/推理强度后，以最新配置重新生成当前或首轮回答 */
  async requeryWithCurrentConfig(promptSelected = false): Promise<void> {
    if (this.disposed) return
    if (!this.started) {
      if (this.sourceText) await this.start()
      return
    }
    const question = this.currentQuestion
    if (question && (question.initial || promptSelected)) {
      await this.run(this.wrap(question.display), question.display, { ...question, presetApplied: promptSelected })
      return
    }
    await this.regenerate()
  }

  /** Keep live context, but never republish deleted turns through retries or follow-ups. */
  forgetHistory(rowId?: string): void {
    if (rowId !== undefined && rowId !== (this.historyRowId ?? this.id)) return
    this.historyRowId = undefined
    this.historyTurns = []
    if (this.currentQuestion) this.currentQuestion.forgotten = true
  }

  stop(): void {
    this.controller?.abort()
  }

  dispose(): void {
    this.disposed = true
    this.controller?.abort()
    this.controller = null
  }

  /* ------------------------------ internals ------------------------------ */

  private activePrompt(): PromptPreset | undefined {
    const { prompts, activePromptId } = this.deps.store.get()
    return prompts.find((p) => p.id === this.promptId) ?? prompts.find((p) => p.id === activePromptId) ?? prompts[0]
  }

  private wrap(text: string): string {
    const tpl = this.activePrompt()?.template || '{{text}}'
    if (tpl.includes('{{text}}')) return tpl.replaceAll('{{text}}', () => text)
    return text
  }

  private async run(
    userContent: string,
    displayQuestion: string,
    previousQuestion?: SessionQuestion,
    newImages: ImageAttachment[] = []
  ): Promise<void> {
    if (this.disposed) return
    const cfg = this.deps.store.get()
    const provider = cfg.providers.find((p) => p.id === cfg.activeProviderId)
    const model = cfg.activeModelId
    const reqId = `r${++this.seq}`
    this.currentReqId = reqId
    this.controller?.abort()
    this.controller = null
    const images = previousQuestion?.images ?? newImages
    const question: SessionQuestion = {
      content: userContent,
      display: displayQuestion,
      images,
      presetApplied: previousQuestion?.presetApplied ?? false,
      initial: previousQuestion?.initial ?? (this.currentQuestion === null),
      messageIndex: previousQuestion?.messageIndex ?? this.messages.length,
      historyIndex: previousQuestion?.historyIndex ?? this.historyTurns.length,
      forgotten: previousQuestion?.forgotten,
      partial: previousQuestion?.partial
    }
    this.currentQuestion = question
    let answer = ''

    let restoredPartial = previousQuestion?.partial?.answer
    const fail = (message: string, detail?: string): void => {
      // Keep the raw server detail in the local log only; renderer gets the friendly code.
      if (detail) console.error('[askthis] ai error detail:', detail)
      this.deps.emit({ type: 'error', requestId: reqId, message, restoredPartial })
    }

    if (!provider || !provider.baseUrl) {
      fail('NO_PROVIDER')
      return
    }
    if (!model || !model.trim()) {
      fail('NO_MODEL')
      return
    }
    const apiKey = this.deps.store.getApiKey(provider.id)
    if (!apiKey && !LOCAL_PROVIDER_URL.test(provider.baseUrl)) {
      fail('NO_API_KEY')
      return
    }

    const prompt = this.activePrompt()
    const requestMessages: ChatMessage[] = []
    // One system message: some compatible servers reject a second one.
    const isFollowUp = question.messageIndex > 0 && !question.presetApplied
    const system = [prompt?.system, isFollowUp ? FOLLOW_UP_RULE : ''].filter(Boolean).join('\n\n')
    if (system) requestMessages.push({ role: 'system', content: system })
    // Keep completed context intact until this attempt succeeds.
    const conversation: ChatMessage[] = [
      ...this.messages.slice(0, question.messageIndex),
      userMessage(userContent, images)
    ]
    requestMessages.push(...conversation)

    const ctrl = new AbortController()
    this.controller = ctrl

    this.deps.emit({ type: 'start', requestId: reqId, model: model || '(default)' })
    const t0 = Date.now()
    let receivedDelta = false
    let pending: Extract<QueryEvent, { type: 'delta' }> | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const flush = (): void => {
      if (!pending) return
      clearTimeout(timer)
      const event = pending
      pending = undefined
      // Stop keeps the visible partial answer. Replacement and disposal discard it.
      if (!this.disposed && this.currentReqId === reqId) this.deps.emit(event)
    }
    ctrl.signal.addEventListener('abort', flush, { once: true })

    try {
      let result: Awaited<ReturnType<typeof streamChat>> | null = null
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          result = await streamChat({
            provider,
            apiKey,
            model,
            messages: requestMessages,
            reasoningLevel: cfg.reasoningLevel,
            temperature: cfg.temperature,
            maxTokens: outputTokenBudget(prompt?.id, userContent.length, cfg.maxTokens),
            timeoutSec: cfg.requestTimeoutSec,
            signal: ctrl.signal,
            onDelta: (channel, delta) => {
              if (this.disposed || this.currentReqId !== reqId || ctrl.signal.aborted) return
              if (!delta) return
              if (channel === 'text') answer += delta
              if (!receivedDelta) {
                receivedDelta = true
                this.deps.emit({ type: 'delta', requestId: reqId, channel, delta })
              } else if (pending?.channel === channel) {
                pending.delta += delta
              } else {
                flush()
                pending = { type: 'delta', requestId: reqId, channel, delta }
                timer = setTimeout(flush, 16)
              }
            }
          })
          break
        } catch (err) {
          // 仅在尚未收到任何输出且属于瞬时可重试错误时自动轻重试一次
          if (
            attempt === 0 &&
            err instanceof AIError &&
            err.retryable &&
            !receivedDelta &&
            !ctrl.signal.aborted &&
            !this.disposed
          ) {
            await sleep(600, undefined, { signal: ctrl.signal })
            if (this.disposed || this.currentReqId !== reqId) return
            ctrl.signal.throwIfAborted()
            const liveProvider = this.deps.store.get().providers.find((p) => p.id === provider.id)
            const liveApiKey = this.deps.store.getApiKey(provider.id)
            if (
              !liveProvider ||
              liveProvider.baseUrl !== provider.baseUrl ||
              liveProvider.kind !== provider.kind ||
              liveApiKey !== apiKey
            ) {
              throw err
            }
            continue
          }
          throw err
        }
      }
      flush()
      if (!result) return

      if (this.disposed || this.currentReqId !== reqId) return

      ctrl.signal.throwIfAborted()
      if (!answer.trim()) {
        fail('EMPTY_RESPONSE')
        return
      }
      question.partial = undefined
      this.messages = [...conversation, { role: 'assistant', content: answer }]
      const done: QueryEvent = {
        type: 'done',
        requestId: reqId,
        elapsedMs: Date.now() - t0,
        usage: result.usage,
        incomplete: !!result.incomplete
      }

      const current = this.deps.store.get()
      if (
        !question.forgotten &&
        cfg.historyEnabled && cfg.historyLimit > 0 &&
        current.historyEnabled && current.historyLimit > 0
      ) {
        // history.json holds text only: images become a short placeholder.
        const turnRecord: SessionHistoryTurn = {
          q: withImagePlaceholders(displayQuestion, images.length),
          a: answer,
          userContent: withImagePlaceholders(userContent, images.length)
        }
        if (result.incomplete) turnRecord.incomplete = true
        this.historyTurns.splice(
          question.historyIndex,
          this.historyTurns.length - question.historyIndex,
          turnRecord
        )
        if (question.historyIndex === 0) this.startsWithFollowUp = !question.initial
        const entry: HistoryEntry = {
          id: this.id,
          sessionId: this.id,
          ts: Date.now(),
          source: this.startsWithFollowUp ? 'none' : this.source,
          question: this.historyTurns[0].q,
          startsWithFollowUp: this.startsWithFollowUp,
          answer,
          model,
          turns: this.historyTurns.map(({ userContent, ...turn }) => turn),
          userContents: this.historyTurns.map((turn) => turn.userContent),
          promptId: prompt?.id,
          promptName: prompt?.name
        }
        try {
          this.deps.history.upsertBySession(entry, current.historyLimit)
          done.historySaveFailed = false
        } catch (err) {
          done.historySaveFailed = true
          console.warn('[history] session save failed:', err)
        }
      }
      this.deps.emit(done)
    } catch (err) {
      flush()
      if (this.disposed || this.currentReqId !== reqId) return
      // A failed regeneration restores the completed answer already in messages.
      const hasCompletedAnswer = this.messages.length > question.messageIndex
      if (!hasCompletedAnswer && answer.trim()) {
        question.partial = { content: userContent, answer }
        restoredPartial = undefined
      }
      if (ctrl.signal.aborted) {
        // Before the first word, only deliberate input should carry into a follow-up.
        const deliberate = !question.initial || !this.fromClipboardFallback
        if (deliberate && !hasCompletedAnswer && !question.partial?.answer) {
          question.partial = { content: userContent }
        }
        this.deps.emit({ type: 'aborted', requestId: reqId, restoredPartial })
        return
      }
      if (err instanceof AIError) {
        fail(err.code || err.message, err.detail || err.message)
      } else if (err instanceof Error && err.name === 'TimeoutError') {
        fail('TIMEOUT')
      } else {
        fail(err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (this.controller === ctrl) this.controller = null
    }
  }
}
