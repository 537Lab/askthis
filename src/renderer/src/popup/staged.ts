export const MAX_STAGED_CHARS = 16000

export interface StagedSnippet {
  id: string
  text: string
}

export interface QuickFollowUpChip {
  readonly id: string
  readonly labelKey: string
  readonly promptKey: string
}

const CHIPS = {
  examples2: { id: 'examples2', labelKey: 'popup.chip.examples2', promptKey: 'popup.chip.examples2.prompt' },
  synonyms: { id: 'synonyms', labelKey: 'popup.chip.synonyms', promptKey: 'popup.chip.synonyms.prompt' },
  commonPitfalls: { id: 'common-pitfalls', labelKey: 'popup.chip.commonPitfalls', promptKey: 'popup.chip.commonPitfalls.prompt' },
  breakSyntax: { id: 'break-syntax', labelKey: 'popup.chip.breakSyntax', promptKey: 'popup.chip.breakSyntax.prompt' },
  keyTerms: { id: 'key-terms', labelKey: 'popup.chip.keyTerms', promptKey: 'popup.chip.keyTerms.prompt' },
  oneLine: { id: 'one-line', labelKey: 'popup.chip.oneLine', promptKey: 'popup.chip.oneLine.prompt' },
  walkCode: { id: 'walk-code', labelKey: 'popup.chip.walkCode', promptKey: 'popup.chip.walkCode.prompt' },
  edgeCases: { id: 'edge-cases', labelKey: 'popup.chip.edgeCases', promptKey: 'popup.chip.edgeCases.prompt' },
  minExample: { id: 'min-example', labelKey: 'popup.chip.minExample', promptKey: 'popup.chip.minExample.prompt' },
  traceNumbers: { id: 'trace-numbers', labelKey: 'popup.chip.traceNumbers', promptKey: 'popup.chip.traceNumbers.prompt' },
  counterexample: { id: 'counterexample', labelKey: 'popup.chip.counterexample', promptKey: 'popup.chip.counterexample.prompt' },
  compareTable: { id: 'compare-table', labelKey: 'popup.chip.compareTable', promptKey: 'popup.chip.compareTable.prompt' },
  moreNatural: { id: 'more-natural', labelKey: 'popup.chip.moreNatural', promptKey: 'popup.chip.moreNatural.prompt' },
  shorten30: { id: 'shorten-30', labelKey: 'popup.chip.shorten30', promptKey: 'popup.chip.shorten30.prompt' },
  explainEdits: { id: 'explain-edits', labelKey: 'popup.chip.explainEdits', promptKey: 'popup.chip.explainEdits.prompt' },
  concreteExample: { id: 'concrete-example', labelKey: 'popup.chip.concreteExample', promptKey: 'popup.chip.concreteExample.prompt' },
  threeTakeaways: { id: 'three-takeaways', labelKey: 'popup.chip.threeTakeaways', promptKey: 'popup.chip.threeTakeaways.prompt' },
  coreConclusion: { id: 'core-conclusion', labelKey: 'popup.chip.coreConclusion', promptKey: 'popup.chip.coreConclusion.prompt' },
  actionList: { id: 'action-list', labelKey: 'popup.chip.actionList', promptKey: 'popup.chip.actionList.prompt' }
} as const satisfies Record<string, QuickFollowUpChip>

export const QUICK_FOLLOWUP_CHIPS: readonly QuickFollowUpChip[] = [
  CHIPS.concreteExample,
  CHIPS.compareTable,
  CHIPS.threeTakeaways
]

type PresetChipCategory = 'lookup' | 'translate' | 'explain-code' | 'summarize' | 'polish' | 'adhd-read' | 'step-trace'

const BUILTIN_PROMPT_CATEGORIES: Readonly<Record<string, PresetChipCategory>> = {
  'lookup-zh': 'lookup',
  'lookup-en': 'lookup',
  'translate-zh': 'translate',
  'exam-translate': 'translate',
  'explain-code': 'explain-code',
  summarize: 'summarize',
  polish: 'polish',
  'unslop-zh': 'polish',
  'adhd-read': 'adhd-read',
  'step-trace': 'step-trace',
  // 兼容旧测试或外部调用传入的短别名
  lookup: 'lookup',
  translate: 'translate'
}

const MATH_SIGNAL = /\\(?:frac|sum|int|sqrt|prod|lim|partial|nabla)\b|\$\$|[∑∫∂∇≤≥≠±√∈∀∃]|矩阵|张量|维度|公式/

