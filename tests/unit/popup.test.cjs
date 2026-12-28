const { test } = require('node:test')
const assert = require('node:assert/strict')
const { loadSource } = require('./load-source.cjs')
const React = require('react')

function popupHarness({ needsPermission = true, draft = ' typed question ', turns = [], status = 'idle', question = '', config = null, model = '', writeText, quickSwitch } = {}) {
  const calls = [], effects = [], refs = [], timers = [], listeners = {}, cells = [], frames = []
  let cursor = 0, refCursor = 0
  const document = {}
  const state = { config, model, setConfig: (next) => { state.config = next }, needsPermission, question, turns, status, activationSeq: 1, addUserTurn: (text) => calls.push(['turn', text]) }
  const usePopupStore = (select) => select ? select(state) : state
  usePopupStore.getState = () => state
  const empty = () => null
  const { App } = loadSource('src/renderer/src/popup/App.tsx', {
    react: { ...React, useCallback: (fn) => refs[refCursor++] ??= fn,
      useEffect: (effect) => effects.push(effect), useLayoutEffect: (effect) => effects.push(effect), useRef: (initial) => { const i = refCursor++; return refs[i] ??= { current: initial } }, useState: (initial) => { const i = cursor++; if (!(i in cells)) cells[i] = i === 0 && initial === '' ? draft : typeof initial === 'function' ? initial() : initial; return [cells[i], (value) => { cells[i] = typeof value === 'function' ? value(cells[i]) : value }] } },
    './state': { usePopupStore },
    '../shared/ui': { useT: () => (key) => key, LocaleProvider: empty, Button: empty, IconButton: empty, Spinner: empty },
    '../shared/icons': { CloseIcon: empty, CopyIcon: empty, CheckIcon: empty, StopIcon: empty, LockIcon: empty, LogoIcon: empty, GearIcon: empty, RefreshIcon: empty, PinIcon: empty },
    '../shared/markdown': { Markdown: empty }
  }, { document, navigator: { language: 'en-US' },
    ResizeObserver: class {
      constructor(callback) { listeners.resize = callback }
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: (callback) => frames.push(callback),
    window: {
    getSelection: () => null,
    api: {
      config: { get: () => Promise.resolve(config), onChanged: () => () => {} },
      app: { openSettings: () => calls.push(['openSettings']) },
      popup: {
        resize: (height) => calls.push(['resize', height]),
        copy: writeText ?? (async (text) => { calls.push(['copy', text]) }),
        regenerate: () => calls.push(['regenerate']),
        send: (text) => calls.push(['send', text]),
        close: () => calls.push(['close']),
        stop: () => calls.push(['stop']),
        setPinned: (pinned) => calls.push(['setPinned', pinned]),
        quickSwitch: quickSwitch ?? ((patch) => { calls.push(['quickSwitch', patch]); return Promise.resolve(config) })
      }
    },
    setTimeout: (callback) => { timers.push(callback); return timers.length }, clearTimeout: () => {},
    addEventListener: (type, callback) => { listeners[type] = callback }, removeEventListener: () => {}
  } })
  const card = App().props.children.type
  effects.length = 0
  refs.length = 0
  cells.length = 0
  cursor = 0; refCursor = 0
  let tree = card()
  const render = () => { cursor = 0; refCursor = 0; tree = card(); return tree }
  function find(element, predicate) {
    if (!element || typeof element !== 'object') return null
    if (predicate(element)) return element
    if (element.type?.$$typeof === Symbol.for('react.memo')) {
      return find({ ...element, type: element.type.type }, predicate)
    }
    for (const child of [element.props?.children].flat(Infinity)) {
      const found = find(child, predicate)
      if (found) return found
    }
    return null
  }
  const mount = (element) => {
    const stateStart = cursor, refStart = refCursor
    return () => { cursor = stateStart; refCursor = refStart; return element.type(element.props) }
  }
  const resize = () => { listeners.resize(); frames.shift()() }
  return { calls, effects, refs, timers, listeners, cells, state, render, mount, document, resize, find: (predicate) => find(tree, predicate), inTree: find, input: find(tree, (el) => el.props?.className === 'composer__input') }
}

test('Enter ignores IME composition and whitespace-only input', () => {
  const h = popupHarness({ needsPermission: false })
  h.input.props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: true }, preventDefault() {} })
  assert.equal(h.calls.length, 0)
  const blank = popupHarness({ draft: '   ' })
  blank.input.props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} })
  assert.equal(blank.calls.length, 0)
})

test('Escape closes the card except during IME composition', () => {
  const h = popupHarness()
  h.effects.forEach((effect) => effect())
  h.listeners.keydown({ key: 'Escape', isComposing: true })
  h.listeners.keydown({ key: 'Escape', keyCode: 229 })
  assert.equal(h.calls.length, 0)
  h.listeners.keydown({ key: 'Escape', preventDefault() {} })
  assert.deepEqual(h.calls, [['close']])
})

test('IME keyCode 229 Enter never submits a partial composition', () => {
  const h = popupHarness({ needsPermission: false })
  h.input.props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: false, keyCode: 229 }, preventDefault() {} })
  assert.equal(h.calls.length, 0)
})

test('manual results and retry controls remain visible without Accessibility', () => {
  const h = popupHarness({ turns: [{ q: 'manual', a: '', error: 'NO_PROVIDER' }], status: 'error' })
  assert.ok(h.find((el) => el.type?.name === 'TurnView'), 'must show manually submitted turns')
  assert.ok(h.find((el) => el.props?.children === 'popup.retry'), 'must allow retrying manual queries')
})

test('permission warning is non-blocking: composer exists and receives activation focus', () => {
  const h = popupHarness()
  assert.ok(h.input, 'manual composer must remain available without Accessibility')
  h.refs[1].current = { style: {}, scrollHeight: 26, focus: () => h.calls.push(['focus']) }
  h.effects.forEach((effect) => effect())
  assert.ok(h.calls.some(([action]) => action === 'focus'), 'focus before delayed callbacks')
  h.timers.forEach((callback) => callback())
  assert.ok(h.calls.some(([action]) => action === 'focus'))
  h.input.props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: false }, preventDefault() {} })
  assert.ok(h.calls.some(([action, text]) => action === 'send' && text === 'typed question'))
})


