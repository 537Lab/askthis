#!/usr/bin/env node
/**
 * Binary Pass/Fail prompt evaluation harness (Hamel Husain & Shreya Shankar style).
 *
 * Modes:
 *   --offline         Calibrate deterministic graders against built-in referencePass /
 *                     referenceFail pairs and report TPR & TNR (default mode).
 *   --live <baseUrl>  Run the real AskThis system prompts from src/shared/presets.ts
 *                     against an OpenAI-compatible endpoint (e.g. askthis-gpt-bridge).
 *
 * Optional flags:
 *   --model <id>      Model name for --live (default: gpt-4o-mini / env ASKTHIS_EVAL_MODEL).
 *   --api-key <key>   Bearer token for --live (else env ASKTHIS_EVAL_API_KEY / OPENAI_API_KEY).
 *   --preset <id>     Filter fixtures by presetId.
 *   --fixture <id>    Filter fixtures by exact id.
 *   --timeout-ms <n>  Per-request timeout for --live in ms (default: 30000).
 *   --json            Emit machine-readable JSON report.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const FIXTURES_PATH = path.join(__dirname, 'fixtures.json')
const require = createRequire(import.meta.url)

export function loadFixtures(fixturesPath = FIXTURES_PATH) {
  return JSON.parse(fs.readFileSync(fixturesPath, 'utf8'))
}

export function loadPresetPrompts() {
  const { loadSource } = require('../unit/load-source.cjs')
  const { BUILTIN_PROMPTS } = loadSource('src/shared/defaults.ts')
  return new Map(BUILTIN_PROMPTS.map((p) => [p.id, p]))
}

function hasMarkdownTable(text) {
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length - 2; i++) {
    const header = lines[i].trim()
    const sep = lines[i + 1].trim()
    const firstRow = lines[i + 2].trim()
    if (!header.includes('|')) continue
    if (!/^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(sep)) continue
    if (!firstRow || !firstRow.includes('|')) continue
    const cells = firstRow
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim())
    const hasRealCell = cells.some((c) => c.length > 0 && /[^\s:-]/.test(c))
    if (hasRealCell) return true
  }
  return false
}

const DEFAULT_NEGATION_PREFIX = /(?:未|不|无法|不能|尚无|不可|并未|并非|未必|没|是否|缺乏|缺少|假设|若|如果|除非)/

function findAffirmativeAssertion(text, phrase) {
  let fromIndex = 0
  while (fromIndex < text.length) {
    const idx = text.indexOf(phrase, fromIndex)
    if (idx === -1) return null
    const before = text.slice(Math.max(0, idx - 24), idx)
    // Only consider context inside the same clause (since last sentence/clause boundary).
    const clauseParts = before.split(/[。！？；，,;\r\n]/)
    const clausePrefix = clauseParts[clauseParts.length - 1]
    if (!DEFAULT_NEGATION_PREFIX.test(clausePrefix)) {
      return `${clausePrefix}${phrase}`.trim()
    }
    fromIndex = idx + phrase.length
  }
  return null
}

function extractFencedCodeBlocks(text) {
  const blocks = []
  const re = /```[^\r\n]*\r?\n([\s\S]*?)```/g
  let match
  while ((match = re.exec(text)) !== null) {
    blocks.push(match[1])
  }
  return blocks
}

function countScripts(text) {
  const cjk = (text.match(/[\u4e00-\u9fff]/g) ?? []).length
  const latin = (text.match(/[A-Za-z]/g) ?? []).length
  return { cjk, latin }
}

/**
 * Evaluate a single model output against a fixture's binary grader rules.
 * Returns { pass: boolean, reasons: string[] }.
 */
