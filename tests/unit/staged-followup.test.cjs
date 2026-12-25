const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const React = require('react')
const { loadSource } = require('./load-source.cjs')

const {
  MAX_STAGED_CHARS,
  QUICK_FOLLOWUP_CHIPS,
  composeStagedFollowUp,
  resolveQuickFollowUpChips,
  usePopupStore
} = loadSource('src/renderer/src/popup/state.ts')
const { formatConversationAsMarkdown } = loadSource('src/renderer/src/shared/history-export.ts')
const { BUILTIN_PROMPTS } = loadSource('src/shared/defaults.ts')
const { t } = loadSource('src/shared/i18n.ts')

function resetStore() {
  usePopupStore.getState().applyActivate({
    text: 'initial context',
    source: 'selection',
    autoQuery: true
  })
  usePopupStore.getState().applyEvent({ type: 'start', requestId: 'r1', model: 'm1' })
  usePopupStore.getState().applyDeltas([{ channel: 'text', delta: 'initial answer' }])
  usePopupStore.getState().applyEvent({ type: 'done', requestId: 'r1', elapsedMs: 120 })
}

function appAppendHarness({ visible = true, pinned = true, focused = false, trusted = true, capture = { text: 'grabbed snippet', source: 'selection' } } = {}) {
  const calls = [], sent = []
  const cfg = { selectionMode: 'auto', clipboardFallback: false, shortcut: 'Alt+Shift+D', appendShortcut: 'Alt+Shift+A' }
  const { AskThisApp } = loadSource('src/main/app.ts', {
    electron: { screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) } },
    './services/permissions': { getAccessibilityStatus: () => ({ trusted }) },
    './services/selection': {
      captureText: async () => {
        calls.push('capture')
        return capture
      }
    },
    './services/session': {
      QuerySession: class {
        constructor() { throw new Error('append must never create or start a QuerySession') }
      }
    },
    './windows/popup': {},
    './windows/settings': {},
    './tray': { destroyTray: () => {} },
    './ai/client': {},
    './services/shortcuts': {
      registerShortcut: () => true,
      registerAppendShortcut: () => false,
      unregisterAppendShortcut: () => calls.push('unregisterAppend'),
      getRegisteredShortcut: () => 'Alt+Shift+D',
      getRegisteredAppendShortcut: () => 'Alt+Shift+A',
      registerEscapeGuard: () => true,
      unregisterEscapeGuard: () => {},
      unregisterAll: () => {}
    },
    './utils/paths': { rendererEntry: () => 'popup', preloadPath: () => 'preload' }
  }, { process: { platform: 'darwin' } })

  const app = Object.create(AskThisApp.prototype)
  app.store = { get: () => cfg }
  app.history = {}
  app.opening = false
  app.appending = false
  app.quitting = false
  app.quickLookGeneration = 1
  app.session = { id: 'live-session', dispose: () => calls.push('dispose'), submit: () => calls.push('submit') }
  app.popup = {
    isVisible: () => visible,
    isPinned: () => pinned,
    setPinned: (v) => { pinned = Boolean(v); calls.push(['setPinned', pinned]) },
    browserWindow: { isFocused: () => focused },
    suspendForCapture: () => { visible = false; calls.push('suspend') },
    resumeAfterCapture: () => { visible = true; calls.push('resume') },
    send: (channel, payload) => sent.push({ channel, payload })
  }
  return {
    app,
    calls,
    sent,
    setVisible: (v) => { visible = v },
    setPinned: (v) => { pinned = v }
  }
}