test('continuing history focuses the composer while a fresh selection leaves focus alone', () => {
  const { usePopupStore } = loadSource('src/renderer/src/popup/state.ts')
  for (const restored of [false, true]) {
    usePopupStore.getState().applyActivate({
      text: 'Q', source: 'selection', autoQuery: !restored,
      restoredTurns: restored ? [{ q: 'Q', a: 'A' }] : undefined
    })
    const h = popupHarness()
    Object.assign(h.state, usePopupStore.getState())
    h.input.props.ref.current = { style: {}, scrollHeight: 26, focus: () => h.calls.push('focus') }
    h.effects.forEach((effect) => effect())
    assert.deepEqual(h.calls, restored ? ['focus'] : [])
  }
})

test('blank reactivation keeps only an unsent first draft with unchanged permission', () => {
  const { usePopupStore } = loadSource('src/renderer/src/popup/state.ts')
  const { applyActivate, addUserTurn } = usePopupStore.getState()
  const blank = { text: '', source: 'none', autoQuery: false }
  for (const change of ['none', 'permission', 'sent', 'closed']) {
    applyActivate(blank)
    if (change === 'sent') addUserTurn('Q')
    applyActivate({ ...blank, needsPermission: change === 'permission', resumeDraft: change !== 'closed' })
    const h = popupHarness({ draft: 'half-written' })
    Object.assign(h.state, usePopupStore.getState())
    h.effects.forEach((effect) => effect())
    h.render()
    assert.equal(h.find((el) => el.type === 'textarea').props.value, change === 'none' ? 'half-written' : '', change)
  }
})

test('a manually started conversation uses follow-up semantics after its first turn', () => {
  const h = popupHarness({ needsPermission: false, turns: [{ q: 'typed', a: 'answer' }], status: 'done' })
  assert.equal(h.input.props.placeholder, 'popup.ask.placeholder')
})

test('composer supports multiline drafts and Shift+Enter never sends', () => {
  const h = popupHarness({ needsPermission: false })
  assert.equal(h.input.type, 'textarea')
  h.input.props.onKeyDown({ key: 'Enter', shiftKey: true, nativeEvent: {}, preventDefault() { assert.fail('must allow newline') } })
  assert.equal(h.calls.length, 0)
})

test('holding Enter through completion preserves the draft until a fresh press', () => {
  const h = popupHarness({ needsPermission: false, status: 'streaming' })
  let prevented = 0
  const enter = { key: 'Enter', nativeEvent: {}, preventDefault() { prevented++ } }
  h.input.props.onKeyDown(enter)
  h.state.status = 'done'
  h.render()
  const input = h.find((el) => el.type === 'textarea')
  input.props.onKeyDown({ ...enter, repeat: true })
  assert.equal(prevented, 2)
  assert.deepEqual(h.calls, [])
  h.render()
  assert.equal(h.find((el) => el.type === 'textarea').props.value, ' typed question ')
  input.props.onKeyDown(enter)
  assert.deepEqual(h.calls, [['turn', 'typed question'], ['send', 'typed question']])
})

test('a width change reflows the existing draft in both directions within the height cap', () => {
  const h = popupHarness({ needsPermission: false })
  const shell = { children: [], clientWidth: 500, scrollHeight: 200 }
  const input = { style: {}, scrollHeight: 48, focus() {} }
  h.find((el) => el.props?.['data-status']).props.ref.current = shell
  h.input.props.ref.current = input
  h.effects.forEach((effect) => effect())
  assert.equal(input.style.height, '48px')
  for (const [width, height, expected] of [[320, 92, '92px'], [300, 130, '108px'], [500, 48, '48px']]) {
    shell.clientWidth = width
    input.scrollHeight = height
    h.resize()
    assert.equal(input.style.height, expected)
  }
})

test('scrolling up one line pauses following until the latest button or the actual bottom', () => {
  const h = popupHarness({ needsPermission: false, turns: [{ q: 'q', a: 'partial' }], status: 'streaming' })
  const body = h.find((el) => el.props?.className === 'body')
  const viewport = { scrollHeight: 846, clientHeight: 304, scrollTop: 0 }
  h.find((el) => el.props?.['data-status']).props.ref.current = { children: [], scrollHeight: 420 }
  body.props.ref.current = viewport
  h.effects.forEach((effect) => effect())
  let focused = 0
  h.input.props.ref.current = { focus: () => focused++ }
  const latest = () => h.find((el) => el.props?.className === 'latest')
  for (const resume of ['button', 'scroll']) {
    viewport.scrollTop = viewport.scrollHeight - viewport.clientHeight - 24
    const reading = viewport.scrollTop
    body.props.onScroll()
    h.render()
    assert.ok(latest())
    viewport.scrollHeight += 72
    h.resize()
    assert.equal(viewport.scrollTop, reading)
    if (resume === 'button') latest().props.onClick()
    else {
      viewport.scrollTop = viewport.scrollHeight - viewport.clientHeight - 0.5
      body.props.onScroll()
    }
    h.render()
    assert.equal(latest(), null)
    viewport.scrollHeight += 72
    h.resize()
    assert.equal(viewport.scrollTop, viewport.scrollHeight)
  }
  assert.equal(focused, 1, 'jumping restores the draft focus, manually scrolling leaves focus alone')
})

