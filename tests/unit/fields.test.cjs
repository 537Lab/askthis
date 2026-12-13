const { test } = require('node:test')
const assert = require('node:assert/strict')
const React = require('react')
const { loadSource } = require('./load-source.cjs')

for (const [name, value, draft, expected] of [['Field', 'old', 'pinyin', 'pinyin'], ['NumberField', 1, '42', 42]]) {
  test(`${name} keeps IME Enter in the input and commits once on ordinary Enter`, () => {
    const commits = []
    const ui = loadSource('src/renderer/src/shared/ui.tsx', {
      react: { ...React, useState: () => [draft, () => {}], useRef: current => ({ current }), useEffect() {} }
    })
    const field = ui[name]({ value, onCommit: v => commits.push(v) })
    const input = field.type === 'input' ? field : field.props.children[0]
    let blurs = 0
    const target = { blur() { blurs++; input.props.onBlur() } }
    const enter = { key: 'Enter', target, currentTarget: target }
    for (const nativeEvent of [{ isComposing: true }, { isComposing: false, keyCode: 229 }]) {
      input.props.onKeyDown({ ...enter, nativeEvent, preventDefault() { assert.fail('IME must handle Enter') } })
      assert.equal(blurs, 0)
      assert.deepEqual(commits, [])
    }
    input.props.onKeyDown({ ...enter, nativeEvent: { keyCode: 13 }, preventDefault() {} })
    assert.equal(blurs, 1)
    assert.deepEqual(commits, [expected])
  })
}

test('Field restores the saved value when validation rejects a draft', async () => {
  let local = '0.7x'
  const { Field } = loadSource('src/renderer/src/shared/ui.tsx', {
    react: { ...React, useEffect() {}, useRef: current => ({ current }),
      useState: () => [local, v => { local = typeof v === 'function' ? v(local) : v }] }
  })
  const input = Field({ value: '0.2', onCommit: () => false })
  await input.props.onBlur()
  assert.equal(local, '0.2')
})

for (const [name, value, draft] of [['Field', 'saved-url', 'changed-url'], ['NumberField', 480, '560']]) {
  test(`${name} restores the saved value after a rejected write without overwriting a newer draft`, async () => {
    for (const next of [null, '640']) {
      let local = draft
      const refs = []
      let index = 0
      let reject
      const write = new Promise((_, fail) => { reject = fail })
      const ui = loadSource('src/renderer/src/shared/ui.tsx', {
        react: { ...React, useEffect() {}, useRef: current => refs[index++] ??= { current },
          useState: () => [local, v => { local = typeof v === 'function' ? v(local) : v }] }
      })
      const render = () => {
        index = 0
        const field = ui[name]({ value, onCommit: () => write })
        return field.type === 'input' ? field : field.props.children[0]
      }
      const saving = render().props.onBlur()
      if (next) {
        render().props.onChange({ target: { value: next } })
        render()
      }
      reject(new Error('disk full'))
      await saving
      assert.equal(render().props.value, next ?? String(value))
    }
  })
}
