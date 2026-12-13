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
      if (raw && (!src[raw.length] || src[raw.length] === '\n')) return { type: 'mathBlock', raw, text: raw }
    },
    renderer: ({ text }) => '<p><code data-math="">' + escapeHtml(text) + '</code></p>\n'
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
      if (err instanceof temml.ParseError) continue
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

// Keep the browser's selection when a paragraph or fenced block grows in place.
// Marked adds a trailing newline to code, even before the next token arrives.
function extendText(live: Element, next: Element): boolean {
  if (live.tagName !== next.tagName || !next.matches('p, pre')) return false
  const code = next.matches('pre')
  const from = code ? live.querySelector('code')! : live
  const to = code ? next.querySelector('code')! : next
  const text = from.firstChild
  if (!(text instanceof Text) || text.nextSibling || !(to.firstChild instanceof Text) ||
      to.firstChild.nextSibling || from.className !== to.className) return false
  const prefix = code ? text.data.replace(/\n$/, '') : text.data
  if (!to.firstChild.data.startsWith(prefix)) return false
  text.replaceData(prefix.length, text.length - prefix.length, to.firstChild.data.slice(prefix.length))
  return true
}

/**
 * Renders model output as sanitized markdown.
 * Kept intentionally strict: no images, no raw HTML, no scripts.
 */
export function Markdown({
  text,
  className,
  onCopyCode,
  copyLabel = '复制代码',
  copiedLabel = '已复制'
}: {
  text: string
  className?: string
  onCopyCode?: (code: string) => void | Promise<void>
  copyLabel?: string
  copiedLabel?: string
}): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const copyRef = useRef(onCopyCode)
  copyRef.current = onCopyCode

  const html = useMemo(() => renderSafeMarkdown(text), [text])

  const originals = useRef(new WeakMap<ChildNode, Node>())
  const toolbars = useRef(new Map<HTMLPreElement, () => void>())

  // Finish adding toolbars before the popup measures the bottom of the answer.
  useLayoutEffect(() => {
    const root = containerRef.current
    if (!root) return

    // Markdown can reinterpret earlier lines (e.g. reference links). Compare the
    // sanitized blocks before typesetting or adding toolbars so unchanged blocks stay mounted.
    const next = document.createElement('div')
    next.innerHTML = html
    const blocks = Array.from(next.childNodes)
    for (const [i, block] of blocks.entries()) {
      const live = root.childNodes[i]
      if (live && block.isEqualNode(originals.current.get(live) ?? live)) continue
      if (live instanceof Element && block instanceof Element && extendText(live, block)) {
        if (live.matches('pre')) originals.current.set(live, block)
        continue
      }
      if (block instanceof Element && (block.matches('pre') || block.querySelector('pre, code[data-math]'))) {
        originals.current.set(block, block.cloneNode(true))
        renderMath(block)
      }
      if (live) live.replaceWith(block)
      else root.append(block)
    }
    while (root.childNodes.length > blocks.length) root.lastChild!.remove()

    for (const [pre, dispose] of toolbars.current) {
      if (root.contains(pre)) continue
      dispose()
      toolbars.current.delete(pre)
    }
    for (const pre of root.querySelectorAll('pre')) {
      if (toolbars.current.has(pre)) continue
      const codeEl = pre.querySelector('code')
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
          const codeText = (codeEl?.textContent ?? pre.textContent ?? '').replace(/\n$/, '')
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
  }, [html, copyLabel, copiedLabel])

  useLayoutEffect(() => () => {
    for (const dispose of toolbars.current.values()) dispose()
    toolbars.current.clear()
  }, [copyLabel, copiedLabel])

  return <div ref={containerRef} className={`at-markdown ${className ?? ''}`} />
}

function escapeHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}