function popupComponentHarness({ initialStatus = 'done', draft = '' } = {}) {
  const calls = [], effects = [], refs = [], timers = [], listeners = {}, cells = []
  let cursor = 0, refCursor = 0
  resetStore()
  if (initialStatus !== 'done') {
    usePopupStore.getState().applyActivate({ text: 'q', source: 'selection', autoQuery: true })
  }
  const usePopupStoreHook = (select) => (select ? select(usePopupStore.getState()) : usePopupStore.getState())
  usePopupStoreHook.getState = () => usePopupStore.getState()
  const empty = () => null
  const { App } = loadSource('src/renderer/src/popup/App.tsx', {
    react: {
      ...React,
      useCallback: (fn) => refs[refCursor++] ??= fn,
      useEffect: (effect) => effects.push(effect),
      useLayoutEffect: (effect) => effects.push(effect),
      useRef: (initial) => { const i = refCursor++; return refs[i] ??= { current: initial } },
      useState: (initial) => {
        const i = cursor++
        if (!(i in cells)) cells[i] = i === 0 && initial === '' ? draft : typeof initial === 'function' ? initial() : initial
        return [cells[i], (value) => { cells[i] = typeof value === 'function' ? value(cells[i]) : value }]
      }
    },
    './state': { usePopupStore: usePopupStoreHook },
    '../shared/ui': { useT: () => (key, vars) => t('zh-CN', key, vars), LocaleProvider: empty, Button: empty, IconButton: empty, Spinner: empty },
    '../shared/icons': { CloseIcon: empty, CopyIcon: empty, CheckIcon: empty, StopIcon: empty, LockIcon: empty, LogoIcon: empty, GearIcon: empty, RefreshIcon: empty, PinIcon: empty },
    '../shared/markdown': { Markdown: empty }
  }, {
    document: {},
    navigator: { language: 'zh-CN' },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 0,
    window: {
      getSelection: () => null,
      api: {
        config: { get: () => Promise.resolve(null), onChanged: () => () => {} },
        app: { openSettings: () => calls.push(['openSettings']) },
        popup: {
          resize: () => {},
          copy: async (text) => { calls.push(['copy', text]) },
          regenerate: () => calls.push(['regenerate']),
          send: (text) => calls.push(['send', text]),
          close: () => calls.push(['close']),
          stop: () => calls.push(['stop']),
          setPinned: (pinned) => calls.push(['setPinned', pinned]),
          appendSelection: () => calls.push(['appendSelection']),
          quickSwitch: () => Promise.resolve(null)
        }
      },
      setTimeout: (cb) => { timers.push(cb); return timers.length },
      clearTimeout: () => {},
      addEventListener: (type, cb) => { listeners[type] = cb },
      removeEventListener: () => {}
    }
  })

  const card = App().props.children.type
  effects.length = 0; refs.length = 0; cells.length = 0; cursor = 0; refCursor = 0
  let tree = card()
  const render = () => { cursor = 0; refCursor = 0; tree = card(); return tree }
  function find(element, predicate) {
    if (!element || typeof element !== 'object') return null
    if (predicate(element)) return element
    if (element.type?.$$typeof === Symbol.for('react.memo')) return find({ ...element, type: element.type.type }, predicate)
    for (const child of [element.props?.children].flat(Infinity)) {
      const hit = find(child, predicate)
      if (hit) return hit
    }
    return null
  }
  function findAll(element, predicate, out = []) {
    if (!element || typeof element !== 'object') return out
    if (predicate(element)) out.push(element)
    if (element.type?.$$typeof === Symbol.for('react.memo')) return findAll({ ...element, type: element.type.type }, predicate, out)
    for (const child of [element.props?.children].flat(Infinity)) findAll(child, predicate, out)
    return out
  }
  return { calls, effects, listeners, render, find: (p) => find(tree, p), findAll: (p) => findAll(tree, p) }
}

test('1) appending 3 snippets preserves exact content and order in the composed request', () => {
  resetStore()
  const store = usePopupStore.getState()
  assert.equal(store.appendStagedSnippet('第一段原文 A'), true)
  assert.equal(store.appendStagedSnippet('第二段原文\n带换行 B'), true)
  assert.equal(store.appendStagedSnippet('第三段原文 `code()` C'), true)

  const snippets = usePopupStore.getState().stagedSnippets
  assert.equal(snippets.length, 3)
  assert.deepEqual(Array.from(snippets, (s) => s.text), [
    '第一段原文 A',
    '第二段原文\n带换行 B',
    '第三段原文 `code()` C'
  ])

  const composed = composeStagedFollowUp(snippets, '对比这三段的核心差异')
  assert.equal(
    composed,
    '[片段 1]\n第一段原文 A\n\n[片段 2]\n第二段原文\n带换行 B\n\n[片段 3]\n第三段原文 `code()` C\n\n对比这三段的核心差异'
  )
})

test('2) removing snippet #2 excludes it while keeping #1 and #3 in order', () => {
  resetStore()
  const store = usePopupStore.getState()
  store.appendStagedSnippet('alpha')
  store.appendStagedSnippet('beta')
  store.appendStagedSnippet('gamma')

  const secondId = usePopupStore.getState().stagedSnippets[1].id
  usePopupStore.getState().removeStagedSnippet(secondId)

  const remaining = usePopupStore.getState().stagedSnippets
  assert.deepEqual(Array.from(remaining, (s) => s.text), ['alpha', 'gamma'])
  assert.equal(
    composeStagedFollowUp(remaining, 'compare'),
    '[片段 1]\nalpha\n\n[片段 2]\ngamma\n\ncompare'
  )
})