test('completed turns keep stable memo props and only the current answer offers regenerate', () => {
  const first = { q: 'first', a: 'complete' }
  const h = popupHarness({ turns: [first, { q: 'next', a: '' }], status: 'streaming' })
  const historical = () => h.find((el) => el.props?.turn === first)
  const before = historical()
  assert.equal(before.type.$$typeof, Symbol.for('react.memo'))
  h.state.status = 'done'
  h.state.turns = [first, { q: 'next', a: 'new answer' }]
  h.render()
  const after = historical()
  assert.deepEqual(Object.keys(after.props), Object.keys(before.props))
  for (const key of Object.keys(before.props)) assert.equal(after.props[key], before.props[key])
  const tree = after.type.type(after.props)
  assert.ok(h.inTree(tree, (el) => el.props?.['aria-label'] === 'popup.copy'))
  assert.equal(h.inTree(tree, (el) => el.props?.['aria-label'] === 'popup.regenerate'), null)
})

test('composer offers an explicit send action and contextual stop while busy', () => {
  const ready = popupHarness({ needsPermission: false })
  const send = ready.find((el) => el.props?.['aria-label'] === 'popup.send')
  assert.ok(send)
  send.props.onClick()
  assert.deepEqual(ready.calls, [['turn', 'typed question'], ['send', 'typed question']])
  for (const status of ['waiting', 'streaming']) {
    const busy = popupHarness({ status })
    const stop = busy.find((el) => el.props?.['aria-label'] === 'popup.stop')
    assert.ok(stop)
    busy.input.props.ref.current = { focus: () => busy.calls.push(['focus']) }
    stop.props.onMouseDown({ preventDefault: () => busy.calls.push(['keep-caret']) })
    stop.props.onClick()
    assert.deepEqual(busy.calls, [['keep-caret'], ['stop'], ['focus']])
    assert.notEqual(stop.key, send.key, 'releasing Stop as the response ends must not click Send')
  }
})

test('retry actions avoid interrupting composition and return keyboard focus to the draft', () => {
  for (const status of ['done', 'error']) {
    const h = popupHarness({ turns: [{ q: 'Q', a: 'A', error: status === 'error' ? 'NO_MODEL' : null }], status })
    h.input.props.ref.current = { focus: () => h.calls.push(['focus']) }
    const turn = h.find((el) => el.type?.name === 'TurnView')
    const button = status === 'done'
      ? h.inTree(turn.type(turn.props), (el) => el.props?.['aria-label'] === 'popup.regenerate')
      : h.find((el) => el.props?.children === 'popup.retry')
    const down = new Event('mousedown', { cancelable: true })
    button.props.onMouseDown?.(down)
    assert.equal(down.defaultPrevented, true)
    button.props.onClick()
    assert.deepEqual(h.calls, [['regenerate'], ['focus']])
  }
})

test('copy belongs to the answer and keeps the conversation open', async () => {
  const h = popupHarness({ turns: [{ q: 'first', a: 'answer', reasoning: '', error: null }], status: 'done' })
  const turn = h.find((el) => el.type?.name === 'TurnView')
  const rendered = turn.type(turn.props)
  const copy = h.inTree(rendered, (el) => el.props?.['aria-label'] === 'popup.copy')
  assert.ok(copy, 'answer has its own copy action')
  await copy.props.onClick()
  h.timers.forEach((cb) => cb())
  assert.deepEqual(h.calls, [['copy', 'answer']])
})

test('stopping before the first answer token retains a regenerate action', () => {
  for (const reasoning of ['', 'thinking only']) {
    const h = popupHarness({ turns: [{ q: 'first', a: '', reasoning, error: null, stopped: true }], status: 'done' })
    const turn = h.find((el) => el.type?.name === 'TurnView')
    const rendered = turn.type(turn.props)
    const regenerate = h.inTree(rendered, (el) => el.props?.['aria-label'] === 'popup.regenerate')
    assert.ok(regenerate)
    assert.equal(h.inTree(rendered, (el) => el.props?.['aria-label'] === 'popup.copy'), null)
    regenerate.props.onClick()
    assert.deepEqual(h.calls, [['regenerate']])
  }
})

test('a completed empty or reasoning-only response can regenerate without an empty copy action', () => {
  for (const reasoning of ['', 'thinking only']) {
    const h = popupHarness({ turns: [{ q: 'first', a: '', reasoning, error: null, stopped: false }], status: 'done' })
    const turn = h.find((el) => el.type?.name === 'TurnView')
    const rendered = turn.type(turn.props)
    const regenerate = h.inTree(rendered, (el) => el.props?.['aria-label'] === 'popup.regenerate')
    assert.ok(regenerate)
    assert.equal(h.inTree(rendered, (el) => el.props?.['aria-label'] === 'popup.copy'), null)
    regenerate.props.onClick()
    assert.deepEqual(h.calls, [['regenerate']])
  }
})

test('small window caps reserve room for header and controls instead of clipping drafts', () => {
  const h = popupHarness({ config: { maxWindowHeight: 200 } })
  const style = {}
  h.refs[1].current = { style, scrollHeight: 300, focus() {} }
  h.effects.forEach((effect) => effect())
  assert.ok(parseInt(style.height) <= 32)
  assert.equal(h.input.props.style.maxHeight, 30)
})

test('keyboard help is on demand: empty capture or a real draft, not every answer', () => {
  const turns = [{ q: 'term', a: 'explanation' }]
  const idle = popupHarness({ turns, status: 'done', draft: '' })
  assert.equal(idle.find((el) => el.props?.className === 'composer__hints').props.hidden, true)
  const draft = popupHarness({ turns, status: 'streaming', draft: 'next question' })
  assert.equal(draft.find((el) => el.props?.className === 'composer__hints').props.hidden, false)
  const empty = popupHarness({ draft: '' })
  assert.equal(empty.find((el) => el.props?.className === 'composer__hints').props.hidden, false)
})

test('streaming keeps the draft editable but never submits another request', () => {
  for (const status of ['waiting', 'streaming']) {
    const h = popupHarness({ needsPermission: false, turns: [{ q: 'first', a: '' }], status })
    assert.notEqual(h.input.props.disabled, true)
    h.input.props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} })
    assert.equal(h.calls.length, 0)
  }
})

