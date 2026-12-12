const { test } = require('node:test')
const assert = require('node:assert/strict')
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
