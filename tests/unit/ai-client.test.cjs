const { test } = require('node:test')
const assert = require('node:assert/strict')
const { loadSource } = require('./load-source.cjs')

function client(fetch, globals = {}) {
  const api = loadSource('src/main/ai/client.ts', { electron: { net: { fetch } } }, globals,
    ['requestStream', 'postJson', 'openaiUrl', 'anthropicUrl', 'maxTokensField', 'combineSignals', 'readSSE'])
  return {
    ...api,
    testProvider: ({ provider, model, timeoutSec }) => api.testProvider(provider, undefined, model, timeoutSec),
    fetchModels: ({ provider, timeoutSec }) => api.fetchModels(provider, undefined, timeoutSec)
  }
}

function provider(kind = 'openai-compatible', baseUrl = 'https://api.example.test/v1') {
  return { id: 'p', name: 'test', kind, baseUrl, models: [{ id: 'm' }], reasoningStyle: 'none' }
}

function options(overrides = {}) {
  return {
    provider: provider(), model: 'm', messages: [{ role: 'user', content: 'q' }],
    reasoningLevel: 'off', temperature: null, maxTokens: 128, timeoutSec: 10,
    onDelta() {}, ...overrides
  }
}

function response(text, { close = true } = {}) {
  let controller
  let cancelled = false
  let closed = false
  const body = new ReadableStream({
    start(c) {
      controller = c
      c.enqueue(new TextEncoder().encode(text))
      if (close) { c.close(); closed = true }
    },
    cancel() { cancelled = true }
  })
  return {
    res: new Response(body),
    get cancelled() { return cancelled },
    close() { if (!cancelled && !closed) { controller.close(); closed = true } }
  }
}

const oaDelta = (text) => 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n'
const antDelta = (text) => 'data: ' + JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text } }) + '\n\n'

test('SSE parses multiline data, CR-only lines and UTF-8 split across chunks', async () => {
  const payload = 'data: {"choices":\rdata: [{"delta":{"content":"多行🙂"}}]}\r\rdata: [DONE]\r\r'
  const bytes = new TextEncoder().encode(payload)
  const body = new ReadableStream({
    start(c) {
      for (const byte of bytes) c.enqueue(Uint8Array.of(byte))
      c.close()
    }
  })
  const { streamChat } = client(async () => new Response(body))
  const deltas = []
  const result = await streamChat(options({ onDelta: (channel, text) => deltas.push([channel, text]) }))
  assert.deepEqual(deltas, [['text', '多行🙂']])
  assert.equal(result.incomplete, false)
})

test('SSE ignores comments and joins only data fields in CRLF events', async () => {
  const fixture = response(': ping\r\nevent: message\r\ndata: {"choices":\r\ndata: [{"delta":{"content":"ok"}}]}\r\n\r\ndata: [DONE]\r\n\r\n')
  const { streamChat } = client(async () => fixture.res)
  const deltas = []
  await streamChat(options({ onDelta: (_, text) => deltas.push(text) }))
  assert.deepEqual(deltas, ['ok'])
})

