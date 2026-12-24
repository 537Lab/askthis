import { useLayoutEffect, useMemo, useRef } from 'react'
import { Marked } from 'marked'
import DOMPurify from 'dompurify'
import temml from 'temml'

// Recognize TeX before Markdown consumes escapes, underscores or list markers.
const displayMath = /^(?:\$\$(?:\\[\s\S]|[^\\$`]|\$(?!\$))+?\$\$|\\\[(?:\\[\s\S]|[^\\`])+?\\\])/
const markdown = new Marked({
  gfm: true,
  breaks: true,
  extensions: [{
    name: 'mathBlock',
    level: 'block',
    start: (src) => src.search(/\n(?:\$\$|\\\[)/),
    tokenizer(src) {
      const raw = displayMath.exec(src)?.[0]
      // A standalone opener can close before punctuation or a Markdown hard break.
      if (/^(?:\$\$|\\\[)[ \t]*\n/.test(src)) {
        const [block] = (raw ?? src).split(/\n\s*(?=#{1,6}\s|`{3}|~{3})/, 1)
        if (block === raw) return { type: 'mathBlock', raw, text: raw }
        const [partial] = block.split(/\n[ \t]*\n/, 1)
        return { type: 'mathBlock', raw: partial, text: partial, pending: true }
      }
      if (raw && (!src[raw.length] || src[raw.length] === '\n')) return { type: 'mathBlock', raw, text: raw }
    },
    renderer: ({ text, pending }) => `<p><code ${pending ? 'data-tex' : 'data-math'}="">${escapeHtml(text)}</code></p>\n`
  }, {
    name: 'math',
    level: 'inline',
    start: (src) => src.search(/\$|\\[([]/),
    tokenizer(src) {
      const raw = displayMath.exec(src)?.[0]
        ?? /^\\\((?:\\.|[^\\\n`])+?\\\)/.exec(src)?.[0]
        ?? /^\$(?![\s$])(?:\\.|[^\\\n$`])+(?<!\s)\$(?!\d)/.exec(src)?.[0]
      if (raw) {
        // Avoid pairing a price with a later variable or crossing prose.
        if (raw[0] === '$' && raw[1] !== '$') {
          const body = raw.slice(1, -1).replace(/\\text\{[^{}]*\}/g, '')
          if (/[，。！？：；\p{Script=Han}]/u.test(body) || /^\d[\d.,]*(?:\/[a-z]+)?\s+(?:and|to|off|for|get|per)\b/i.test(body)) return
        }
        return { type: 'math', raw }
      }
      // The closing delimiter may arrive in a later stream chunk.
      const open = /^(?:\$\$|\\[([])/.exec(src)?.[0]
      if (open) return { type: 'text', raw: open, text: open }
    },
    renderer: ({ raw }) => '<code data-math="">' + escapeHtml(raw) + '</code>'
  }]
})

function renderMath(block: Element): void {
  for (const el of block.querySelectorAll('code[data-math]')) {
    const raw = el.textContent
    const displayMode = raw.startsWith('$$') || raw.startsWith('\\[')
    const n = raw.startsWith('$') && !displayMode ? 1 : 2
    const node = document.createElement('span')
    try {
      temml.render(raw.slice(n, -n), node, { displayMode, throwOnError: true, trust: false })
    } catch (err) {
      if (err instanceof temml.ParseError || err instanceof RangeError) continue
      throw err
    }
    node.className = displayMode ? 'math-block' : 'math-inline'
    node.title = raw
    el.replaceWith(node)
  }
}

const SAFE_LANG_CLASS = /^language-[a-z0-9_+-]+$/i

/**
 * 将 Markdown 解析并清洗为安全 HTML：
 * 禁止图片、脚本与原生 HTML；仅允许 <code> 保留单个安全的 language-* 类名。
 */
export function renderSafeMarkdown(text: string): string {
  try {
    const raw = markdown.parse(text) as string
    const hook = (
      node: Element,
      data: { attrName: string; attrValue: string; keepAttr: boolean }
    ): void => {
      if (data.attrName !== 'class') return
      if (node.tagName === 'CODE') {
        const safeToken = data.attrValue
          .split(/\s+/)
          .find((token) => SAFE_LANG_CLASS.test(token))
        if (safeToken) {
          data.attrValue = safeToken.toLowerCase()
          return
        }
      }
      data.keepAttr = false
    }

    if (typeof DOMPurify.addHook === 'function') {
      DOMPurify.addHook('uponSanitizeAttribute', hook)
    }
    try {
      return DOMPurify.sanitize(raw, {
        ALLOWED_TAGS: [
          'p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'blockquote',
          'ul', 'ol', 'li', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
          'table', 'thead', 'tbody', 'tr', 'th', 'td', 'hr'
        ],
        ALLOWED_ATTR: ['href', 'title', 'class'],
        ALLOWED_URI_REGEXP: /^(?:https?|mailto):/i
      })
    } finally {
      if (typeof DOMPurify.removeHook === 'function') {
        DOMPurify.removeHook('uponSanitizeAttribute')
      }
    }
  } catch {
    return escapeHtml(text)
  }
}

// Preserve scroll and selection in unfinished tables, lists and paragraphs.
// Replace nodes whose markup changed (e.g. a link resolved by a later line).
function updateNode(live: ChildNode, next: ChildNode): boolean {
  if (live instanceof Text && next instanceof Text) {
    // Closing Markdown delimiters may shorten a text node just after a selection.
    const before = live.data, after = next.data
    let i = 0
    while (i < before.length && before[i] === after[i]) i++
    live.replaceData(i, before.length - i, after.slice(i))
    return true
  }
  if (!(live instanceof Element && next instanceof Element)) return false
  // Typeset formulas keep their original TeX as the tooltip.
  if (live instanceof HTMLSpanElement && next.matches('code[data-math]') && live.title === next.textContent) return true
  if (!live.cloneNode().isEqualNode(next.cloneNode())) return false
  if (next instanceof HTMLPreElement) {
    // Skip the toolbar and keep its reference to the original code element.
    if (live.childNodes.length !== next.childNodes.length + 1) return false
    const code = next.firstChild
    if (code instanceof Element && code.tagName === 'CODE' && !code.nextSibling) return updateNode(live.lastChild!, code)
    return Array.from(next.childNodes).every((child, i) => child.isEqualNode(live.childNodes[i + 1]))
  }
  updateChildren(live, next)
  return true
}

function updateChildren(live: Element, next: Element): void {
  const children = Array.from(next.childNodes)
  for (const [i, child] of children.entries()) {
    const current = live.childNodes[i]
    if (!current) live.append(child)
    else if (!current.isEqualNode(child) && !updateNode(current, child)) current.replaceWith(child)
  }
  while (live.childNodes.length > children.length) live.lastChild!.remove()
}

// MathML's plain text flattens fractions and powers. Keep rich text intact
// and substitute the original TeX only for whole formulas in the selection.
function copyMath(event: React.ClipboardEvent<HTMLDivElement>): void {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed) return
  const original = selection.getRangeAt(0)
  if (!event.currentTarget.contains(original.commonAncestorContainer)) return
  const range = original.cloneRange()
  const selector = '.math-inline, .math-block'
  const formulaAt = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest(selector)
  const start = formulaAt(range.startContainer), end = formulaAt(range.endContainer)
  if (start) range.setStartBefore(start)
  if (end) range.setEndAfter(end)
  if ((start || end) && range.toString() !== original.toString()) return

  const scope = range.commonAncestorContainer
  if (!(scope instanceof HTMLElement)) return
  const copy = scope.cloneNode() as HTMLElement
  copy.append(range.cloneContents())
  const formulas = copy.querySelectorAll<HTMLElement>(selector)
  // Leave code, table rows and lists to the browser's native serialization.
  if (!formulas.length || copy.querySelector('pre, td, th, li')) return
  const keepWrapper = copy.matches('strong, em, del, a, blockquote, h1, h2, h3, h4, h5, h6')
  event.clipboardData.setData('text/html', keepWrapper ? copy.outerHTML : copy.innerHTML)
  for (const node of formulas) node.replaceWith(node.title)
  for (const br of copy.querySelectorAll('br')) br.replaceWith('\n')
  for (const block of copy.querySelectorAll('p + :is(p, h1, h2, h3, h4, h5, h6)')) block.before('\n')
  event.clipboardData.setData('text/plain', copy.textContent)
  event.preventDefault()
}

/**
 * Renders model output as sanitized markdown.
 * Kept intentionally strict: no images, no raw HTML, no scripts.
 */
export function Markdown({
  text,
  streaming,
  className,
  onCopyCode,
  copyLabel = '复制代码',
  copiedLabel = '已复制'
}: {
  text: string
  streaming?: boolean
  className?: string
  onCopyCode?: (code: string) => void | Promise<void>
  copyLabel?: string
  copiedLabel?: string
}): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const copyRef = useRef(onCopyCode)
  copyRef.current = onCopyCode

  const html = useMemo(() => renderSafeMarkdown(text), [text])

  const toolbars = useRef(new Map<HTMLPreElement, () => void>())

  // Finish adding toolbars before the popup measures the bottom of the answer.
  useLayoutEffect(() => {
    const root = containerRef.current
    if (!root) return

    const next = document.createElement('div')
    next.innerHTML = html
    // Until a [label](url) closes, marked turns the URL into a bare link.
    // Collapse just that trailing destination to avoid a multi-line jump.
    if (streaming && /(?<!\\)\[[^\[\]\n]+\]\(https?:\/\/\S*(?: +"[^"\n]*"?)?$/i.test(text)) {
      const links = next.querySelectorAll('a')
      const last = links[links.length - 1]
      if (last?.previousSibling?.textContent?.endsWith('](') && (last.nextSibling || text.endsWith(last.textContent))) {
        last.replaceWith('…')
      }
    }
    updateChildren(root, next)
    renderMath(root)

    for (const [pre, dispose] of toolbars.current) {
      if (root.contains(pre)) continue
      dispose()
      toolbars.current.delete(pre)
    }
    for (const pre of root.querySelectorAll('pre')) {
      if (toolbars.current.has(pre)) continue
      const codeEl = pre.childNodes.length === 1 ? pre.querySelector('code') : null
      const plainText = codeEl ? '' : pre.textContent
      const langMatch = codeEl?.className.match(/\blanguage-([a-z0-9_+-]+)/i)
      const lang = langMatch ? langMatch[1] : ''

      const bar = document.createElement('div')
      bar.className = 'at-code-bar'

      const langSpan = document.createElement('span')
      langSpan.textContent = lang

      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'at-code-copy'
      btn.textContent = copyLabel
      btn.setAttribute('aria-label', copyLabel)
      const errorLabel = document.createElement('span')
      errorLabel.setAttribute('role', 'alert')

      let timerId = 0
      let disposed = false
      let request = 0
      const onClick = async (ev: Event): Promise<void> => {
        ev.stopPropagation()
        const seq = ++request
        if (timerId) window.clearTimeout(timerId)
        btn.textContent = copyLabel
        btn.setAttribute('aria-label', copyLabel)
        btn.removeAttribute('data-copied')
        errorLabel.textContent = ''
        try {
          const codeText = (codeEl?.textContent ?? plainText).replace(/\n$/, '')
          if (copyRef.current) await copyRef.current(codeText)
          else await navigator.clipboard.writeText(codeText)
        } catch (error) {
          if (!disposed && seq === request) errorLabel.textContent = String(error)
          return
        }
        if (disposed || seq !== request) return
        btn.textContent = copiedLabel
        btn.setAttribute('aria-label', copiedLabel)
        btn.setAttribute('data-copied', 'true')
        timerId = window.setTimeout(() => {
          btn.textContent = copyLabel
          btn.setAttribute('aria-label', copyLabel)
          btn.removeAttribute('data-copied')
        }, 1600)
      }
      btn.addEventListener('click', onClick)
      toolbars.current.set(pre, () => {
        disposed = true
        window.clearTimeout(timerId)
        btn.removeEventListener('click', onClick)
        bar.remove()
      })

      bar.append(langSpan, btn, errorLabel)
      pre.prepend(bar)
    }
  }, [html, text, streaming, copyLabel, copiedLabel])

  useLayoutEffect(() => () => {
    for (const dispose of toolbars.current.values()) dispose()
    toolbars.current.clear()
  }, [copyLabel, copiedLabel])

  return <div ref={containerRef} onCopy={copyMath} className={`at-markdown ${className ?? ''}`} />
}

function escapeHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}
