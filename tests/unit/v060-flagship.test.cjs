const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { loadSource } = require('./load-source.cjs')

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'askthis-v060-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('v0.6.0: staged code detection does not misclassify normal English sentences containing let/class/return/import', () => {
  const { resolveQuickFollowUpChips } = loadSource('src/renderer/src/popup/staged.ts')
  for (const prose of [
    'Please let me know when the class meets tomorrow.',
    'She will return the book after the import tariff discussion.',
    'Let us review the concept in class.'
  ]) {
    const chips = resolveQuickFollowUpChips('lookup-zh', prose)
    const ids = chips.map((c) => c.id)
    assert.ok(!ids.includes('edge-cases') && !ids.includes('complexity'), `Unexpected code chip for prose: ${prose} -> ${ids}`)
  }
  const codeChips = resolveQuickFollowUpChips('lookup-zh', 'function fib(n) {\n  if (n <= 1) return n;\n  return fib(n - 1) + fib(n - 2);\n}')
  assert.ok(codeChips.some((c) => c.id === 'edge-cases' || c.id === 'complexity' || c.id === 'rewrite'))
})

test('v0.6.0: withImagePlaceholders strips base64 image payloads before persisting history', () => {
  const { withImagePlaceholders } = loadSource('src/shared/images.ts')
  const img = { mime: 'image/png', dataUrl: 'data:image/png;base64,' + 'A'.repeat(2000) }
  const out = withImagePlaceholders('What is this formula?', [img])
  assert.ok(out.includes('What is this formula?'))
  assert.ok(!out.includes('AAAA'))
  assert.ok(out.length < 120)
})

test('v0.6.0: lookup prompts enable standard LaTeX math and default maxTokens is 4096', () => {
  const { BUILTIN_PROMPTS, CONFIG_VERSION, DEFAULT_MAX_TOKENS } = loadSource('src/shared/defaults.ts')
  assert.equal(CONFIG_VERSION, 8)
  assert.equal(DEFAULT_MAX_TOKENS, 4096)
  for (const id of ['lookup-zh', 'lookup-en']) {
    const p = BUILTIN_PROMPTS.find((x) => x.id === id)
    assert.ok(p && p.system.includes('LaTeX') && p.system.includes('$...$'), `${id} should allow LaTeX`)
  }
})

test('v0.6.0: QuerySession.isAbout recognizes identical captured text to focus card instead of wiping snippets', async (t) => {
  const dir = makeTempDir(t)
  const { HistoryStore } = loadSource('src/main/services/history.ts')
  const { QuerySession } = loadSource('src/main/services/session.ts', {
    '../ai/client': {
      AIError: class extends Error {},
      streamChat: async (opts) => { opts.onDelta('text', 'ok'); return {} }
    }
  })
  const store = {
    get: () => ({
      providers: [{ id: 'local', name: 'Local', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:8080/v1', models: [{ id: 'm1' }], reasoningStyle: 'none' }],
      activeProviderId: 'local',
      activeModelId: 'm1',
      prompts: [{ id: 'p1', name: 'P1', system: 'SYS', template: '{{text}}' }],
      activePromptId: 'p1',
      reasoningLevel: 'off',
      temperature: null,
      maxTokens: 4096,
      requestTimeoutSec: 10,
      historyEnabled: false,
      historyLimit: 20
    }),
    getApiKey: () => undefined
  }
  const sess = new QuerySession({ store, history: new HistoryStore(dir), emit: () => {} }, { text: 'Same selection', source: 'selection' })
  assert.equal(sess.isAbout('Same selection'), false)
  await sess.start()
  assert.equal(sess.isAbout('Same selection'), true)
  assert.equal(sess.isAbout('Different text'), false)
})