for (const kind of ['openai-compatible', 'anthropic']) {
  test(kind + ': token limit remains incomplete through terminal markers and EOF', async () => {
    const data = kind === 'anthropic'
      ? antDelta('part') + 'data: {"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"output_tokens":2}}\n\n'
      : oaDelta('part') + 'data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\n' +
        'data: {"choices":[],"usage":{"completion_tokens":2}}\n\n'
    const terminal = kind === 'anthropic' ? 'data: {"type":"message_stop"}\n\n' : 'data: [DONE]\n\n'
    for (const end of [terminal, '']) {
      const { streamChat } = client(async () => response(data + end).res)
      const deltas = []
      const result = await streamChat(options({ provider: provider(kind), onDelta: (_, text) => deltas.push(text) }))
      assert.equal(result.incomplete, true)
      assert.equal(result.usage.completionTokens, 2)
      assert.deepEqual(deltas, ['part'])
    }
  })

  for (const name of ['AbortError', 'TimeoutError']) {
    test(kind + ': ' + name + ' cancels a pending stream read', { timeout: 2000 }, async () => {
      const ctrl = new AbortController()
      const reason = new DOMException('interrupted', name)
      const data = kind === 'anthropic' ? antDelta('part') : oaDelta('part')
      let cancelled = false
      const body = new ReadableStream({
        start(c) { c.enqueue(new TextEncoder().encode(data)) },
        pull() { ctrl.abort(reason) },
        cancel() { cancelled = true }
      }, { highWaterMark: 0 })
      const { streamChat } = client(async () => new Response(body))
      const deltas = []
      await assert.rejects(streamChat(options({
        provider: provider(kind), signal: ctrl.signal,
        onDelta: (_, text) => deltas.push(text)
      })), (error) => name === 'AbortError'
        ? error.name === 'AbortError'
        : error.code === 'TIMEOUT' && error.retryable === false)
      assert.deepEqual(deltas, ['part'])
      assert.equal(cancelled, true)
      assert.equal(body.locked, false)
    })
  }

  test(kind + ': terminal event completes and cancels an open response', async (t) => {
    const data = kind === 'anthropic'
      ? antDelta('ok') + 'data: {"type":"message_stop"}\n\n'
      : oaDelta('ok') + 'data: [DONE]\n\n'
    const fixture = response(data, { close: false })
    t.after(() => fixture.close())
    const { streamChat } = client(async () => fixture.res)
    let timer
    try {
      const result = await Promise.race([
        streamChat(options({ provider: provider(kind) })),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('terminal event kept waiting for EOF')), 200) })
      ])
      assert.equal(result.incomplete, false)
      assert.equal(fixture.cancelled, true)
    } finally { clearTimeout(timer) }
  })

  test(kind + ': ignores buffered data after the terminal event', async () => {
    const data = kind === 'anthropic'
      ? antDelta('ok') + 'data: {"type":"message_stop"}\n\n' + antDelta('late')
      : oaDelta('ok') + 'data: [DONE]\n\n' + oaDelta('late')
    const { streamChat } = client(async () => response(data).res)
    const deltas = []
    await streamChat(options({ provider: provider(kind), onDelta: (_, text) => deltas.push(text) }))
    assert.deepEqual(deltas, ['ok'])
  })

  test(kind + ': abort stops deltas already buffered in the same chunk', async () => {
    const ctrl = new AbortController()
    const data = kind === 'anthropic'
      ? antDelta('first') + antDelta('late')
      : oaDelta('first') + oaDelta('late')
    const { streamChat } = client(async () => response(data).res)
    const deltas = []
    await assert.rejects(streamChat(options({
      provider: provider(kind), signal: ctrl.signal,
      onDelta: (_, text) => { deltas.push(text); ctrl.abort() }
    })), (error) => error.name === 'AbortError')
    assert.deepEqual(deltas, ['first'])
  })

  test(kind + ': malformed JSON fails instead of dropping part of the answer', async () => {
    const terminal = kind === 'anthropic' ? '{"type":"message_stop"}' : '[DONE]'
    const { streamChat } = client(async () => response('data: {broken}\n\ndata: ' + terminal + '\n\n').res)
    await assert.rejects(streamChat(options({ provider: provider(kind) })), /Invalid streaming response/)
  })

  test(kind + ': no-output EOF is retryable; partial EOF remains incomplete', async () => {
    const empty = client(async () => response(': keepalive\n\n').res)
    await assert.rejects(empty.streamChat(options({ provider: provider(kind) })),
      (error) => error.code === 'NETWORK_ERROR' && error.retryable === true)
    const partial = client(async () => response(kind === 'anthropic' ? antDelta('part') : oaDelta('part')).res)
    const result = await partial.streamChat(options({ provider: provider(kind) }))
    assert.equal(result.incomplete, true)
  })

  test(kind + ': in-band overload errors retain retry classification', async () => {
    const data = kind === 'anthropic'
      ? { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }
      : { error: { code: 'rate_limit_exceeded', message: 'Too many requests' } }
    const { streamChat } = client(async () => response('data: ' + JSON.stringify(data) + '\n\n').res)
    await assert.rejects(streamChat(options({ provider: provider(kind) })),
      (error) => error.retryable === true && error.code === (kind === 'anthropic' ? 'UPSTREAM_UNAVAILABLE' : 'RATE_LIMITED'))
  })
}

test('OpenAI abort between reasoning and text prevents the text callback', async () => {
  const ctrl = new AbortController()
  const data = { choices: [{ delta: { reasoning_content: 'thinking', content: 'late' } }] }
  const { streamChat } = client(async () => response('data: ' + JSON.stringify(data) + '\n\n').res)
  const deltas = []
  await assert.rejects(streamChat(options({ signal: ctrl.signal, onDelta: (channel, text) => {
    deltas.push([channel, text]); ctrl.abort()
  } })), (error) => error.name === 'AbortError')
  assert.deepEqual(deltas, [['reasoning', 'thinking']])
})

