import { marked } from 'marked'
import type { HistoryEntry, HistoryTurn } from '@shared/types'

export function getHistoryExportEntries(
  visibleEntries: HistoryEntry[],
  selectionMode: boolean,
  checkedIds: ReadonlySet<string>
): HistoryEntry[] {
  return selectionMode
    ? visibleEntries.filter((entry) => checkedIds.has(entry.id))
    : visibleEntries
}

export function closeOpenFence(text: string): string {
  if (!/```|~~~/.test(text)) return text
  // An unfinished fence consumes the next separator as part of the code.
  const last = marked.lexer(text + '\n\n---').at(-1)
  const fence = last?.type === 'code' && /^ {0,3}(`{3,}|~{3,})/.exec(last.raw)?.[1]
  return fence ? text + (text.endsWith('\n') ? '' : '\n') + fence : text
}

export function formatConversationAsMarkdown(turns: readonly HistoryTurn[]): string {
  return turns.map((turn, i) => {
    const parts: string[] = []
    if (turns.length > 1) parts.push(`### Turn ${i + 1}`)
    if (turn.q) parts.push('**Q:**', closeOpenFence(turn.q))
    if (turn.a) parts.push('**A:**', closeOpenFence(turn.a))
    if (turn.incomplete) parts.push('> Answer may be incomplete.')
    return parts.join('\n\n')
  }).join('\n\n---\n\n')
}

/**
 * 将历史记录列表格式化为可读、可导入笔记软件的 Markdown 文档
 */
export function formatHistoryAsMarkdown(entries: HistoryEntry[]): string {
  const lines: string[] = [
    '# AskThis Query History',
    '',
    `Exported at: ${new Date().toISOString()}`,
    ''
  ]

  for (const entry of entries) {
    const dt = new Date(entry.ts).toLocaleString('sv-SE', { dateStyle: 'short', timeStyle: 'short' })
    const meta = [dt, entry.model, entry.promptName].filter(Boolean).join(' · ')
    const title = entry.question.replace(/\s+/g, ' ').trim().slice(0, 80) || 'Untitled'
    lines.push(`## ${title}`, '')
    if (meta) lines.push(`> ${meta}`, '')

    const turns =
      entry.turns && entry.turns.length > 0
        ? entry.turns
        : [{ q: entry.question, a: entry.answer }]

    lines.push(formatConversationAsMarkdown(turns), '', '---', '')
  }

  return lines.join('\n')
}
