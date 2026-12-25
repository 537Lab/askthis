const { test } = require('node:test')
const assert = require('node:assert/strict')
const React = require('react')
const { loadSource } = require('./load-source.cjs')
const { createDefaultConfig } = loadSource('src/shared/defaults.ts')

function config() {
  return { ...createDefaultConfig(), popupFontSize: 18, providers: [{ id: 'p', name: 'P', kind: 'openai-compatible', baseUrl: 'http://localhost:1234/v1', models: [{ id: 'm' }], reasoningStyle: 'auto', hasKey: true, keyHint: 'masked', customHeaders: { 'X-Test': 'private' } }], activeProviderId: 'p', activeModelId: 'm', prompts: [{ id: 'q', name: 'Q', system: '', template: '{{text}}' }], activePromptId: 'q', security: { encryptionAvailable: true, plaintextAllowed: false } }
}
function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const flush = () => new Promise((resolve) => setImmediate(resolve))

function storeHarness(api = {}) {
  let saved = config()
  const calls = []
  const window = { api: { config: {
    get: async () => saved,
    patch: async (patch) => { calls.push(patch); saved = { ...saved, ...patch }; return saved },
    ...api
  } }, setTimeout() {}, addEventListener() {}, removeEventListener() {} }
  const { useSettingsStore: store } = loadSource('src/renderer/src/settings/store.ts', {}, { window })
  store.getState().receive(saved)
  return { store, window, calls }
}
function componentHarness(file, api) {
  const h = storeHarness(api), slots = [], effects = [], blobs = [], navigator = { platform: 'MacIntel' }
  let cursor = 0
  const token = (name) => { const fn = () => null; Object.defineProperty(fn, 'name', { value: name }); return fn }
  const ui = Object.fromEntries(['Row', 'Section', 'Switch', 'NumberField', 'Button', 'ConfirmButton', 'Field', 'IconButton', 'Spinner', 'Kbd'].map((name) => [name, token(name)]))
  ui.useT = () => (key, params) => key === 'history.deleteSelectedConfirm' ? key + ':' + params.count : key
  const module = loadSource(file, {
    react: { ...React, useEffect: (effect) => effects.push(effect), useLayoutEffect: (effect) => effects.push(effect), useMemo: (fn) => fn(), useRef: (value) => ({ current: value }),
      useState: (initial) => { const index = cursor++; if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial; return [slots[index], (value) => { slots[index] = typeof value === 'function' ? value(slots[index]) : value }] } },
    '../store': { useSettingsStore: Object.assign((select) => select(h.store.getState()), { getState: h.store.getState }) }, '../../shared/ui': ui,
    '../../shared/icons': new Proxy({}, { get: (_, name) => token(name) })
  }, { window: h.window, navigator, Blob: class { constructor(parts) { blobs.push(parts.join('')) } }, URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} }, document: { createElement: () => ({ click() {} }) } })
  const render = (component, props = {}) => { cursor = 0; return component(props) }
  return { ...h, module, render, slots, effects, blobs, navigator }
}
function find(element, predicate) {
  if (!element || typeof element !== 'object') return null
  if (predicate(element)) return element
  for (const child of [element.props?.children].flat(Infinity)) { const result = find(child, predicate); if (result) return result }
  return null
}
const named = (tree, name, predicate = () => true) => find(tree, (el) => el.type?.name === name && predicate(el))

test('load and patch responses cannot overwrite a newer config event', async () => {
  const read = deferred(), write = deferred()
  const { store } = storeHarness({ get: () => read.promise, patch: () => write.promise })
  const loading = store.getState().load()
  const fresh = { ...config(), theme: 'dark' }
  store.getState().receive(fresh)
  read.resolve(config())
  await loading
  assert.equal(store.getState().config, fresh)
  const saving = store.getState().patch({ locale: 'en-US' })
  await flush()
  const newer = { ...fresh, locale: 'en-US', popupFontSize: 16 }
  store.getState().receive(newer)
  write.resolve(config())
  await saving
  assert.equal(store.getState().config, newer)
})

test('queued edits use the previous saved result and continue after a rejected write', async () => {
  let saved = config(), attempts = 0
  const { store } = storeHarness({ patch: async (patch) => { if (++attempts === 1) throw new Error('disk full'); saved = { ...saved, ...patch }; return saved } })
  const rejected = store.getState().patch({ theme: 'dark' })
  const waiting = store.getState().savedConfig()
  await assert.rejects(rejected, /disk full/)
  assert.equal(store.getState().saveFailed, true)
  assert.equal(await waiting, null)
  assert.equal(await store.getState().savedConfig(), store.getState().config)
  await Promise.all([
    store.getState().patch((latest) => ({ prompts: [...latest.prompts, { id: 'a', name: 'A', system: '', template: '' }] })),
    store.getState().patch((latest) => ({ prompts: latest.prompts.map((p) => p.id === 'q' ? { ...p, name: 'Edited' } : p) }))
  ])
  assert.equal(store.getState().saveFailed, false)
  assert.equal(await store.getState().savedConfig(), store.getState().config)
  assert.equal(store.getState().config.prompts.length, 2)
  assert.equal(store.getState().config.prompts[0].name, 'Edited')
})