test('pending unterminated SSE events cannot turn truncation into success', async () => {
  const { streamChat } = client(async () => response(oaDelta('part') + 'data: [DONE]').res)
  const result = await streamChat(options())
  assert.equal(result.incomplete, true)
})

for (const method of ['requestStream', 'postJson']) {
  for (const name of ['AbortError', 'TimeoutError']) {
    test(method + ': body-read ' + name + ' overrides the HTTP status', async () => {
      const ctrl = new AbortController()
      const reason = new DOMException('interrupted', name)
      const { [method]: request } = client(async () => ({
        ok: false, status: 503,
        async text() { ctrl.abort(reason); throw reason }
      }))
      await assert.rejects(request('https://api.example.test/v1', {}, {}, ctrl.signal),
        (error) => name === 'AbortError'
          ? error.name === 'AbortError'
          : error.code === 'TIMEOUT' && error.retryable !== true)
    })
  }
}

test('fractional timeout seconds are converted to integer milliseconds', () => {
  const { combineSignals } = client(async () => {})
  assert.doesNotThrow(() => combineSignals(undefined, 5.0001))
})

test('stream network errors retain the local provider context', async () => {
  const { streamChat } = client(async () => new Response(new ReadableStream({
    start(c) { c.error(new Error('fetch failed')) }
  })))
  await assert.rejects(streamChat(options({ provider: provider('openai-compatible', 'http://localhost:11434/v1') })),
    (error) => error.code === 'LOCAL_SERVER_OFFLINE' && error.retryable === false)
})

test('Chromium connection refusal gives the same diagnosis in a query and in setup', async () => {
  const api = client(async () => { throw new Error('net::ERR_CONNECTION_REFUSED') })
  for (const [base, code] of [['http://127.0.0.1:11434/v1', 'LOCAL_SERVER_OFFLINE'], ['https://example.test', 'NETWORK_ERROR']]) {
    const target = provider('openai-compatible', base)
    await assert.rejects(api.streamChat(options({ provider: target })),
      error => error.code === code && error.retryable === (code === 'NETWORK_ERROR'))
    assert.equal((await api.testProvider({ provider: target, model: 'm' })).message, code)
    assert.equal((await api.fetchModels({ provider: target })).message, code)
  }
})

test('setup classifies API failures like chat and keeps details of unknown errors', async () => {
  for (const [status, code, expected] of [
    [401, 'invalid_api_key', 'AUTH_FAILED'],
    [429, 'rate_limit_exceeded', 'RATE_LIMITED'],
    [400, 'invalid_request_error', 'This model requires a different endpoint'],
    [200, 'insufficient_quota', 'INSUFFICIENT_QUOTA']
  ]) {
    const api = client(async () => Response.json({
      error: { message: 'This model requires a different endpoint', code }
    }, { status }))
    const target = provider()
    await assert.rejects(api.streamChat(options()), error => (error.code ?? error.message) === expected)
    assert.equal((await api.testProvider({ provider: target, model: 'm' })).message, expected)
    assert.equal((await api.fetchModels({ provider: target })).message, expected)
  }
})

test('request endpoints can share a base URL configured as a full endpoint', () => {
  const { openaiUrl, anthropicUrl } = client(async () => {})
  assert.equal(openaiUrl('https://api.example.test/v1/chat/completions/', 'models'), 'https://api.example.test/v1/models')
  assert.equal(openaiUrl('https://api.example.test/v1/models', 'chat/completions'), 'https://api.example.test/v1/chat/completions')
  assert.equal(anthropicUrl('https://api.example.test/v1/messages', 'models'), 'https://api.example.test/v1/models')
  assert.equal(anthropicUrl('https://api.example.test/v1/models', 'messages'), 'https://api.example.test/v1/messages')
})

test('OpenAI token field detection uses the URL host, not text in a gateway path', () => {
  const { maxTokensField } = client(async () => {})
  assert.equal(maxTokensField(provider('openai-compatible', 'https://gateway.example.test/api.openai.com/v1'), 128).max_tokens, 128)
  assert.equal(maxTokensField(provider('openai-compatible', 'https://api.openai.com/v1'), 128).max_completion_tokens, 128)
})

