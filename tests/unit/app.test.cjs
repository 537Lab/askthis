const { test } = require('node:test')
const assert = require('node:assert/strict')
const { loadSource } = require('./load-source.cjs')
const { EventEmitter } = require('node:events')

function appHarness({ trusted = false, mode = 'auto', capture = { text: '', source: 'none' }, globals = {} } = {}) {
  const calls = [], sent = [], escapeCallbacks = []
  const cfg = { selectionMode: mode, clipboardFallback: false }
  let visible = false
  const win = Object.assign(new EventEmitter(), {
    show: () => calls.push('show'), focus: () => calls.push('focus'),
    close: () => { calls.push('close'); win.emit('closed') },
    isDestroyed: () => false, webContents: Object.assign(new EventEmitter(), { isLoading: () => false })
  })
  const { AskThisApp } = loadSource('src/main/app.ts', {
    electron: { screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) } },
    './services/permissions': { getAccessibilityStatus: () => ({ trusted }) },
    './services/selection': { captureText: async () => { calls.push('capture'); return capture } },
    './services/session': { QuerySession: class {
      static fromHistory(deps, entry) { return new this(deps, { text: entry.question }, entry.sessionId || entry.id) }
      constructor(deps, captured, id) { this.id = id; this.sourceText = captured.text; this.truncated = false }
      dispose() { calls.push('dispose') }
      start() { calls.push('start') }
    } },
    './windows/popup': {}, './windows/settings': {}, './tray': { destroyTray: () => {} }, './ai/client': {},
    './services/shortcuts': { registerEscapeGuard: (callback) => { escapeCallbacks.push(callback); return true }, unregisterEscapeGuard: () => calls.push('unregisterEscape'), unregisterAll: () => calls.push('unregisterAll') },
    './utils/paths': { rendererEntry: () => 'popup', preloadPath: () => 'preload' }
  }, { process: { platform: 'darwin' }, ...globals })
  const app = Object.create(AskThisApp.prototype)
  app.store = { get: () => cfg }
  app.history = {}
  app.opening = false
  app.quickLookGeneration = 0
  app.popup = { isVisible: () => visible, ensureCreated: () => win, hide: () => { visible = false }, show: () => { visible = true; calls.push('popup') }, send: (channel, payload) => sent.push(payload), close: () => { calls.push('close') } }
  app.startEscMonitor = () => calls.push('monitor')
  return { app, calls, sent, escapeCallbacks, win }
}

test('focused popup leaves Escape to its IME-aware renderer instead of a global shortcut', () => {
  const h = appHarness()
  h.app.popup.isVisible = () => true
  h.app.popup.browserWindow = { isDestroyed: () => false, isFocused: () => true, getBounds: () => ({ x: 0, y: 0, width: 480, height: 300 }) }
  let globalEscape = false
  h.app.enableEscapeGuard = () => { globalEscape = true }
  h.app.disableEscapeGuard = () => { globalEscape = false }
  h.app.evaluateEscGuard()
  assert.equal(globalEscape, false)
})

test('global Escape rechecks focus when invoked before the next monitor tick', () => {
  const h = appHarness()
  let focused = false
  let closed = 0
  h.app.popup.isVisible = () => true
  h.app.popup.browserWindow = { isDestroyed: () => false, isFocused: () => focused, getBounds: () => ({ x: 0, y: 0, width: 480, height: 300 }) }
  h.app.closePopup = () => { closed++ }
  h.app.evaluateEscGuard()
  assert.equal(h.escapeCallbacks.length, 1, 'unfocused popup registers global Escape')

  focused = true // Focus changes before the 180 ms monitor can unregister Escape.
  h.escapeCallbacks[0]()
  assert.equal(closed, 0, 'focused popup must leave Escape to the IME-aware renderer')

  focused = false
  h.escapeCallbacks[0]()
  assert.equal(closed, 1, 'global Escape still closes an unfocused popup')
})

