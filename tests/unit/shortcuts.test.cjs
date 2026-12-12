const { test } = require('node:test')
const assert = require('node:assert/strict')
const { loadSource } = require('./load-source.cjs')

function shortcutsHarness() {
  const registered = new Map()
  const taken = new Set()
  const source = loadSource('src/main/services/shortcuts.ts', {
    electron: { globalShortcut: {
      register(accelerator, handler) {
        if (accelerator === 'invalid') throw new Error('Invalid accelerator')
        if (taken.has(accelerator) || registered.has(accelerator)) return false
        registered.set(accelerator, handler)
        return true
      },
      unregister: (accelerator) => registered.delete(accelerator),
      unregisterAll: () => registered.clear()
    } }
  })
  return { ...source, registered, taken }
}

for (const next of ['Alt+Shift+X', 'invalid']) {
  test('failed replacement with ' + next + ' preserves the working shortcut and handler', () => {
    const h = shortcutsHarness()
    let calls = 0
    assert.equal(h.registerShortcut('Alt+Shift+D', () => calls++), true)
    h.taken.add('Alt+Shift+X')
    assert.equal(h.registerShortcut(next, () => assert.fail('unregistered handler')), false)
    assert.equal(h.getRegisteredShortcut(), 'Alt+Shift+D')
    h.registered.get('Alt+Shift+D')()
    assert.equal(calls, 1)
  })
}

test('successful replacement releases the previous accelerator and invokes the new handler', () => {
  const h = shortcutsHarness()
  let calls = 0
  h.registerShortcut('Alt+Shift+D', () => assert.fail('old handler'))
  assert.equal(h.registerShortcut('Alt+Shift+X', () => calls++), true)
  assert.equal(h.registered.has('Alt+Shift+D'), false)
  h.registered.get('Alt+Shift+X')()
  assert.equal(calls, 1)
  assert.equal(h.getRegisteredShortcut(), 'Alt+Shift+X')
})

test('registering the same accelerator refreshes its handler', () => {
  const h = shortcutsHarness()
  let calls = 0
  h.registerShortcut('Alt+Shift+D', () => assert.fail('stale handler'))
  assert.equal(h.registerShortcut('Alt+Shift+D', () => calls++), true)
  h.registered.get('Alt+Shift+D')()
  assert.equal(calls, 1)
})

test('Escape guard and activation shortcut have independent lifecycles', () => {
  const h = shortcutsHarness()
  h.registerShortcut('Alt+Shift+D', () => {})
  assert.equal(h.registerEscapeGuard(() => {}), true)
  assert.equal(h.registerEscapeGuard(() => {}), false)
  h.unregisterEscapeGuard()
  h.unregisterEscapeGuard()
  assert.equal(h.registered.has('Escape'), false)
  assert.equal(h.registered.has('Alt+Shift+D'), true)
  assert.equal(h.registerEscapeGuard(() => {}), true)
  h.unregisterAll()
  assert.equal(h.getRegisteredShortcut(), null)
  assert.equal(h.registered.size, 0)
  assert.equal(h.registerEscapeGuard(() => {}), true)
})