test('General export/import restores font size without importing secret controls', async () => {
  const h = componentHarness('src/renderer/src/settings/sections/General.tsx')
  const tree = h.render(h.module.GeneralSection)
  named(tree, 'Button', (el) => el.props.children?.[1]?.props.children === 'common.export').props.onClick()
  const exported = JSON.parse(h.blobs[0])
  assert.equal(exported.popupFontSize, 18)
  assert.equal(Object.hasOwn(exported, 'security'), false)
  assert.equal(Object.hasOwn(exported.providers[0], 'hasKey'), false)
  assert.equal(Object.hasOwn(exported.providers[0], 'keyHint'), false)
  assert.equal(Object.hasOwn(exported.providers[0], 'customHeaders'), false)
  assert.equal(Object.hasOwn(exported, 'allowPlaintextSecrets'), false)
  exported.secrets = { p: 'fixture-only' }
  exported.allowPlaintextSecrets = true
  const input = find(tree, (el) => el.type === 'input' && el.props.type === 'file')
  input.props.onChange({ target: { files: [{ text: async () => JSON.stringify(exported) }], value: 'file.json' } })
  await flush()
  assert.equal(h.calls[0].version, exported.version)
  assert.equal(h.calls[0].popupFontSize, 18)
  assert.equal(Object.hasOwn(h.calls[0], 'secrets'), false)
  assert.equal(Object.hasOwn(h.calls[0], 'allowPlaintextSecrets'), false)
})

test('General passes the source version through for legacy imports', async () => {
  const h = componentHarness('src/renderer/src/settings/sections/General.tsx')
  const input = find(h.render(h.module.GeneralSection), el => el.props?.type === 'file')
  for (const version of [1, 2]) {
    const file = { text: async () => JSON.stringify({ version, clipboardFallback: true }) }
    input.props.onChange({ target: { files: [file], value: '' } })
    await flush()
    assert.equal(h.calls.at(-1).version, version)
  }
})

test('invalid import reports failure and never patches config', async () => {
  const h = componentHarness('src/renderer/src/settings/sections/General.tsx')
  const tree = h.render(h.module.GeneralSection), input = find(tree, (el) => el.type === 'input')
  for (const text of ['[]', 'null', '{}', '{', '{"providers":{}}', '{"providers":"bad"}', '{"providers":[{}]}', '{"prompts":"bad"}', '{"prompts":[{}]}']) {
    input.props.onChange({ target: { files: [{ text: async () => text }], value: '' } })
    await flush()
    assert.equal(h.calls.length, 0)
    assert.equal(h.slots[1].ok, false)
  }
})

function form(h) {
  const section = h.render(h.module.ProvidersSection)
  const element = named(section, 'ProviderForm')
  h.slots.length = 0
  return { element, tree: h.render(element.type, element.props) }
}

test('choosing the active provider opens its form, but browsing other forms does not activate them', async () => {
  const h = componentHarness('src/renderer/src/settings/sections/Providers.tsx')
  const cfg = config()
  cfg.providers.push({ ...cfg.providers[0], id: 'second', name: 'Second', models: [{ id: 'other' }] })
  await h.store.getState().patch({ providers: cfg.providers })
  const render = () => h.render(h.module.ProvidersSection)
  const selected = () => find(render(), el => el.props?.['aria-label'] === 'providers.section.services')
  selected().props.onChange({ target: { value: 'second' } })
  await flush()
  assert.equal(selected().props.value, 'second')
  assert.equal(h.store.getState().config.activeModelId, 'other')
  assert.equal(named(render(), 'ProviderForm').props.provider.id, 'second')
  find(render(), el => el.props?.className === 'prov-list__item').props.onClick()
  await flush()
  assert.equal(named(render(), 'ProviderForm').props.provider.id, 'p')
  assert.equal(selected().props.value, 'second')
  assert.equal(h.calls.length, 2)
})

test('testing and switching to an inactive provider use its last selected model', async () => {
  const requests = []
  const h = componentHarness('src/renderer/src/settings/sections/Providers.tsx', {
    testProvider: async (id, model) => { requests.push([id, model]); return { ok: true } }
  })
  const first = config().providers[0]
  const second = { ...first, id: 'second', models: [{ id: 'a' }, { id: 'b' }], lastModelId: 'b' }
  await h.store.getState().patch({ providers: [first, second] })
  const section = h.render(h.module.ProvidersSection)
  find(section, el => el.props?.className === 'prov-list__item').props.onClick()
  const { tree } = form(h)
  named(tree, 'Button', el => el.props.children?.[1] === 'providers.test').props.onClick()
  await flush()
  assert.deepEqual(requests, [['second', 'b']])
  assert.equal(h.store.getState().config.activeProviderId, first.id)
  find(section, el => el.props?.['aria-label'] === 'providers.section.services').props.onChange({ target: { value: 'second' } })
  await flush()
  assert.equal(h.store.getState().config.activeModelId, 'b')
})

test('activating through the top selector uses the model offered by the open form', async () => {
  const { getPreset, providerFromPreset } = loadSource('src/shared/presets.ts')
  const provider = providerFromPreset(getPreset('openai'))
  const second = provider.models[1]
  const h = componentHarness('src/renderer/src/settings/sections/Providers.tsx', {
    fetchModels: async () => ({ ok: true, models: [second] })
  })
  await h.store.getState().patch({ providers: [...config().providers, provider] })
  const section = () => h.render(h.module.ProvidersSection)
  find(section(), el => el.props?.className === 'prov-list__item').props.onClick()
  const editing = section()
  const choose = find(editing, el => el.props?.['aria-label'] === 'providers.section.services')
  const element = named(editing, 'ProviderForm')
  h.slots.length = 0
  const tree = h.render(element.type, element.props)
  named(tree, 'Button', el => el.props.children?.[1] === 'providers.fetchModels').props.onClick()
  await flush()
  h.effects.length = 0
  h.render(element.type, element.props)
  h.effects.forEach(effect => effect())
  choose.props.onChange({ target: { value: provider.id } })
  await flush()
  assert.equal(h.store.getState().config.activeModelId, second.id)
})

