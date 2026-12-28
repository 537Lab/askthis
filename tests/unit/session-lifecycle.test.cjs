const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { loadSource } = require('./load-source.cjs')

class FakeAIError extends Error {
  constructor(code, retryable = false) {
    super(code)
    this.code = code
    this.retryable = retryable
  }
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function plain(value) {
  return JSON.parse(JSON.stringify(value))
}

function harness(stream, {
  sleep = async () => {},
  entry,
  history,
  historyEnabled = true,
  selectionMode = 'auto',
  capture = { text: 'Q1', source: 'selection' }
} = {}) {
  const config = {
    selectionMode,
    providers: [{ id: 'local', baseUrl: 'http://127.0.0.1:8080/v1' }],
    activeProviderId: 'local',
    activeModelId: 'model',
    prompts: [
      { id: 'p1', name: 'Prompt 1', system: 'SYS1', template: 'T1:{{text}}' },
      { id: 'p2', name: 'Prompt 2', system: 'SYS2', template: 'T2:{{text}}' }
    ],
    activePromptId: 'p1',
    reasoningLevel: 'off',
    temperature: null,
    maxTokens: 256,
    requestTimeoutSec: 10,
    historyEnabled,
    historyLimit: 20
  }
  const requests = [], events = [], writes = []
  const { QuerySession } = loadSource('src/main/services/session.ts', {
    '../ai/client': {
      AIError: FakeAIError,
      streamChat: (opts) => {
        requests.push({ ...opts, messages: plain(opts.messages) })
        return stream(opts, requests.length)
      }
    },
    'node:timers/promises': { setTimeout: sleep }
  }, {
    console: { ...console, error() {} }
  })
  const deps = {
    store: { get: () => config, getApiKey: () => undefined },
    history: { upsertBySession: (record, limit) => {
      writes.push(plain(record))
      history?.upsertBySession(record, limit)
    } },
    emit: (event) => events.push(plain(event))
  }
  const session = entry
    ? QuerySession.fromHistory(deps, entry)
    : new QuerySession(deps, capture)
  return { session, config, requests, events, writes }
}

const firstExchange = [
  { role: 'user', content: 'T1:Q1' },
  { role: 'assistant', content: 'A1' }
]

function chat(request) {
  return request.messages.filter((message) => message.role !== 'system')
}

test('retrying a failed follow-up retains its question, preceding answer and history slot', async (t) => {
  for (const failure of ['stream', 'provider', 'model', 'key']) {
    await t.test(failure, async () => {
      let failFollowUp = true
      const h = harness(async (opts, call) => {
        if (call > 1 && failFollowUp) throw new FakeAIError('NETWORK_ERROR')
        opts.onDelta('text', call === 1 ? 'A1' : 'A2')
        return {}
      })
      await h.session.start()
      if (failure === 'provider') h.config.activeProviderId = 'missing'
      if (failure === 'model') h.config.activeModelId = ''
      if (failure === 'key') h.config.providers[0].baseUrl = 'https://example.invalid/v1'
      await h.session.submit('Q2')
      assert.equal(h.events.at(-1).type, 'error')
      h.config.activeProviderId = 'local'
      h.config.activeModelId = 'model'
      h.config.providers[0].baseUrl = 'http://127.0.0.1:8080/v1'
      failFollowUp = false
      await h.session.regenerate()
      assert.deepEqual(chat(h.requests.at(-1)), [...firstExchange, { role: 'user', content: 'Q2' }])
      assert.deepEqual(h.writes.at(-1).turns, [{ q: 'Q1', a: 'A1' }, { q: 'Q2', a: 'A2' }])
    })
  }
})

test('requery after a failed follow-up uses the latest question with the new system prompt', async () => {
  const h = harness(async (opts, call) => {
    if (call === 2) throw new FakeAIError('NETWORK_ERROR')
    opts.onDelta('text', call === 1 ? 'A1' : 'A2')
    return {}
  })
  await h.session.start()
  await h.session.submit('Q2')
  h.config.activePromptId = 'p2'
  await h.session.requeryWithCurrentConfig()
  const { FOLLOW_UP_RULE } = loadSource('src/shared/defaults.ts')
  assert.deepEqual(h.requests.at(-1).messages, [
    { role: 'system', content: `SYS2\n\n${FOLLOW_UP_RULE}` }, ...firstExchange, { role: 'user', content: 'Q2' }
  ])
  assert.deepEqual(h.writes.at(-1).turns, [{ q: 'Q1', a: 'A1' }, { q: 'Q2', a: 'A2' }])
})

test('explicit preset selection wraps only the current follow-up, once, even on retry or restore', async () => {
  const stream = async (opts, call) => { opts.onDelta('text', 'A' + call); return {} }
  const h = harness(stream)
  h.config.prompts[1].system = ''
  await h.session.start()
  await h.session.submit('Q2')
  assert.deepEqual(chat(h.requests[1]), [...firstExchange, { role: 'user', content: 'Q2' }])

  h.config.activePromptId = 'p2'
  await h.session.requeryWithCurrentConfig(true)
  const expected = [...firstExchange, { role: 'user', content: 'T2:Q2' }]
  assert.deepEqual(h.requests[2].messages, expected)
  await h.session.requeryWithCurrentConfig(true)
  assert.deepEqual(h.requests[3].messages, expected)
  assert.deepEqual(h.writes.at(-1).turns, [{ q: 'Q1', a: 'A1' }, { q: 'Q2', a: 'A4' }])
  const restored = harness(stream, { entry: h.writes.at(-1) })
  await restored.session.regenerate()
  assert.deepEqual(chat(restored.requests[0]), expected)
  await restored.session.submit('Q3')
  assert.deepEqual(chat(restored.requests[1]), [...expected, { role: 'assistant', content: 'A1' }, { role: 'user', content: 'Q3' }])
})

test('failed regenerations preserve context for a new follow-up and retry the same history slot', async (t) => {
  for (const action of ['follow-up', 'retry']) {
    await t.test(action, async () => {
      const h = harness(async (opts, call) => {
        if (call === 2 || call === 3) throw new FakeAIError('NETWORK_ERROR')
        opts.onDelta('text', call === 1 ? 'A1' : 'new answer')
        return {}
      })
      await h.session.start()
      await h.session.regenerate()
      await h.session.regenerate()
      if (action === 'follow-up') {
        await h.session.submit('Q2')
        assert.deepEqual(chat(h.requests.at(-1)), [...firstExchange, { role: 'user', content: 'Q2' }])
        assert.deepEqual(h.writes.at(-1).turns, [{ q: 'Q1', a: 'A1' }, { q: 'Q2', a: 'new answer' }])
      } else {
        await h.session.regenerate()
        assert.deepEqual(chat(h.requests.at(-1)), [{ role: 'user', content: 'T1:Q1' }])
        assert.deepEqual(h.writes.at(-1).turns, [{ q: 'Q1', a: 'new answer' }])
      }
    })
  }
})

test('cancelling during automatic retry delay ends the request and retains the follow-up for retry', async () => {
  const wait = deferred(), sleeping = deferred()
  const h = harness(async (opts, call) => {
    if (call === 2) throw new FakeAIError('UPSTREAM_UNAVAILABLE', true)
    opts.onDelta('text', call === 1 ? 'A1' : 'A2')
    return {}
  }, { sleep: () => { sleeping.resolve(); return wait.promise } })
  await h.session.start()
  const pending = h.session.submit('Q2')
  await sleeping.promise
  h.session.stop()
  wait.resolve()
  await pending
  assert.equal(h.requests.length, 2, 'cancel must prevent the automatic second attempt')
  assert.equal(h.events.at(-1).type, 'aborted')
  assert.equal(h.events.filter((event) => event.requestId === 'r2' && ['done', 'error', 'aborted'].includes(event.type)).length, 1)
  await h.session.regenerate()
  assert.deepEqual(chat(h.requests.at(-1)), [...firstExchange, { role: 'user', content: 'Q2' }])
  assert.deepEqual(h.writes.at(-1).turns, [{ q: 'Q1', a: 'A1' }, { q: 'Q2', a: 'A2' }])
})

test('cancel suppresses buffered deltas and completion even when a stream resolves normally', async () => {
  const finish = deferred()
  let active
  const h = harness(async (opts, call) => {
    if (call === 2) { active = opts; return finish.promise }
    opts.onDelta('text', call === 1 ? 'A1' : 'A2')
    return {}
  })
  await h.session.start()
  const pending = h.session.submit('Q2')
  h.session.stop()
  active.onDelta('text', 'late answer')
  finish.resolve({})
  await pending
  assert.deepEqual(h.events.filter((event) => event.requestId === 'r2').map((event) => event.type), ['start', 'aborted'])
  assert.equal(h.writes.length, 1)
  await h.session.regenerate()
  assert.deepEqual(chat(h.requests.at(-1)), [...firstExchange, { role: 'user', content: 'Q2' }])
})

test('requery after cancelling a streamed follow-up keeps the prior completed turn', async () => {
  const finish = deferred()
  const h = harness(async (opts, call) => {
    if (call === 2) {
      opts.onDelta('text', 'partial')
      return finish.promise
    }
    opts.onDelta('text', call === 1 ? 'A1' : 'A2')
    return {}
  })
  await h.session.start()
  const pending = h.session.submit('Q2')
  h.session.stop()
  const aborted = new Error('aborted')
  aborted.name = 'AbortError'
  finish.reject(aborted)
  await pending
  h.config.activePromptId = 'p2'
  await h.session.requeryWithCurrentConfig()
  const { FOLLOW_UP_RULE } = loadSource('src/shared/defaults.ts')
  assert.deepEqual(h.requests.at(-1).messages, [
    { role: 'system', content: `SYS2\n\n${FOLLOW_UP_RULE}` }, ...firstExchange, { role: 'user', content: 'Q2' }
  ])
  assert.deepEqual(h.writes.at(-1).turns, [{ q: 'Q1', a: 'A1' }, { q: 'Q2', a: 'A2' }])
})

test('a superseding request aborts the old stream even if new configuration is invalid', async () => {
  const finish = deferred()
  let active
  const h = harness(async (opts) => { active = opts; return finish.promise })
  const pending = h.session.start()
  h.config.activeModelId = ''
  await h.session.requeryWithCurrentConfig()
  assert.equal(active.signal.aborted, true)
  active.onDelta('text', 'stale')
  finish.resolve({})
  await pending
  assert.deepEqual(h.events.map((event) => event.type), ['start', 'error'])
  assert.equal(h.writes.length, 0)
})

test('superseded responses cannot change the current context, output or history', async (t) => {
  for (const settlement of ['resolve', 'reject']) {
    await t.test(settlement, async () => {
      const finish = deferred()
      let active
      const h = harness(async (opts, call) => {
        if (call === 2) { active = opts; return finish.promise }
        opts.onDelta('text', call === 1 ? 'A1' : call === 3 ? 'A2' : 'A3')
        return {}
      })
      await h.session.start()
      const pending = h.session.submit('Q2')
      h.config.activePromptId = 'p2'
      await h.session.requeryWithCurrentConfig()
      active.onDelta('text', 'stale')
      if (settlement === 'resolve') finish.resolve({})
      else finish.reject(new FakeAIError('NETWORK_ERROR'))
      await pending
      await h.session.submit('Q3')
      assert.deepEqual(chat(h.requests.at(-1)), [
        ...firstExchange, { role: 'user', content: 'Q2' }, { role: 'assistant', content: 'A2' }, { role: 'user', content: 'Q3' }
      ])
      assert.equal(h.events.some((event) => event.type === 'delta' && event.delta === 'stale'), false)
      assert.deepEqual(h.writes.at(-1).turns, [{ q: 'Q1', a: 'A1' }, { q: 'Q2', a: 'A2' }, { q: 'Q3', a: 'A3' }])
    })
  }
})

test('regenerating a turn answered with history disabled preserves the preceding saved turn', async () => {
  const h = harness(async (opts, call) => { opts.onDelta('text', 'A' + call); return {} })
  await h.session.start()
  h.config.historyEnabled = false
  await h.session.submit('Q2')
  assert.equal(h.writes.length, 1)
  h.config.historyEnabled = true
  await h.session.regenerate()
  assert.deepEqual(h.writes.at(-1).turns, [{ q: 'Q1', a: 'A1' }, { q: 'Q2', a: 'A3' }])
  assert.deepEqual(chat(h.requests.at(-1)), [...firstExchange, { role: 'user', content: 'Q2' }])
})

test('turns answered while history is disabled are not backfilled by a later follow-up', async () => {
  const h = harness(async (opts, call) => { opts.onDelta('text', 'A' + call); return {} })
  await h.session.start()
  h.config.historyEnabled = false
  await h.session.submit('Q2')
  h.config.historyEnabled = true
  await h.session.submit('Q3')
  assert.deepEqual(h.writes.at(-1).turns, [{ q: 'Q1', a: 'A1' }, { q: 'Q3', a: 'A3' }])
  assert.deepEqual(chat(h.requests.at(-1)), [
    ...firstExchange, { role: 'user', content: 'Q2' }, { role: 'assistant', content: 'A2' }, { role: 'user', content: 'Q3' }
  ])
})

test('a new question after a failed initial question does not become the initial prompt on requery', async () => {
  const h = harness(async (opts, call) => {
    if (call === 1 || call === 2) throw new FakeAIError('NETWORK_ERROR')
    opts.onDelta('text', 'A2')
    return {}
  })
  await h.session.start()
  await h.session.submit('Q2')
  h.config.activePromptId = 'p2'
  await h.session.requeryWithCurrentConfig()
  assert.deepEqual(h.requests.at(-1).messages, [{ role: 'system', content: 'SYS2' }, { role: 'user', content: 'Q2' }])
  assert.deepEqual(h.writes.at(-1).turns, [{ q: 'Q2', a: 'A2' }])
})

test('regenerating an empty or reasoning-only follow-up does not overwrite the previous history turn', async (t) => {
  for (const reasoning of ['', 'thinking']) {
    await t.test(reasoning || 'empty', async () => {
      const h = harness(async (opts, call) => {
        if (call === 2) { if (reasoning) opts.onDelta('reasoning', reasoning) }
        else opts.onDelta('text', call === 1 ? 'A1' : 'A2')
        return {}
      })
      await h.session.start()
      await h.session.submit('Q2')
      await h.session.regenerate()
      assert.deepEqual(h.writes.at(-1).turns, [{ q: 'Q1', a: 'A1' }, { q: 'Q2', a: 'A2' }])
      assert.deepEqual(chat(h.requests.at(-1)), [...firstExchange, { role: 'user', content: 'Q2' }])
    })
  }
})

test('restored sessions can regenerate the last turn, fail, retry and continue without losing earlier turns', async () => {
  const entry = {
    id: 'history', sessionId: 'session', ts: 1, source: 'selection', question: 'Q1', answer: 'A2', model: 'model',
    turns: [{ q: 'Q1', a: 'A1' }, { q: 'Q2', a: 'A2' }]
  }
  const h = harness(async (opts, call) => {
    if (call === 1) throw new FakeAIError('NETWORK_ERROR')
    opts.onDelta('text', call === 2 ? 'replacement' : 'A3')
    return {}
  }, { entry })
  await h.session.regenerate()
  await h.session.regenerate()
  assert.deepEqual(chat(h.requests[1]), [
    { role: 'user', content: 'Q1' }, { role: 'assistant', content: 'A1' }, { role: 'user', content: 'Q2' }
  ])
  assert.equal(h.writes.at(-1).sessionId, 'session')
  assert.deepEqual(h.writes.at(-1).turns, [{ q: 'Q1', a: 'A1' }, { q: 'Q2', a: 'replacement' }])
  await h.session.submit('Q3')
  assert.deepEqual(h.writes.at(-1).turns, [{ q: 'Q1', a: 'A1' }, { q: 'Q2', a: 'replacement' }, { q: 'Q3', a: 'A3' }])
})

test('initial prompt requery and repeated regeneration replace the current turn without duplicating it', async () => {
  const h = harness(async (opts, call) => {
    opts.onDelta('text', 'A' + call)
    return { incomplete: call === 1 }
  })
  await h.session.start()
  assert.equal(h.events.find((event) => event.type === 'done').incomplete, true)
  assert.equal(h.writes[0].turns[0].incomplete, true)
  h.config.activePromptId = 'p2'
  await h.session.requeryWithCurrentConfig()
  await h.session.regenerate()
  assert.deepEqual(h.requests.at(-1).messages, [{ role: 'system', content: 'SYS2' }, { role: 'user', content: 'T2:Q1' }])
  assert.deepEqual(h.writes.at(-1).turns, [{ q: 'Q1', a: 'A3' }])
})

test('automatic retry happens once before output and never after a text or reasoning delta', async (t) => {
  for (const channel of [null, 'text', 'reasoning']) {
    await t.test(channel || 'no delta', async () => {
      const h = harness(async (opts, call) => {
        if (call === 1) {
          if (channel) opts.onDelta(channel, 'partial')
          throw new FakeAIError('UPSTREAM_UNAVAILABLE', true)
        }
        opts.onDelta('text', 'recovered')
        return {}
      })
      await h.session.start()
      assert.equal(h.requests.length, channel ? 1 : 2)
      assert.equal(h.events.at(-1).type, channel ? 'error' : 'done')
    })
  }
})

test('disposing an active stream or retry delay suppresses later output and persistence', async (t) => {
  for (const phase of ['stream', 'retry delay']) {
    await t.test(phase, async () => {
      const finish = deferred(), sleeping = deferred()
      let active
      const h = harness(async (opts) => {
        active = opts
        if (phase === 'retry delay') throw new FakeAIError('UPSTREAM_UNAVAILABLE', true)
        return finish.promise
      }, { sleep: () => { sleeping.resolve(); return finish.promise } })
      const pending = h.session.start()
      if (phase === 'retry delay') await sleeping.promise
      h.session.dispose()
      active.onDelta('text', 'late answer')
      finish.resolve({})
      await pending
      await h.session.submit('Q2')
      await h.session.regenerate()
      await h.session.requeryWithCurrentConfig()
      assert.equal(active.signal.aborted, true)
      assert.equal(h.requests.length, 1)
      assert.deepEqual(h.events.map((event) => event.type), ['start'])
      assert.equal(h.writes.length, 0)
    })
  }
})

test('manual first questions keep template and display text through failures and prompt changes', async () => {
  const h = harness(async (opts, call) => {
    if (call === 1) throw new FakeAIError('NETWORK_ERROR')
    opts.onDelta('text', 'A' + call)
    return {}
  }, { capture: { text: '', source: 'none' } })
  await h.session.start()
  assert.equal(h.requests.length, 0)
  await h.session.submit('  typed question  ')
  await h.session.regenerate()
  assert.deepEqual(chat(h.requests.at(-1)), [{ role: 'user', content: 'T1:typed question' }])
  h.config.activePromptId = 'p2'
  await h.session.requeryWithCurrentConfig()
  assert.deepEqual(h.requests.at(-1).messages, [
    { role: 'system', content: 'SYS2' }, { role: 'user', content: 'T2:typed question' }
  ])
  assert.deepEqual(h.writes.at(-1).turns, [{ q: 'typed question', a: 'A3' }])
  assert.equal(h.writes.at(-1).question, 'typed question')
})

test('restoring history whose first question was never saved requeries its actual last question', async () => {
  const original = harness(async (opts, call) => {
    if (call === 1) throw new FakeAIError('NETWORK_ERROR')
    opts.onDelta('text', 'A2')
    return {}
  })
  await original.session.start()
  await original.session.submit('Q2')
  const restored = harness(async (opts) => { opts.onDelta('text', 'replacement'); return {} }, {
    entry: original.writes.at(-1)
  })
  restored.session.promptId = 'p2'
  await restored.session.requeryWithCurrentConfig()
  assert.deepEqual(restored.requests[0].messages, [
    { role: 'system', content: 'SYS2' }, { role: 'user', content: 'Q2' }
  ])
  assert.deepEqual(restored.writes.at(-1).turns, [{ q: 'Q2', a: 'replacement' }])
})

test('empty stream chunks do not suppress the automatic transient-error retry', async (t) => {
  for (const channel of ['text', 'reasoning']) {
    await t.test(channel, async () => {
      const h = harness(async (opts, call) => {
        if (call === 1) {
          opts.onDelta(channel, '')
          throw new FakeAIError('UPSTREAM_UNAVAILABLE', true)
        }
        opts.onDelta('text', 'recovered')
        return {}
      })
      await h.session.start()
      assert.equal(h.requests.length, 2)
      assert.equal(h.events.at(-1).type, 'done')
    })
  }
})

test('restored first turns retain the prompt template for follow-ups and regeneration', async (t) => {
  for (const action of ['follow-up', 'regenerate']) {
    await t.test(action, async () => {
      const original = harness(async (opts) => { opts.onDelta('text', 'A1'); return {} })
      await original.session.start()
      const restored = harness(async (opts) => { opts.onDelta('text', 'new answer'); return {} }, {
        entry: original.writes.at(-1)
      })
      if (action === 'follow-up') {
        await restored.session.submit('Q2')
        assert.deepEqual(chat(restored.requests[0]), [...firstExchange, { role: 'user', content: 'Q2' }])
      } else {
        await restored.session.regenerate()
        assert.deepEqual(chat(restored.requests[0]), [{ role: 'user', content: 'T1:Q1' }])
      }
    })
  }
})

test('persisted context retains the actual first-turn template across later prompt changes', async (t) => {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'askthis-context-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const { HistoryStore } = loadSource('src/main/services/history.ts')
  const history = new HistoryStore(dir)
  const original = harness(async (opts, call) => { opts.onDelta('text', 'A' + call); return {} }, { history })
  await original.session.start()
  original.config.activePromptId = 'p2'
  await original.session.submit('Q2')
  const entry = new HistoryStore(dir).list()[0]
  assert.equal(entry.promptId, 'p2')
  assert.deepEqual(plain(entry.userContents), ['T1:Q1', 'Q2'])
  const restored = harness(async (opts) => { opts.onDelta('text', 'A3'); return {} }, { entry, history })
  restored.config.activePromptId = 'p2'
  await restored.session.submit('Q3')
  const { FOLLOW_UP_RULE } = loadSource('src/shared/defaults.ts')
  assert.deepEqual(restored.requests[0].messages, [
    { role: 'system', content: `SYS2\n\n${FOLLOW_UP_RULE}` }, ...firstExchange,
    { role: 'user', content: 'Q2' }, { role: 'assistant', content: 'A2' }, { role: 'user', content: 'Q3' }
  ])
  assert.equal(new HistoryStore(dir).list().length, 1)
})

test('enabling history after a private question does not save it as the title', async () => {
  const h = harness(async opts => { opts.onDelta('text', 'answer'); return {} }, { historyEnabled: false })
  await h.session.start()
  h.config.historyEnabled = true
  await h.session.submit('Q2')
  assert.equal(h.writes[0].question, 'Q2')
  assert.equal(JSON.stringify(h.writes[0]).includes('Q1'), false)
})

test('disabling history before completion suppresses the in-flight write', async () => {
  const h = harness(async opts => {
    h.config.historyEnabled = false
    opts.onDelta('text', 'answer')
    return {}
  })
  await h.session.start()
  assert.equal(h.writes.length, 0)
})

test('template preserves literal replacement patterns in selected text', async () => {
  const text = "code $$ $& $` $' {{text}}"
  const h = harness(async opts => { opts.onDelta('text', 'ok'); return {} }, { capture: { text, source: 'selection' } })
  h.config.prompts[0].template = 'A{{text}}B{{text}}C'
  await h.session.start()
  assert.equal(chat(h.requests[0])[0].content, 'A' + text + 'B' + text + 'C')
})

test('clearing history during an answer excludes that turn and its retries but keeps live context', async () => {
  const pending = deferred()
  const h = harness(async (opts, call) => {
    if (call === 2) await pending.promise
    opts.onDelta('text', 'A' + call)
    return {}
  })
  await h.session.start()
  const answering = h.session.submit('Q2')
  h.session.forgetHistory()
  pending.resolve()
  await answering
  await h.session.regenerate()
  assert.equal(h.writes.length, 1)
  await h.session.submit('Q3')
  assert.deepEqual(chat(h.requests.at(-1)), [
    ...firstExchange, { role: 'user', content: 'Q2' }, { role: 'assistant', content: 'A3' },
    { role: 'user', content: 'Q3' }
  ])
  assert.equal(h.writes.at(-1).question, 'Q3')
  assert.equal(h.writes.at(-1).startsWithFollowUp, true)
  assert.equal(h.writes.at(-1).source, 'none')
  const olderEntry = { ...h.writes.at(-1), source: 'selection' }
  assert.equal(harness(null, { entry: olderEntry }).session.source, 'none')
  assert.deepEqual(h.writes.at(-1).turns, [{ q: 'Q3', a: 'A4' }])
  assert.deepEqual(h.writes.at(-1).userContents, ['Q3'])
})

test('deleting a restored row only forgets that row even when its id differs from sessionId', async () => {
  const entry = { id: 'old-row', sessionId: 'sid', question: 'Q1', answer: 'A1' }
  const h = harness(async opts => { opts.onDelta('text', 'ok'); return {} }, { entry })
  h.session.forgetHistory('other')
  await h.session.submit('Q2')
  assert.equal(h.writes[0].turns.length, 2)
  h.session.forgetHistory('old-row')
  await h.session.submit('Q3')
  assert.equal(h.writes[1].question, 'Q3')
  h.session.forgetHistory('sid')
  await h.session.submit('Q4')
  assert.equal(h.writes[2].question, 'Q4')
})

test('an empty regeneration cannot replace the last usable answer in follow-up context', async () => {
  const h = harness(async (opts, call) => {
    if (call === 2) opts.onDelta('reasoning', 'thinking')
    else opts.onDelta('text', 'A' + call)
    return {}
  })
  await h.session.start()
  await h.session.regenerate()
  await h.session.submit('Q2')
  assert.deepEqual(chat(h.requests.at(-1)), [...firstExchange, { role: 'user', content: 'Q2' }])
})

test('history write failure leaves the successful query with a single terminal event', async () => {
  const h = harness(async opts => { opts.onDelta('text', 'answer'); return {} }, {
    history: { upsertBySession() { throw new Error('disk full') } }
  })
  await h.session.start()
  assert.deepEqual(h.events.map(e => e.type), ['start', 'delta', 'done'])
  assert.equal(h.events.at(-1).historySaveFailed, true)
})

test('empty, reasoning-only and blank streams explain why no answer was saved', async () => {
  for (const [channel, delta] of [['text', ''], ['reasoning', 'thinking'], ['text', ' \n  ']]) {
    const h = harness(async (opts, call) => {
      if (call === 2) opts.onDelta(channel, delta)
      else opts.onDelta('text', 'A' + call)
      return {}
    })
    await h.session.start()
    await h.session.regenerate()
    assert.deepEqual(h.events.at(-1), { type: 'error', requestId: 'r2', message: 'EMPTY_RESPONSE' })
    assert.equal(h.writes.length, 1)
    await h.session.submit('Q2')
    assert.deepEqual(chat(h.requests.at(-1)), [...firstExchange, { role: 'user', content: 'Q2' }])
    assert.equal(h.writes.at(-1).turns[0].a, 'A1')
  }
})

test('stopping before the first text keeps the selection only in live follow-ups', async () => {
  const h = harness(async (opts, call) => {
    if (call <= 2) {
      if (call === 2) opts.onDelta('reasoning', 'private')
      h.session.stop()
    } else opts.onDelta('text', 'A2')
    return {}
  })
  await h.session.start()
  await h.session.regenerate()
  assert.deepEqual(chat(h.requests[1]), [{ role: 'user', content: 'T1:Q1' }])
  assert.equal(h.writes.length, 0)
  await h.session.submit('translate the last word')
  const followUp = { role: 'user', content: 'translate the last word' }
  assert.deepEqual(chat(h.requests[2]), [{ role: 'user', content: 'T1:Q1' }, followUp])
  assert.deepEqual(h.writes[0].turns, [{ q: followUp.content, a: 'A2' }])
  assert.deepEqual(h.writes[0].userContents, [followUp.content])
})

for (const mode of ['manual', 'clipboard', 'auto']) {
  test(`early stop preserves deliberate input but excludes clipboard fallback (${mode})`, async () => {
    const capture = mode === 'manual' ? { text: '', source: 'none' } : { text: 'Q1', source: 'clipboard' }
    const h = harness(async (opts, call) => {
      if (call === 1) h.session.stop()
      else opts.onDelta('text', 'A2')
      return {}
    }, { capture, selectionMode: mode })
    const first = capture.text ? h.session.start() : h.session.submit('Q1')
    h.config.selectionMode = mode === 'clipboard' ? 'auto' : 'clipboard'
    await first
    assert.equal(h.events.at(-1).type, 'aborted')
    await h.session.submit('Q2')
    const followUp = { role: 'user', content: 'Q2' }
    assert.deepEqual(chat(h.requests[1]), mode === 'auto' ? [followUp] : [firstExchange[0], followUp])
    assert.deepEqual(h.writes[0].turns, [{ q: 'Q2', a: 'A2' }])
  })
}

test('a stopped follow-up stays in live context once, even when stopped before the first word', async () => {
  const h = harness(async (opts, call) => {
    if (call === 2 || call === 4) {
      opts.onDelta('reasoning', 'private')
      h.session.stop()
    } else opts.onDelta('text', 'A' + call)
    return {}
  })
  await h.session.start()
  await h.session.submit('Q2')
  await h.session.submit('Q3')
  const context = [...firstExchange, { role: 'user', content: 'Q2' }, { role: 'user', content: 'Q3' }]
  assert.deepEqual(chat(h.requests[2]), context)
  assert.deepEqual(h.writes.at(-1).turns, [{ q: 'Q1', a: 'A1' }, { q: 'Q3', a: 'A3' }])

  await h.session.regenerate()
  await h.session.submit('Q4')
  assert.deepEqual(chat(h.requests[4]), [...context, { role: 'assistant', content: 'A3' }, { role: 'user', content: 'Q4' }])
})

test('a follow-up can continue a stopped selection without saving the partial turn', async () => {
  const h = harness(async (opts, call) => {
    if (call === 1) {
      opts.onDelta('reasoning', 'private')
      opts.onDelta('text', 'first ')
      opts.onDelta('text', 'part')
      h.session.stop()
    } else opts.onDelta('text', 'A2')
    return {}
  })
  await h.session.start()
  assert.equal(h.events.at(-1).type, 'aborted')
  assert.equal(h.writes.length, 0)
  await h.session.submit('continue')
  assert.deepEqual(chat(h.requests[1]), [
    { role: 'user', content: 'T1:Q1' }, { role: 'assistant', content: 'first part' },
    { role: 'user', content: 'continue' }
  ])
  assert.deepEqual(h.writes[0].turns, [{ q: 'continue', a: 'A2' }])
  assert.deepEqual(h.writes[0].userContents, ['continue'])
  assert.equal(h.writes[0].question, 'continue')
})

test('continuing a broken follow-up includes only its latest visible partial answer', async () => {
  const h = harness(async (opts, call) => {
    if (call === 2 || call === 3) {
      opts.onDelta('text', 'partial' + call)
      throw new FakeAIError('NETWORK_ERROR')
    }
    opts.onDelta('text', 'A' + call)
    return {}
  }, { capture: { text: '', source: 'none' } })
  await h.session.submit('Q1')
  await h.session.submit('Q2')
  await h.session.regenerate()
  assert.deepEqual(chat(h.requests[2]), [...firstExchange, { role: 'user', content: 'Q2' }])
  await h.session.submit('continue')
  assert.deepEqual(chat(h.requests[3]), [
    ...firstExchange, { role: 'user', content: 'Q2' }, { role: 'assistant', content: 'partial3' },
    { role: 'user', content: 'continue' }
  ])
  assert.deepEqual(h.writes.at(-1).turns, [{ q: 'Q1', a: 'A1' }, { q: 'continue', a: 'A4' }])
})

test('a partial failed regeneration never supplants the last completed answer', async () => {
  const h = harness(async (opts, call) => {
    opts.onDelta('text', 'A' + call)
    if (call === 2) throw new FakeAIError('NETWORK_ERROR')
    return {}
  })
  await h.session.start()
  await h.session.regenerate()
  await h.session.submit('continue')
  assert.deepEqual(chat(h.requests[2]), [...firstExchange, { role: 'user', content: 'continue' }])
})

test('truncation stays on the original turn after reopening history and continuing', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'askthis-incomplete-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const { HistoryStore } = loadSource('src/main/services/history.ts')
  const history = new HistoryStore(dir)
  const original = harness(async opts => { opts.onDelta('text', 'A1'); return { incomplete: true } }, { history })
  await original.session.start()
  const entry = new HistoryStore(dir).list()[0]
  const { usePopupStore } = loadSource('src/renderer/src/popup/state.ts')
  usePopupStore.getState().applyActivate({ text: entry.question, restoredTurns: entry.turns })
  assert.equal(usePopupStore.getState().turns[0].incomplete, true)
  const restored = harness(async opts => { opts.onDelta('text', 'A2'); return {} }, { entry, history })
  await restored.session.submit('continue')
  assert.deepEqual(plain(new HistoryStore(dir).list()[0].turns), [
    { q: 'Q1', a: 'A1', incomplete: true }, { q: 'continue', a: 'A2' }
  ])
})