test('explicit clipboard mode captures without Accessibility permission', async () => {
  const h = appHarness({ mode: 'clipboard', capture: { text: 'explicit clipboard', source: 'clipboard' } })
  await h.app.openQuickLook()
  assert.ok(h.calls.includes('capture'))
  assert.equal(h.sent[0].needsPermission, false)
  assert.equal(h.sent[0].text, 'explicit clipboard')
  assert.equal(h.sent[0].autoQuery, true)
})

test('missing Accessibility still focuses a blank input while reporting the permission warning', async () => {
  const h = appHarness()
  await h.app.openQuickLook()
  assert.ok(h.calls.includes('focus'), 'permission must not block manual input')
  assert.ok(h.calls.indexOf('focus') < h.calls.indexOf('monitor'), 'focus before arming Esc so IME input is never intercepted')
  assert.ok(!h.calls.includes('capture'), 'do not attempt AX or synthetic copy without permission')
  assert.equal(h.sent[0].needsPermission, true)
  assert.equal(h.sent[0].autoQuery, false)
  assert.equal(h.sent[0].text, '')
})

test('closing during first renderer load never activates or starts the disposed session', async () => {
  const h = appHarness({ mode: 'clipboard', capture: { text: 'selection', source: 'clipboard' } })
  h.win.webContents.isLoading = () => true
  const opening = h.app.openQuickLook()
  await new Promise(setImmediate)
  assert.ok(h.calls.includes('popup'))
  assert.equal(h.win.webContents.listenerCount('did-finish-load'), 1)
  h.app.closePopup()
  h.win.webContents.emit('did-finish-load')
  await opening
  assert.ok(h.calls.includes('dispose'))
  assert.ok(!h.calls.includes('start'))
  assert.equal(h.sent.length, 0)
  assert.equal(h.win.webContents.listenerCount('did-fail-load'), 0)
  assert.equal(h.win.listenerCount('closed'), 0)
})

test('destroying a loading native window settles load and prevents activation', async () => {
  const h = appHarness()
  h.win.webContents.isLoading = () => true
  const opening = h.app.openQuickLook()
  await new Promise(setImmediate)
  h.win.isDestroyed = () => true
  h.win.emit('closed')
  await opening
  assert.equal(h.sent.length, 0)
  assert.ok(!h.calls.includes('start'))
  assert.equal(h.win.webContents.listenerCount('did-finish-load'), 0)
})

test('failed main-frame load dismisses the card without activating or starting a query', async () => {
  const h = appHarness()
  h.win.webContents.isLoading = () => true
  const opening = h.app.openQuickLook()
  await new Promise(setImmediate)
  h.win.webContents.emit('did-fail-load', {}, -2, 'failed', 'popup.html', true)
  await opening
  assert.equal(h.app.popup.isVisible(), false)
  assert.equal(h.sent.length, 0)
  assert.ok(!h.calls.includes('start'))
  assert.ok(h.calls.includes('dispose'))
  assert.ok(h.calls.includes('close'), 'failed renderer must be recreated on the next activation')
})

test('renderer load timeout cleans up the card instead of starting an invisible request', async () => {
  let timeout
  const cleared = []
  const h = appHarness({
    globals: {
      setTimeout: (callback, delay) => { assert.equal(delay, 5000); timeout = callback; return 17 },
      clearTimeout: (id) => cleared.push(id)
    }
  })
  h.win.webContents.isLoading = () => true
  const opening = h.app.openQuickLook()
  await new Promise(setImmediate)
  timeout()
  await opening
  assert.equal(h.app.popup.isVisible(), false)
  assert.equal(h.sent.length, 0)
  assert.ok(!h.calls.includes('start'))
  assert.ok(h.calls.includes('close'))
  assert.deepEqual(cleared, [17])
  assert.equal(h.win.webContents.listenerCount('did-finish-load'), 0)
  assert.equal(h.win.webContents.listenerCount('did-fail-load'), 0)
})

test('subframe failure does not settle the main-frame load', async () => {
  const h = appHarness()
  h.win.webContents.isLoading = () => true
  const opening = h.app.openQuickLook()
  await new Promise(setImmediate)
  h.win.webContents.emit('did-fail-load', {}, -2, 'failed', 'frame.html', false)
  assert.equal(h.win.webContents.listenerCount('did-finish-load'), 1)
  h.win.webContents.emit('did-finish-load')
  await opening
  assert.equal(h.sent.length, 1)
  assert.ok(h.calls.includes('start'))
})