test('fetched models mark matching rows and guide testing without activating or reordering', async () => {
  const { getPreset, providerFromPreset } = loadSource('src/shared/presets.ts')
  const provider = providerFromPreset(getPreset('openai'))
  const [first, second] = provider.models
  const returned = [{ id: 'other' }, second]
  const requests = [], old = deferred()
  const h = componentHarness('src/renderer/src/settings/sections/Providers.tsx', {
    fetchModels: async () => ({ ok: true, models: returned }),
    testProvider: async (id, model) => {
      requests.push(model)
      return requests.length === 1 ? old.promise : { ok: true }
    }
  })
  await h.store.getState().patch({ providers: [...config().providers, provider] })
  const { element } = form(h)
  const current = () => h.store.getState().config.providers[1]
  const render = () => h.render(element.type, { provider: current() })
  const click = async action => {
    named(render(), 'Button', el => el.props.children?.[1] === action).props.onClick()
    await flush()
  }
  await click('providers.test')
  await click('providers.fetchModels')
  old.resolve({ ok: true })
  await flush()
  assert.equal(find(render(), el => el.props?.role === 'status'), null)
  await click('providers.test')
  assert.deepEqual(requests, [first.id, second.id])
  assert.equal(h.store.getState().config.activeProviderId, 'p')
  assert.deepEqual(Array.from(current().models, m => m.id), [...provider.models.map(m => m.id), 'other'])
  const editor = named(render(), 'ModelsEditor')
  returned.pop()
  await click('providers.fetchModels')
  await click('providers.test')
  assert.deepEqual(requests, [first.id, second.id, first.id])
  h.slots.length = 0
  const rows = h.render(editor.type, editor.props)
  const marked = id => !!find(find(rows, el => el.key === id), el => el.props?.children === 'providers.models.fetched')
  assert.equal(marked(first.id), false)
  assert.equal(marked(second.id), true)
  assert.equal(marked('other'), true)
})

test('local provider fetchModels auto-activates when active cloud provider has no key, and preserves configured cloud provider', async () => {
  const { getPreset, providerFromPreset } = loadSource('src/shared/presets.ts')
  for (const hasKey of [false, true]) {
    const local = providerFromPreset(getPreset('ollama'))
    const h = componentHarness('src/renderer/src/settings/sections/Providers.tsx', {
      fetchModels: async () => ({ ok: true, models: [{ id: 'qwen2.5:7b' }] })
    })
    const base = config()
    base.providers[0].baseUrl = 'https://api.openai.com/v1'
    base.providers[0].hasKey = hasKey
    base.providers[0].keyHint = hasKey ? 'sk-…1234' : undefined
    await h.store.getState().patch({ providers: [...base.providers, local] })
    const { element } = form(h)
    const current = () => h.store.getState().config.providers[1]
    const render = () => h.render(element.type, { provider: current() })
    named(render(), 'Button', el => el.props.children?.[1] === 'providers.fetchModels').props.onClick()
    await flush()
    const cfg = h.store.getState().config
    assert.equal(cfg.activeProviderId, hasKey ? 'p' : local.id)
    assert.equal(cfg.activeModelId, hasKey ? 'm' : 'qwen2.5:7b')
    const note = find(render(), el => el.props?.className === 'form-hint at-hint--ok')
    assert.equal(note?.props?.children, hasKey ? 'providers.fetchModels.ok' : 'providers.fetchModels.okActivated')
  }
})

test('temperature saves zero, decimals and the default, rejecting partial or out-of-range values', async () => {
  const h = componentHarness('src/renderer/src/settings/sections/Providers.tsx')
  const { onCommit } = named(h.render(h.module.ProvidersSection), 'Field').props
  for (const invalid of ['0.7x', '-1', '3']) assert.equal(onCommit(invalid), false)
  for (const value of ['0', ' .7 ', '2', '']) await onCommit(value)
  assert.deepEqual(h.calls.map(p => p.temperature), [0, 0.7, 2, null])
})

test('rapid provider field commits retain both edits', async () => {
  const h = componentHarness('src/renderer/src/settings/sections/Providers.tsx'), { tree } = form(h)
  const name = named(tree, 'Field', (el) => el.props.value === 'P').props
  assert.equal(name.onCommit('   '), false)
  assert.equal(name.onCommit(' P '), false)
  name.onCommit(' Renamed ')
  named(tree, 'Field', (el) => el.props.value === 'http://localhost:1234/v1').props.onCommit('http://localhost:5555/v1')
  await flush()
  const p = h.store.getState().config.providers[0]
  assert.equal(p.name, 'Renamed')
  assert.equal(p.baseUrl, 'http://localhost:5555/v1')
})

test('connection checks wait for pending edits and skip requests when saving fails', async () => {
  for (const success of [true, false]) {
    const write = deferred(), requests = []
    const h = componentHarness('src/renderer/src/settings/sections/Providers.tsx', {
      patch: () => write.promise,
      testProvider: async (id, model) => { requests.push(model); return { ok: true } },
      fetchModels: async () => { requests.push('models'); return { ok: false } }
    })
    const { tree } = form(h)
    named(tree, 'Field', el => el.props.value === 'http://localhost:1234/v1').props.onCommit('http://localhost:7777/v1')
    for (const action of ['providers.test', 'providers.fetchModels']) {
      named(tree, 'Button', el => el.props.children?.[1] === action).props.onClick()
    }
    await flush()
    assert.deepEqual(requests, [])
    if (success) write.resolve({ ...config(), activeModelId: 'latest' })
    else write.reject(new Error('disk full'))
    await flush()
    assert.deepEqual(requests, success ? ['latest', 'models'] : [])
    assert.equal(h.slots[3] || h.slots[5], false)
  }
})