test('HTTP client errors are never retried merely because the message mentions a network', () => {
  const { classifyAIError } = loadSource('src/main/ai/errors.ts')
  const result = classifyAIError(400, 'Model network-demo is not supported', 'https://api.example.test/v1')
  assert.equal(result.retryable, false)
})

for (const kind of ['openai-compatible', 'anthropic']) {
  test(kind + ': provider test rejects HTTP 200 API errors and invalid envelopes', async () => {
    for (const payload of [{ error: { message: 'bad model' } }, {}]) {
      const { testProvider } = client(async () => Response.json(payload))
      const result = await testProvider({ provider: provider(kind), model: 'm', timeoutSec: 10 })
      assert.equal(result.ok, false)
      if (payload.error) assert.match(result.message, /bad model/)
    }
  })

  test(kind + ': provider test still accepts text, reasoning and an empty valid response', async () => {
    const replies = kind === 'anthropic'
      ? [{ content: [{ type: 'text', text: 'ok' }] }, { content: [{ type: 'thinking', thinking: 'hmm' }] }, { content: [] }]
      : [{ choices: [{ message: { content: 'ok' } }] }, { choices: [{ message: { reasoning_content: 'hmm' } }] }, { choices: [{ message: { content: '' } }] }]
    for (const [index, payload] of replies.entries()) {
      const { testProvider } = client(async () => Response.json(payload))
      const result = await testProvider({ provider: provider(kind), model: 'm', timeoutSec: 10 })
      assert.equal(result.ok, true)
      assert.equal(result.sample, ['ok', 'hmm', ''][index])
    }
  })
}

test('fetchModels rejects HTTP 200 API errors and invalid envelopes, preserves a valid empty list', async () => {
  for (const payload of [{ error: { message: 'invalid endpoint' } }, {}]) {
    const { fetchModels } = client(async () => Response.json(payload))
    const result = await fetchModels({ provider: provider(), timeoutSec: 10 })
    assert.equal(result.ok, false)
  }
  const { fetchModels } = client(async () => Response.json({ data: [] }))
  assert.equal((await fetchModels({ provider: provider(), timeoutSec: 10 })).ok, true)
})

for (const method of ['testProvider', 'fetchModels']) {
  test(method + ': timeout during successful response body reading is reported as timeout', async () => {
    const ctrl = new AbortController()
    const { [method]: invoke } = client(async () => ({
      ok: true,
      async json() { ctrl.abort(new DOMException('expired', 'TimeoutError')); throw new DOMException('body aborted', 'AbortError') }
    }), { AbortSignal: { timeout: () => ctrl.signal } })
    const result = await invoke({ provider: provider(), model: 'm', timeoutSec: 10 })
    assert.equal(result.ok, false)
    assert.equal(result.message, 'request timed out')
  })
}

test('fetchModels keeps the timeout reason when reading an HTTP error body', async () => {
  const ctrl = new AbortController()
  const { fetchModels } = client(async () => ({
    ok: false, status: 503,
    async text() { ctrl.abort(new DOMException('expired', 'TimeoutError')); throw new DOMException('body aborted', 'AbortError') }
  }), { AbortSignal: { timeout: () => ctrl.signal } })
  const result = await fetchModels({ provider: provider(), timeoutSec: 10 })
  assert.equal(result.message, 'request timed out')
})

for (const method of ['requestStream', 'postJson']) {
  test(method + ': quota exhaustion on HTTP 429 cannot trigger an automatic retry', async () => {
    const { [method]: request } = client(async () => Response.json({
      error: { code: 'insufficient_quota', message: 'You exceeded your current quota' }
    }, { status: 429 }))
    await assert.rejects(request('https://api.example.test/v1', {}, {}, new AbortController().signal),
      (error) => error.code === 'INSUFFICIENT_QUOTA' && error.retryable === false)
  })
}

test('Anthropic full endpoints without a version prefix keep their explicit path', () => {
  const { anthropicUrl } = client(async () => {})
  assert.equal(anthropicUrl('https://gateway.example.test/messages', 'messages'), 'https://gateway.example.test/messages')
  assert.equal(anthropicUrl('https://gateway.example.test/messages', 'models'), 'https://gateway.example.test/models')
})

test('Anthropic empty deltas do not disable the no-output retry', async () => {
  const { streamChat } = client(async () => response(antDelta('')).res)
  await assert.rejects(streamChat(options({ provider: provider('anthropic') })),
    (error) => error.code === 'NETWORK_ERROR' && error.retryable === true)
})