test('NO_MODEL error localizes properly and exposes Open Settings recovery button', () => {
  const h = popupHarness({ needsPermission: false, turns: [{ q: 'first', a: '', error: 'NO_MODEL' }], status: 'error' })
  const turn = h.find((el) => el.type?.name === 'TurnView')
  const rendered = turn.type(turn.props)
  const errEl = h.inTree(rendered, (el) => el.props?.role === 'alert')
  assert.equal(errEl.props.children, 'err.NO_MODEL')
  const settingsBtn = h.find((el) => el.props?.children === 'popup.noKey.action')
  assert.ok(settingsBtn, 'NO_MODEL must show Open Settings button')
})

test('AUTH_FAILED error triggers Open Settings and token usage displays alongside elapsed time', () => {
  const h = popupHarness({
    needsPermission: false,
    turns: [{ q: 'first', a: 'ok', error: 'AUTH_FAILED', elapsedMs: 250, usage: { totalTokens: 88 } }],
    status: 'error'
  })
  assert.ok(h.find((el) => el.props?.children === 'popup.noKey.action'))
  const turn = h.find((el) => el.type?.name === 'TurnView')
  const rendered = turn.type(turn.props)
  assert.ok(h.inTree(rendered, (el) => el.props?.className === 'turn__time' && el.props?.children === '250 ms · 88 tok'))
  assert.ok(h.inTree(rendered, (el) => el.props?.['aria-label'] === 'popup.copyMarkdown'))
})

test('incomplete stream renders localized notice on TurnView', () => {
  const h = popupHarness({ needsPermission: false, turns: [{ q: 'first', a: 'partial', incomplete: true }], status: 'done' })
  const turn = h.find((el) => el.type?.name === 'TurnView')
  const rendered = turn.type(turn.props)
  const note = h.inTree(rendered, (el) => el.props?.className === 'turn__note' && el.props?.children === 'popup.incomplete')
  assert.ok(note)
})

test('keyboard shortcuts support Cmd+R regenerate and Cmd+, settings while guarding browser reload', () => {
  const h = popupHarness({ needsPermission: false, turns: [{ q: 'first', a: 'ans' }], status: 'done' })
  h.effects.forEach((effect) => effect())
  let prevented = false
  h.listeners.keydown({ key: 'r', metaKey: true, preventDefault: () => { prevented = true } })
  assert.equal(prevented, true)
  h.listeners.keydown({ key: ',', metaKey: true, preventDefault: () => {} })
  assert.deepEqual(h.calls, [['regenerate'], ['openSettings']])
})

test('source clamping keeps the full text and offers a toggle only when it overflows', () => {
  const q = 'a'.repeat(280)
  const h = popupHarness({ needsPermission: false, turns: [{ q, a: 'ans' }], status: 'done' })
  const render = h.mount(h.find((el) => el.type?.name === 'TurnView'))
  const toggle = () => h.inTree(render(), (el) => el.props?.className === 'turn__q-toggle')
  h.effects.length = 0
  const text = h.inTree(render(), (el) => el.props?.className?.includes('turn__q-text--clamped'))
  assert.equal(text.props.children, q)
  const el = text.props.ref.current = { scrollHeight: 160, clientHeight: 78 }
  h.effects.forEach((effect) => effect())
  assert.equal(toggle().props['aria-expanded'], false)
  toggle().props.onClick()
  assert.equal(toggle().props['aria-expanded'], true)
  assert.equal(h.inTree(render(), (el) => el.props?.className === 'turn__q-text').props.children, q)
  toggle().props.onClick()
  el.scrollHeight = 78
  h.listeners.resize()
  assert.equal(toggle(), null)
  el.scrollHeight = 160
  h.listeners.resize()
  assert.ok(toggle())

  const short = popupHarness({ needsPermission: false, turns: [{ q: 'short', a: 'ans' }], status: 'done' })
  const turn = short.find((el) => el.type?.name === 'TurnView')
  assert.equal(short.inTree(turn.type(turn.props), (el) => el.props?.className === 'turn__q-toggle'), null)
})

test('Cmd+P toggles pin and Cmd+1 switches prompt preset and requeries when idle', () => {
  const h = popupHarness({
    needsPermission: false,
    turns: [{ q: 'q', a: 'a' }],
    status: 'done',
    config: { hideOnBlur: true, prompts: [{ id: 'p1', name: 'P1' }, { id: 'p2', name: 'P2' }], popupFontSize: 14 }
  })
  h.effects.forEach((effect) => effect())
  h.listeners.keydown({ key: 'p', metaKey: true, preventDefault: () => {} })
  h.listeners.keydown({ key: '2', metaKey: true, preventDefault: () => {} })
  h.listeners.keydown({ key: '=', metaKey: true, preventDefault: () => {} })
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls)), [
    ['setPinned', true],
    ['quickSwitch', { promptId: 'p2', requery: true }],
    ['quickSwitch', { popupFontSize: 15 }]
  ])
})

test('composition lifecycle blocks Enter, send clicks and shortcuts even if the key event lacks IME flags', async () => {
  const h = popupHarness()
  h.effects.forEach((effect) => effect())
  h.input.props.onCompositionStart()
  h.input.props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() { assert.fail('IME owns Enter') } })
  await h.listeners.keydown({ key: 'Escape' })
  await h.listeners.keydown({ key: 'p', ctrlKey: true })
  const send = h.find((el) => el.props?.['aria-label'] === 'popup.send')
  const down = new Event('mousedown', { cancelable: true })
  send.props.onMouseDown?.(down)
  // The default focus change ends composition before click.
  if (!down.defaultPrevented) h.input.props.onCompositionEnd()
  send.props.onClick()
  assert.deepEqual(h.calls, [])
  h.input.props.onCompositionEnd()
  h.input.props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} })
  assert.deepEqual(h.calls, [['turn', 'typed question'], ['send', 'typed question']])
})

