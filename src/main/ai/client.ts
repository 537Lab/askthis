import { net } from 'electron'
import { classifyAIError, isVisionUnsupported } from './errors'
import type {
  ChatMessage,
  FetchModelsResult,
  ModelInfo,
  ProviderConfig,
  ReasoningLevel,
  ReasoningStyle,
  TestResult,
  UsageInfo
} from '@shared/types'

export class AIError extends Error {
  constructor(
    message: string,
    public readonly detail?: string,
    public readonly status?: number,
    public readonly code?: string,
    public readonly retryable?: boolean
  ) {
    super(message)
    this.name = 'AIError'
  }
}

export interface StreamOptions {
  provider: ProviderConfig
  apiKey?: string
  model: string
  messages: ChatMessage[]
  reasoningLevel: ReasoningLevel
  temperature: number | null
  maxTokens: number
  /** Longest silence allowed, before the first byte or between two chunks. */
  timeoutSec: number
  signal?: AbortSignal
  onDelta: (channel: 'text' | 'reasoning', delta: string) => void
}

export interface StreamResult {
  usage?: UsageInfo
  /** True when the provider hit its token limit or the stream ended without a stop marker. */
  incomplete?: boolean
}

/* ============================== public API ============================== */

export async function streamChat(opts: StreamOptions): Promise<StreamResult> {
  const idle = startIdleTimer(opts.signal, opts.timeoutSec)
  try {
    return opts.provider.kind === 'anthropic'
      ? await streamAnthropic(opts, idle)
      : await streamOpenAICompatible(opts, idle)
  } catch (err) {
    const sentImages = opts.messages.some((m) => m.images?.length)
    if (sentImages && err instanceof AIError) {
      const detail = `${err.message} ${err.detail ?? ''}`
      if (err.status === 413 || /body_too_large|payload too large|request entity too large/i.test(detail)) {
        throw new AIError(err.message, err.detail, err.status, 'IMAGE_TOO_LARGE', false)
      }
      if (isVisionUnsupported(detail)) {
        throw new AIError(err.message, err.detail, err.status, 'VISION_UNSUPPORTED', false)
      }
    }
    throw err
  } finally {
    idle.stop()
  }
}

interface IdleTimer {
  signal: AbortSignal
  /** Restart the countdown; called for every chunk the server sends. */
  touch: () => void
  stop: () => void
}

/** Abort only after `timeoutSec` of silence, so a long answer is never cut while it is arriving. */
function startIdleTimer(user: AbortSignal | undefined, timeoutSec: number): IdleTimer {
  const ctrl = new AbortController()
  const expire = (): void => {
    const reason = new Error('No data received in time')
    reason.name = 'TimeoutError'
    ctrl.abort(reason)
  }
  const ms = Math.ceil(Math.max(1, timeoutSec) * 1000)
  let timer = setTimeout(expire, ms)
  return {
    signal: user ? AbortSignal.any([user, ctrl.signal]) : ctrl.signal,
    touch: () => {
      clearTimeout(timer)
      timer = setTimeout(expire, ms)
    },
    stop: () => clearTimeout(timer)
  }
}

export async function testProvider(
  provider: ProviderConfig,
  apiKey: string | undefined,
  model: string,
  timeoutSec = 20
): Promise<TestResult> {
  const started = Date.now()
  const signal = totalTimeout(timeoutSec)
  try {
    if (provider.kind === 'anthropic') {
      const res = await postJson(
        anthropicUrl(provider.baseUrl, 'messages'),
        anthropicHeaders(provider, apiKey),
        {
          model,
          max_tokens: 64,
          messages: [{ role: 'user', content: 'Say "ok" in one word.' }]
        },
        signal
      )
      const json = (await res.json()) as any
      if (json?.error) throw providerError(json.error, provider)
      if (!Array.isArray(json?.content)) throw new AIError('Invalid model response')
      const blocks: any[] = json.content
      const textBlock = blocks.find((b) => b?.type === 'text' && typeof b.text === 'string' && b.text)
      const thinkingBlock = blocks.find(
        (b) => b?.type === 'thinking' && typeof b.thinking === 'string' && b.thinking
      )
      const sample: string = textBlock?.text ?? thinkingBlock?.thinking ?? ''
      return { ok: true, message: 'OK', latencyMs: Date.now() - started, sample: sample.slice(0, 80) }
    }

    const body: Record<string, unknown> = {
      model,
      messages: [{ role: 'user', content: 'Say "ok" in one word.' }],
      stream: false,
      ...maxTokensField(provider, 64)
    }
    const res = await postJson(
      openaiUrl(provider.baseUrl, 'chat/completions'),
      openaiHeaders(provider, apiKey),
      body,
      signal
    )
    const json = (await res.json()) as any
    if (json?.error) throw providerError(json.error, provider)
    const choice = json?.choices?.[0]
    checkFinishReason(choice?.finish_reason)
    const msg = choice?.message
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) throw new AIError('Invalid model response')
    const sample: string =
      msg.content || msg.reasoning_content || msg.reasoning || msg.reasoning_text || ''
    if (typeof sample !== 'string') throw new AIError('Invalid model response')
    return {
      ok: true,
      message: 'OK',
      latencyMs: Date.now() - started,
      sample: sample.slice(0, 80)
    }
  } catch (err) {
    return { ok: false, message: errorMessage(err, signal, provider.baseUrl), latencyMs: Date.now() - started }
  }
}