test('3) append-only triggers 0 model requests; quick chip sends once with staged snippets and blocks double-send while busy', async () => {
  const main = appAppendHarness({ visible: true, pinned: true, focused: true, capture: { text: 'selected excerpt', source: 'selection' } })
  await main.app.appendSelectionToPopup()
  assert.deepEqual(main.calls, [['setPinned', true], 'suspend', 'capture', 'resume'])
  assert.equal(main.calls.includes('dispose'), false, 'append must preserve live QuerySession')
  assert.equal(main.calls.includes('submit'), false, 'append must send 0 model requests')
  assert.deepEqual(structuredClone(main.sent), [{ channel: 'popup:append-snippet', payload: { text: 'selected excerpt', source: 'selection' } }])

  const h = popupComponentHarness({ initialStatus: 'done' })
  usePopupStore.getState().appendStagedSnippet('snippet one')
  h.render()

  const chips = h.findAll((el) => el.props?.className === 'quick-chip')
  assert.equal(chips.length, 3)
  assert.deepEqual(chips.map((c) => c.props.children), ['造 2 个例句', '近义词辨析', '易错用法'])
  assert.equal(h.calls.length, 0, 'rendering/staging produces 0 sends')

  // Rapid double-click on the first quick chip must send exactly once.
  chips[0].props.onClick()
  chips[0].props.onClick()

  const sends = h.calls.filter(([action]) => action === 'send')
  assert.equal(sends.length, 1)
  assert.equal(
    sends[0][1],
    `[片段 1]\nsnippet one\n\n${t('zh-CN', 'popup.chip.examples2.prompt')}`
  )
  assert.equal(usePopupStore.getState().stagedSnippets.length, 0)
  assert.equal(usePopupStore.getState().status, 'waiting')

  h.render()
  assert.equal(h.findAll((el) => el.props?.className === 'quick-chip').length, 0, 'chips hide while busy')
})

test('3b) quick follow-up chips dynamically match lookup word, math, code, and polish contexts', () => {
  const labels = (promptId, q) => Array.from(resolveQuickFollowUpChips(promptId, q), (c) => t('zh-CN', c.labelKey))
  assert.deepEqual(labels('lookup', 'council'), ['造 2 个例句', '近义词辨析', '易错用法'])
  assert.deepEqual(labels('step-trace', '$$\\frac{a}{b}$$'), ['代入数字算一遍', '举个反例', '画成对比表'])
  assert.deepEqual(labels('explain-code', 'const add = (a, b) => a + b'), ['逐行走一遍', '有哪些边界坑', '给个最小示例'])
  assert.deepEqual(labels('unslop-zh', '这是一段需要润色的中文草稿。'), ['再自然口语一点', '压短 30%', '说明改了哪'])
  assert.deepEqual(labels('summarize', '这是一篇很长的文章讨论分布式系统一致性协议。'), ['举个具体例子', '画成对比表', '压缩成 3 条要点'])
})

test('4) visible card appends directly and auto-pins without prior Cmd+P; hidden card ignores; reactivating clears; overflow rejected cleanly', async () => {
  // Visible unpinned card can append directly and auto-pins to stay open.
  const unpinned = appAppendHarness({ visible: true, pinned: false, capture: { text: 'second excerpt', source: 'selection' } })
  await unpinned.app.appendSelectionToPopup()
  assert.deepEqual(unpinned.calls, [['setPinned', true], 'capture'])
  assert.equal(unpinned.sent.length, 1)

  // Hidden card still ignores append to prevent accidental cross-app capture.
  const hidden = appAppendHarness({ visible: false, pinned: true })
  await hidden.app.appendSelectionToPopup()
  assert.equal(hidden.calls.length, 0)
  assert.equal(hidden.sent.length, 0)

  // Grab button is directly visible whenever the card has a turn (no prior Cmd+P required).
  const h = popupComponentHarness({ initialStatus: 'done' })
  h.effects.forEach((effect) => effect())
  const grabBtn = h.find((el) => el.props?.className === 'composer__grab')
  assert.ok(grabBtn, '+ Grab button should be immediately available when card is open')

  // Context budget guard: reject overflow without silent truncation.
  const first = 'A'.repeat(MAX_STAGED_CHARS - 10)
  assert.equal(usePopupStore.getState().appendStagedSnippet(first), true)
  assert.equal(usePopupStore.getState().appendStagedSnippet('B'.repeat(11)), false)
  assert.equal(usePopupStore.getState().stagedSnippets.length, 1)
  assert.equal(usePopupStore.getState().stagedSnippets[0].text.length, MAX_STAGED_CHARS - 10)
  assert.equal(usePopupStore.getState().stagedError, 'STAGED_LIMIT_EXCEEDED')
  h.render()
  const alertEl = h.find((el) => el.props?.role === 'alert' && el.props?.className?.includes('staged-error'))
  assert.ok(alertEl)
  assert.ok(alertEl.props.children.includes(String(MAX_STAGED_CHARS)))

  // Reactivating card clears both staged snippets and stagedError.
  usePopupStore.getState().applyActivate({ text: 'new card', source: 'selection', autoQuery: true })
  assert.equal(usePopupStore.getState().stagedSnippets.length, 0)
  assert.equal(usePopupStore.getState().stagedError, '')
})