test('handled keys and AltGr combinations never run app shortcuts; held pin keys toggle once', async () => {
  const h = popupHarness({ config: { hideOnBlur: true, prompts: [], providers: [], activeModelId: 'm' } })
  h.effects.forEach((effect) => effect())
  await h.listeners.keydown({ key: 'p', ctrlKey: true, altKey: true })
  await h.listeners.keydown({ key: 'Escape', defaultPrevented: true })
  await h.listeners.keydown({ key: 'p', ctrlKey: true, preventDefault() {} })
  await h.listeners.keydown({ key: 'p', ctrlKey: true, repeat: true, preventDefault() {} })
  assert.deepEqual(h.calls, [['setPinned', true]])
})

test('switcher Escape returns focus, held Escape does not close popup, and delayed activation focus stays outside it', async () => {
  const h = popupHarness({ config: { activeModelId: 'new', prompts: [] }, model: 'old' })
  h.effects.forEach((effect) => effect())
  const button = h.find((el) => el.props?.['aria-expanded'] === false)
  assert.equal(button.props.title, 'new')
  button.props.ref.current = { focus: () => h.calls.push(['switcher-focus']) }
  h.input.props.ref.current = { focus: () => h.calls.push(['input-focus']) }
  button.props.onClick()
  h.render()
  h.timers.forEach((callback) => callback())
  assert.deepEqual(h.calls, [])
  await h.listeners.keydown({ key: 'Escape', preventDefault() {} })
  h.render()
  await h.listeners.keydown({ key: 'Escape', repeat: true, preventDefault() {} })
  assert.deepEqual(h.calls, [['switcher-focus']])
  await h.listeners.keydown({ key: 'Escape', preventDefault() {} })
  assert.deepEqual(h.calls.at(-1), ['close'])
})

test('switcher focuses its first control, traps Tab, and restores trigger after successful selection', async () => {
  const h = popupHarness({ config: { activeModelId: 'm', providers: [], prompts: [{ id: 'p', name: 'P' }] } })
  const button = h.find((el) => el.props?.['aria-expanded'] === false)
  button.props.ref.current = { focus: () => h.calls.push(['trigger-focus']) }
  button.props.onClick()
  h.render()
  const element = h.find((el) => el.type?.name === 'QuickSwitcher')
  const render = h.mount(element)
  const effectStart = h.effects.length
  const tree = render()
  const dialog = h.inTree(tree, (el) => el.props?.role === 'dialog')
  const first = { focus: () => h.calls.push(['first']) }, last = { focus: () => h.calls.push(['last']) }
  dialog.props.ref.current = { querySelector: () => first }
  h.effects[effectStart]()
  // Use a VM-independent event object to exercise both wrap directions.
  const controls = [first, last]
  // The test harness exposes the document used by the real component below.
  h.document.activeElement = first
  dialog.props.onKeyDown({ key: 'Tab', shiftKey: true, currentTarget: { querySelectorAll: () => controls }, preventDefault() {} })
  h.document.activeElement = last
  dialog.props.onKeyDown({ key: 'Tab', currentTarget: { querySelectorAll: () => controls }, preventDefault() {} })
  assert.deepEqual(h.calls, [['first'], ['last'], ['first']])
  await h.inTree(tree, (el) => el.type === 'button' && el.props?.className?.startsWith('switcher__chip')).props.onClick()
  assert.deepEqual(h.calls.at(-1), ['trigger-focus'])
})

test('copied Q&A keeps each Markdown block separate even after a partial selection or stop', async () => {
  const { marked } = require('marked')
  for (const [q, a, blocks] of [
    ['~~~sql\nSELECT price', '```sql\nSELECT cost', ['code', 'code']],
    ['Title\n---', '    print(1)', ['heading', 'code']]
  ]) {
    const h = popupHarness({ turns: [{ q, a }], status: 'done' })
    const tree = h.mount(h.find((el) => el.type?.name === 'TurnView'))()
    for (const label of ['popup.copy', 'popup.copyMarkdown']) {
      await h.inTree(tree, (el) => el.props?.['aria-label'] === label).props.onClick()
    }
    const [[, raw], [, md]] = h.calls
    assert.equal(raw, a)
    const tokens = marked.lexer(md + '\n\n---').filter((token) => token.type !== 'space')
    assert.deepEqual(tokens.map((token) => token.type), ['paragraph', blocks[0], 'paragraph', blocks[1], 'hr'])
    assert.deepEqual([tokens[0].text, tokens[2].text], ['**Q:**', '**A:**'])
  }
})

test('answer and markdown copying wait for success, expose rejection, and allow retry', async () => {
  let reject = true, resolveCopy
  const h = popupHarness({ turns: [{ q: 'q', a: 'answer' }], status: 'done', writeText: () => reject ? Promise.reject(new Error('clipboard denied')) : new Promise((resolve) => { resolveCopy = resolve }) })
  const render = h.mount(h.find((el) => el.type?.name === 'TurnView'))
  let tree = render()
  const findCopy = (label) => h.inTree(tree, (el) => el.props?.['aria-label'] === label)
  await findCopy('popup.copy').props.onClick()
  tree = render()
  assert.equal(h.inTree(tree, (el) => el.props?.role === 'alert').props.children, 'Error: clipboard denied')
  assert.equal(findCopy('popup.copy').props.children[1].props.children, 'popup.copy')
  reject = false
  const pending = findCopy('popup.copyMarkdown').props.onClick()
  tree = render()
  assert.equal(findCopy('popup.copyMarkdown').props.children[1].props.children, 'popup.copyMarkdown')
  resolveCopy(); await pending
  tree = render()
  assert.equal(findCopy('popup.copyMarkdown').props.children[1].props.children, 'popup.markdownCopied')
  assert.equal(h.inTree(tree, (el) => el.props?.role === 'alert'), null)
})