test('changing endpoint during requests discards old models and test results', async () => {
  const check = deferred(), list = deferred()
  const h = componentHarness('src/renderer/src/settings/sections/Providers.tsx', {
    testProvider: () => check.promise, fetchModels: () => list.promise
  })
  const { tree } = form(h)
  for (const action of ['providers.test', 'providers.fetchModels']) {
    named(tree, 'Button', el => el.props.children?.[1] === action).props.onClick()
  }
  await flush()
  named(tree, 'Field', el => el.props.value === 'http://localhost:1234/v1').props.onCommit('http://localhost:7777/v1')
  check.resolve({ ok: true, sample: 'old-server' })
  list.resolve({ ok: true, models: [{ id: 'old-model' }] })
  await flush()
  assert.deepEqual(h.calls.map(p => p.providers[0].baseUrl), ['http://localhost:7777/v1'])
  assert.deepEqual(h.slots.slice(3, 7), [false, null, false, null])
})

test('delayed model fetch preserves models edited during the request', async () => {
  const response = deferred()
  const h = componentHarness('src/renderer/src/settings/sections/Providers.tsx', { fetchModels: () => response.promise })
  const { tree } = form(h)
  const fetching = named(tree, 'Button', (el) => el.props.children?.[1] === 'providers.fetchModels').props.onClick()
  await h.store.getState().patch((latest) => ({ providers: latest.providers.map((p) => ({ ...p, models: [{ id: 'new', reasoning: false }] })) }))
  response.resolve({ ok: true, models: [{ id: 'remote' }] })
  await flush()
  assert.deepEqual(Array.from(h.store.getState().config.providers[0].models, (m) => m.id), ['new', 'remote'])
  assert.equal(h.store.getState().config.providers[0].models[0].reasoning, false)
  await fetching
})

test('rejected provider operations clear busy flags and display errors', async () => {
  const h = componentHarness('src/renderer/src/settings/sections/Providers.tsx', { testProvider: async () => { throw new Error('ipc failed') }, fetchModels: async () => { throw new Error('ipc failed') } })
  const { tree } = form(h)
  named(tree, 'Button', (el) => el.props.children?.[1] === 'providers.test').props.onClick()
  named(tree, 'Button', (el) => el.props.children?.[1] === 'providers.fetchModels').props.onClick()
  await flush()
  assert.equal(h.slots[3], false)
  assert.equal(h.slots[4].ok, false)
  assert.equal(h.slots[5], false)
  assert.equal(h.slots[6].ok, false)
})

test('rapid prompt field commits retain both edits', async () => {
  const h = componentHarness('src/renderer/src/settings/sections/Prompts.tsx'), tree = h.render(h.module.PromptsSection)
  const name = named(tree, 'Field', (el) => el.props.value === 'Q').props
  assert.equal(name.onCommit('   '), false)
  assert.equal(name.onCommit(' Q '), false)
  name.onCommit(' Renamed ')
  named(tree, 'Field', (el) => el.props.rows === 9).props.onCommit('new system')
  await flush()
  const prompt = h.store.getState().config.prompts[0]
  assert.equal(prompt.name, 'Renamed')
  assert.equal(prompt.system, 'new system')
})

test('prompt fields return failed saves so the draft can revert', async () => {
  const h = componentHarness('src/renderer/src/settings/sections/Prompts.tsx', {
    patch: async () => { throw new Error('disk full') }
  })
  const tree = h.render(h.module.PromptsSection)
  for (const rows of [undefined, 9, 3]) {
    const field = named(tree, 'Field', (el) => el.props.rows === rows)
    await assert.rejects(field.props.onCommit('Changed'), /disk full/)
  }
})

test('model edits merge against current models and capture checkbox values immediately', async () => {
  const h = componentHarness('src/renderer/src/settings/sections/Providers.tsx')
  const { tree } = form(h), editor = named(tree, 'ModelsEditor')
  h.slots.length = 0
  const models = h.render(editor.type, editor.props)
  const checkbox = find(models, (el) => el.type === 'input' && el.props.type === 'checkbox')
  const event = { target: { checked: false } }
  checkbox.props.onChange(event)
  event.target = null
  named(models, 'IconButton').props.onClick()
  await flush()
  assert.equal(h.store.getState().config.providers[0].models.length, 0)
})

test('model search remains clearable when deleting below the search threshold', () => {
  const h = componentHarness('src/renderer/src/settings/sections/Providers.tsx')
  const { tree } = form(h), editor = named(tree, 'ModelsEditor')
  h.slots.length = 0
  h.slots.push('', 'no-match')
  const models = h.render(editor.type, editor.props)
  const search = find(models, (el) => el.props?.className === 'history-search__input')
  assert.ok(search)
  search.props.onChange({ target: { value: '' } })
  assert.ok(find(h.render(editor.type, editor.props), (el) => el.props?.className === 'prov-models__row'))
})

test('empty model search explains no matches and adding a model reveals the added row', async () => {
  const h = componentHarness('src/renderer/src/settings/sections/Providers.tsx')
  const editor = named(form(h).tree, 'ModelsEditor')
  h.slots.length = 0
  h.slots.push('new-model', 'no-match')
  const render = () => h.render(editor.type, { ...editor.props, provider: h.store.getState().config.providers[0] })
  assert.ok(find(render(), el => el.props?.children === 'providers.models.noMatch'))
  named(render(), 'Button', el => el.props.children === 'providers.models.add').props.onClick()
  await flush()
  assert.ok(find(render(), el => el.props?.className === 'prov-models__id' && el.props.children === 'new-model'))
})

