const { test } = require('node:test')
const assert = require('node:assert/strict')
const { loadSource } = require('./load-source.cjs')
const React = require('react')

function markdownHarness({ writeText = () => Promise.resolve(), onCopyCode } = {}) {
  class Element {
    constructor(tag, text = '') { this.tag = tag; this.textContent = text; this.children = []; this.childNodes = this.children; this.attrs = {}; this.listeners = {}; this.className = ''; this.classList = { add() {} } }
    append(...children) { for (const child of children) { child.parent = this; this.children.push(child) } }
    prepend(child) { child.parent = this; this.children.unshift(child) }
    remove() { this.parent.children = this.parent.children.filter((child) => child !== this) }
    setAttribute(key, value) { this.attrs[key] = value }
    removeAttribute(key) { delete this.attrs[key] }
    addEventListener(type, callback) { this.listeners[type] = callback }
    removeEventListener(type, callback) { if (this.listeners[type] === callback) delete this.listeners[type] }
    querySelector(query) { return this.children.find((child) => query === 'code' ? child.tag === 'code' : child.className === query.slice(1)) }
  }
  const pre = new Element('pre'), code = new Element('code', 'const x = 1\n')
  code.className = 'language-js'; pre.append(code)
  const root = { childNodes: [], querySelectorAll: (selector) => selector === 'pre' ? [pre] : [], contains: (item) => item === pre }, layoutEffects = [], timers = new Map()
  let timerId = 0
  const { Markdown } = loadSource('src/renderer/src/shared/markdown.tsx', {
    react: { ...React, useRef: (value) => ({ current: value }), useMemo: (fn) => fn(), useLayoutEffect: (fn) => layoutEffects.push(fn) },
    dompurify: { __esModule: true, default: { sanitize: (html) => html } }
  }, { document: { createElement: (tag) => new Element(tag) }, navigator: { clipboard: { writeText } }, window: {
    setTimeout: (fn) => { timers.set(++timerId, fn); return timerId }, clearTimeout: (id) => timers.delete(id)
  } })
  const tree = Markdown({ text: '```js\nconst x = 1\n```', onCopyCode, copyLabel: 'Copy', copiedLabel: 'Copied' })
  tree.props.ref.current = root
  const setup = () => {
    const cleanups = layoutEffects.map((effect) => effect())
    return () => cleanups.forEach((cleanup) => cleanup?.())
  }
  const cleanup = setup()
  assert.ok(pre.querySelector('.at-code-bar'), 'the toolbar must exist when the parent measures scrollHeight in the layout phase')
  const button = () => pre.querySelector('.at-code-bar').children[1]
  const error = () => pre.querySelector('.at-code-bar').children[2].textContent
  return { pre, timers, button, error, cleanup, setup, click: () => button().listeners.click({ stopPropagation() {} }) }
}

test('code copy waits for clipboard success and restores accessible label after timeout', async () => {
  let resolve, copied
  const h = markdownHarness({ writeText: (text) => { copied = text; return new Promise((done) => { resolve = done }) } })
  const pending = h.click()
  assert.equal(h.button().textContent, 'Copy')
  assert.equal(h.timers.size, 0)
  assert.equal(copied, 'const x = 1')
  resolve(); await pending
  assert.equal(h.button().textContent, 'Copied')
  assert.equal(h.button().attrs['aria-label'], 'Copied')
  for (const fn of h.timers.values()) fn()
  assert.equal(h.button().attrs['aria-label'], 'Copy')
})

test('clipboard rejection and custom copy throw/rejection never claim success and allow retry', async () => {
  for (const custom of [false, 'throw', 'reject']) {
    let fail = true
    const copy = () => {
      if (!fail) return Promise.resolve()
      if (custom === 'throw') throw new Error('denied')
      return Promise.reject(new Error('denied'))
    }
    const h = markdownHarness(custom ? { onCopyCode: copy } : { writeText: copy })
    await h.click()
    assert.equal(h.button().textContent, 'Copy')
    assert.equal(h.button().attrs['data-copied'], undefined)
    assert.equal(h.error(), 'Error: denied')
    assert.equal(h.timers.size, 0)
    fail = false; await h.click()
    assert.equal(h.button().textContent, 'Copied')
    assert.equal(h.error(), '')
  }
})

test('code toolbars survive effect cleanup/setup and late copy completion cannot update removed toolbar', async () => {
  let resolve
  const h = markdownHarness({ writeText: () => new Promise((done) => { resolve = done }) })
  const oldButton = h.button(), pending = h.click()
  h.cleanup()
  assert.equal(h.pre.querySelector('.at-code-bar'), undefined)
  resolve(); await pending
  assert.equal(oldButton.textContent, 'Copy')
  assert.equal(h.timers.size, 0)
  h.setup()
  assert.equal(h.button().textContent, 'Copy')
})