test('OpenAI gateways returning one JSON answer preserve its text and usage', async () => {
  const body = JSON.stringify({
    choices: [{ message: { role: 'assistant', content: '完整回答' }, finish_reason: 'stop' }],
    usage: { completion_tokens: 4 }
  }, null, 2)
  const { streamChat } = client(async () => new Response(body, { headers: { 'Content-Type': 'application/json; charset=utf-8' } }))
  const deltas = []
  const result = await streamChat(options({ onDelta: (channel, text) => deltas.push([channel, text]) }))
  assert.deepEqual(deltas, [['text', '完整回答']])
  assert.equal(result.usage.completionTokens, 4)
  assert.equal(result.incomplete, false)
})

test('Anthropic gateways returning one JSON message preserve block order, usage and truncation', async () => {
  for (const stop_reason of ['end_turn', 'max_tokens']) {
    const { streamChat } = client(async () => Response.json({
      type: 'message', stop_reason, usage: { input_tokens: 7, output_tokens: 4 },
      content: [{ type: 'thinking', thinking: '推理' }, { type: 'text', text: '第一段' }, { type: 'text', text: '第二段' }]
    }))
    const deltas = []
    const result = await streamChat(options({ provider: provider('anthropic'), onDelta: (channel, text) => deltas.push([channel, text]) }))
    assert.deepEqual(deltas, [['reasoning', '推理'], ['text', '第一段'], ['text', '第二段']])
    assert.equal(result.usage.promptTokens, 7)
    assert.equal(result.usage.completionTokens, 4)
    assert.equal(result.incomplete, stop_reason === 'max_tokens')
  }
})

for (const kind of ['openai-compatible', 'anthropic']) {
  test(kind + ': HTTP 200 JSON quota errors do not trigger a network retry', async () => {
    const { streamChat } = client(async () => Response.json({ error: { code: 'insufficient_quota', message: 'Quota exhausted' } }))
    await assert.rejects(streamChat(options({ provider: provider(kind) })),
      err => err.code === 'INSUFFICIENT_QUOTA' && err.retryable === false)
  })
}

test('SSE mislabeled as JSON still streams and can be stopped before EOF', { timeout: 2000 }, async (t) => {
  const fixture = response(oaDelta('first'), { close: false })
  t.after(() => fixture.close())
  fixture.res.headers.set('Content-Type', 'application/json')
  const { streamChat } = client(async () => fixture.res)
  const ctrl = new AbortController()
  const deltas = []
  await assert.rejects(streamChat(options({
    signal: ctrl.signal, onDelta: (_, text) => { deltas.push(text); ctrl.abort() }
  })), err => err.name === 'AbortError')
  assert.deepEqual(deltas, ['first'])
  assert.equal(fixture.cancelled, true)
})

test('a connection test reports an explicit failed generation even on HTTP 200', async () => {
  for (const [reason, code] of [['content_filter', 'CONTENT_FILTERED'], ['error', 'UPSTREAM_UNAVAILABLE']]) {
    const payload = { choices: [{ message: { content: null }, finish_reason: reason }] }
    const { testProvider } = client(async () => Response.json(payload))
    const result = await testProvider({ provider: provider(), model: 'm' })
    assert.equal(result.ok, false)
    assert.equal(result.message, code)
  }
})

test('failed generations cannot become successful when followed by DONE', async () => {
  for (const [reason, code] of [['content_filter', 'CONTENT_FILTERED'], ['error', 'UPSTREAM_UNAVAILABLE']]) {
    const data = oaDelta('unfinished') + 'data: {"choices":[{"finish_reason":"' + reason + '"}]}\n\ndata: [DONE]\n\n'
    const { streamChat } = client(async () => response(data).res)
    const deltas = []
    await assert.rejects(streamChat(options({ onDelta: (_, text) => deltas.push(text) })), error => error.code === code)
    assert.deepEqual(deltas, ['unfinished'])
  }
})

test('OpenAI preserves usage after finish_reason and before DONE', async () => {
  const data = oaDelta('ok') + 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n' +
    'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}\n\n' +
    'data: [DONE]\n\n'
  const { streamChat } = client(async () => response(data).res)
  const result = await streamChat(options())
  assert.equal(result.usage.totalTokens, 5)
  assert.equal(result.incomplete, false)
})