test('adding a model scrolls its row into view once without activating it', async () => {
  const h = componentHarness('src/renderer/src/settings/sections/Providers.tsx')
  const editor = named(form(h).tree, 'ModelsEditor')
  h.slots.length = 0
  h.slots.push('new-model', '')
  const render = () => h.render(editor.type, { ...editor.props, provider: h.store.getState().config.providers[0] })
  named(render(), 'Button', el => el.props.children === 'providers.models.add').props.onClick()
  await flush()
  const row = () => find(render(), el => el.key === 'new-model')
  const scrolls = []
  row().props.ref({ scrollIntoView: ({ block }) => scrolls.push(block) })
  assert.deepEqual(scrolls, ['nearest'])
  assert.equal(row().props.ref, undefined)
  assert.equal(h.store.getState().config.activeModelId, 'm')
})

test('IME confirmation leaves key input untouched until a normal Enter', async () => {
  const h = componentHarness('src/renderer/src/settings/sections/Providers.tsx')
  const { element } = form(h)
  h.slots[0] = 'fixture-only'
  const input = find(h.render(element.type, element.props), el => el.props?.type === 'password')
  for (const nativeEvent of [{ isComposing: true }, { keyCode: 229 }]) {
    input.props.onKeyDown({ key: 'Enter', nativeEvent })
  }
  await flush()
  assert.equal(h.calls.length, 0)
  assert.equal(h.slots[0], 'fixture-only')
  const draft = h.render(element.type, element.props)
  assert.ok(find(draft, el => el.props?.children === 'providers.apiKey.saveFirst'))
  for (const action of ['providers.test', 'providers.fetchModels']) {
    assert.equal(named(draft, 'Button', el => el.props.children?.[1] === action).props.disabled, true)
  }
  input.props.onKeyDown({ key: 'Enter', nativeEvent: {} })
  await flush()
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].secrets.p, 'fixture-only')
  assert.equal(h.slots[0], '')
  const saved = h.render(element.type, element.props)
  assert.equal(find(saved, el => el.props?.children === 'providers.apiKey.saveFirst'), null)
  for (const action of ['providers.test', 'providers.fetchModels']) {
    assert.equal(named(saved, 'Button', el => el.props.children?.[1] === action).props.disabled, false)
  }
})

test('key save retains the failed draft and never erases newer input on retry', async () => {
  const retry = deferred()
  let attempts = 0
  const h = componentHarness('src/renderer/src/settings/sections/Providers.tsx', {
    patch: async () => { if (++attempts === 1) throw new Error('disk full'); return retry.promise }
  })
  const { element } = form(h)
  const render = () => h.render(element.type, element.props)
  const input = () => find(render(), el => el.props?.type === 'password')
  const save = () => named(render(), 'Button', el => el.props.variant === 'primary')
  input().props.onChange({ target: { value: 'first' } })
  save().props.onClick()
  await flush()
  assert.equal(input().props.value, 'first')
  assert.equal(h.store.getState().saveFailed, true)
  save().props.onClick()
  input().props.onChange({ target: { value: 'new draft' } })
  retry.resolve(config())
  await flush()
  assert.equal(h.store.getState().saveFailed, false)
  assert.equal(input().props.value, 'new draft')
  assert.equal(save().props.children, 'common.save')
})

test('IME Enter does not add an unfinished model id', async () => {
  const h = componentHarness('src/renderer/src/settings/sections/Providers.tsx')
  const { tree } = form(h), editor = named(tree, 'ModelsEditor')
  h.slots.length = 0
  h.slots.push('draft', '')
  const models = h.render(editor.type, editor.props)
  const input = find(models, (el) => el.type === 'input' && el.props.value === 'draft')
  input.props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: true }, preventDefault() { assert.fail('must preserve composition') } })
  input.props.onKeyDown({ key: 'Enter', nativeEvent: { keyCode: 229 }, preventDefault() { assert.fail('must preserve composition') } })
  await flush()
  assert.equal(h.calls.length, 0)
})

test('shortcut recording ignores IME composition keys', async () => {
  const listeners = {}
  const h = componentHarness('src/renderer/src/settings/sections/Interaction.tsx')
  h.window.addEventListener = (name, callback) => { listeners[name] = callback }
  h.window.api.app = { accessibilityStatus: async () => ({ trusted: true, canPrompt: false }), shortcutStatus: async () => ({ ok: true }) }
  h.slots.push(true)
  h.render(h.module.InteractionSection)
  const cleanup = h.effects.map((effect) => effect())
  for (const event of [{ isComposing: true }, { keyCode: 229 }]) {
    listeners.keydown({ key: 'a', ctrlKey: true, ...event, preventDefault() { assert.fail('must preserve composition') } })
  }
  await flush()
  assert.equal(h.calls.length, 0)
  cleanup.forEach((fn) => fn?.())
})

test('diagnostics copy reports success only after clipboard writing succeeds', async () => {
  const h = componentHarness('src/renderer/src/settings/sections/About.tsx')
  const tree = h.render(h.module.AboutSection)
  const copy = named(tree, 'Button', (el) => el.props.onClick?.name === 'copyDiagnostics')
  h.navigator.clipboard = { writeText: async () => { throw new Error('clipboard denied') } }
  await copy.props.onClick()
  assert.equal(h.slots[1], false)
  let written = ''
  h.navigator.clipboard.writeText = async (text) => { written = text }
  await copy.props.onClick()
  assert.equal(h.slots[1], true)
  assert.ok(written.includes('Model: m'))
})