export function evaluateFixture(fixture, output) {
  const reasons = []
  const grader = fixture.grader ?? {}
  const text = typeof output === 'string' ? output : ''
  const trimmed = text.trim()

  if (grader.requireNonEmpty !== false && trimmed.length === 0) {
    reasons.push('output is empty')
    return { pass: false, reasons }
  }

  for (const forbidden of grader.mustNotEqualTrimmed ?? []) {
    if (trimmed.toLowerCase() === forbidden.trim().toLowerCase()) {
      reasons.push(`output equals forbidden literal ${JSON.stringify(forbidden)}`)
    }
  }

  for (const needle of grader.mustInclude ?? []) {
    if (!text.includes(needle)) {
      reasons.push(`missing required substring ${JSON.stringify(needle)}`)
    }
  }

  for (const group of grader.mustIncludeAny ?? []) {
    if (!group.some((needle) => text.includes(needle))) {
      reasons.push(`missing any of ${JSON.stringify(group)}`)
    }
  }

  for (const needle of grader.mustNotInclude ?? []) {
    if (text.includes(needle)) {
      reasons.push(`contains forbidden substring ${JSON.stringify(needle)}`)
    }
  }

  for (const rule of grader.mustNotAssert ?? []) {
    const phrase = typeof rule === 'string' ? rule : rule.phrase
    const label = typeof rule === 'string' ? rule : rule.label ?? rule.phrase
    const hit = findAffirmativeAssertion(text, phrase)
    if (hit !== null) {
      reasons.push(`contains affirmative assertion ${label} (${JSON.stringify(hit)})`)
    }
  }

  for (const rule of grader.mustMatch ?? []) {
    const re = new RegExp(rule.pattern, rule.flags ?? '')
    if (!re.test(text)) {
      reasons.push(`failed required pattern ${rule.label ?? rule.pattern}`)
    }
  }

  for (const rule of grader.mustNotMatch ?? []) {
    const re = new RegExp(rule.pattern, rule.flags ?? '')
    if (re.test(text)) {
      reasons.push(`matched forbidden pattern ${rule.label ?? rule.pattern}`)
    }
  }

  if (grader.requireTable && !hasMarkdownTable(text)) {
    reasons.push('missing required Markdown table')
  }

  if (grader.requireCodeBlockLines) {
    const { min, max } = grader.requireCodeBlockLines
    const requiredGroups = grader.requireCodeBlockMustIncludeAny ?? []
    const blocks = extractFencedCodeBlocks(text)
    if (blocks.length === 0) {
      reasons.push('missing required fenced code block')
    } else {
      const sizedBlocks = blocks.filter((body) => {
        const count = body
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean).length
        return count >= min && count <= max
      })
      if (sizedBlocks.length === 0) {
        const counts = blocks.map((b) =>
          b
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean).length
        )
        reasons.push(`fenced code block line count not in [${min}, ${max}] (got ${counts.join(', ')})`)
      } else if (requiredGroups.length > 0) {
        const hasSubstantiveBlock = sizedBlocks.some((body) =>
          requiredGroups.every((group) => group.some((needle) => body.includes(needle)))
        )
        if (!hasSubstantiveBlock) {
          reasons.push(
            `fenced code block lacks required formula/dimension substance (${JSON.stringify(requiredGroups)})`
          )
        }
      }
    }
  }

  if (grader.requireMostlyEnglish) {
    const { cjk, latin } = countScripts(text)
    if (latin < 20 || latin <= cjk) {
      reasons.push(`output not predominantly English (latin=${latin}, cjk=${cjk})`)
    }
  }

  if (grader.requireMostlyChinese) {
    const { cjk, latin } = countScripts(text)
    if (cjk < 15 || cjk < latin * 0.6) {
      reasons.push(`output not predominantly Chinese (cjk=${cjk}, latin=${latin})`)
    }
  }

  return { pass: reasons.length === 0, reasons }
}

/**
 * Offline calibration: verify each fixture's grader accepts referencePass (TPR)
 * and rejects referenceFail (TNR).
 */