export async function fetchModels(
  provider: ProviderConfig,
  apiKey: string | undefined,
  timeoutSec = 20
): Promise<FetchModelsResult> {
  const signal = totalTimeout(timeoutSec)
  try {
    const url =
      provider.kind === 'anthropic'
        ? anthropicUrl(provider.baseUrl, 'models')
        : openaiUrl(provider.baseUrl, 'models')
    const headers = provider.kind === 'anthropic' ? anthropicHeaders(provider, apiKey) : openaiHeaders(provider, apiKey)
    const res = await net.fetch(url, {
      method: 'GET',
      headers,
      signal
    })
    await checkResponse(res, url, signal)
    const json = (await res.json()) as any
    if (json?.error) throw providerError(json.error, provider)
    const list: any[] | undefined = Array.isArray(json?.data)
      ? json.data
      : Array.isArray(json?.models)
        ? json.models
        : undefined
    if (!list) throw new AIError('Invalid model list response')
    const byId = new Map<string, ModelInfo>()
    for (const m of list) {
      const id = typeof m?.id === 'string' ? m.id : typeof m?.name === 'string' ? m.name : null
      if (!id || isNonChatModel(id) || byId.has(id)) continue
      const ctx =
        typeof m?.context_window === 'number' && Number.isFinite(m.context_window)
          ? m.context_window
          : typeof m?.context_length === 'number' && Number.isFinite(m.context_length)
            ? m.context_length
            : undefined
      byId.set(id, ctx != null ? { id, contextWindow: ctx } : { id })
    }
    const models: ModelInfo[] = Array.from(byId.values()).sort((a, b) => a.id.localeCompare(b.id))
    return { ok: true, models }
  } catch (err) {
    return { ok: false, models: [], message: errorMessage(err, signal, provider.baseUrl) }
  }
}

/* ============================== OpenAI-compatible streaming ============================== */

const STREAM_USAGE_HOSTS = new Set([
  'api.openai.com', 'api.deepseek.com', 'generativelanguage.googleapis.com', 'openrouter.ai',
  'api.moonshot.cn', 'open.bigmodel.cn', 'api.siliconflow.cn', 'api.x.ai'
])

/** Plain text keeps the simple string form that every compatible server accepts. */
function openaiContent({ content, images }: ChatMessage): unknown {
  if (!images?.length) return content
  return [
    ...(content ? [{ type: 'text', text: content }] : []),
    ...images.map(({ mime, data }) => ({ type: 'image_url', image_url: { url: `data:${mime};base64,${data}` } }))
  ]
}

function anthropicContent({ content, images }: ChatMessage): unknown {
  if (!images?.length) return content
  return [
    ...images.map(({ mime, data }) => ({ type: 'image', source: { type: 'base64', media_type: mime, data } })),
    ...(content ? [{ type: 'text', text: content }] : [])
  ]
}