test('closing or shutting down during capture cannot resurrect the card', async () => {
  for (const action of ['closePopup', 'shutdown']) {
    let completeCapture
    const capture = new Promise((resolve) => { completeCapture = resolve })
    const h = appHarness({ mode: 'clipboard', capture })
    const opening = h.app.openQuickLook()
    h.app[action]()
    completeCapture({ text: 'late selection', source: 'clipboard' })
    await opening
    assert.ok(!h.calls.includes('popup'), action)
    assert.ok(!h.calls.includes('start'), action)
    assert.equal(h.sent.length, 0, action)
  }
})

test('intentional hide to return focus does not cancel the replacement activation', async () => {
  const h = appHarness({ mode: 'clipboard', capture: { text: 'new text', source: 'clipboard' } })
  let visible = true
  h.app.popup.isVisible = () => visible
  h.app.popup.browserWindow = { isFocused: () => true }
  h.app.popup.hide = () => { visible = false }
  h.app.popup.show = () => { visible = true }
  await h.app.openQuickLook()
  assert.equal(h.sent[0].text, 'new text')
  assert.equal(h.sent[0].resumeDraft, false)
  assert.ok(h.calls.includes('start'))
  assert.ok(!h.calls.includes('focus'), 'captured query should leave focus with the source app')
})

test('a blank shortcut activation can resume the first draft only while the card is visible', async () => {
  const h = appHarness({ mode: 'manual' })
  h.app.popup.browserWindow = { isFocused: () => true }
  await h.app.openQuickLook()
  await h.app.openQuickLook()
  h.app.closePopup()
  await h.app.openQuickLook()
  assert.deepEqual(h.sent.map((event) => event.resumeDraft), [false, true, false])
})

test('global Escape rechecks pinning and pointer distance before dismissing', () => {
  for (const change of ['pin', 'movePointer']) {
    const h = appHarness()
    let pinned = false, closed = 0
    h.app.popup.isVisible = () => true
    h.app.popup.isPinned = () => pinned
    let bounds = { x: 0, y: 0, width: 480, height: 300 }
    h.app.popup.browserWindow = { isDestroyed: () => false, isFocused: () => false, getBounds: () => bounds }
    h.app.closePopup = () => { closed++ }
    h.app.popupShownAt = 0
    h.app.evaluateEscGuard()
    if (change === 'pin') pinned = true
    else bounds = { ...bounds, x: 1000, y: 1000 }
    h.escapeCallbacks[0]()
    assert.equal(closed, 0, change)
    assert.ok(h.calls.includes('unregisterEscape'), change)
  }
})

test('shutdown clears the popup monitor and prevents further hotkey opens', async (t) => {
  const h = appHarness()
  h.app.popup.isVisible = () => true
  h.app.popup.browserWindow = { isDestroyed: () => false, isFocused: () => false, getBounds: () => ({ x: 0, y: 0, width: 480, height: 300 }) }
  h.app.evaluateEscGuard()
  const timer = setInterval(() => {}, 1000)
  t.after(() => clearInterval(timer))
  h.app.escMonitorTimer = timer
  h.app.shutdown()
  assert.equal(h.app.escMonitorTimer, null)
  assert.equal(h.app.escapeGuardActive, false)
  await h.app.openQuickLook()
  assert.ok(!h.calls.includes('capture'))
  assert.ok(!h.calls.includes('popup'))
})