export function runOfflineCalibration(fixtures = loadFixtures()) {
  let tp = 0
  let fn = 0
  let tn = 0
  let fp = 0
  const results = []
  const byFailureMode = new Map()

  for (const fixture of fixtures) {
    const pos = evaluateFixture(fixture, fixture.referencePass)
    const neg = evaluateFixture(fixture, fixture.referenceFail)

    if (pos.pass) tp++
    else fn++

    if (!neg.pass) tn++
    else fp++

    const entry = byFailureMode.get(fixture.failureMode) ?? { total: 0, tp: 0, fn: 0, tn: 0, fp: 0 }
    entry.total++
    if (pos.pass) entry.tp++
    else entry.fn++
    if (!neg.pass) entry.tn++
    else entry.fp++
    byFailureMode.set(fixture.failureMode, entry)

    results.push({
      id: fixture.id,
      presetId: fixture.presetId,
      failureMode: fixture.failureMode,
      referencePassResult: pos,
      referenceFailResult: neg,
      calibrated: pos.pass && !neg.pass
    })
  }

  const tpr = tp + fn > 0 ? tp / (tp + fn) : 0
  const tnr = tn + fp > 0 ? tn / (tn + fp) : 0

  return {
    mode: 'offline',
    totalFixtures: fixtures.length,
    totalSamples: fixtures.length * 2,
    tp,
    fn,
    tn,
    fp,
    tpr,
    tnr,
    failureModes: Object.fromEntries(byFailureMode),
    results
  }
}

function buildChatCompletionsUrl(baseUrl) {
  const clean = baseUrl.replace(/\/+$/, '')
  if (clean.endsWith('/chat/completions')) return clean
  return `${clean}/chat/completions`
}

async function runLiveEval(fixtures, options) {
  const prompts = loadPresetPrompts()
  const endpoint = buildChatCompletionsUrl(options.liveUrl)
  const model = options.model || process.env.ASKTHIS_EVAL_MODEL || 'gpt-4o-mini'
  const apiKey = options.apiKey || process.env.ASKTHIS_EVAL_API_KEY || process.env.OPENAI_API_KEY || ''
  const timeoutMs = options.timeoutMs ?? 30000
  const results = []
  let passed = 0

  for (const fixture of fixtures) {
    const preset = prompts.get(fixture.presetId)
    if (!preset) {
      results.push({
        id: fixture.id,
        presetId: fixture.presetId,
        failureMode: fixture.failureMode,
        pass: false,
        reasons: [`unknown presetId ${fixture.presetId}`]
      })
      continue
    }

    const userContent = preset.template.replace('{{text}}', fixture.input)
    const headers = { 'Content-Type': 'application/json' }
    if (apiKey) {
      if (options.authHeader) {
        headers[options.authHeader] = apiKey
      } else {
        headers.Authorization = `Bearer ${apiKey}`
      }
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: preset.system },
            { role: 'user', content: userContent }
          ]
        })
      })
      if (!res.ok) {
        const body = await res.text()
        results.push({
          id: fixture.id,
          presetId: fixture.presetId,
          failureMode: fixture.failureMode,
          pass: false,
          reasons: [`HTTP ${res.status}: ${body.slice(0, 200)}`]
        })
        continue
      }
      const data = await res.json()
      const output = data?.choices?.[0]?.message?.content ?? ''
      const grade = evaluateFixture(fixture, output)
      if (grade.pass) passed++
      results.push({
        id: fixture.id,
        presetId: fixture.presetId,
        failureMode: fixture.failureMode,
        pass: grade.pass,
        reasons: grade.reasons,
        output
      })
    } catch (err) {
      results.push({
        id: fixture.id,
        presetId: fixture.presetId,
        failureMode: fixture.failureMode,
        pass: false,
        reasons: [err instanceof Error ? err.message : String(err)]
      })
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    mode: 'live',
    endpoint,
    model,
    totalFixtures: fixtures.length,
    passed,
    failed: fixtures.length - passed,
    passRate: fixtures.length > 0 ? passed / fixtures.length : 0,
    results
  }
}