test('copy shortcut reports clipboard rejection', async () => {
  const h = popupHarness({ turns: [{ q: 'q', a: 'answer' }], status: 'done', writeText: () => Promise.reject(new Error('denied')) })
  h.effects.forEach((effect) => effect())
  await h.listeners.keydown({ key: 'c', ctrlKey: true, shiftKey: true, preventDefault() {} })
  h.render()
  assert.equal(h.find((el) => el.props?.role === 'alert').props.children, 'Error: denied')
})

test('failed prompt switch keeps dialog open with an error and succeeds on retry', async () => {
  let fail = true
  const config = { activeModelId: 'm', prompts: [{ id: 'p', name: 'P' }], providers: [] }
  const h = popupHarness({ config, quickSwitch: () => fail ? Promise.reject(new Error('switch failed')) : Promise.resolve(config) })
  const button = h.find((el) => el.props?.['aria-expanded'] === false)
  button.props.ref.current = { focus: () => h.calls.push(['focus']) }
  button.props.onClick(); h.render()
  const render = h.mount(h.find((el) => el.type?.name === 'QuickSwitcher'))
  let tree = render()
  await h.inTree(tree, (el) => el.type === 'button' && el.props.className.startsWith('switcher__chip')).props.onClick()
  tree = render()
  assert.equal(h.inTree(tree, (el) => el.props?.role === 'alert').props.children, 'Error: switch failed')
  assert.deepEqual(h.calls, [])
  fail = false
  await h.inTree(tree, (el) => el.type === 'button' && el.props.className.startsWith('switcher__chip')).props.onClick()
  assert.deepEqual(h.calls, [['focus']])
})

test('a copy completing after answer replacement cannot mark the new answer copied', async () => {
  let resolveCopy
  const turn = { q: 'q', a: 'old' }
  const h = popupHarness({ turns: [turn], status: 'done', writeText: () => new Promise((resolve) => { resolveCopy = resolve }) })
  const render = h.mount(h.find((el) => el.type?.name === 'TurnView'))
  const effectIndex = h.effects.length
  let tree = render()
  const cleanups = h.effects.slice(effectIndex).map((effect) => effect())
  const pending = h.inTree(tree, (el) => el.props?.['aria-label'] === 'popup.copy').props.onClick()
  cleanups.forEach((cleanup) => cleanup?.())
  turn.a = 'new'
  resolveCopy(); await pending
  tree = render()
  assert.equal(h.inTree(tree, (el) => el.props?.['aria-label'] === 'popup.copy').props.children[1].props.children, 'popup.copy')
})

test('switch replies arriving after another selection or dialog disposal do not revert config or steal focus', async () => {
  const replies = []
  const config = { activeModelId: 'm', prompts: [{ id: 'p', name: 'P' }], providers: [] }
  const h = popupHarness({ config, quickSwitch: () => new Promise((resolve) => replies.push(resolve)) })
  const button = h.find((el) => el.props?.['aria-expanded'] === false)
  button.props.ref.current = { focus: () => h.calls.push(['focus']) }
  button.props.onClick(); h.render()
  const render = h.mount(h.find((el) => el.type?.name === 'QuickSwitcher'))
  const effectIndex = h.effects.length
  const tree = render()
  const cleanup = h.effects[effectIndex]()
  const select = h.inTree(tree, (el) => el.type === 'select')
  // Model changes keep the dialog open. Let an older response arrive last.
  select.props.onChange({ target: { value: 'provider::one' } })
  select.props.onChange({ target: { value: 'provider::two' } })
  const latest = { ...config, activeModelId: 'two' }
  replies[1](latest); await new Promise(setImmediate)
  replies[0]({ ...config, activeModelId: 'one' }); await new Promise(setImmediate)
  assert.equal(h.state.config, latest)
  const pending = h.inTree(tree, (el) => el.type === 'button' && el.props.className.startsWith('switcher__chip')).props.onClick()
  cleanup(); replies[2](config); await pending
  assert.equal(h.state.config, latest)
  assert.deepEqual(h.calls, [])
})

test('history save warnings last until the conversation is saved or the card is replaced', () => {
  const { usePopupStore } = loadSource('src/renderer/src/popup/state.ts')
  const { applyActivate, applyEvent, addUserTurn } = usePopupStore.getState()
  const failed = () => usePopupStore.getState().historySaveFailed
  applyActivate({ text: 'One', source: 'selection', autoQuery: true })
  applyEvent({ type: 'done', historySaveFailed: true })
  assert.equal(failed(), true)
  addUserTurn('Two')
  applyEvent({ type: 'done' })
  assert.equal(failed(), true)
  applyEvent({ type: 'done', historySaveFailed: false })
  assert.equal(failed(), false)
  applyEvent({ type: 'done', historySaveFailed: true })
  applyActivate({ text: '', source: 'none', autoQuery: false })
  assert.equal(failed(), false)
})

test('unsuccessful retries keep the completed answer, time and usage until a replacement succeeds', () => {
  const { usePopupStore } = loadSource('src/renderer/src/popup/state.ts')
  const { applyActivate, applyEvent, applyDeltas, addUserTurn } = usePopupStore.getState()
  const last = () => usePopupStore.getState().turns.at(-1)
  applyActivate({ text: 'Q1', source: 'selection', autoQuery: true })
  applyEvent({ type: 'start', model: 'first' })
  applyDeltas([{ channel: 'text', delta: 'A1' }])
  applyEvent({ type: 'done', elapsedMs: 45, usage: { totalTokens: 85 } })
  for (const terminal of [{ type: 'error', message: 'TIMEOUT' }, { type: 'aborted' }, { type: 'error', message: 'EMPTY_RESPONSE' }]) {
    applyEvent({ type: 'start', model: 'next' })
    applyDeltas([{ channel: 'reasoning', delta: 'new reasoning' }, { channel: 'text', delta: 'partial' }])
    assert.equal(last().a, 'partial')
    applyEvent(terminal)
    assert.equal(last().a, 'A1')
    assert.equal(last().reasoning, '')
    assert.equal(last().elapsedMs, 45)
    assert.equal(last().usage.totalTokens, 85)
    assert.equal(last().reverted, true)
    assert.equal(last().error, terminal.message ?? null)
    assert.equal(last().stopped, terminal.type === 'aborted')
  }
  applyEvent({ type: 'start', model: 'next' })
  applyDeltas([{ channel: 'text', delta: 'A1 revised' }])
  applyEvent({ type: 'done', elapsedMs: 50 })
  assert.equal(last().a, 'A1 revised')
  assert.ok(!last().reverted)
  addUserTurn('Q2')
  applyEvent({ type: 'start', model: 'next' })
  applyDeltas([{ channel: 'text', delta: 'A2 partial' }])
  applyEvent({ type: 'aborted' })
  assert.equal(last().a, 'A2 partial')
  assert.ok(!last().reverted)
})