async function streamOpenAICompatible(opts: StreamOptions, { signal, touch }: IdleTimer): Promise<StreamResult> {
  const { provider, apiKey, model, messages, reasoningLevel, temperature, maxTokens } = opts

  const body: Record<string, unknown> = {
    model,
    messages: messages.map((m) => ({ role: m.role, content: openaiContent(m) })),
    stream: true,
    ...(STREAM_USAGE_HOSTS.has(hostOf(provider.baseUrl)) ? { stream_options: { include_usage: true } } : {}),
    ...(temperature != null ? { temperature } : {}),
    ...maxTokensField(provider, maxTokens)
  }
  if (modelSupportsReasoning(provider, model)) {
    applyOpenAIReasoning(body, provider.reasoningStyle, reasoningLevel, model, provider)
  }

  const res = await requestStream(
    openaiUrl(provider.baseUrl, 'chat/completions'),
    openaiHeaders(provider, apiKey),
    body,
    signal
  )

  let usage: UsageInfo | undefined
  let sawStopMarker = false
  let hitTokenLimit = false
  let receivedAny = false

  try {
    for await (const data of readSSE(res, signal, touch)) {
      signal.throwIfAborted()
      const payload = data.trim()
      if (!payload) continue
      if (payload === '[DONE]') {
        sawStopMarker = true
        break
      }
      const json = parseStreamEvent(payload, provider)
      const choice = json.choices?.[0]
      const delta = choice?.delta ?? choice?.message
      if (delta) {
        const rc = delta.reasoning_content ?? delta.reasoning ?? delta.reasoning_text
        if (typeof rc === 'string' && rc) {
          receivedAny = true
          opts.onDelta('reasoning', rc)
          signal.throwIfAborted()
        }
        const content = delta.content
        if (typeof content === 'string' && content) {
          receivedAny = true
          opts.onDelta('text', content)
        }
      }
      const reason = choice?.finish_reason
      checkFinishReason(reason)
      if (reason) sawStopMarker = true
      if (reason === 'length') hitTokenLimit = true
      if (json.usage) usage = normalizeUsage(json.usage)
    }
  } catch (err) {
    if (err instanceof AIError) throw err
    throw toNetworkError(err, signal, provider.baseUrl)
  }

  if (!sawStopMarker && !receivedAny) {
    throw new AIError('Stream ended before a response was received', undefined, undefined, 'NETWORK_ERROR', true)
  }
  return { usage, incomplete: hitTokenLimit || !sawStopMarker }
}

/* ============================== Anthropic streaming ============================== */

async function streamAnthropic(opts: StreamOptions, { signal, touch }: IdleTimer): Promise<StreamResult> {
  const { provider, apiKey, model, reasoningLevel, temperature, maxTokens } = opts

  const system = opts.messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n')
  const chat = opts.messages.filter((m) => m.role !== 'system')

  const body: Record<string, unknown> = {
    model,
    messages: chat.map((m) => ({ role: m.role, content: anthropicContent(m) })),
    max_tokens: maxTokens,
    stream: true
  }
  if (system) body.system = system
  if (modelSupportsReasoning(provider, model)) {
    applyAnthropicThinking(body, provider.reasoningStyle, reasoningLevel, model, provider)
  }
  // Anthropic 启用 thinking 时不接受自定义 temperature
  if (temperature != null && !body.thinking) body.temperature = temperature

  const res = await requestStream(
    anthropicUrl(provider.baseUrl, 'messages'),
    anthropicHeaders(provider, apiKey),
    body,
    signal
  )

  const usage: UsageInfo = {}
  let sawStopMarker = false
  let hitTokenLimit = false
  let receivedAny = false
  const emitBlock = (block: any): void => {
    const { type, text, thinking } = block ?? {}
    if ((type === 'text_delta' || type === 'text') && typeof text === 'string' && text) {
      opts.onDelta('text', text)
    } else if ((type === 'thinking_delta' || type === 'thinking') && typeof thinking === 'string' && thinking) {
      opts.onDelta('reasoning', thinking)
    } else return
    receivedAny = true
  }

  try {
    for await (const data of readSSE(res, signal, touch)) {
      signal.throwIfAborted()
      const payload = data.trim()
      if (!payload) continue
      const json = parseStreamEvent(payload, provider)
      const u = json.type === 'message_start' ? json.message?.usage : json.usage
      if (u) {
        if ((json.type === 'message_start' || json.type === 'message') &&
            (u.input_tokens != null || u.cache_read_input_tokens != null || u.cache_creation_input_tokens != null)) {
          usage.promptTokens = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
        }
        if (u.output_tokens != null) usage.completionTokens = u.output_tokens
        if (usage.promptTokens != null || usage.completionTokens != null) {
          usage.totalTokens = (usage.promptTokens ?? 0) + (usage.completionTokens ?? 0)
        }
      }
      switch (json.type) {
        case 'content_block_delta':
          emitBlock(json.delta)
          break
        case 'message':
        case 'message_delta': {
          const full = json.type === 'message'
          if (full) {
            if (!Array.isArray(json.content)) throw new AIError('Invalid model response')
            for (const block of json.content) emitBlock(block)
          }
          const reason = full ? json.stop_reason : json.delta?.stop_reason
          if (reason) sawStopMarker = true
          if (reason === 'max_tokens') hitTokenLimit = true
          break
        }
        case 'message_stop':
          return { usage, incomplete: hitTokenLimit }
      }
    }
  } catch (err) {
    if (err instanceof AIError) throw err
    throw toNetworkError(err, signal, provider.baseUrl)
  }

  if (!sawStopMarker && !receivedAny) {
    throw new AIError('Stream ended before a response was received', undefined, undefined, 'NETWORK_ERROR', true)
  }
  return { usage, incomplete: hitTokenLimit || !sawStopMarker }
}