/**
 * Keywords such as let, class, return and import are ordinary English words, so
 * they only count together with the syntax that follows them in real code.
 */
const CODE_SIGNAL = new RegExp([
  '```|=>|::|\\{[^{}\\n]*;[^{}\\n]*\\}|^\\s*#include\\b',
  '\\)\\s*(?::\\s*[\\w<>[\\]| ]+)?\\{',
  '\\b(?:const|let|var)\\s+(?:[\\w$]+\\s*(?::[^=\\n]+)?=|[{[])',
  '\\bdef\\s+\\w+\\s*\\(',
  '\\bclass\\s+[A-Z]\\w*(?:\\s+(?:extends|implements)\\s+[\\w.]+|\\s*\\([\\w., ]*\\))?\\s*[{:]\\s*$',
  '\\b(?:struct|enum)\\s+\\w+\\s*\\{',
  '\\bimport\\s+(?:[^\\n]*\\bfrom\\s+)?[\'"]',
  '^\\s*(?:from\\s+[\\w.]+\\s+import\\s|import\\s+[\\w.]+\\s+as\\s+\\w+\\s*$)',
  '^\\s*return\\b[^\\n]*;\\s*$',
  '\\bawait\\s+[\\w$.]+\\('
].join('|'), 'm')

function isShortTermLookup(text: string): boolean {
  const s = text.trim()
  if (!s || s.includes('\n') || s.length > 42) return false
  if (/[.!?。！？；;:{}()=<>\\]/.test(s)) return false
  const words = s.split(/\s+/).filter(Boolean)
  return words.length >= 1 && words.length <= 4
}

/**
 * Pure local zero-latency selection of 3 context-appropriate follow-up chips
 * based on active preset and the user's original question/selection.
 */
export function resolveQuickFollowUpChips(
  promptId: string | undefined,
  question: string
): readonly QuickFollowUpChip[] {
  const q = (question || '').trim()
  const category = promptId && Object.hasOwn(BUILTIN_PROMPT_CATEGORIES, promptId)
    ? BUILTIN_PROMPT_CATEGORIES[promptId]
    : undefined
  if (category === 'step-trace' || MATH_SIGNAL.test(q)) {
    return [CHIPS.traceNumbers, CHIPS.counterexample, CHIPS.compareTable]
  }
  if (category === 'explain-code' || CODE_SIGNAL.test(q)) {
    return [CHIPS.walkCode, CHIPS.edgeCases, CHIPS.minExample]
  }
  if (category === 'polish') {
    return [CHIPS.moreNatural, CHIPS.shorten30, CHIPS.explainEdits]
  }
  if (category === 'adhd-read') {
    return [CHIPS.coreConclusion, CHIPS.actionList, CHIPS.compareTable]
  }
  if (category === 'lookup' || (!promptId && isShortTermLookup(q))) {
    return isShortTermLookup(q)
      ? [CHIPS.examples2, CHIPS.synonyms, CHIPS.commonPitfalls]
      : [CHIPS.breakSyntax, CHIPS.keyTerms, CHIPS.oneLine]
  }
  if (category === 'translate') {
    return [CHIPS.breakSyntax, CHIPS.keyTerms, CHIPS.oneLine]
  }
  return QUICK_FOLLOWUP_CHIPS
}

export function formatShortcutHint(
  accelerator: string,
  isMac = typeof navigator !== 'undefined' && (navigator.platform ?? '').toLowerCase().includes('mac')
): string {
  const parts = accelerator.split('+').map((p) => p.trim()).filter(Boolean)
  if (!parts.length) return ''
  const mapped = parts.map((part) => {
    switch (part) {
      case 'CommandOrControl':
      case 'CmdOrCtrl':
        return isMac ? '⌘' : 'Ctrl'
      case 'Command':
      case 'Cmd':
      case 'Super':
        return isMac ? '⌘' : 'Win'
      case 'Alt':
      case 'Option':
        return isMac ? '⌥' : 'Alt'
      case 'Shift':
        return isMac ? '⇧' : 'Shift'
      case 'Control':
      case 'Ctrl':
        return isMac ? '⌃' : 'Ctrl'
      case 'Escape':
        return 'Esc'
      default:
        return part
    }
  })
  return isMac ? mapped.join('') : mapped.join('+')
}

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