test('only settings can request updates or delete history in bulk', async () => {
  const handlers = {}
  const checked = [], batches = [], forgotten = []
  const { AskThisApp } = loadSource('src/main/app.ts', {
    electron: {
      app: { getVersion: () => '0.5.0' },
      ipcMain: { handle: (channel, fn) => { handlers[channel] = fn }, on: () => {} }
    },
    './services/updater': { checkLatestRelease: async currentVersion => {
      checked.push(currentVersion)
      return { ok: true, status: 'up-to-date', currentVersion }
    } },
    './utils/paths': { isTrustedRendererUrl: (url, page) => url === `file:///app/${page}.html` },
    './windows/popup': {}, './windows/settings': {}, './tray': {}, './ai/client': {}
  })
  const app = Object.create(AskThisApp.prototype)
  app.history = { removeMany: ids => { batches.push(ids); return ['a', 'b'] } }
  app.session = { forgetHistory: id => forgotten.push(id) }
  app.setupIpc()
  const popup = { senderFrame: { url: 'file:///app/popup.html' } }
  const settings = { senderFrame: { url: 'file:///app/settings.html' } }
  const check = handlers['app:check-updates']
  const remove = handlers['history:delete-many']
  assert.equal((await check(popup)).ok, false)
  assert.deepEqual(checked, [])
  assert.equal((await check(settings)).status, 'up-to-date')
  assert.deepEqual(checked, ['0.5.0'])
  assert.equal(remove(popup, ['a']), 0)
  for (const bad of [null, 'a', ['a', 1], ['a', '']]) assert.equal(remove(settings, bad), 0)
  assert.deepEqual(batches, [])
  assert.deepEqual(forgotten, [])
  const ids = ['a', 'missing', 'b', 'a']
  assert.equal(remove(settings, ids), 2)
  assert.deepEqual(batches, [ids])
  assert.deepEqual(forgotten, ['a', 'b'])
})

test('PopupQuickSwitch enforces sender guard and strict whitelist and can trigger requery', () => {
  const handlers = {}
  const patched = []
  const requeries = []
  const cfg = {
    providers: [
      { id: 'p1', models: [{ id: 'm1' }] },
      { id: 'p2', models: [{ id: 'm2a' }, { id: 'm2b' }] }
    ],
    prompts: [{ id: 'pr1' }, { id: 'pr2' }],
    activeProviderId: 'p1',
    activeModelId: 'm1',
    activePromptId: 'pr1',
    reasoningLevel: 'low'
  }
  const { AskThisApp } = loadSource('src/main/app.ts', {
    electron: {
      ipcMain: { handle: (ch, fn) => { handlers[ch] = fn }, on: (ch, fn) => { handlers[ch] = fn } },
      screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) }
    },
    './services/permissions': { getAccessibilityStatus: () => ({ trusted: true }) },
    './services/selection': { captureText: async () => ({ text: '', source: 'none' }) },
    './services/session': { QuerySession: class {} },
    './windows/popup': {},
    './windows/settings': {},
    './tray': { refreshTrayMenu: () => {} },
    './ai/client': {},
    './services/shortcuts': {},
    './utils/paths': {
      rendererEntry: () => 'popup',
      preloadPath: () => 'preload',
      isTrustedRendererUrl: (url, page) => page ? url === `file:///app/${page}.html` : ['file:///app/popup.html', 'file:///app/settings.html'].includes(url)
    }
  }, { process: { platform: 'darwin' } })

  const app = Object.create(AskThisApp.prototype)
  app.store = {
    get: () => cfg,
    getPublic: () => ({ ...cfg }),
    patch: (p) => patched.push(p)
  }
  app.history = { list: () => [], remove: () => true, clear: () => {} }
  app.popup = { syncConfig: () => {}, send: () => {} }
  app.settingsWindow = { send: () => {} }
  app.session = { requeryWithCurrentConfig: (applyTemplate) => requeries.push(applyTemplate) }
  app.setupIpc()

  const handler = handlers['popup:quick-switch']
  assert.ok(handler)

  let initialized = false
  app.store.initSecrets = () => { initialized = true }
  const foreign = { senderFrame: { url: 'https://example.invalid/' } }
  assert.equal(handlers['config:get'](foreign), undefined)
  assert.equal(handlers['config:patch'](foreign, { theme: 'dark' }), undefined)
  assert.equal(handler(foreign, { requery: true }), undefined)
  assert.equal(requeries.length, 0)
  assert.equal(initialized, false)
  handlers['config:get']({ senderFrame: { url: 'file:///app/settings.html' } })
  assert.equal(initialized, true)

  // 非 popup 页面不可调用
  handler({ senderFrame: { url: 'file:///app/settings.html' } }, { promptId: 'pr2' })
  assert.equal(patched.length, 0)

  // 允许的白名单字段生效，敏感字段被丢弃
  handler(
    { senderFrame: { url: 'file:///app/popup.html' } },
    { providerId: 'p2', promptId: 'pr2', reasoningLevel: 'high', secrets: { p2: 'hack' }, providers: [], requery: true }
  )
  assert.deepEqual(JSON.parse(JSON.stringify(patched[0])), {
    activeProviderId: 'p2',
    activeModelId: 'm2a',
    activePromptId: 'pr2',
    reasoningLevel: 'high'
  })
  assert.deepEqual(requeries, [true])
  handler({ senderFrame: { url: 'file:///app/popup.html' } }, { requery: true })
  assert.deepEqual(requeries, [true, false])

  cfg.providers[1].lastModelId = 'm2b'
  const popup = { senderFrame: { url: 'file:///app/popup.html' } }
  handler(popup, { providerId: 'p2' })
  assert.equal(patched.at(-1).activeModelId, 'm2b')
  handler(popup, { providerId: 'p2', modelId: 'm2a' })
  assert.equal(patched.at(-1).activeModelId, 'm2a')
})

