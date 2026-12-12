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
  ui.useT = () => (key) => key
  const module = loadSource(file, {
    react: { ...React, useEffect: (effect) => effects.push(effect), useMemo: (fn) => fn(), useRef: (value) => ({ current: value }),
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
  await assert.rejects(store.getState().patch({ theme: 'dark' }), /disk full/)
  await Promise.all([
    store.getState().patch((latest) => ({ prompts: [...latest.prompts, { id: 'a', name: 'A', system: '', template: '' }] })),
    store.getState().patch((latest) => ({ prompts: latest.prompts.map((p) => p.id === 'q' ? { ...p, name: 'Edited' } : p) }))
  ])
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
  assert.equal(h.calls[0].popupFontSize, 18)
  assert.equal(Object.hasOwn(h.calls[0], 'secrets'), false)
  assert.equal(Object.hasOwn(h.calls[0], 'allowPlaintextSecrets'), false)
})

test('invalid import reports failure and never patches config', async () => {
  const h = componentHarness('src/renderer/src/settings/sections/General.tsx')
  const tree = h.render(h.module.GeneralSection), input = find(tree, (el) => el.type === 'input')
  for (const text of ['[]', 'null', '{}', '{']) {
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

test('rapid provider field commits retain both edits', async () => {
  const h = componentHarness('src/renderer/src/settings/sections/Providers.tsx'), { tree } = form(h)
  named(tree, 'Field', (el) => el.props.value === 'P').props.onCommit('Renamed')
  named(tree, 'Field', (el) => el.props.value === 'http://localhost:1234/v1').props.onCommit('http://localhost:5555/v1')
  await flush()
  const p = h.store.getState().config.providers[0]
  assert.equal(p.name, 'Renamed')
  assert.equal(p.baseUrl, 'http://localhost:5555/v1')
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
  named(tree, 'Field', (el) => el.props.value === 'Q').props.onCommit('Renamed')
  named(tree, 'Field', (el) => el.props.rows === 9).props.onCommit('new system')
  await flush()
  const prompt = h.store.getState().config.prompts[0]
  assert.equal(prompt.name, 'Renamed')
  assert.equal(prompt.system, 'new system')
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