/* ============================== request helpers ============================== */

async function requestStream(
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  signal: AbortSignal
): Promise<Response> {
  const res = await postJson(url, { ...headers, Accept: 'text/event-stream' }, body, signal)
  if (!res.body) throw new AIError('Empty response body')
  return res
}

async function postJson(
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  signal: AbortSignal
): Promise<Response> {
  let res: Response
  try {
    res = await net.fetch(url, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal
    })
  } catch (err) {
    throw toNetworkError(err, signal, url)
  }
  await checkResponse(res, url, signal)
  return res
}

function parseStreamEvent(payload: string, provider: ProviderConfig): any {
  let json
  try {
    json = JSON.parse(payload)
  } catch {
    throw new AIError('Invalid streaming response: malformed JSON')
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    throw new AIError('Invalid streaming response: expected an object')
  }
  if (json.error || json.type === 'error') throw providerError(json.error ?? {}, provider)
  return json
}

function checkFinishReason(reason?: string): void {
  if (reason !== 'content_filter' && reason !== 'error') return
  const code = reason === 'content_filter' ? 'CONTENT_FILTERED' : 'UPSTREAM_UNAVAILABLE'
  throw new AIError(`Generation stopped: ${reason}`, undefined, undefined, code, false)
}

function providerError(error: { message?: string; code?: string; type?: string }, provider: ProviderConfig): AIError {
  const message = String(error.message ?? 'API error')
  const code = provider.kind === 'anthropic' ? error.type ?? error.code : error.code ?? error.type
  const failure = classifyAIError(undefined, message, provider.baseUrl, code)
  return new AIError(message, JSON.stringify(error).slice(0, 500), undefined, failure.code || undefined, failure.retryable)
}

async function checkResponse(res: Response, url: string, signal: AbortSignal): Promise<void> {
  if (res.ok) return
  const detail = await safeReadText(res, signal)
  let apiCode: string | undefined
  let message = `HTTP ${res.status}`
  try {
    const parsed = JSON.parse(detail)
    message = String(parsed?.error?.message ?? parsed?.message ?? message).slice(0, 300)
    apiCode = parsed?.error?.code ?? parsed?.error?.type
  } catch {
    /* keep the HTTP code */
  }
  const classified = classifyAIError(res.status, message, url, apiCode)
  throw new AIError(message, detail.slice(0, 800), res.status, classified.code || undefined, classified.retryable)
}

function toNetworkError(err: unknown, signal: AbortSignal, baseUrl = ''): Error {
  if (signal.aborted) {
    const reason = (signal.reason ?? err) as any
    if (reason?.name === 'TimeoutError') return new AIError('request timed out', undefined, undefined, 'TIMEOUT', false)
    const e = new Error('aborted')
    e.name = 'AbortError'
    return e
  }
  const msg = err instanceof Error ? err.message : String(err)
  const classified = classifyAIError(undefined, msg, baseUrl)
  return new AIError(msg, undefined, undefined, classified.code || undefined, classified.retryable)
}

/** Total time limit for the short setup requests (connection test, model list). */
function totalTimeout(timeoutSec: number): AbortSignal {
  return AbortSignal.timeout(Math.ceil(Math.max(1, timeoutSec) * 1000))
}

