const { test } = require('node:test')
const assert = require('node:assert/strict')
const { marked } = require('marked')
const { loadSource } = require('./load-source.cjs')

test('export scope retains filtered order and ignores hidden or stale checked IDs', () => {
  const { getHistoryExportEntries } = loadSource('src/renderer/src/shared/history-export.ts')
  const visible = [{ id: 'b' }, { id: 'a' }, { id: 'c' }]
  const checked = new Set(['a', 'hidden', 'b', 'deleted'])

  assert.equal(getHistoryExportEntries(visible, false, checked), visible)
  assert.deepEqual(Array.from(getHistoryExportEntries(visible, true, checked), (e) => e.id), ['b', 'a'])
  assert.equal(getHistoryExportEntries(visible, true, new Set()).length, 0)
  assert.equal(getHistoryExportEntries([], true, checked).length, 0)
})

test('formatHistoryAsMarkdown renders single and multi-turn entries cleanly', () => {
  const { formatHistoryAsMarkdown } = loadSource('src/renderer/src/shared/history-export.ts')
  const md = formatHistoryAsMarkdown([
    {
      id: '1',
      ts: Date.UTC(2026, 10, 28, 3, 0),
      source: 'selection',
      question: 'Idempotence',
      answer: 'Same result every time.',
      model: 'gpt-6-sol',
      promptName: '速查',
      turns: [
        { q: 'Idempotence', a: 'Same result every time.' },
        { q: 'Example?', a: 'Setting a switch to OFF.' }
      ]
    },
    {
      id: '2',
      ts: Date.UTC(2026, 10, 28, 2, 0),
      source: 'manual',
      question: 'Fallback entry',
      answer: 'Legacy answer.',
      model: 'deepseek-flash'
    }
  ])

  assert.ok(md.includes('# AskThis Query History'))
  assert.ok(md.includes('## Idempotence'))
  assert.ok(md.includes('### Turn 1'))
  assert.ok(md.includes('### Turn 2'))
  assert.ok(md.includes('Setting a switch to OFF.'))
  assert.ok(md.includes('## Fallback entry'))
  assert.ok(md.includes('Legacy answer.'))
})

test('unfinished code stays in its own question or answer when exporting multiple turns', () => {
  const { formatHistoryAsMarkdown } = loadSource('src/renderer/src/shared/history-export.ts')
  const md = formatHistoryAsMarkdown([
    { ts: 1, question: 'SQL', turns: [
      { q: 'Explain\n\n~~~sql\nSELECT 1', a: 'Example\n\n```sql\nSELECT *\nFROM ', incomplete: true },
      { q: 'Continue', a: 'FROM authors' }
    ] },
    { ts: 2, question: 'Next entry', answer: 'Unrelated' }
  ])
  const tokens = marked.lexer(md)
  assert.deepEqual(tokens.filter(t => t.type === 'code').map(t => t.text), ['SELECT 1', 'SELECT *\nFROM '])
  assert.deepEqual(tokens.filter(t => t.type === 'heading').map(t => t.text),
    ['AskThis Query History', 'SQL', 'Turn 1', 'Turn 2', 'Next entry'])
  assert.deepEqual(tokens.filter(t => t.type === 'blockquote' && t.text.includes('incomplete')).map(t => t.text),
    ['Answer may be incomplete.'])
  assert.ok(md.indexOf('Answer may be incomplete.') < md.indexOf('### Turn 2'))
})

test('complete fences, inline examples and longer outer fences keep their original Markdown', () => {
  const { formatHistoryAsMarkdown } = loadSource('src/renderer/src/shared/history-export.ts')
  const question = 'What does ```example``` mean?'
  const answer = '````markdown\n```sql\nSELECT 1\n```\n`````'
  const md = formatHistoryAsMarkdown([{ ts: 1, question, answer }])
  assert.ok(md.endsWith(`**Q:**\n\n${question}\n\n**A:**\n\n${answer}\n\n---\n`))
})

test('conversation markdown omits export metadata and separates fenced turns', () => {
  const { formatConversationAsMarkdown, formatHistoryAsMarkdown } = loadSource('src/renderer/src/shared/history-export.ts')
  assert.equal(formatConversationAsMarkdown([]), '')
  assert.equal(formatConversationAsMarkdown([{ q: 'Q', a: 'A' }]), '**Q:**\n\nQ\n\n**A:**\n\nA')
  const turns = [{ q: '~~~\nQ', a: '~~~\nA', incomplete: true }, { q: 'More?', a: 'Yes' }]
  const md = formatConversationAsMarkdown(turns)
  assert.equal(md, [
    '### Turn 1', '**Q:**', '~~~\nQ\n~~~', '**A:**', '~~~\nA\n~~~',
    '> Answer may be incomplete.', '---', '### Turn 2', '**Q:**', 'More?', '**A:**', 'Yes'
  ].join('\n\n'))
  assert.ok(formatHistoryAsMarkdown([{ ts: 1, question: 'Q', turns }]).includes(md))
})