test('store change syncs theme, popup bounds, and broadcasts ConfigChanged to both windows', () => {
  const listeners = []
  const calls = []
  const { AskThisApp } = loadSource('src/main/app.ts', {
    electron: {
      app: { getLoginItemSettings: () => ({ wasOpenedAtLogin: true }), setLoginItemSettings: () => {}, getLocale: () => 'zh-CN' },
      ipcMain: { handle: () => {}, on: () => {} },
      nativeTheme: { themeSource: 'system' },
      screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) }
    },
    './services/permissions': { getAccessibilityStatus: () => ({ trusted: true }) },
    './services/selection': { captureText: async () => ({ text: '', source: 'none' }) },
    './services/session': { QuerySession: class {} },
    './windows/popup': {},
    './windows/settings': {},
    './tray': { createTray: () => {} },
    './ai/client': {},
    './services/shortcuts': { registerShortcut: () => true, registerAppendShortcut: () => true, unregisterAppendShortcut: () => {}, getRegisteredAppendShortcut: () => 'Alt+Shift+A' },
    './utils/paths': { rendererEntry: () => 'popup', preloadPath: () => 'preload' }
  }, { process: { platform: 'darwin' }, setTimeout: () => 0 })

  const app = Object.create(AskThisApp.prototype)
  const pub = { theme: 'dark' }
  app.store = {
    get: () => ({ theme: 'dark', launchAtLogin: false, shortcut: 'Alt+Shift+D', locale: 'zh-CN' }),
    getPublic: () => pub,
    onChange: (cb) => listeners.push(cb),
    isFirstRun: false
  }
  app.popup = {
    syncConfig: () => calls.push(['syncConfig']),
    send: (ch, payload) => calls.push(['popup', ch, payload])
  }
  app.settingsWindow = {
    send: (ch, payload) => calls.push(['settings', ch, payload])
  }
  app.history = { onChange: () => () => {} }
  app.quitting = true
  app.start()

  assert.equal(listeners.length, 1)
  listeners[0]()
  assert.deepEqual(calls, [
    ['syncConfig'],
    ['popup', 'config:changed', pub],
    ['settings', 'config:changed', pub]
  ])
})

test('continuing the visible conversation keeps its request and draft, canceling a pending capture', async () => {
  const h = appHarness({ mode: 'clipboard' })
  const entry = { id: 'row', sessionId: 'session', question: 'resume' }
  await h.app.reopenHistoryEntry(entry)
  const current = h.app.session
  h.calls.length = 0
  const capture = h.app.openQuickLook()
  assert.equal(await h.app.reopenHistoryEntry(entry), true)
  await capture
  assert.equal(h.app.session, current)
  assert.deepEqual(h.calls, ['capture', 'show', 'focus', 'monitor'])
  assert.equal(h.sent.length, 1, 'a second activation would clear the draft')

  h.app.popup.hide()
  await h.app.reopenHistoryEntry(entry)
  assert.notEqual(h.app.session, current)
  assert.equal(h.sent.length, 2)
})

