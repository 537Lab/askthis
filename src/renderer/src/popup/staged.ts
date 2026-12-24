export const MAX_STAGED_CHARS = 16000

export interface StagedSnippet {
  id: string
  text: string
}

export const QUICK_FOLLOWUP_CHIPS = [
  { id: 'counterexample', labelKey: 'popup.chip.counterexample', promptKey: 'popup.chip.counterexample.prompt' },
  { id: 'compare-table', labelKey: 'popup.chip.compareTable', promptKey: 'popup.chip.compareTable.prompt' },
  { id: 'trace-numbers', labelKey: 'popup.chip.traceNumbers', promptKey: 'popup.chip.traceNumbers.prompt' }
] as const

export function composeStagedFollowUp(
  snippets: readonly Pick<StagedSnippet, 'text'>[],
  prompt: string
): string {
  const cleanPrompt = prompt.trim()
  const blocks = snippets
    .map((s) => s.text.trim())
    .filter((text) => text.length > 0)
    .map((text, idx) => `[片段 ${idx + 1}]\n${text}`)
  if (!blocks.length) return cleanPrompt
  if (!cleanPrompt) return blocks.join('\n\n')
  return `${blocks.join('\n\n')}\n\n${cleanPrompt}`
}