test('renderSafeMarkdown enforces strict DOMPurify allowlists and safe language-* class hook', () => {
  const hooks = new Map()
  let capturedOpts = null
  let removed = false

  const { renderSafeMarkdown } = loadSource('src/renderer/src/shared/markdown.tsx', {
    dompurify: {
      __esModule: true,
      default: {
        addHook: (name, fn) => hooks.set(name, fn),
        removeHook: (name) => { if (name === 'uponSanitizeAttribute') removed = true },
        sanitize: (html, opts) => {
          capturedOpts = opts
          return html
        }
      }
    }
  })

  const out = renderSafeMarkdown('```ts\nconst x = 1\n```')
  assert.ok(out.includes('class="language-ts"'))
  assert.equal(removed, true)
  assert.ok(capturedOpts.ALLOWED_TAGS.includes('code'))
  assert.ok(!capturedOpts.ALLOWED_TAGS.includes('script'))
  assert.ok(!capturedOpts.ALLOWED_TAGS.includes('img'))
  assert.equal(capturedOpts.ALLOWED_URI_REGEXP.test('javascript:alert(1)'), false)
  assert.equal(capturedOpts.ALLOWED_URI_REGEXP.test('https://example.com'), true)

  const hook = hooks.get('uponSanitizeAttribute')
  assert.equal(typeof hook, 'function')

  // <code> 允许保留单个安全的 language-* 类名并小写化
  const codeGood = { attrName: 'class', attrValue: 'evil-class language-TS extra', keepAttr: true }
  hook({ tagName: 'CODE' }, codeGood)
  assert.equal(codeGood.keepAttr, true)
  assert.equal(codeGood.attrValue, 'language-ts')

  // <code> 不含合法 language-* 类名则剔除 class
  const codeBad = { attrName: 'class', attrValue: 'evil-class', keepAttr: true }
  hook({ tagName: 'CODE' }, codeBad)
  assert.equal(codeBad.keepAttr, false)

  // 非 <code> 元素一律剔除 class
  const pTag = { attrName: 'class', attrValue: 'language-ts', keepAttr: true }
  hook({ tagName: 'P' }, pTag)
  assert.equal(pTag.keepAttr, false)
})

test('TeX stays literal through Markdown parsing without consuming prices, code or an unfinished delimiter', () => {
  const { renderSafeMarkdown } = loadSource('src/renderer/src/shared/markdown.tsx', {
    dompurify: { __esModule: true, default: { sanitize: (html) => html } }
  })
  const text = '原价$500，优惠$x$元，$40 to $50。使用 `$y$`。\\(a_i < b_j\\)\n\n' +
    '\\[\na^2\n- b^2\n\\]\n下一步\n$$x & y$$\n\n```js\n"$v$"\n```\n\n未完成的 \\(x + y'
  const html = renderSafeMarkdown(text)
  const math = [...html.matchAll(/<code data-math="">([\s\S]+?)<\/code>/g)].map((match) => match[1])
  assert.deepEqual(math, ['$x$', '\\(a_i &lt; b_j\\)', '\\[\na^2\n- b^2\n\\]', '$$x &amp; y$$'])
  assert.ok(html.includes('原价$500') && html.includes('$40 to $50') && html.includes('<code>$y$</code>'))
  assert.ok(html.includes('未完成的 \\(x + y'))
})

test('an unfinished display keeps its line breaks and signs without absorbing the next block', () => {
  const { renderSafeMarkdown } = loadSource('src/renderer/src/shared/markdown.tsx', {
    dompurify: { __esModule: true, default: { sanitize: (html) => html } }
  })
  const html = renderSafeMarkdown('$$\nx < y\n- z\n\n## Result\n- first\n\n\\[\na\n+ b\n```js\na + b\n```')
  assert.ok(html.includes('<code data-tex="">$$\nx &lt; y\n- z</code>'))
  assert.ok(html.includes('<h2>Result</h2>') && html.includes('<li>first</li>'))
  assert.ok(html.includes('<code data-tex="">\\[\na\n+ b</code>'))
  assert.ok(html.includes('<pre><code class="language-js">a + b'))
})

test('multiline displays close before hard breaks or punctuation without crossing a heading', () => {
  const { renderSafeMarkdown } = loadSource('src/renderer/src/shared/markdown.tsx', {
    dompurify: { __esModule: true, default: { sanitize: (html) => html } }
  })
  const html = renderSafeMarkdown('$$\nx\n- y\n\n## Result\n$$\na\n- b\n$$  \nNext\n\\[\nc\n+ d\n\\]。')
  assert.ok(html.includes('<code data-tex="">$$\nx\n- y</code>') && html.includes('<h2>Result</h2>'))
  assert.ok(html.includes('<code data-math="">$$\na\n- b\n$$</code>') && html.includes('<p>Next</p>'))
  assert.ok(html.includes('<code data-math="">\\[\nc\n+ d\n\\]</code>') && html.includes('。'))
})