test('Anthropic preserves usage before message_stop', async () => {
  const data = 'data: {"type":"message_start","message":{"usage":{"input_tokens":3}}}\n\n' + antDelta('ok') +
    'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n' +
    'data: {"type":"message_stop"}\n\n'
  const { streamChat } = client(async () => response(data).res)
  const result = await streamChat(options({ provider: provider('anthropic') }))
  assert.equal(result.usage.promptTokens, 3)
  assert.equal(result.usage.completionTokens, 2)
})

test('SSE preserves CRLF and UTF-8 for every two-chunk split', async () => {
  const { readSSE } = client(async () => {})
  const bytes = new TextEncoder().encode(': ping\r\ndata: 第一行🙂\r\ndata: second\r\n\r\ndata: [DONE]\r\n\r\n')
  for (let split = 1; split < bytes.length; split++) {
    const body = new ReadableStream({
      start(c) { c.enqueue(bytes.slice(0, split)); c.enqueue(bytes.slice(split)); c.close() }
    })
    const events = []
    for await (const data of readSSE(new Response(body), new AbortController().signal)) events.push(data)
    assert.deepEqual(events, ['第一行🙂\nsecond', '[DONE]'], 'split at byte ' + split)
  }
})

for (const kind of ['openai-compatible', 'anthropic']) {
  test(kind + ': timeout between buffered events stops output and remains non-retryable', async () => {
    const ctrl = new AbortController()
    const data = kind === 'anthropic' ? antDelta('first') + antDelta('late') : oaDelta('first') + oaDelta('late')
    const { streamChat } = client(async () => response(data).res)
    const deltas = []
    await assert.rejects(streamChat(options({
      provider: provider(kind), signal: ctrl.signal,
      onDelta: (_, text) => { deltas.push(text); ctrl.abort(new DOMException('expired', 'TimeoutError')) }
    })), (error) => error.code === 'TIMEOUT' && error.retryable === false)
    assert.deepEqual(deltas, ['first'])
  })

  test(kind + ': JSON primitives and arrays are protocol failures', async () => {
    for (const data of ['null', '[]', 'true', '"text"']) {
      const { streamChat } = client(async () => response('data: ' + data + '\n\n').res)
      await assert.rejects(streamChat(options({ provider: provider(kind) })), /Invalid streaming response/)
    }
  })
}

test('Anthropic missing error detail remains an API error instead of throwing TypeError', async () => {
  const { streamChat } = client(async () => response('data: {"type":"error"}\n\n').res)
  await assert.rejects(streamChat(options({ provider: provider('anthropic') })),
    (error) => error.name === 'AIError' && error.message === 'API error')
})

test('request URL defaults and request parameters retain their existing behavior', async () => {
  let request
  const { streamChat, openaiUrl, anthropicUrl } = client(async (url, init) => {
    request = { url, body: JSON.parse(init.body) }
    return response('data: [DONE]\n\n').res
  })
  assert.equal(openaiUrl(' https://api.example.test/v1/ ', 'models'), 'https://api.example.test/v1/models')
  assert.equal(anthropicUrl('https://api.example.test', 'models'), 'https://api.example.test/v1/models')
  assert.equal(anthropicUrl('https://api.example.test/v1/', 'messages'), 'https://api.example.test/v1/messages')
  await streamChat(options({ temperature: 0.5, maxTokens: 256 }))
  assert.equal(request.url, 'https://api.example.test/v1/chat/completions')
  assert.equal(request.body.model, 'm')
  assert.equal(request.body.max_tokens, 256)
  assert.equal(request.body.temperature, 0.5)
  assert.deepEqual(request.body.messages, [{ role: 'user', content: 'q' }])
})

test('QuerySession retries a no-output disconnect once and never retries partial output (credential boundary stubbed)', async () => {
  const local = provider('openai-compatible', 'http://localhost:11434/v1')
  const store = { getApiKey: () => undefined, get: () => ({
    providers: [local], activeProviderId: 'p', activeModelId: 'm',
    prompts: [], reasoningLevel: 'off', temperature: null, maxTokens: 128,
    requestTimeoutSec: 10, historyEnabled: false
  }) }
  for (const partial of [false, true]) {
    let attempts = 0
    const ai = client(async () => {
      attempts++
      if (attempts === 1) return response(partial ? oaDelta('part') : ': keepalive\n\n').res
      return response(oaDelta('recovered') + 'data: [DONE]\n\n').res
    })
    const events = []
    const { QuerySession } = loadSource('src/main/services/session.ts', {
      '../ai/client': ai, '../utils/fs': { sleep: async () => {} }
    })
    const session = new QuerySession({ store, history: {}, emit: (event) => events.push(event) }, { text: 'q', source: 'none' })
    await session.start()
    assert.equal(attempts, partial ? 1 : 2)
    assert.equal(events.at(-1).type, 'done')
    assert.equal(events.at(-1).incomplete, partial)
    assert.equal(events.filter((event) => event.type === 'delta').map((event) => event.delta).join(''), partial ? 'part' : 'recovered')
  }
})