test('only the latest history click may activate while the popup loads', async () => {
  const h = appHarness()
  h.win.webContents.isLoading = () => true
  const first = h.app.reopenHistoryEntry({ id: 'first', question: 'first' })
  const last = h.app.reopenHistoryEntry({ id: 'last', question: 'last' })
  const repeated = h.app.reopenHistoryEntry({ id: 'last', question: 'last' })
  h.win.webContents.emit('did-finish-load')
  assert.deepEqual(await Promise.all([first, last, repeated]), [false, false, true])
  assert.deepEqual(h.sent.map(payload => payload.text), ['last'])
})

test('a failed history load closes the broken window and reports failure', async () => {
  const h = appHarness()
  h.win.webContents.isLoading = () => true
  const opening = h.app.reopenHistoryEntry({ question: 'restore' })
  h.win.webContents.emit('did-fail-load', {}, -2, 'failed', 'popup.html', true)
  assert.equal(await opening, false)
  assert.equal(h.sent.length, 0)
  assert.ok(h.calls.includes('close'))
  assert.ok(h.calls.includes('dispose'))
})

test('history reopen supersedes pending selection capture', async () => {
  let resolve
  const capture = new Promise(done => { resolve = done })
  const h = appHarness({ mode: 'clipboard', capture })
  const opening = h.app.openQuickLook()
  await h.app.reopenHistoryEntry({ question: 'restore' })
  resolve({ text: 'stale', source: 'clipboard' })
  await opening
  assert.deepEqual(h.sent.map(payload => payload.text), ['restore'])
  assert.ok(!h.calls.includes('start'))
})

test('native popup close releases the session and Escape monitor without hiding a destroyed window', async () => {
  const calls = []
  class Window extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, isLoading: () => true })
    loadFile() {}
    hide() { assert.fail('cannot hide a destroyed window') }
  }
  const { AskThisApp } = loadSource('src/main/app.ts', {
    '@shared/i18n': {},
    electron: { app: { getPath: () => '' }, screen: new EventEmitter(), BrowserWindow: Window },
    './store': { ConfigStore: class { get() { return { windowWidth: 480 } } } },
    './services/history': { HistoryStore: class {} },
    './services/shortcuts': { unregisterEscapeGuard: () => calls.push('unregister') }
  }, { process: { platform: 'linux' }, clearInterval: timer => calls.push(timer) })
  const app = new AskThisApp()
  const win = app.popup.ensureCreated({ file: 'popup.html' }, 'preload.js')
  const loading = app.waitForLoad(win)
  app.session = { dispose: () => calls.push('dispose') }
  app.escMonitorTimer = 17
  app.escapeGuardActive = true
  Object.defineProperty(win, 'webContents', { get() { assert.fail('window destroyed') } })
  win.emit('closed')
  assert.equal(await loading, false)
  assert.equal(app.popup.browserWindow, null)
  assert.equal(app.session, null)
  assert.equal(app.escMonitorTimer, null)
  assert.equal(app.escapeGuardActive, false)
  assert.deepEqual(calls.sort(), [17, 'dispose', 'unregister'])
})

test('restoring history preserves the global default prompt without mutating tray state', async () => {
  const { AskThisApp } = loadSource('src/main/app.ts', {
    electron: {}, '@shared/i18n': {}, './utils/paths': { rendererEntry() {}, preloadPath() {} }
  })
  const app = Object.create(AskThisApp.prototype)
  const cfg = { prompts: [{ id: 'old' }, { id: 'new' }], activePromptId: 'old' }
  app.store = { get: () => cfg, patch: patch => Object.assign(cfg, patch) }
  const win = { show() {}, focus() {}, isDestroyed: () => false, webContents: { isLoading: () => false } }
  app.popup = { ensureCreated: () => win, show() {}, isVisible: () => true, send() {} }
  app.startEscMonitor = () => {}
  const refreshed = []
  app.refreshTray = () => refreshed.push(cfg.activePromptId)
  for (const [id, promptId] of ['new', 'new', 'deleted'].entries()) {
    await app.reopenHistoryEntry({ id: String(id), question: 'restore', promptId })
  }
  assert.equal(cfg.activePromptId, 'old')
  assert.deepEqual(refreshed, [])
})