test('a failed retry before first text keeps the visible partial and its original prompt', async () => {
  const h = harness(async (opts, call) => {
    if (call === 1) opts.onDelta('text', 'partial')
    if (call <= 2) throw new FakeAIError('NETWORK_ERROR')
    opts.onDelta('text', 'next')
    return {}
  })
  await h.session.start()
  h.config.activePromptId = 'p2'
  await h.session.requeryWithCurrentConfig()
  assert.equal(h.events.at(-1).restoredPartial, 'partial')
  assert.equal(h.writes.length, 0)
  await h.session.submit('continue')
  assert.deepEqual(chat(h.requests.at(-1)), [
    { role: 'user', content: 'T1:Q1' }, { role: 'assistant', content: 'partial' },
    { role: 'user', content: 'continue' }
  ])
})

test('first delta is immediate, then frames merge by channel and flush before done', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const finish = deferred()
  const h = harness(() => finish.promise)
  const pending = h.session.start()
  const { onDelta } = h.requests[0]
  const deltas = () => h.events.filter(e => e.type === 'delta').map(e => [e.channel, e.delta])
  onDelta('reasoning', 'a')
  assert.deepEqual(deltas(), [['reasoning', 'a']])
  onDelta('reasoning', 'b')
  onDelta('reasoning', 'c')
  t.mock.timers.tick(15)
  assert.equal(deltas().length, 1)
  t.mock.timers.tick(1)
  assert.deepEqual(deltas().at(-1), ['reasoning', 'bc'])
  onDelta('reasoning', 'd')
  onDelta('text', 'first ')
  assert.deepEqual(deltas().at(-1), ['reasoning', 'd'])
  onDelta('text', 'answer')
  finish.resolve({})
  await pending
  t.mock.timers.tick(16)
  assert.deepEqual(deltas(), [['reasoning', 'a'], ['reasoning', 'bc'], ['reasoning', 'd'], ['text', 'first answer']])
  assert.equal(h.events.at(-1).type, 'done')
  assert.equal(h.writes[0].answer, 'first answer')
})