/** Yields complete SSE data events, joining multiple data fields with a newline. */
async function* readSSE(res: Response, signal: AbortSignal, onChunk?: () => void): AsyncGenerator<string> {
  const reader = res.body!.getReader()
  // Abort must wake a pending read even if the transport ignores the fetch signal.
  const cancel = () => {
    void reader.cancel(signal.reason).catch(() => { /* Preserve the original stream error. */ })
  }
  if (signal.aborted) cancel()
  else signal.addEventListener('abort', cancel, { once: true })
  const decoder = new TextDecoder()
  let buf = ''
  let data: string[] = []
  let skipLF = false
  let isJson: boolean | undefined
  onChunk?.() // the response headers have arrived
  try {
    while (true) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      onChunk?.()
      buf += decoder.decode(value, { stream: true })
      // Some gateways return one JSON object despite stream:true, or label SSE as JSON.
      if (isJson === undefined && /\S/.test(buf)) isJson = buf.trimStart().startsWith('{')
      if (isJson) continue
      if (skipLF && buf) {
        if (buf.startsWith('\n')) buf = buf.slice(1)
        skipLF = false
      }
      let idx: number
      while ((idx = buf.search(/[\r\n]/)) >= 0) {
        signal.throwIfAborted()
        const line = buf.slice(0, idx)
        const cr = buf[idx] === '\r'
        buf = buf.slice(idx + 1)
        if (cr) {
          if (buf.startsWith('\n')) buf = buf.slice(1)
          else if (!buf) skipLF = true
        }
        if (line === '') {
          if (data.length) {
            const event = data.join('\n')
            data = []
            yield event
          }
        } else if (line === 'data' || line.startsWith('data:')) {
          data.push(line.slice(5).replace(/^ /, ''))
        }
      }
    }
    if (isJson) yield buf + decoder.decode()
  } finally {
    signal.removeEventListener('abort', cancel)
    if (!signal.aborted) cancel()
    reader.releaseLock()
  }
}

/* ============================== URLs & headers ============================== */

function trimBase(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '')
}

function openaiUrl(baseUrl: string, path: string): string {
  const base = trimBase(baseUrl).replace(/\/(?:chat\/completions|models)$/, '')
  return `${base}/${path}`
}

function anthropicUrl(baseUrl: string, path: string): string {
  const base = trimBase(baseUrl)
  if (/\/(?:messages|models)$/.test(base)) return base.replace(/(?:messages|models)$/, path)
  if (/\/v\d+$/.test(base)) return `${base}/${path}`
  return `${base}/v1/${path}`
}

/** 安全合并自定义请求头：过滤 CRLF 注入，且禁止覆盖 Content-Type */
function mergeCustomHeaders(
  headers: Record<string, string>,
  customHeaders?: Record<string, string>
): Record<string, string> {
  if (!customHeaders) return headers
  for (const [rawKey, rawVal] of Object.entries(customHeaders)) {
    const key = rawKey.trim()
    const val = String(rawVal)
    if (!key || /[\r\n]/.test(key) || /[\r\n]/.test(val)) continue
    if (key.toLowerCase() === 'content-type') continue
    headers[key] = val
  }
  return headers
}

