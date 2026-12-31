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

test('v0.6.1: QuickSwitcher keeps all 5 native reasoning levels and header shows native level', () => {
  const React = require('react')
  const { BUILTIN_PROMPTS } = loadSource('src/shared/defaults.ts')
  const state = {
    config: {
      activeProviderId: 'p1',
      activeModelId: 'm1',
      activePromptId: 'lookup-zh',
      reasoningLevel: 'max',
      prompts: BUILTIN_PROMPTS,
      providers: [{ id: 'p1', name: 'P1', models: [{ id: 'm1' }] }]
    },
    model: 'm1',
    turns: [],
    status: 'idle',
    activationSeq: 1,
    setConfig(next) { state.config = next }
  }
  const usePopupStore = (sel) => (sel ? sel(state) : state)
  usePopupStore.getState = () => state
  const empty = () => null
  let cursor = 0
  const cells = []
  const { App } = loadSource('src/renderer/src/popup/App.tsx', {
    react: {
      ...React,
      useCallback: (fn) => fn,
      useEffect: () => {},
      useLayoutEffect: () => {},
      useRef: (v) => ({ current: v }),
      useState: (init) => {
        const i = cursor++
        if (!(i in cells)) cells[i] = typeof init === 'function' ? init() : init
        return [cells[i], (v) => { cells[i] = typeof v === 'function' ? v(cells[i]) : v }]
      }
    },
    './state': { usePopupStore },
    '../shared/ui': { useT: () => (k) => k, LocaleProvider: empty, Button: empty, IconButton: empty, Spinner: empty },
    '../shared/icons': { CloseIcon: empty, CopyIcon: empty, CheckIcon: empty, StopIcon: empty, LockIcon: empty, LogoIcon: empty, GearIcon: empty, RefreshIcon: empty, PinIcon: empty },
    '../shared/markdown': { Markdown: empty }
  }, {
    document: {},
    navigator: { language: 'zh-CN', platform: 'MacIntel' },
    window: {
      getSelection: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
      api: { config: { get: async () => state.config, onChanged: () => () => {} }, popup: { quickSwitch: async () => state.config }, app: {} }
    }
  })
  const find = (el, pred) => {
    if (!el || typeof el !== 'object') return null
    if (pred(el)) return el
    for (const c of [el.props?.children].flat(Infinity)) {
      const hit = find(c, pred)
      if (hit) return hit
    }
    return null
  }
  const card = App().props.children.type
  cursor = 0
  let tree = card()
  const modelBtn = find(tree, (el) => el.props?.['aria-expanded'] === false)
  assert.ok(modelBtn.props.title.includes('level.max'), 'header must show native level.max')
  modelBtn.props.onClick()
  cursor = 0
  tree = card()
  const swEl = find(tree, (el) => el.type?.name === 'QuickSwitcher')
  const swTree = swEl.type(swEl.props)
  const segs = []
  const walk = (el) => {
    if (!el || typeof el !== 'object') return
    if (el.type === 'button' && el.props?.className?.includes('switcher__seg')) segs.push(el)
    for (const c of [el.props?.children].flat(Infinity)) walk(c)
  }
  walk(swTree)
  assert.deepEqual(segs.map((s) => s.props.children), ['level.off', 'level.low', 'level.medium', 'level.high', 'level.max'])
  assert.equal(segs[4].props['aria-pressed'], true)
})

test('v0.6.1: pastedImages supports Finder image copy while keeping Office text-over-image priority', () => {
  const { pastedImages, droppedImages } = loadSource('src/renderer/src/popup/images.ts')
  const imgFile = { name: 'formula.png', type: 'image/png' }
  // Finder copies image file + sets text/plain to the filename
  assert.deepEqual(Array.from(pastedImages({ files: [imgFile], getData: () => 'formula.png' })), [imgFile])
  // Office / Excel copies text + sets a generic image preview
  assert.deepEqual(Array.from(pastedImages({ files: [{ name: 'image.png', type: 'image/png' }], getData: () => 'Row1\tRow2' })), [])
  // Clipboard items fallback when files is empty
  assert.deepEqual(
    Array.from(pastedImages({ files: [], items: [{ kind: 'file', getAsFile: () => imgFile }], getData: () => '' })),
    [imgFile]
  )
  // Drag and drop extracts image files by MIME or extension
  const heicFile = { name: 'IMG_001.HEIC', type: '' }
  assert.deepEqual(Array.from(droppedImages({ files: [imgFile, heicFile, { name: 'notes.txt', type: 'text/plain' }] })), [imgFile, heicFile])
})

test('v0.6.1: macOS application menu keeps Edit roles without hijacking Cmd+R / Cmd+= / Cmd+- / Cmd+0', () => {
  let installed = null
  const { AskThisApp } = loadSource('src/main/app.ts', {
    electron: {
      app: { name: 'AskThis', getLocale: () => 'zh-CN' },
      Menu: {
        buildFromTemplate: (tpl) => tpl,
        setApplicationMenu: (menu) => { installed = menu }
      }
    },
    './windows/popup': {}, './windows/settings': {}, './tray': {}, './ai/client': {},
    './services/permissions': {}, './services/selection': {}, './services/session': {},
    './services/shortcuts': {}, './services/screenshot': {}, './utils/paths': {}
  }, { process: { platform: 'darwin' } })
  const app = Object.create(AskThisApp.prototype)
  app.store = { get: () => ({ locale: 'zh-CN' }) }
  app.popup = { browserWindow: null }
  app.setupApplicationMenu()
  assert.ok(Array.isArray(installed))
  const roles = installed.flatMap((m) => (m.submenu || []).map((i) => i.role)).filter(Boolean)
  for (const required of ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll']) {
    assert.ok(roles.includes(required), `Edit role ${required} must remain`)
  }
  for (const forbidden of ['reload', 'forceReload', 'zoomIn', 'zoomOut', 'resetZoom']) {
    assert.equal(roles.includes(forbidden), false, `Default role ${forbidden} must not hijack popup shortcuts`)
  }
})

test('v0.6.1: popup styles define image preview, turn images, attach bar, and copy-more menu', () => {
  const css = fs.readFileSync(path.join(__dirname, '../../src/renderer/src/popup/styles.css'), 'utf8')
  for (const sel of ['.staged-image', '.staged-image img', '.turn__images', '.turn__images img', '.composer__attach', '.copy-more__menu', '.switcher__library']) {
    assert.ok(css.includes(sel), `styles.css must define ${sel}`)
  }
})

test('v0.6.1: Shift+punctuation records valid accelerators and image payload errors classify cleanly', () => {
  const { buildAccelerator } = loadSource('src/renderer/src/settings/sections/Interaction.tsx', {
    '../../shared/ui': {}, '../store': {}
  })
  assert.equal(buildAccelerator({ ctrlKey: true, shiftKey: true, key: '_', code: 'Minus' }, true), 'Control+Shift+Minus')
  assert.equal(buildAccelerator({ metaKey: true, shiftKey: true, key: '>', code: 'Period' }, true), 'CommandOrControl+Shift+Period')

  const { isVisionUnsupported } = loadSource('src/main/ai/errors.ts')
  assert.equal(isVisionUnsupported('invalid_messages'), true)
})