test('QuerySession retries a structured in-band overload once, preserves quota errors (credential boundary stubbed)', async () => {
  const local = provider('openai-compatible', 'http://localhost:11434/v1')
  const store = { getApiKey: () => undefined, get: () => ({
    providers: [local], activeProviderId: 'p', activeModelId: 'm',
    prompts: [], reasoningLevel: 'off', temperature: null, maxTokens: 128,
    requestTimeoutSec: 10, historyEnabled: false
  }) }
  for (const quota of [false, true]) {
    let attempts = 0
    const ai = client(async () => {
      attempts++
      if (attempts === 1) return response('data: ' + JSON.stringify({ error: {
        code: quota ? 'insufficient_quota' : 'server_error', message: 'unavailable'
      } }) + '\n\n').res
      return response(oaDelta('recovered') + 'data: [DONE]\n\n').res
    })
    const events = []
    const { QuerySession } = loadSource('src/main/services/session.ts', {
      '../ai/client': ai, '../utils/fs': { sleep: async () => {} }
    }, { console: { ...console, error() {} } })
    const session = new QuerySession({ store, history: {}, emit: (event) => events.push(event) }, { text: 'q', source: 'none' })
    await session.start()
    assert.equal(attempts, quota ? 1 : 2)
    assert.equal(events.at(-1).type, quota ? 'error' : 'done')
    if (quota) assert.equal(events.at(-1).message, 'INSUFFICIENT_QUOTA')
  }
})

test('OpenAI streaming requests usage only from exact supported hosts', async () => {
  const hosts = ['api.openai.com', 'api.deepseek.com', 'generativelanguage.googleapis.com', 'openrouter.ai',
    'api.moonshot.cn', 'open.bigmodel.cn', 'api.siliconflow.cn', 'api.x.ai']
  const { streamChat } = client(async (url, init) => {
    const body = JSON.parse(init.body)
    if (hosts.includes(new URL(url).host)) assert.deepEqual(body.stream_options, { include_usage: true })
    else assert.equal('stream_options' in body, false)
    return response('data: [DONE]\n\n').res
  })
  for (const host of [...hosts, 'api.openai.com.example.test', 'gateway.test', 'proxy.api.x.ai']) {
    await streamChat(options({ provider: provider('openai-compatible', 'https://' + host + '/v1') }))
  }
})

test('Anthropic combines cached prompt tokens with cumulative output for SSE and JSON', async () => {
  const usage = { input_tokens: 3, cache_read_input_tokens: 5, cache_creation_input_tokens: 7, output_tokens: 1 }
  const start = { type: 'message_start', message: { usage } }
  const delta = { type: 'message_delta', usage: { output_tokens: 4 }, delta: { stop_reason: 'end_turn' } }
  const stream = [start, delta, { type: 'message_stop' }].map(e => 'data: ' + JSON.stringify(e) + '\n\n').join('')
  const full = { type: 'message', content: [], stop_reason: 'end_turn', usage: { ...usage, output_tokens: 4 } }
  for (const data of [stream, JSON.stringify(full)]) {
    const { streamChat } = client(async () => response(data).res)
    const result = await streamChat(options({ provider: provider('anthropic') }))
    assert.deepEqual({ ...result.usage }, { promptTokens: 15, completionTokens: 4, totalTokens: 19 })
  }
})

test('Anthropic totals partial usage including zero and leaves missing totals unset', async () => {
  for (const [usage, total] of [[{ input_tokens: 0 }, 0], [{ output_tokens: 7 }, 7], [{}, undefined]]) {
    const data = JSON.stringify({ type: 'message', content: [], stop_reason: 'end_turn', usage })
    const { streamChat } = client(async () => response(data).res)
    const result = await streamChat(options({ provider: provider('anthropic') }))
    assert.equal(result.usage.totalTokens, total)
  }
})