test('retry recovery respects history restore and never leaks across activations', () => {
  const { usePopupStore } = loadSource('src/renderer/src/popup/state.ts')
  const { applyActivate, applyEvent, applyDeltas } = usePopupStore.getState()
  const last = () => usePopupStore.getState().turns.at(-1)
  const fail = () => {
    applyEvent({ type: 'start', model: 'demo' })
    applyDeltas([{ channel: 'text', delta: '   ' }])
    applyEvent({ type: 'error', message: 'EMPTY_RESPONSE' })
  }
  applyActivate({ text: 'old', source: 'none', restoredTurns: [{ q: 'old', a: 'answer' }] })
  fail()
  assert.equal(last().a, 'answer')
  applyActivate({ text: 'new', source: 'selection', autoQuery: true })
  fail()
  assert.equal(last().a, '')
  assert.equal(last().error, 'EMPTY_RESPONSE')
})

test('failed retry shows the previous answer with one retry action and a localized explanation', () => {
  const h = popupHarness({ needsPermission: false, turns: [{ q: 'Q', a: 'previous', error: 'EMPTY_RESPONSE', reverted: true }], status: 'error' })
  const turn = h.find((el) => el.type?.name === 'TurnView')
  const rendered = turn.type(turn.props)
  assert.ok(h.inTree(rendered, (el) => el.props?.children === 'err.EMPTY_RESPONSE'))
  assert.ok(h.inTree(rendered, (el) => el.props?.children === 'popup.previousAnswer'))
  assert.ok(h.inTree(rendered, (el) => el.props?.['aria-label'] === 'popup.copy'))
  assert.equal(h.inTree(rendered, (el) => el.props?.['aria-label'] === 'popup.regenerate'), null)
  assert.ok(h.find((el) => el.props?.children === 'popup.retry'))
})

