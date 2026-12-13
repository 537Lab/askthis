const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { loadSource } = require('./load-source.cjs')

function harness(platform = 'darwin', onBlurHide = () => {}) {
  const calls = []
  let options
  let bounds = { x: 0, y: 0, width: 480, height: 132 }
  const cfg = { windowWidth: 480, maxWindowHeight: 560 }
  const screen = new EventEmitter()
  screen.cursor = { x: 100, y: 100 }
  screen.area = { x: 0, y: 0, width: 1440, height: 900 }
  screen.getCursorScreenPoint = () => screen.cursor
  screen.getDisplayNearestPoint = () => ({ workArea: screen.area })
  screen.getDisplayMatching = () => ({ workArea: screen.area })
  class Window extends EventEmitter {
    constructor(opts) {
      super()
      options = opts
      bounds = { x: 0, y: 0, width: opts.width, height: opts.height }
      this.webContents = new EventEmitter()
      this.webContents.setWindowOpenHandler = () => {}
      this.webContents.isLoadingMainFrame = () => false
      this.webContents.insertCSS = async (css) => { calls.push(['css', css]); return css }
      this.webContents.removeInsertedCSS = async (key) => { calls.push(['removeCSS', key]) }
    }
    setAlwaysOnTop(...args) { calls.push(['level', ...args]) }
    setVisibleOnAllWorkspaces(...args) { calls.push(['spaces', ...args]) }
    loadFile() {}
    isDestroyed() { return false }
    getBounds() { return { ...bounds } }
    setBounds(next, emitMoved = true) {
      bounds = { ...next }
      calls.push(['bounds', bounds])
      if (emitMoved) this.emit('moved')
    }
    showInactive() { calls.push(['inactive']) }
    show() { calls.push(['show']) }
    moveTop() { calls.push(['top']) }
    hide() { this.emit('blur') }
  }
  const { PopupWindow } = loadSource('src/main/windows/popup.ts', {
    electron: { BrowserWindow: Window, shell: {}, screen }
  }, { process: { platform, env: {} } })
  const popup = new PopupWindow(() => cfg, onBlurHide)
  popup.ensureCreated({ file: 'popup.html' }, 'preload.js')
  return {
    popup,
    calls,
    options,
    cfg,
    screen,
    simulateUserDrag(x, y) {
      bounds = { ...bounds, x, y }
      popup.browserWindow.emit('moved')
    }
  }
}

test('macOS panel stays below native IME candidates on creation and every reveal', () => {
  const h = harness()
  h.popup.show(false)
  h.popup.hide()
  h.popup.show(false)
  const levels = h.calls.filter(([name]) => name === 'level')
  assert.equal(levels.length, 3, 'set a safe level at creation and each reveal')
  for (const call of levels) assert.deepEqual(call, ['level', true, 'floating'])
  assert.equal(h.options.type, 'panel', 'keep NSPanel so fullscreen Space membership is preserved')
  for (const call of h.calls.filter(([name]) => name === 'spaces')) {
    assert.equal(call[1], true)
    assert.equal(call[2].visibleOnFullScreen, true)
  }
  assert.equal(h.calls.filter(([name]) => name === 'inactive').length, 2, 'selection lookup must not steal focus')
  assert.equal(h.calls.filter(([name]) => name === 'top').length, 2)
  assert.equal(h.calls.filter(([name]) => name === 'show').length, 0)
})

test('Windows selection cards stay on top without taking focus', () => {
  const h = harness('win32')
  h.popup.show(false)
  assert.equal(h.options.alwaysOnTop, true)
  assert.equal(h.options.type, undefined)
  assert.equal(h.calls.filter(([name]) => name === 'level' || name === 'spaces').length, 0)
  assert.equal(h.calls.filter(([name]) => name === 'show').length, 0)
  assert.equal(h.calls.filter(([name]) => name === 'inactive').length, 1)
})

test('user drag is detected immediately even after programmatic setHeight calls without moved events', () => {
  const h = harness()
  // 覆盖 setBounds，模拟原生在仅修改高度时不触发 moved 的场景
  const win = h.popup.browserWindow
  const origSetBounds = win.setBounds.bind(win)
  win.setBounds = (next) => origSetBounds(next, false)

  h.popup.position()
  h.popup.setHeight(240)
  h.popup.setHeight(320)
  // 真实用户将窗口拖走
  h.simulateUserDrag(400, 260)
  const beforeCount = h.calls.filter(([n]) => n === 'bounds').length
  // existingPosition=true 且 userMoved=true 时 show 不应再把窗口重置回鼠标旁
  h.popup.show(true)
  const afterCount = h.calls.filter(([n]) => n === 'bounds').length
  assert.equal(afterCount, beforeCount)
  assert.deepEqual(win.getBounds(), { x: 400, y: 260, width: 480, height: 320 })
})

test('a short lookup near the bottom does not inherit the previous long answer height', () => {
  const h = harness()
  h.screen.cursor.y = 675
  h.popup.show(false)
  h.popup.setHeight(560)
  h.popup.hide()
  h.popup.show(false)
  assert.equal(h.popup.browserWindow.getBounds().y, 695)
  h.popup.setHeight(230)
  assert.equal(h.popup.browserWindow.getBounds().y, 662)
})

test('syncConfig updates popup width and clamps height/position within workArea', () => {
  const h = harness()
  h.popup.setHeight(500)
  h.cfg.windowWidth = 600
  h.cfg.maxWindowHeight = 360
  h.popup.syncConfig()
  const b = h.popup.browserWindow.getBounds()
  assert.equal(b.width, 600)
  assert.equal(b.height, 360)
})

