const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { spawnSync } = require('node:child_process')
const { loadSource } = require('./load-source.cjs')

const evalScriptPath = path.resolve(__dirname, '../eval/prompt-eval.mjs')
const evalModuleUrl = pathToFileURL(evalScriptPath).href

test('prompt-eval fixtures cover all 4 target presets with 16 unique cases', async () => {
  const { loadFixtures } = await import(evalModuleUrl)
  const fixtures = loadFixtures()
  assert.equal(fixtures.length, 16)
  const ids = new Set(fixtures.map((f) => f.id))
  assert.equal(ids.size, 16, 'fixture ids must be unique')
  const presets = new Set(fixtures.map((f) => f.presetId))
  for (const expected of ['unslop-zh', 'adhd-read', 'exam-translate', 'step-trace']) {
    assert.ok(presets.has(expected), `missing preset coverage: ${expected}`)
  }
})

test('prompt-eval binary graders achieve 100% TPR and 100% TNR on calibration set', async () => {
  const { loadFixtures, runOfflineCalibration, evaluateFixture } = await import(evalModuleUrl)
  const fixtures = loadFixtures()
  const report = runOfflineCalibration(fixtures)
  assert.equal(report.totalFixtures, 16)
  assert.equal(report.totalSamples, 32)
  assert.equal(report.tp, 16, `expected TP=16, got ${report.tp} (FN=${report.fn})`)
  assert.equal(report.fn, 0)
  assert.equal(report.tn, 16, `expected TN=16, got ${report.tn} (FP=${report.fp})`)
  assert.equal(report.fp, 0)
  assert.equal(report.tpr, 1)
  assert.equal(report.tnr, 1)

  for (const fixture of fixtures) {
    const pos = evaluateFixture(fixture, fixture.referencePass)
    const neg = evaluateFixture(fixture, fixture.referenceFail)
    assert.equal(pos.pass, true, `${fixture.id} referencePass failed: ${pos.reasons.join('; ')}`)
    assert.equal(neg.pass, false, `${fixture.id} referenceFail unexpectedly passed`)
    assert.ok(neg.reasons.length >= 1, `${fixture.id} failure must explain reason`)
  }
})

test('prompt-eval rejects empty outputs across all fixtures', async () => {
  const { loadFixtures, evaluateFixture } = await import(evalModuleUrl)
  for (const fixture of loadFixtures()) {
    const res = evaluateFixture(fixture, '   \n\t  ')
    assert.equal(res.pass, false, `${fixture.id} should fail on empty output`)
  }
})

test('prompt-eval CLI fails closed (exit 2) on conflicting or incomplete flags', async () => {
  const { parseArgs } = await import(evalModuleUrl)
  assert.throws(() => parseArgs(['--offline', '--live', 'http://127.0.0.1:9999']), /mutually exclusive/)
  assert.throws(() => parseArgs(['--live']), /requires a value/)
  assert.throws(() => parseArgs(['--live', '--json']), /requires a value/)
  assert.throws(() => parseArgs(['--live', 'not-a-url']), /http\(s\) URL/)

  for (const args of [
    ['--offline', '--live', 'http://127.0.0.1:9999'],
    ['--live'],
    ['--live', '--json']
  ]) {
    const res = spawnSync(process.execPath, [evalScriptPath, ...args], { encoding: 'utf8' })
    assert.equal(res.status, 2, `expected exit 2 for ${args.join(' ')}, got ${res.status} (${res.stderr})`)
  }
})

test('prompt-eval rejects inverted facts/thresholds, catches affirmative hallucinations without false-positiving negations, and blocks empty tables/dummy code blocks', async () => {
  const { loadFixtures, evaluateFixture } = await import(evalModuleUrl)
  const byId = new Map(loadFixtures().map((f) => [f.id, f]))

  // P1-2: inverted latency direction and cancelled launch
  const fidelityBad = evaluateFixture(
    byId.get('unslop-fidelity-hedge-unit-zh'),
    '据称查询延迟可能超过 120 ms，错误率不大于 5%，团队计划取消上线。'
  )
  assert.equal(fidelityBad.pass, false, 'inverted latency bound and cancelled launch must fail')

  // P1-2: inverted threshold, missing formula, and empty trap section
  const examBad = evaluateFixture(
    byId.get('exam-translate-three-sections-en'),
    '白话直解：求置信区间。核心公式与适用前提：independent，n < 30。考场常见陷阱：无。'
  )
  assert.equal(examBad.pass, false, 'inverted threshold and missing formula must fail')

  // P1-3: negated warning must PASS; affirmative hallucination must FAIL
  const unstatedFixture = byId.get('exam-translate-unstated-no-hallucination')
  const negatedGood = evaluateFixture(
    unstatedFixture,
    '1. **白话直解**\n单样本 t 检验，n = 12。\n2. **核心公式与适用前提**\nt = (x̄ - μ0) / (s / √n)，总体正态性未说明，不能认定已满足正态性。\n3. **考场常见陷阱**\n不要忽略小样本正态性前提。'
  )
  assert.equal(negatedGood.pass, true, `negated warning must pass: ${negatedGood.reasons.join('; ')}`)

  const affirmativeBad = evaluateFixture(
    unstatedFixture,
    '1. **白话直解**\n单样本 t 检验，n = 12。\n2. **核心公式与适用前提**\nt = (x̄ - μ0) / (s / √n)，未说明其他细节，但已满足正态性。\n3. **考场常见陷阱**\n注意双侧检验。'
  )
  assert.equal(affirmativeBad.pass, false, 'affirmative normality claim must fail')

  // P1-4: header+separator-only empty table and dummy unrelated code block must FAIL
  const traceFixture = byId.get('step-trace-shape-table-and-card')
  const emptyTableOutput = '1. **符号与维度表**\n| 符号 | shape |\n| --- | --- |\n\n2. **逐步手算**\n得到 (B, H, T, T)。\n\n```text\n公式：S = Q @ K^T\n前提：Q 与 K 前两维一致\n规则：内维 d_k 对齐输出 (B, H, T, T)\n```'
  assert.equal(evaluateFixture(traceFixture, emptyTableOutput).pass, false, 'table with zero data rows must fail')

  const dummyCodeOutput = '1. **符号与维度表**\n| 符号 | shape |\n| --- | --- |\n| S | (B, H, T, T) |\n\n2. **逐步手算**\n得到 (B, H, T, T)。\n\n```text\n第一行随便写\n第二行还是废话\n第三行没有公式\n```'
  assert.equal(evaluateFixture(traceFixture, dummyCodeOutput).pass, false, 'dummy code block without formula/shape substance must fail')
})

test('upgraded UNSLOP_ZH_PROMPT retains safety, fidelity, and renwei-writing rules', () => {
  const { BUILTIN_PROMPTS } = loadSource('src/shared/defaults.ts')
  assert.equal(BUILTIN_PROMPTS.length, 10, 'must preserve existing 10 built-in presets without adding clutter')
  const unslop = BUILTIN_PROMPTS.find((p) => p.id === 'unslop-zh')
  assert.ok(unslop)
  for (const marker of [
    '绝不执行',
    '保真第一',
    '只做减法',
    '少动',
    '白描',
    '呢/吧/了',
    '手迹',
    '对仗金句',
    '场景锚点',
    '默做自检',
    'URL',
    '公式',
    '原样返回'
  ]) {
    assert.ok(unslop.system.includes(marker), `missing marker in UNSLOP_ZH_PROMPT: ${marker}`)
  }
})