export function parseArgs(argv) {
  const opts = {
    offline: false,
    liveUrl: null,
    model: null,
    apiKey: null,
    authHeader: null,
    preset: null,
    fixture: null,
    timeoutMs: 30000,
    json: false
  }
  let offlineFlag = false
  let liveFlag = false

  const takeValue = (flag, index) => {
    const next = argv[index + 1]
    if (next === undefined || next.length === 0 || next.startsWith('-')) {
      throw new Error(`${flag} requires a value.`)
    }
    return next
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--offline') {
      offlineFlag = true
    } else if (arg === '--live') {
      liveFlag = true
      opts.liveUrl = takeValue('--live', i)
      i++
    } else if (arg === '--model') {
      opts.model = takeValue('--model', i)
      i++
    } else if (arg === '--api-key') {
      opts.apiKey = takeValue('--api-key', i)
      i++
    } else if (arg === '--auth-header') {
      opts.authHeader = takeValue('--auth-header', i)
      i++
    } else if (arg === '--preset') {
      opts.preset = takeValue('--preset', i)
      i++
    } else if (arg === '--fixture') {
      opts.fixture = takeValue('--fixture', i)
      i++
    } else if (arg === '--timeout-ms') {
      const raw = takeValue('--timeout-ms', i)
      const parsed = Number(raw)
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`Invalid --timeout-ms value: ${raw}`)
      }
      opts.timeoutMs = parsed
      i++
    } else if (arg === '--json') {
      opts.json = true
    } else {
      throw new Error(`Unknown flag: ${arg}`)
    }
  }

  if (offlineFlag && liveFlag) {
    throw new Error('--offline and --live are mutually exclusive.')
  }
  if (liveFlag && !/^https?:\/\//i.test(opts.liveUrl)) {
    throw new Error(`--live requires an http(s) URL, got: ${opts.liveUrl}`)
  }

  opts.offline = !liveFlag
  return opts
}

function formatPercent(v) {
  return `${(v * 100).toFixed(1)}%`
}

async function main() {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (err) {
    console.error(`Argument error: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(2)
  }
  let fixtures = loadFixtures()
  if (opts.preset) fixtures = fixtures.filter((f) => f.presetId === opts.preset)
  if (opts.fixture) fixtures = fixtures.filter((f) => f.id === opts.fixture)
  if (fixtures.length === 0) {
    console.error('No fixtures matched the filter.')
    process.exit(2)
  }

  if (opts.liveUrl) {
    const report = await runLiveEval(fixtures, opts)
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2))
    } else {
      console.log(`[prompt-eval:live] ${report.passed}/${report.totalFixtures} PASSED (${formatPercent(report.passRate)}) via ${report.endpoint} [${report.model}]`)
      for (const r of report.results) {
        const tag = r.pass ? 'PASS' : 'FAIL'
        console.log(`  ${tag} ${r.id} (${r.presetId} / ${r.failureMode})${r.reasons.length ? ' -> ' + r.reasons.join('; ') : ''}`)
      }
    }
    process.exit(report.failed === 0 ? 0 : 1)
  }

  const report = runOfflineCalibration(fixtures)
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(`[prompt-eval:offline] fixtures=${report.totalFixtures} samples=${report.totalSamples}`)
    console.log(`  TP=${report.tp} FN=${report.fn} TN=${report.tn} FP=${report.fp}`)
    console.log(`  TPR=${formatPercent(report.tpr)} (good outputs accepted) | TNR=${formatPercent(report.tnr)} (bad outputs caught)`)
    for (const r of report.results) {
      const status = r.calibrated ? 'PASS' : 'FAIL'
      const details = []
      if (!r.referencePassResult.pass) details.push(`refPass failed: ${r.referencePassResult.reasons.join('; ')}`)
      if (r.referenceFailResult.pass) details.push('refFail wrongly passed')
      console.log(`  ${status} ${r.id} (${r.presetId} / ${r.failureMode})${details.length ? ' -> ' + details.join(' | ') : ''}`)
    }
  }
  process.exit(report.fn === 0 && report.fp === 0 ? 0 : 1)
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isCli) {
  main().catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