test('pin suppresses blur until a fresh activation, and hiding never dismisses twice', () => {
  let hidden = 0
  const h = harness('darwin', () => { hidden++; h.popup.hide() })
  h.cfg.hideOnBlur = true
  h.popup.show(false)
  h.popup.setPinned(true)
  h.popup.browserWindow.emit('blur')
  assert.equal(hidden, 0)
  h.popup.show(true)
  assert.equal(h.popup.isPinned(), false, 'renderer resets pin on every activation')
  h.popup.browserWindow.emit('blur')
  assert.equal(hidden, 1)
  h.popup.browserWindow.emit('blur')
  assert.equal(hidden, 1, 'already hidden window cannot dismiss again')
})

test('intentional hide suppresses its own native blur callback', () => {
  let hidden = 0
  const h = harness('darwin', () => { hidden++ })
  h.cfg.hideOnBlur = true
  h.popup.show(false)
  h.popup.hide()
  assert.equal(hidden, 0, 'temporary hide during capture must not close the active flow')
  h.popup.show(false)
  h.popup.browserWindow.emit('blur')
  assert.equal(hidden, 1, 'real focus loss still dismisses')
})

test('small negative-coordinate display caps bounds and card height, then restores config width', () => {
  const h = harness()
  h.screen.area = { x: -400, y: -360, width: 400, height: 360 }
  h.screen.cursor = { x: -8, y: -10 }
  h.cfg.windowWidth = 720
  h.cfg.maxWindowHeight = 900
  h.popup.setHeight(850)
  h.popup.show(false)
  assert.deepEqual(h.popup.browserWindow.getBounds(), { x: -388, y: -352, width: 376, height: 344 })
  assert.ok(h.calls.some(([name, css]) => name === 'css' && css.includes('max-height: 344px !important')))
  assert.equal(h.cfg.windowWidth, 720)
  h.screen.area = { x: 0, y: 0, width: 1440, height: 1000 }
  h.screen.cursor = { x: 400, y: 100 }
  h.popup.show(false)
  assert.equal(h.popup.browserWindow.getBounds().width, 720)
  assert.equal(h.popup.browserWindow.getBounds().height, 850)
})

test('resizing matches the display containing most of the card rather than its top-left point', () => {
  const h = harness()
  h.screen.getDisplayNearestPoint = () => { throw new Error('resize must match window bounds') }
  h.screen.getDisplayMatching = () => ({ workArea: h.screen.area })
  h.simulateUserDrag(-20, 200)
  assert.equal(h.popup.browserWindow.getBounds().x, -20, 'native drag remains free to cross display edges')
  h.popup.setHeight(240)
  const b = h.popup.browserWindow.getBounds()
  assert.equal(b.x, 12)
  assert.equal(b.y, 200)
})

test('display removal and work-area changes rescue a pinned card and release listeners on close', () => {
  const h = harness()
  h.popup.show(false)
  h.simulateUserDrag(900, 500)
  h.popup.setPinned(true)
  h.screen.area = { x: -800, y: 0, width: 800, height: 600 }
  h.screen.emit('display-removed')
  let b = h.popup.browserWindow.getBounds()
  assert.ok(b.x >= -800 && b.x + b.width <= 0)
  assert.ok(h.popup.isPinned())
  h.screen.area.height = 300
  h.screen.emit('display-metrics-changed')
  b = h.popup.browserWindow.getBounds()
  assert.ok(b.y + b.height <= 300)
  h.popup.browserWindow.emit('closed')
  assert.equal(h.screen.listenerCount('display-removed'), 0)
  assert.equal(h.screen.listenerCount('display-metrics-changed'), 0)
})

test('delayed repeated programmatic move notifications never become a user drag', () => {
  const h = harness()
  const win = h.popup.browserWindow
  const setBounds = win.setBounds.bind(win)
  win.setBounds = (b) => setBounds(b, false)
  h.popup.show(false)
  h.popup.expectedOrigin.until = 0 // old 250 ms suppression would have expired
  win.emit('moved')
  win.emit('moved')
  h.screen.cursor = { x: 500, y: 200 }
  h.popup.show(true)
  assert.equal(win.getBounds().x, 516)
})

test('recreation resets drag, pin and height and reapplies height cap after renderer load', () => {
  const h = harness()
  h.popup.show(false)
  h.popup.setHeight(500)
  h.simulateUserDrag(600, 300)
  h.popup.setPinned(true)
  h.popup.browserWindow.emit('closed')
  const win = h.popup.ensureCreated({ file: 'popup.html' }, 'preload.js')
  h.popup.show(true)
  assert.equal(h.popup.isPinned(), false)
  assert.deepEqual(win.getBounds(), { x: 116, y: 120, width: 480, height: 132 })
  const before = h.calls.filter(([name]) => name === 'css').length
  win.webContents.emit('did-finish-load')
  assert.equal(h.calls.filter(([name]) => name === 'css').length, before + 1)
})

test('height cap waits for the page and removes the previous injected stylesheet', async () => {
  const h = harness()
  const win = h.popup.browserWindow
  win.webContents.isLoadingMainFrame = () => true
  h.popup.show(false)
  assert.equal(h.calls.filter(([name]) => name === 'css').length, 0)
  win.webContents.isLoadingMainFrame = () => false
  win.webContents.emit('did-finish-load')
  const firstCSS = h.calls.find(([name]) => name === 'css')[1]
  h.screen.area.height = 400
  h.screen.emit('display-metrics-changed')
  await new Promise(setImmediate)
  assert.ok(h.calls.some(([name, key]) => name === 'removeCSS' && key === firstCSS))
  assert.equal(h.calls.filter(([name]) => name === 'css').length, 2)
})