test('4b) independent append shortcut gracefully falls back when taken or conflicting with primary shortcut', () => {
  const registered = new Map()
  const taken = new Set(['Alt+Shift+A'])
  const shortcuts = loadSource('src/main/services/shortcuts.ts', {
    electron: {
      globalShortcut: {
        register(accel, fn) {
          if (taken.has(accel) || registered.has(accel)) return false
          registered.set(accel, fn)
          return true
        },
        unregister: (accel) => registered.delete(accel),
        unregisterAll: () => registered.clear()
      }
    }
  })

  let primaryCalls = 0
  assert.equal(shortcuts.registerShortcut('Alt+Shift+D', () => primaryCalls++), true)
  assert.equal(shortcuts.registerAppendShortcut('Alt+Shift+A', () => {}), false)
  assert.equal(shortcuts.registerAppendShortcut('Alt+Shift+D', () => {}), false)
  assert.equal(shortcuts.getRegisteredShortcut(), 'Alt+Shift+D')
  assert.equal(shortcuts.getRegisteredAppendShortcut(), null)
  registered.get('Alt+Shift+D')()
  assert.equal(primaryCalls, 1)

  let appendCalls = 0
  assert.equal(shortcuts.registerAppendShortcut('Alt+Shift+S', () => appendCalls++), true)
  assert.equal(shortcuts.getRegisteredAppendShortcut(), 'Alt+Shift+S')
  registered.get('Alt+Shift+S')()
  assert.equal(appendCalls, 1)
})

test('4c) PopupWindow suspendForCapture and resumeAfterCapture preserve pinned state, position, and height', () => {
  const calls = []
  let bounds = { x: 100, y: 120, width: 480, height: 132 }
  const screen = new EventEmitter()
  screen.getCursorScreenPoint = () => ({ x: 10, y: 10 })
  screen.getDisplayNearestPoint = () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } })
  screen.getDisplayMatching = () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } })
  class Window extends EventEmitter {
    constructor(opts) {
      super()
      bounds = { x: 0, y: 0, width: opts.width, height: opts.height }
      this.webContents = new EventEmitter()
      this.webContents.setWindowOpenHandler = () => {}
      this.webContents.isLoadingMainFrame = () => false
      this.webContents.insertCSS = async () => 'css'
      this.webContents.removeInsertedCSS = async () => {}
    }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    loadFile() {}
    isDestroyed() { return false }
    getBounds() { return { ...bounds } }
    setBounds(next) { bounds = { ...next } }
    showInactive() { calls.push('showInactive') }
    moveTop() { calls.push('moveTop') }
    hide() { calls.push('hide'); this.emit('blur') }
  }
  let blurHidden = 0
  const { PopupWindow } = loadSource('src/main/windows/popup.ts', {
    electron: { BrowserWindow: Window, shell: {}, screen }
  }, { process: { platform: 'darwin', env: {} } })
  const popup = new PopupWindow(() => ({ windowWidth: 480, maxWindowHeight: 560, hideOnBlur: true }), () => blurHidden++)
  popup.ensureCreated({ file: 'popup.html' }, 'preload.js')
  popup.show(false)
  popup.setHeight(310)
  popup.setPinned(true)
  bounds = { ...bounds, x: 420, y: 200 }
  popup.browserWindow.emit('moved')

  popup.suspendForCapture()
  assert.equal(popup.isPinned(), true)
  assert.equal(blurHidden, 0)
  popup.resumeAfterCapture()
  assert.equal(popup.isPinned(), true)
  assert.deepEqual(popup.browserWindow.getBounds(), { x: 420, y: 200, width: 480, height: 310 })
  assert.deepEqual(calls, ['showInactive', 'moveTop', 'hide', 'showInactive', 'moveTop'])
})