const historyRows = [
  { id: 'a', ts: 1, question: 'alpha', answer: 'first', model: 'fixture' },
  { id: 'b', ts: 2, question: 'beta', answer: 'second', model: 'fixture', turns: [{ q: 'follow-up', a: 'Unique' }] }
]
const alertIn = (tree) => find(tree, (el) => el.props?.role === 'alert')

async function historyHarness(api = {}) {
  const h = componentHarness('src/renderer/src/settings/sections/History.tsx')
  h.window.clearTimeout = () => {}
  h.window.api.history = { list: async () => historyRows, onChanged: () => () => {}, ...api }
  const render = () => h.render(h.module.HistorySection)
  render()
  h.effects[0]()
  await flush()
  return { render, api: h.window.api.history, navigator: h.navigator }
}

test('copying history closes interrupted code only before another answer', async () => {
  const first = { q: 'SQL?', a: '~~~sql\nSELECT * FROM', incomplete: true }
  const last = { q: 'Continue', a: 'Try this:\n\n```sql\nSELECT * FROM students', incomplete: true }
  for (const turns of [[first], [first, last]]) {
    const { render, navigator } = await historyHarness({ list: async () => [{ ...historyRows[0], turns }] })
    let text
    navigator.clipboard = { writeText: async value => { text = value } }
    named(render(), 'Button', el => el.props.children?.[1]?.props?.role === 'status').props.onClick()
    await flush()
    assert.equal(text, turns.length === 1 ? first.a : first.a + '\n~~~\n\n---\n\n' + last.a)
  }
})

test('failed history mutations show an error and leave rows available for retry', async () => {
  const fail = async () => { throw new Error('disk full') }
  const { render, api } = await historyHarness({ delete: fail, clear: fail })
  for (const [method, label] of [['delete', 'history.delete'], ['clear', 'general.history.clear']]) {
    const action = () => named(render(), 'ConfirmButton', el => el.props.label === label)
    await action().props.onConfirm()
    assert.equal(alertIn(render()).props.children, 'history.' + method + 'Failed')
    assert.ok(find(render(), el => el.props?.className === 'history-layout'))
    api[method] = async () => {}
    await action().props.onConfirm()
    assert.equal(alertIn(render()), null)
  }
})

test('failed history reopen reports both missing entries and rejected IPC', async () => {
  const { render, api } = await historyHarness()
  const reopen = () => named(render(), 'Button', el => el.props.children === 'history.reopen').props.onClick()
  for (const result of [async () => false, async () => { throw new Error('ipc') }]) {
    api.reopen = result
    reopen()
    await flush()
    assert.equal(alertIn(render()).props.children, 'history.reopenFailed')
    api.reopen = async () => true
    reopen()
    await flush()
    assert.equal(alertIn(render()), null)
  }
})

test('selecting another row or filtering by follow-up resets the deletion confirmation', async () => {
  const { render } = await historyHarness()
  const detail = () => find(render(), el => el.props?.className === 'history-detail')
  const key = detail().key
  find(render(), el => el.props?.className === 'history-item').props.onClick()
  assert.notEqual(detail().key, key)
  find(render(), el => el.props?.className === 'history-search__input').props.onChange({ target: { value: 'FIRST' } })
  assert.equal(detail().key, key)
  find(render(), el => el.props?.className === 'history-search__input').props.onChange({ target: { value: 'unique' } })
  assert.notEqual(detail().key, key)
})

test('history list failure shows a retry and recovers without reopening settings', async () => {
  const { render, api } = await historyHarness({ list: async () => { throw new Error('ipc') } })
  assert.ok(alertIn(render()))
  assert.equal(find(render(), el => el.props?.children === 'history.empty'), null)
  api.list = async () => historyRows
  named(render(), 'Button', el => el.props.children === 'popup.retry').props.onClick()
  await flush()
  assert.equal(alertIn(render()), null)
  assert.ok(find(render(), el => el.props?.className === 'history-layout'))
})

test('general settings only report successful history clears after persistence', async () => {
  const h = componentHarness('src/renderer/src/settings/sections/General.tsx')
  const render = () => h.render(h.module.GeneralSection)
  const action = () => named(render(), 'ConfirmButton')
  h.window.api.history = { clear: async () => { throw new Error('disk full') } }
  await action().props.onConfirm()
  assert.equal(action().props.label, 'common.delete')
  assert.equal(alertIn(render()).props.children, 'history.clearFailed')
  h.window.api.history.clear = async () => {}
  await action().props.onConfirm()
  assert.equal(action().props.label, 'general.history.cleared')
  assert.equal(alertIn(render()), null)
})

test('duplicate uses the prompt saved by the immediately preceding blur', async () => {
  const h = componentHarness('src/renderer/src/settings/sections/Prompts.tsx')
  const tree = h.render(h.module.PromptsSection)
  named(tree, 'Field', el => el.props.rows === 9).props.onCommit('new system')
  named(tree, 'Button', el => el.props.children === 'prompts.duplicate').props.onClick()
  await flush()
  const [first, copy] = h.store.getState().config.prompts
  assert.equal(first.system, 'new system')
  assert.equal(copy.system, first.system)
  assert.notEqual(copy.id, first.id)
  const next = h.render(h.module.PromptsSection)
  const detail = el => el.props?.className === 'prov-detail'
  assert.equal(find(tree, detail).key, first.id)
  assert.equal(find(next, detail).key, copy.id)
})

