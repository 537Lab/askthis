import { net } from 'electron'
import { classifyAIError } from './errors'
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
  const { provider } = opts
  const signal = combineSignals(opts.signal, opts.timeoutSec)
  return provider.kind === 'anthropic'
    ? streamAnthropic(opts, signal)
    : streamOpenAICompatible(opts, signal)
}

export async function testProvider(
  provider: ProviderConfig,
  apiKey: string | undefined,
  model: string,
  timeoutSec = 20
): Promise<TestResult> {
  const started = Date.now()
  const signal = combineSignals(undefined, timeoutSec)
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
      if (json?.error) throw new AIError(String(json.error.message ?? 'API error'))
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
    if (json?.error) throw new AIError(String(json.error.message ?? 'API error'))
    const msg = json?.choices?.[0]?.message
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) throw new AIError('Invalid model response')
    const sample: string =
      msg?.content || msg?.reasoning_content || msg?.reasoning || msg?.reasoning_text || ''
    if (typeof sample !== 'string') throw new AIError('Invalid model response')
    return {
      ok: true,
      message: 'OK',
      latencyMs: Date.now() - started,
      sample: sample.slice(0, 80)
    }
  } catch (err) {
    return { ok: false, message: errorMessage(signal.aborted ? toNetworkError(err, signal) : err), latencyMs: Date.now() - started }
  }
}

export async function fetchModels(
  provider: ProviderConfig,
  apiKey: string | undefined,
  timeoutSec = 20
): Promise<FetchModelsResult> {
  const signal = combineSignals(undefined, timeoutSec)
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
    if (!res.ok) {
      const detail = await safeReadText(res, signal)
      throw new AIError(`HTTP ${res.status}`, detail)
    }
    const json = (await res.json()) as any
    if (json?.error) throw new AIError(String(json.error.message ?? 'API error'))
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
    return { ok: false, models: [], message: errorMessage(signal.aborted ? toNetworkError(err, signal) : err) }
  }
}

/* ============================== OpenAI-compatible streaming ============================== */

async function streamOpenAICompatible(opts: StreamOptions, signal: AbortSignal): Promise<StreamResult> {
  const { provider, apiKey, model, messages, reasoningLevel, temperature, maxTokens } = opts

  const body: Record<string, unknown> = {
    model,
    messages: messages.map((m) => ({ role: m.role, content: m.content })),
    stream: true,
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
    for await (const data of readSSE(res, signal)) {
      signal.throwIfAborted()
      const payload = data.trim()
      if (!payload) continue
      if (payload === '[DONE]') {
        sawStopMarker = true
        break
      }
      let json: any
      try {
        json = JSON.parse(payload)
      } catch {
        throw new AIError('Invalid streaming response: malformed JSON')
      }
      if (!json || typeof json !== 'object' || Array.isArray(json)) {
        throw new AIError('Invalid streaming response: expected an object')
      }
      if (json.error) {
        const errMsg = String(json.error.message ?? 'API error')
        const classified = classifyAIError(undefined, errMsg, provider.baseUrl, json.error.code ?? json.error.type)
        throw new AIError(
          errMsg,
          JSON.stringify(json.error).slice(0, 500),
          undefined,
          classified.code || undefined,
          classified.retryable
        )
      }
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
      if (reason === 'content_filter' || reason === 'error') {
        const code = reason === 'content_filter' ? 'CONTENT_FILTERED' : 'UPSTREAM_UNAVAILABLE'
        throw new AIError(`Generation stopped: ${reason}`, undefined, undefined, code, false)
      }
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

async function streamAnthropic(opts: StreamOptions, signal: AbortSignal): Promise<StreamResult> {
  const { provider, apiKey, model, reasoningLevel, temperature, maxTokens } = opts

  const system = opts.messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n')
  const chat = opts.messages.filter((m) => m.role !== 'system')

  const body: Record<string, unknown> = {
    model,
    messages: chat.map((m) => ({ role: m.role, content: m.content })),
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

  try {
    for await (const data of readSSE(res, signal)) {
      signal.throwIfAborted()
      const payload = data.trim()
      if (!payload) continue
      let json: any
      try {
        json = JSON.parse(payload)
      } catch {
        throw new AIError('Invalid streaming response: malformed JSON')
      }
      if (!json || typeof json !== 'object' || Array.isArray(json)) {
        throw new AIError('Invalid streaming response: expected an object')
      }
      switch (json.type) {
        case 'message_start': {
          const u = json.message?.usage
          if (u) {
            usage.promptTokens = u.input_tokens
          }
          break
        }
        case 'content_block_delta': {
          const d = json.delta
          if (d?.type === 'text_delta' && typeof d.text === 'string' && d.text) {
            receivedAny = true
            opts.onDelta('text', d.text)
          } else if (d?.type === 'thinking_delta' && typeof d.thinking === 'string' && d.thinking) {
            receivedAny = true
            opts.onDelta('reasoning', d.thinking)
          }
          break
        }
        case 'message_delta': {
          const u = json.usage
          if (u) usage.completionTokens = u.output_tokens
          if (json.delta?.stop_reason) sawStopMarker = true
          if (json.delta?.stop_reason === 'max_tokens') hitTokenLimit = true
          break
        }
        case 'message_stop':
          return { usage, incomplete: hitTokenLimit }
        case 'error': {
          const errMsg = String(json.error?.message ?? 'API error')
          const classified = classifyAIError(undefined, errMsg, provider.baseUrl, json.error?.type ?? json.error?.code)
          throw new AIError(
            errMsg,
            JSON.stringify(json.error ?? {}).slice(0, 500),
            undefined,
            classified.code || undefined,
            classified.retryable
          )
        }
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
  let res: Response
  try {
    res = await net.fetch(url, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(body),
      signal
    })
  } catch (err) {
    throw toNetworkError(err, signal, url)
  }
  if (!res.ok) {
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
  if (!res.ok) {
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
  return res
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

/** Merge a user abort signal with a timeout into one signal. */
function combineSignals(user: AbortSignal | undefined, timeoutSec: number): AbortSignal {
  const timeout = AbortSignal.timeout(Math.ceil(Math.max(1, timeoutSec) * 1000))
  return user ? AbortSignal.any([user, timeout]) : timeout
}

/** Yields complete SSE data events, joining multiple data fields with a newline. */
async function* readSSE(res: Response, signal: AbortSignal): AsyncGenerator<string> {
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
  try {
    while (true) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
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

function errorMessage(err: unknown): string {
  if (err instanceof AIError) return err.message
  if (err instanceof Error) {
    if (err.name === 'TimeoutError') return 'request timed out'
    return err.message
  }
  return String(err)
}