for (const end of ['stop', 'error', 'dispose', 'replace']) {
  test('pending stream frame on ' + end, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const finish = deferred()
    const h = harness(async (opts, call) => {
      if (call === 2) { opts.onDelta('text', 'new'); return {} }
      opts.onDelta('text', 'first')
      opts.onDelta('text', 'tail')
      return finish.promise
    })
    const pending = h.session.start()
    if (end === 'replace') await h.session.regenerate()
    if (end === 'dispose') h.session.dispose()
    if (end === 'stop') {
      h.session.stop()
      assert.equal(h.events.at(-1).delta, 'tail')
    }
    if (end === 'error') finish.reject(new FakeAIError('NETWORK_ERROR'))
    else finish.resolve({})
    await pending
    t.mock.timers.tick(32)
    const old = h.events.filter(e => e.requestId === 'r1').map(e => e.delta ?? e.type)
    const expected = ['start', 'first']
    if (end === 'stop' || end === 'error') expected.push('tail', end === 'stop' ? 'aborted' : 'error')
    assert.deepEqual(old, expected)
    if (end === 'replace') assert.equal(h.writes[0].answer, 'new')
  })
}

test('stop interrupts the real retry timer by the next event loop turn', async () => {
  const h = harness(async () => { throw new FakeAIError('UPSTREAM_UNAVAILABLE', true) }, {
    sleep: require('node:timers/promises').setTimeout
  })
  const pending = h.session.start()
  await new Promise(setImmediate)
  assert.equal(h.events.at(-1).type, 'start')
  h.session.stop()
  await new Promise(setImmediate)
  assert.equal(h.events.at(-1).type, 'aborted')
  await pending
  assert.equal(h.requests.length, 1)
})

test('automatic retry aborts if provider is deleted or reconfigured before retry fires', async () => {
  const h = harness(async (opts, call) => {
    if (call === 1) {
      // User deletes provider during first attempt
      h.config.providers = []
      throw new FakeAIError('UPSTREAM_UNAVAILABLE', true)
    }
    opts.onDelta('text', 'should-not-retry')
    return {}
  })
  await h.session.start()
  assert.equal(h.requests.length, 1)
  assert.equal(h.events.at(-1).type, 'error')
})