test('shortcut conflicts keep the working registration and allow retry, and failed writes roll back', () => {
  const handlers = {}, active = new Set(), writes = []
  const old = 'Alt+Shift+D', next = 'Alt+Shift+X'
  let taken = next
  const { AskThisApp } = loadSource('src/main/app.ts', {
    '@shared/i18n': {}, './utils/paths': { isTrustedRendererUrl: () => true },
    electron: {
      ipcMain: { handle: (channel, fn) => { handlers[channel] = fn }, on() {} },
      globalShortcut: {
        register(accel) {
          if (accel === taken) return false
          active.add(accel)
          return true
        },
        unregister: accel => active.delete(accel)
      }
    }
  })
  const app = Object.create(AskThisApp.prototype)
  let saved = { shortcut: old }
  app.store = {
    get: () => saved, getPublic: () => saved,
    patch(fields) { writes.push({ ...fields }); saved = { ...saved, ...fields } }
  }
  app.setupIpc()
  app.registerHotkey()
  const patch = fields => handlers['config:patch']({}, fields)
  const status = () => handlers['app:shortcut-status']({})
  assert.equal(patch({ shortcut: next }).shortcut, old)
  assert.equal(status().ok, true)
  assert.deepEqual(writes, [])
  patch({ shortcut: next, theme: 'dark' })
  assert.deepEqual(writes, [{ theme: 'dark' }])
  assert.deepEqual([...active], [old])
  taken = null
  assert.equal(patch({ shortcut: next }).shortcut, next)
  assert.equal(status().ok, true)
  assert.deepEqual([...active], [next])
  app.store.patch = () => { throw new Error('disk full') }
  assert.throws(() => patch({ shortcut: old }), /disk full/)
  assert.deepEqual([...active], [next])
  assert.equal(status().accelerator, next)
  assert.equal(status().ok, true)
})

test('ConfigTestProvider fails fast with NO_API_KEY on remote providers without a key while allowing localhost', async () => {
  const handlers = {}, probed = []
  const cfg = {
    providers: [
      { id: 'cloud', baseUrl: 'https://api.openai.com/v1', models: [{ id: 'gpt-4o-mini' }] },
      { id: 'local', baseUrl: 'http://localhost:11434/v1', models: [{ id: 'qwen2.5:7b' }] }
    ]
  }
  const { AskThisApp } = loadSource('src/main/app.ts', {
    '@shared/i18n': {},
    './utils/paths': { isTrustedRendererUrl: (url, page) => url === `file:///app/${page}.html` },
    './ai/client': {
      testProvider: async (provider, key, model) => {
        probed.push({ id: provider.id, key, model })
        return { ok: true }
      }
    },
    electron: { ipcMain: { handle: (ch, fn) => { handlers[ch] = fn }, on() {} } }
  })
  const app = Object.create(AskThisApp.prototype)
  app.store = { get: () => cfg, getApiKey: () => '' }
  app.setupIpc()
  const settings = { senderFrame: { url: 'file:///app/settings.html' } }
  const cloudRes = await handlers['config:test-provider'](settings, 'cloud')
  assert.deepEqual(JSON.parse(JSON.stringify(cloudRes)), { ok: false, message: 'NO_API_KEY' })
  assert.equal(probed.length, 0)
  const localRes = await handlers['config:test-provider'](settings, 'local')
  assert.deepEqual(JSON.parse(JSON.stringify(localRes)), { ok: true })
  assert.deepEqual(probed, [{ id: 'local', key: '', model: 'qwen2.5:7b' }])
})