function openaiHeaders(provider: ProviderConfig, apiKey: string | undefined): Record<string, string> {
  const headers: Record<string, string> = { 'User-Agent': 'AskThis/1.0' }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`
  return mergeCustomHeaders(headers, provider.customHeaders)
}

function anthropicHeaders(provider: ProviderConfig, apiKey: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': 'AskThis/1.0',
    'anthropic-version': '2023-06-01'
  }
  if (apiKey) headers['x-api-key'] = apiKey
  return mergeCustomHeaders(headers, provider.customHeaders)
}

function maxTokensField(provider: ProviderConfig, maxTokens: number): Record<string, number> {
  // Official OpenAI requires max_completion_tokens for its newer models;
  // the rest of the ecosystem still speaks max_tokens.
  if (provider.kind === 'openai-compatible' && hostOf(provider.baseUrl) === 'api.openai.com') {
    return { max_completion_tokens: maxTokens }
  }
  return { max_tokens: maxTokens }
}

/* ============================== reasoning mapping ============================== */

/** True unless the model is explicitly marked as not supporting a level. */
function modelSupportsReasoning(provider: ProviderConfig, model: string): boolean {
  const info = provider.models.find((m) => m.id === model)
  return info?.reasoning !== false
}

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host.toLowerCase()
  } catch {
    return ''
  }
}

/**
 * Map the app's level onto the provider's accepted reasoning values.
 * Value sets verified against official docs (2026-10):
 * - deepseek: low | high | max (medium→high)
 * - gemini:   low | medium | high (max→high; 3.7/3.8 reject minimal)
 * - kimi:     low | high | max (medium→high)
 * - glm:      low | high | max (medium→high)
 * - xai:      low | medium | high | xhigh (max→xhigh)
 * - siliconflow: high | max (low/medium→high)
 * - default (openai / anthropic / others): low | medium | high | max
 */
function effortValue(level: Exclude<ReasoningLevel, 'off'>, baseUrl: string): string {
  const host = hostOf(baseUrl)
  if (host.includes('deepseek')) return { low: 'low', medium: 'high', high: 'high', max: 'max' }[level]
  if (host.includes('googleapis')) return { low: 'low', medium: 'medium', high: 'high', max: 'high' }[level]
  if (host.includes('moonshot') || host.includes('kimi'))
    return { low: 'low', medium: 'high', high: 'high', max: 'max' }[level]
  if (host.includes('bigmodel')) return { low: 'low', medium: 'high', high: 'high', max: 'max' }[level]
  if (host.includes('x.ai')) return { low: 'low', medium: 'medium', high: 'high', max: 'xhigh' }[level]
  if (host.includes('siliconflow')) return { low: 'high', medium: 'high', high: 'high', max: 'max' }[level]
  return { low: 'low', medium: 'medium', high: 'high', max: 'max' }[level]
}

/** Resolve "auto" into a concrete style based on the provider. */
function effectiveStyle(style: ReasoningStyle, provider: ProviderConfig): ReasoningStyle {
  if (style !== 'auto') return style
  if (provider.kind === 'anthropic') return 'anthropic'
  const host = hostOf(provider.baseUrl)
  if (host.includes('anthropic')) return 'anthropic'
  if (host.includes('openrouter')) return 'openrouter'
  if (host.includes('deepseek')) return 'deepseek'
  return 'effort'
}

function applyOpenAIReasoning(
  body: Record<string, unknown>,
  style: ReasoningStyle,
  level: ReasoningLevel,
  model: string,
  provider: ProviderConfig
): void {
  const effective = effectiveStyle(style, provider)
  if (effective === 'none' || effective === 'anthropic') return

  if (level === 'off') {
    if (effective === 'deepseek') {
      body.thinking = { type: 'disabled' }
    }
    return
  }

  const value = effortValue(level, provider.baseUrl)
  if (effective === 'openrouter') {
    // OpenRouter's unified reasoning object
    body.reasoning = { effort: value }
    return
  }
  body.reasoning_effort = value
}

function applyAnthropicThinking(
  body: Record<string, unknown>,
  style: ReasoningStyle,
  level: ReasoningLevel,
  model: string,
  provider: ProviderConfig
): void {
  const effective = effectiveStyle(style, provider)
  if (effective === 'none' || level === 'off') return
  // 2026 API: adaptive thinking + output_config.effort (budget_tokens retired).
  body.thinking = { type: 'adaptive' }
  body.output_config = { effort: effortValue(level, provider.baseUrl) }
}

function normalizeUsage(u: any): UsageInfo {
  return {
    promptTokens: u.prompt_tokens,
    completionTokens: u.completion_tokens,
    totalTokens: u.total_tokens,
    reasoningTokens: u.completion_tokens_details?.reasoning_tokens
  }
}

/* ============================== misc ============================== */

function isNonChatModel(id: string): boolean {
  return /embed|whisper|tts|dall-e|davinci|babbage|moderation|audio|realtime|image|transcribe|speech/i.test(id)
}

async function safeReadText(res: Response, signal: AbortSignal): Promise<string> {
  try {
    return await res.text()
  } catch (err) {
    if (signal.aborted) throw toNetworkError(err, signal)
    return ''
  }
}

function errorMessage(err: unknown, signal: AbortSignal, baseUrl: string): string {
  if (signal.aborted || (err instanceof Error && err.name === 'TimeoutError')) return 'request timed out'
  if (err instanceof AIError) return err.code ?? err.message
  const message = err instanceof Error ? err.message : String(err)
  return classifyAIError(undefined, message, baseUrl).code || message
}
