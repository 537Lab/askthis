const test = require('node:test')
const assert = require('node:assert/strict')
const { loadSource } = require('./load-source.cjs')

const { buildAccelerator, isMacOptionShiftLetter } = loadSource('src/renderer/src/settings/sections/Interaction.tsx', {
  '../../shared/ui': {}, '../store': {}
})

test('macOS Option symbols and dead keys use the physical key', () => {
  const option = { altKey: true, code: 'KeyD' }
  assert.equal(buildAccelerator({ ...option, key: 'Î', shiftKey: true }, true), 'Alt+Shift+D')
  assert.equal(buildAccelerator({ ...option, key: '∂' }, true), 'Alt+D')
  assert.equal(buildAccelerator({ altKey: true, key: 'Dead', code: 'KeyE' }, true), 'Alt+E')
  assert.equal(buildAccelerator({ metaKey: true, key: 'Dead', code: 'KeyE' }, true), 'CommandOrControl+E')
  assert.equal(buildAccelerator({ ctrlKey: true, key: 'ß', code: 'KeyS' }, true), 'Control+S')
})

test('Option maps digits, punctuation, space and function keys to Electron tokens', () => {
  const cases = {
    Digit0: '0', Digit9: '9', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']',
    Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
    Backquote: '`', Space: 'Space', F1: 'F1', F12: 'F12', F24: 'F24'
  }
  for (const [code, token] of Object.entries(cases)) {
    assert.equal(buildAccelerator({ altKey: true, key: '±', code }, true), 'Alt+' + token, code)
  }
})

test('ASCII layout and platform modifiers are preserved', () => {
  assert.equal(buildAccelerator({ metaKey: true, shiftKey: true, key: 'K', code: 'KeyK' }, true), 'CommandOrControl+Shift+K')
  assert.equal(buildAccelerator({ metaKey: true, key: 'z', code: 'KeyY' }, true), 'CommandOrControl+Z')
  const space = { ctrlKey: true, altKey: true, key: ' ', code: 'Space' }
  assert.equal(buildAccelerator(space, true), 'Control+Alt+Space')
  assert.equal(buildAccelerator(space, false), 'CommandOrControl+Alt+Space')
})

test('bare keys, standalone modifiers and IME composition are ignored', () => {
  assert.equal(buildAccelerator({ key: 'd', code: 'KeyD' }, true), null)
  assert.equal(buildAccelerator({ key: 'Alt', altKey: true, code: 'AltLeft' }, true), null)
  for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
    assert.equal(buildAccelerator({ altKey: true, key: '∂', code: 'KeyD', ...ime }, true), null)
  }
})

test('isMacOptionShiftLetter flags only Alt/Option+Shift+single-letter on macOS', () => {
  assert.equal(isMacOptionShiftLetter('Alt+Shift+D', true), true)
  assert.equal(isMacOptionShiftLetter('Option+Shift+A', true), true)
  assert.equal(isMacOptionShiftLetter('Alt+Shift+D', false), false)
  assert.equal(isMacOptionShiftLetter('Control+Shift+A', true), false)
  assert.equal(isMacOptionShiftLetter('Control+Alt+Q', true), false)
  assert.equal(isMacOptionShiftLetter('Control+Alt+Shift+D', true), false)
  assert.equal(isMacOptionShiftLetter('Alt+Shift+1', true), false)
  assert.equal(isMacOptionShiftLetter('', true), false)
})