test('5) formatConversationAsMarkdown faithfully preserves all staged snippets and follow-up text', () => {
  const composed = composeStagedFollowUp(
    [
      { text: '定理 A: 所有连续函数都可导？' },
      { text: '```js\nconst f = x => Math.abs(x)\n```' }
    ],
    '请结合这两个片段举个反例'
  )
  const md = formatConversationAsMarkdown([
    { q: '什么是可导性？', a: '函数在某点存在有限导数。' },
    { q: composed, a: 'f(x) = |x| 在 x = 0 处连续但不可导。' }
  ])

  assert.ok(md.includes('[片段 1]\n定理 A: 所有连续函数都可导？'))
  assert.ok(md.includes('[片段 2]\n```js\nconst f = x => Math.abs(x)\n```'))
  assert.ok(md.includes('请结合这两个片段举个反例'))
  assert.ok(md.includes('f(x) = |x| 在 x = 0 处连续但不可导。'))
})

test('6) every real BUILTIN_PROMPTS preset resolves context-appropriate follow-up chips for lookup word and long sentence', () => {
  const longSentence = 'Distributed consensus protocols require a strict quorum to avoid split-brain writes during network partitions.'
  const expected = {
    'lookup-zh': {
      word: ['造 2 个例句', '近义词辨析', '易错用法'],
      long: ['拆解长难句', '核心术语', '一句话总结']
    },
    'lookup-en': {
      word: ['造 2 个例句', '近义词辨析', '易错用法'],
      long: ['拆解长难句', '核心术语', '一句话总结']
    },
    'translate-zh': {
      word: ['拆解长难句', '核心术语', '一句话总结'],
      long: ['拆解长难句', '核心术语', '一句话总结']
    },
    'exam-translate': {
      word: ['拆解长难句', '核心术语', '一句话总结'],
      long: ['拆解长难句', '核心术语', '一句话总结']
    },
    'explain-code': {
      word: ['逐行走一遍', '有哪些边界坑', '给个最小示例'],
      long: ['逐行走一遍', '有哪些边界坑', '给个最小示例']
    },
    summarize: {
      word: ['举个具体例子', '画成对比表', '压缩成 3 条要点'],
      long: ['举个具体例子', '画成对比表', '压缩成 3 条要点']
    },
    polish: {
      word: ['再自然口语一点', '压短 30%', '说明改了哪'],
      long: ['再自然口语一点', '压短 30%', '说明改了哪']
    },
    'unslop-zh': {
      word: ['再自然口语一点', '压短 30%', '说明改了哪'],
      long: ['再自然口语一点', '压短 30%', '说明改了哪']
    },
    'adhd-read': {
      word: ['核心结论', '行动清单', '画成对比表'],
      long: ['核心结论', '行动清单', '画成对比表']
    },
    'step-trace': {
      word: ['代入数字算一遍', '举个反例', '画成对比表'],
      long: ['代入数字算一遍', '举个反例', '画成对比表']
    }
  }

  const realIds = Array.from(BUILTIN_PROMPTS, (p) => p.id)
  assert.deepEqual(realIds.slice().sort(), Object.keys(expected).sort(), 'coverage must match every BUILTIN_PROMPTS id')

  for (const preset of BUILTIN_PROMPTS) {
    const wordChips = resolveQuickFollowUpChips(preset.id, 'council')
    const longChips = resolveQuickFollowUpChips(preset.id, longSentence)
    assert.deepEqual(Array.from(wordChips, (c) => t('zh-CN', c.labelKey)), expected[preset.id].word, `${preset.id} (word)`)
    assert.deepEqual(Array.from(longChips, (c) => t('zh-CN', c.labelKey)), expected[preset.id].long, `${preset.id} (long)`)
    for (const chip of [...wordChips, ...longChips]) {
      for (const locale of ['zh-CN', 'en-US']) {
        assert.notEqual(t(locale, chip.labelKey), chip.labelKey, `${locale} missing ${chip.labelKey}`)
        assert.notEqual(t(locale, chip.promptKey), chip.promptKey, `${locale} missing ${chip.promptKey}`)
      }
    }
  }
})

test('7) empty grab emits empty-selection feedback and clears cleanly on next submit', async () => {
  const h = appAppendHarness({ capture: { text: '   ', source: 'none' } })
  await h.app.appendSelectionToPopup()
  assert.deepEqual(JSON.parse(JSON.stringify(h.sent)), [{ channel: 'popup:append-snippet', payload: { text: '', source: 'none' } }])

  const ui = popupComponentHarness()
  usePopupStore.getState().setStagedError('EMPTY_SELECTION')
  ui.render()
  assert.ok(ui.find((el) => el.props?.children === t('zh-CN', 'popup.emptySelection')))

  usePopupStore.getState().addUserTurn('手动粘贴的问题')
  assert.equal(usePopupStore.getState().stagedError, '')
})