test('two rapid toggles of history return to the starting preference', async () => {
  const h = componentHarness('src/renderer/src/settings/sections/General.tsx')
  const tree = h.render(h.module.GeneralSection)
  const toggle = named(named(tree, 'Row', el => el.props.label === 'general.history.enabled'), 'Switch')
  toggle.props.onChange(false)
  toggle.props.onChange(false)
  await flush()
  assert.deepEqual(h.calls.map(p => p.historyEnabled), [false, true])
})

test('history detail shows the incomplete answer notice', async () => {
  const turns = [{ q: 'alpha', a: 'first', incomplete: true }]
  const { render } = await historyHarness({ list: async () => [{ ...historyRows[0], turns }] })
  assert.ok(find(render(), el => el.props?.children === 'popup.incomplete'))
})

test('model replies and diagnostics keep dollar signs in both interface languages', () => {
  const { t } = loadSource('src/shared/i18n.ts')
  const sample = 'Check $& and $$'
  assert.equal(t('zh-CN', 'providers.test.okSample', { ms: 7, sample }), '连接正常（7 ms）：' + sample)
  assert.equal(t('en-US', 'providers.test.fail', { msg: sample }), 'Failed: ' + sample)
})

test('prompt moves use the latest order and keep shortcuts on the first six slots', async () => {
  const h = componentHarness('src/renderer/src/settings/sections/Prompts.tsx')
  const initial = config()
  const prompts = Array.from({ length: 7 }, (_, i) => ({ ...initial.prompts[0], id: String(i) }))
  h.store.getState().receive({ ...initial, prompts, activePromptId: '6' })
  const render = () => h.render(h.module.PromptsSection)
  const move = direction => named(render(), 'Button', el => el.props.children === 'prompts.move' + direction)
  const badge = id => find(find(render(), el => el.key === id && el.type === 'button'), el => el.type === 'kbd')
  assert.equal(move('Down').props.disabled, true)
  assert.equal(badge('6'), null)
  assert.equal(badge('5').props.children.join(''), '⌘6')
  const up = move('Up').props.onClick
  up()
  up()
  await flush()
  assert.deepEqual(Array.from(h.store.getState().config.prompts, p => p.id), ['0', '1', '2', '3', '6', '4', '5'])
  assert.equal(badge('6').props.children.join(''), '⌘5')
  move('Down').props.onClick()
  await flush()
  h.navigator.platform = 'Win32'
  assert.equal(badge('6').props.children.join(''), 'Ctrl+6')
  find(render(), el => el.key === '0' && el.type === 'button').props.onClick()
  assert.equal(move('Up').props.disabled, true)
})

test('history batch deletion preserves failed selection and clears it on retry', async () => {
  const { render, api } = await historyHarness({ deleteMany: async () => { throw new Error('disk full') } })
  const remove = () => named(render(), 'ConfirmButton', el => el.props.label === 'history.deleteSelected')
  named(render(), 'Button', el => el.props.children === 'history.select').props.onClick()
  assert.equal(remove().props.disabled, true)
  named(render(), 'Button', el => el.props.children === 'history.selectAllFiltered').props.onClick()
  await remove().props.onConfirm()
  assert.equal(alertIn(render()).props.children, 'history.deleteFailed')
  assert.equal(remove().props.disabled, false)
  let deleted
  api.deleteMany = async ids => { deleted = ids; return ids.length }
  await remove().props.onConfirm()
  assert.deepEqual([...deleted], ['a', 'b'])
  assert.equal(alertIn(render()), null)
  assert.equal(remove().props.disabled, true)
})

test('history find selects search on Cmd/Ctrl+F outside IME and unregisters on unmount', () => {
  const h = componentHarness('src/renderer/src/settings/sections/History.tsx')
  const calls = []
  let listener
  h.window.api.history = { onChanged: () => () => {}, list: async () => [] }
  h.window.clearTimeout = () => {}
  h.window.addEventListener = (type, fn) => { if (type === 'keydown') listener = fn }
  h.window.removeEventListener = (type, fn) => { if (type === 'keydown' && fn === listener) listener = null }
  const search = find(h.render(h.module.HistorySection), el => el.props?.type === 'search')
  search.props.ref.current = { focus: () => calls.push('focus'), select: () => calls.push('select') }
  const unmount = h.effects[0]()
  const press = opts => listener({ key: 'f', preventDefault: () => calls.push('prevent'), ...opts })
  press({})
  press({ metaKey: true, isComposing: true })
  press({ ctrlKey: true, keyCode: 229 })
  press({ ctrlKey: true, shiftKey: true })
  assert.deepEqual(calls, [])
  press({ metaKey: true })
  press({ ctrlKey: true })
  assert.deepEqual(calls, ['prevent', 'focus', 'select', 'prevent', 'focus', 'select'])
  unmount()
  assert.equal(listener, null)
})

test('history Copy Q&A includes the question and gives separate feedback', async () => {
  const { render, navigator } = await historyHarness()
  let copied
  navigator.clipboard = { writeText: async value => { copied = value } }
  named(render(), 'Button', el => el.props.children?.props?.children === 'history.copyQA').props.onClick()
  await flush()
  assert.equal(copied, '**Q:**\n\nalpha\n\n**A:**\n\nfirst')
  assert.ok(find(render(), el => el.props?.children === 'popup.copied'))
  assert.ok(find(render(), el => el.props?.children === 'history.copyAnswer'))
})