test('Cmd/Ctrl+K toggles the switcher and restores focus without reacting to IME, modifiers or repeat', async () => {
  const h = popupHarness({ config: { providers: [] } })
  h.effects.forEach((effect) => effect())
  h.find((el) => el.props?.['aria-expanded'] === false).props.ref.current = { focus: () => h.calls.push('focus') }
  const toggle = async (flags) => {
    await h.listeners.keydown({ key: 'k', metaKey: true, preventDefault() {}, ...flags })
    h.render()
    return !!h.find((el) => el.type?.name === 'QuickSwitcher')
  }
  for (const flags of [{ shiftKey: true }, { altKey: true }, { isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
    assert.equal(await toggle(flags), false)
  }
  assert.equal(await toggle({}), true)
  assert.equal(await toggle({ repeat: true }), true)
  assert.equal(await toggle({ metaKey: false, ctrlKey: true }), false)
  assert.deepEqual(h.calls, ['focus'])
})

test('switcher focuses and filters across providers only above eight total models', () => {
  for (const count of [8, 9]) {
    const providers = [
      { id: 'one', name: 'A', models: Array.from({ length: count - 1 }, (_, i) => ({ id: 'm' + i })) },
      { id: 'two', name: 'B', models: [{ id: 'unique' }] }
    ]
    const h = popupHarness({ config: { providers, activeProviderId: 'one', activeModelId: 'm0' } })
    h.find((el) => el.props?.['aria-expanded'] === false).props.onClick()
    h.render()
    const render = h.mount(h.find((el) => el.type?.name === 'QuickSwitcher'))
    const index = h.effects.length
    const tree = render()
    const input = h.inTree(tree, (el) => el.type === 'input')
    if (count === 8) { assert.equal(input, null); continue }
    assert.equal(input.props['aria-label'], 'popup.switcher.filterModels')
    h.inTree(tree, (el) => el.props?.role === 'dialog').props.ref.current = {
      querySelector: (selector) => selector === 'input' ? { focus: () => h.calls.push('focus') } : null
    }
    h.effects[index]()
    assert.deepEqual(h.calls, ['focus'])
    for (const value of [' TWO ', 'niQU']) {
      input.props.onChange({ target: { value } })
      const filtered = render()
      assert.ok(h.inTree(filtered, (el) => el.type === 'option' && el.props.value === 'two::unique'))
      assert.equal(h.inTree(filtered, (el) => el.type === 'optgroup' && el.props.label === 'A'), null)
    }
    input.props.onChange({ target: { value: 'none' } })
    assert.ok(h.inTree(render(), (el) => el.type === 'option' && el.props.disabled && el.props.children === 'popup.switcher.noMatch'))
  }
})

test('Cmd/Ctrl+Alt+C copies single or multi-turn Q&A Markdown and multi-turn offers copy thread', async () => {
  const turns = [{ q: 'Q1', a: 'A1' }, { q: 'Q2', a: 'A2', incomplete: true }]
  const expectedSingle = '**Q:**\n\nQ1\n\n**A:**\n\nA1'
  const expectedMulti = '### Turn 1\n\n**Q:**\n\nQ1\n\n**A:**\n\nA1\n\n---\n\n### Turn 2\n\n**Q:**\n\nQ2\n\n**A:**\n\nA2\n\n> Answer may be incomplete.'
  for (const count of [1, 2]) {
    const expected = count === 1 ? expectedSingle : expectedMulti
    const h = popupHarness({ turns: turns.slice(0, count), status: 'done' })
    h.effects.forEach((effect) => effect())
    const shortcut = (flags) => h.listeners.keydown({ key: 'c', altKey: true, ctrlKey: true, preventDefault() {}, ...flags })
    await shortcut({ repeat: true })
    await shortcut({ getModifierState: () => true })
    assert.deepEqual(h.calls, [])
    await shortcut({})
    await shortcut({ ctrlKey: false, metaKey: true, key: '\u00e7', code: 'KeyC' })
    h.render()
    assert.deepEqual(h.calls, [['copy', expected], ['copy', expected]])
    for (const turn of h.state.turns) {
      const render = h.mount(h.find((el) => el.type?.name === 'TurnView' && el.props.turn === turn))
      const button = () => h.inTree(render(), (el) => el.props?.['aria-label'] === 'popup.copyConversation')
      if (turn === turns[0]) { assert.equal(button(), null); continue }
      await button().props.onClick()
      assert.equal(h.calls.length, 3)
      assert.deepEqual(h.calls.at(-1), ['copy', expected])
      assert.equal(button().props.children[1].props.children, 'popup.conversationCopied')
    }
  }
})

test('cold popup receives activation and the first stream before React renders', () => {
  const { usePopupStore } = loadSource('src/renderer/src/popup/state.ts')
  const getState = usePopupStore.getState
  let activate, query
  const popup = {
    onActivate(fn) { assert.equal(activate, undefined); activate = fn },
    onQueryEvent(fn) { assert.equal(query, undefined); query = fn }
  }
  const config = { get: async () => ({}), onChanged: () => () => {} }
  loadSource('src/renderer/src/popup/main.tsx', {
    './state': { usePopupStore: Object.assign(select => select(getState()), { getState }) },
    react: { ...React, useEffect: effect => effect() },
    '@shared/i18n': { resolveLocale: () => 'en-US' },
    '../shared/ui': { LocaleProvider: () => null }, '../shared/icons': {}, '../shared/markdown': {},
    '../shared/theme.css': {}, '../shared/components.css': {}, './styles.css': {},
    'react-dom/client': { createRoot() {
      activate({ text: 'first', source: 'selection', autoQuery: true })
      query({ type: 'start', requestId: 'r1', model: 'early' })
      return { render(element) {
        const store = getState()
        assert.equal(store.activationSeq, 1)
        assert.equal(store.turns[0].q, 'first')
        assert.equal(store.model, 'early')
        assert.equal(store.status, 'streaming')
        element.type() // Mount App and run effects; a second subscription would fail above.
      } }
    } }
  }, { window: { api: { popup, config } }, navigator: { language: 'en-US' }, document: { getElementById: () => ({}) } })
  query({ type: 'delta', requestId: 'r1', channel: 'text', delta: 'answer' })
  query({ type: 'done', requestId: 'r1', elapsedMs: 123 })
  assert.equal(getState().completed.a, 'answer')
})

test('pin/settings i18n keys avoid hardcoded shortcuts and popup surfaces key hints honestly', () => {
  const { t } = loadSource('src/shared/i18n.ts')
  for (const locale of ['zh-CN', 'en-US']) {
    for (const key of ['popup.pin', 'popup.pin.alwaysOn', 'popup.unpin', 'popup.settings']) {
      assert.equal(/[⌘⌥⇧⌃]/.test(t(locale, key)), false, `${locale}:${key} must not hardcode modifier glyphs`)
    }
  }

  // Blank card exposes + Grab directly and hides pin button when hideOnBlur=false.
  const blank = popupHarness({ draft: '', config: { hideOnBlur: false, prompts: [], providers: [], activeModelId: 'm' } })
  assert.ok(blank.find((el) => el.props?.className === 'composer__grab'))
  assert.equal(blank.find((el) => el.props?.title?.startsWith('popup.pin')), null)

  // Idle answered card hides .composer__hints (preserving on-demand help) while keeping Cmd/Ctrl+K badge visible.
  const { BUILTIN_PROMPTS } = loadSource('src/shared/defaults.ts')
  const idle = popupHarness({
    turns: [{ q: 'q', a: 'a' }],
    status: 'done',
    draft: '',
    config: { hideOnBlur: true, prompts: BUILTIN_PROMPTS, activePromptId: 'lookup-zh', providers: [], activeModelId: 'm' }
  })
  assert.equal(idle.find((el) => el.props?.className === 'composer__hints').props.hidden, true)
  assert.ok(idle.find((el) => el.props?.title?.startsWith('popup.pin (')))
  assert.ok(idle.find((el) => el.props?.className === 'head__model-kbd'))

  const turn = idle.find((el) => el.type?.name === 'TurnView')
  const copyBtn = idle.inTree(turn.type(turn.props), (el) => el.props?.['aria-label'] === 'popup.copy')
  assert.ok(copyBtn.props.title.includes('Ctrl+Shift+C'))

  // QuickSwitcher renders every built-in preset in exact order with its 1-line description.
  idle.find((el) => el.props?.['aria-expanded'] === false).props.onClick()
  idle.render()
  const switcher = idle.mount(idle.find((el) => el.type?.name === 'QuickSwitcher'))()
  const chipButtons = []
  const walk = (el) => {
    if (!el || typeof el !== 'object') return
    if (el.type === 'button' && el.props?.className?.startsWith('switcher__chip')) chipButtons.push(el)
    for (const c of [el.props?.children].flat(Infinity)) walk(c)
  }
  walk(switcher)
  assert.equal(chipButtons.length, BUILTIN_PROMPTS.length)
  assert.deepEqual(Array.from(chipButtons, (b) => b.key), Array.from(BUILTIN_PROMPTS, (p) => p.id))
  for (const b of chipButtons) {
    assert.equal(b.props.title, `prompt.desc.${b.key}`)
  }
})