test('a background update hiding checked history rows changes both confirmation and deletion', async () => {
  let refresh, deleted
  const { render, api } = await historyHarness({
    onChanged: callback => { refresh = callback },
    deleteMany: async ids => { deleted = [...ids]; return ids.length }
  })
  const remove = () => named(render(), 'ConfirmButton', el => el.props.label === 'history.deleteSelected')
  find(render(), el => el.props?.type === 'search').props.onChange({ target: { value: 'fixture' } })
  named(render(), 'Button', el => el.props.children === 'history.select').props.onClick()
  named(render(), 'Button', el => el.props.children === 'history.selectAllFiltered').props.onClick()
  const original = remove().key
  api.list = async () => [{ ...historyRows[0], model: 'changed' }, historyRows[1]]
  refresh()
  await flush()
  assert.notEqual(remove().key, original)
  assert.equal(remove().props.confirmLabel, 'history.deleteSelectedConfirm:1')
  assert.equal(find(render(), el => el.props?.role === 'status').props.children.at(-1), 1)
  await remove().props.onConfirm()
  assert.deepEqual(deleted, ['b'])
})

test('shortcut recorder shows a rejected change and accepts the same keys after release', async () => {
  const attempts = []
  const h = componentHarness('src/renderer/src/settings/sections/Interaction.tsx', {
    patch: async ({ shortcut }) => {
      attempts.push(shortcut)
      return attempts.length === 1 ? config() : { ...config(), shortcut }
    }
  })
  let keydown
  h.window.addEventListener = (name, fn) => { if (name === 'keydown') keydown = fn }
  h.window.api.app = { shortcutStatus: async () => ({ ok: true }) }
  const render = () => h.render(h.module.InteractionSection)
  const record = async () => {
    named(render(), 'Button', el => el.props.children === 'shortcut.change').props.onClick()
    render()
    const cleanup = h.effects.at(-1)()
    keydown({ key: 'x', code: 'KeyX', altKey: true, preventDefault() {}, stopPropagation() {} })
    cleanup()
    await flush()
  }
  const conflict = () => named(render(), 'Row', el => el.props.label === 'shortcut.conflict')
  await record()
  assert.ok(conflict())
  assert.equal(named(render(), 'Kbd').props.accelerator, config().shortcut)
  await record()
  assert.equal(conflict(), null)
  assert.equal(named(render(), 'Kbd').props.accelerator, 'Alt+X')
  assert.deepEqual(attempts, ['Alt+X', 'Alt+X'])
})

test('General export/import round-trips appendShortcut and renders capture row descriptions', async () => {
  const h = componentHarness('src/renderer/src/settings/sections/General.tsx')
  await h.store.getState().patch({ appendShortcut: 'Control+Shift+S' })
  h.calls.length = 0
  const tree = h.render(h.module.GeneralSection)
  assert.equal(named(tree, 'Row', el => el.props.label === 'general.selectionMode').props.desc, 'general.selectionMode.desc')
  assert.equal(named(tree, 'Row', el => el.props.label === 'general.clipboardFallback').props.desc, 'general.clipboardFallback.desc')
  assert.equal(named(tree, 'Row', el => el.props.label === 'general.hideOnBlur').props.desc, 'general.hideOnBlur.desc')
  named(tree, 'Button', (el) => el.props.children?.[1]?.props.children === 'common.export').props.onClick()
  const exported = JSON.parse(h.blobs[0])
  assert.equal(exported.appendShortcut, 'Control+Shift+S')
  const input = find(tree, (el) => el.type === 'input' && el.props.type === 'file')
  input.props.onChange({ target: { files: [{ text: async () => JSON.stringify(exported) }], value: 'cfg.json' } })
  await flush()
  assert.equal(h.calls[0].appendShortcut, 'Control+Shift+S')
})

test('reasoning depth i18n avoids raw API parameter jargon in both locales', () => {
  const { t } = loadSource('src/shared/i18n.ts')
  for (const locale of ['zh-CN', 'en-US']) {
    for (const key of [
      'providers.reasoningStyle',
      'providers.reasoningStyle.desc',
      'providers.reasoningStyle.effort',
      'providers.reasoningStyle.deepseek',
      'providers.reasoningStyle.anthropic',
      'providers.reasoningStyle.openrouter',
      'providers.reasoningStyle.none',
      'models.reasoningLevel',
      'models.reasoningLevel.desc',
      'providers.models.reasoningHint'
    ]) {
      const value = t(locale, key)
      assert.equal(/reasoning_effort|adaptive thinking|output_config/i.test(value), false, `${locale}:${key} leaked jargon: ${value}`)
    }
  }
})

test('macOS Option+Shift+letter shows gentle warning and one-click recommended switch without overwriting saved shortcut', async () => {
  const h = componentHarness('src/renderer/src/settings/sections/Interaction.tsx')
  h.window.api.app = { shortcutStatus: async () => ({ ok: true, appendOk: true }) }
  const macTree = h.render(h.module.InteractionSection)
  const warnRow = named(macTree, 'Row', el => el.props.label === 'shortcut.macOptionShiftTitle')
  assert.ok(warnRow)
  assert.equal(warnRow.props.desc, 'shortcut.macOptionShiftWarn')
  assert.equal(h.calls.length, 0, 'warning must never auto-overwrite saved shortcut')
  named(warnRow, 'Button').props.onClick()
  await flush()
  assert.equal(h.calls[0].shortcut, 'Control+Shift+D')

  h.navigator.platform = 'Win32'
  assert.equal(named(h.render(h.module.InteractionSection), 'Row', el => el.props.label === 'shortcut.macOptionShiftTitle'), null)
})
