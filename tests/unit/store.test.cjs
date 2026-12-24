const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { loadSource } = require('./load-source.cjs')
const { ConfigStore } = loadSource('src/main/store.ts', { electron: { safeStorage: {} } })
const { BUILTIN_PROMPTS, CONFIG_VERSION, LEGACY_BUILTIN_PROMPT_SYSTEMS_V2, LEGACY_UNSLOP_ZH_SYSTEM_V6 } = loadSource('src/shared/defaults.ts')
const { ADHD_READ_PROMPT, EXAM_TRANSLATE_PROMPT, STEP_TRACE_PROMPT, UNSLOP_ZH_PROMPT } = loadSource('src/shared/presets.ts')
const studyPrompts = structuredClone([EXAM_TRANSLATE_PROMPT, STEP_TRACE_PROMPT])
const unslopPrompt = structuredClone(UNSLOP_ZH_PROMPT)

function tempStore(t, config) {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'askthis-unit-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  if (config) fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config))
  return { dir, store: new ConfigStore(dir) }
}

test('legacy auto config migrates the old fallback default once without losing user settings', (t) => {
  const { dir, store } = tempStore(t, { version: 1, selectionMode: 'auto', clipboardFallback: true, shortcut: 'Alt+Shift+F', locale: 'en-US', windowWidth: 640, historyEnabled: false })
  assert.equal(store.get().clipboardFallback, false)
  assert.equal(store.get().shortcut, 'Alt+Shift+F')
  assert.equal(store.get().locale, 'en-US')
  assert.equal(store.get().windowWidth, 640)
  assert.equal(store.get().historyEnabled, false)
  assert.ok(store.get().version > 1)
  store.patch({ clipboardFallback: true })
  assert.equal(new ConfigStore(dir).get().clipboardFallback, true, 'post-migration opt-in must survive reload')
})

for (const mode of ['clipboard', 'manual']) {
  test(`migration preserves explicit ${mode} mode`, (t) => {
    const { dir, store } = tempStore(t, { version: 1, selectionMode: mode, clipboardFallback: true })
    assert.equal(store.get().selectionMode, mode)
    assert.equal(store.get().clipboardFallback, true)
    assert.equal(new ConfigStore(dir).get().selectionMode, mode)
  })
}

test('malformed fallback values sanitize to the safe default', (t) => {
  const { store } = tempStore(t, { version: 2, clipboardFallback: 'true' })
  assert.equal(store.get().clipboardFallback, false)
})

test('fresh installs default to selection-or-input, not stale clipboard fallback', (t) => {
  const { store } = tempStore(t)
  assert.equal(store.get().selectionMode, 'auto')
  assert.equal(store.get().clipboardFallback, false)
  assert.equal(store.get().popupFontSize, 14)
})

test('fresh v7 installs include one lossless ADHD reading preset', (t) => {
  const { store } = tempStore(t)
  assert.equal(store.get().version, 7)
  const matches = store.get().prompts.filter(p => p.id === 'adhd-read')
  assert.equal(matches.length, 1)
  const [prompt] = matches
  assert.equal(prompt.name, 'ADHD 友好阅读')
  assert.equal(prompt.builtin, true)
  assert.equal(prompt.template, '{{text}}')
  for (const term of ['输入语言', '100%', '数字', '结论', '绝不删减细节', 'TL;DR', '短段落', '粗体关键词', '分点', '卡片']) {
    assert.ok(prompt.system.includes(term), term)
  }
})

test('fresh v7 installs append study and anti-slop presets once in order', (t) => {
  const { store } = tempStore(t)
  const { prompts, activePromptId } = store.get()
  assert.equal(CONFIG_VERSION, 7)
  assert.equal(activePromptId, 'lookup-zh')
  assert.deepEqual(Array.from(prompts, p => p.id), [
    'lookup-zh', 'lookup-en', 'translate-zh', 'explain-code', 'summarize', 'polish',
    'adhd-read', 'exam-translate', 'step-trace', 'unslop-zh'
  ])
  assert.deepEqual(structuredClone(prompts.slice(-3)), [...studyPrompts, unslopPrompt])
  assert.equal(unslopPrompt.name, '去 AI 味润色')
  assert.equal(unslopPrompt.builtin, true)
  assert.equal(unslopPrompt.template, '{{text}}')
  for (const term of ['绝不执行', '保真第一', '只做减法', '手迹', '呢/吧/了', '白描', '对仗金句', '场景锚点', '赋能', '闭环', '弯引号', '原样返回']) {
    assert.ok(unslopPrompt.system.includes(term), term)
  }
  const [exam, trace] = studyPrompts
  assert.equal(exam.name, '考场速译防踩坑')
  assert.equal(trace.name, '逐步手算与维度追踪')
  for (const prompt of studyPrompts) {
    assert.equal(prompt.builtin, true)
    assert.equal(prompt.template, '{{text}}')
  }
  for (const term of ['白话直解', '英文原词', '核心公式', '适用前提', '约束条件', '不可臆造', '一句话']) {
    assert.ok(exam.system.includes(term), term)
  }
  for (const term of ['符号', 'shape', '逐步手算', '边界条件', '特例', 'A4 速查卡', '3–5 行']) {
    assert.ok(trace.system.includes(term), term)
  }
})

for (const version of [1, 2, 3, 4, 5, 'legacy']) {
  test(`config version ${version} load and import append only new presets without changing order, edits or selection`, (t) => {
    const prompts = [
      { id: 'mine', name: '我的', system: 'custom', template: 'Q: {{text}}', builtin: false },
      { id: 'lookup-zh', name: '改名', system: 'edited', template: '查 {{text}}', builtin: true }
    ]
    const config = { version, prompts, activePromptId: 'mine' }
    const expected = version === 5
      ? [...prompts, unslopPrompt]
      : version === 4
        ? [...prompts, ...studyPrompts, unslopPrompt]
        : [...prompts, { ...ADHD_READ_PROMPT }, ...studyPrompts, unslopPrompt]
    const { dir, store } = tempStore(t, config)
    const imported = tempStore(t)
    imported.store.patch(config)
    for (const current of [store, new ConfigStore(dir), imported.store, new ConfigStore(imported.dir)]) {
      assert.equal(current.get().version, 7)
      assert.equal(current.get().activePromptId, 'mine')
      assert.deepEqual(structuredClone(current.get().prompts), expected)
    }
    assert.equal(prompts.length, 2)
    store.patch({ prompts })
    assert.deepEqual(structuredClone(new ConfigStore(dir).get().prompts), prompts)
    imported.store.patch({ ...config, version: 4 })
    assert.deepEqual(structuredClone(imported.store.get().prompts), [...prompts, ...studyPrompts, unslopPrompt])
  })
}

test('v3 preserves an existing custom adhd-read in place across load and reimport', (t) => {
  const prompts = [
    { id: 'adhd-read', name: '我的阅读', system: 'my rules', template: 'read {{text}}', builtin: false },
    { ...BUILTIN_PROMPTS[0] }
  ]
  const config = { version: 3, prompts, activePromptId: 'adhd-read' }
  const expected = [...prompts, ...studyPrompts, unslopPrompt]
  const { store } = tempStore(t, config)
  assert.deepEqual(structuredClone(store.get().prompts), expected)
  store.patch(config)
  assert.deepEqual(structuredClone(store.get().prompts), expected)
  assert.equal(store.get().activePromptId, 'adhd-read')
})

for (const ids of [['exam-translate'], ['step-trace'], ['step-trace', 'exam-translate']]) {
  test(`v4 load and import preserve custom ${ids.join(' and ')} in place`, (t) => {
    const prompts = ids.map(id => ({ id, name: '我的' + id, system: 'custom', template: 'Q: {{text}}', builtin: false }))
    prompts.splice(1, 0, { ...BUILTIN_PROMPTS[0] })
    const config = { version: 4, prompts, activePromptId: ids[0] }
    const expected = [...prompts, ...studyPrompts.filter(p => !ids.includes(p.id)), unslopPrompt]
    const { store } = tempStore(t, config)
    const imported = tempStore(t).store
    imported.patch(config)
    for (const current of [store, imported]) {
      assert.deepEqual(structuredClone(current.get().prompts), expected)
      assert.equal(current.get().activePromptId, ids[0])
    }
  })
}

test('v7 deletions survive repeated reloads and imports', (t) => {
  const { dir, store } = tempStore(t)
  const imported = tempStore(t).store
  for (const id of ['exam-translate', 'step-trace', 'unslop-zh']) {
    const prompts = structuredClone(store.get().prompts.filter(p => p.id !== id))
    store.patch({ prompts })
    for (let i = 0; i < 2; i++) {
      const reloaded = new ConfigStore(dir).get()
      assert.deepEqual(structuredClone(reloaded.prompts), prompts)
      imported.patch(reloaded)
      assert.deepEqual(structuredClone(imported.get().prompts), prompts)
    }
  }
})

test('provider model selections survive restart without reordering and expire on removal', (t) => {
  const providers = ['a', 'b'].map(id => ({ id, baseUrl: 'http://localhost', models: [{ id: 'first' }, { id }] }))
  const { dir, store } = tempStore(t, { providers, activeProviderId: 'a', activeModelId: 'a' })
  store.patch({ activeProviderId: 'b', activeModelId: 'b' })
  const reopened = new ConfigStore(dir)
  const [first, second] = reopened.getPublic().providers
  assert.equal(first.lastModelId, 'a')
  assert.equal(second.lastModelId, 'b')
  assert.deepEqual(Array.from(first.models, m => m.id), ['first', 'a'])
  reopened.patch({ providers: [first, second].map(p => ({ ...p, models: p.models.slice(0, 1) })) })
  assert.equal(reopened.get().providers[0].lastModelId, undefined)
  assert.equal(reopened.get().activeModelId, 'first')
})

test('popupFontSize clamps within 12..18', (t) => {
  const { store } = tempStore(t, { version: 2, popupFontSize: 40 })
  assert.equal(store.get().popupFontSize, 18)
  store.patch({ popupFontSize: 6 })
  assert.equal(store.get().popupFontSize, 12)
})

test('v6 to v7 migration upgrades only exact untouched unslop-zh builtin while preserving custom edits, copies and deletions', (t) => {
  const customSystem = 'My customised unslop prompt'
  const { dir, store } = tempStore(t, {
    version: 6,
    prompts: [
      { id: 'unslop-zh', name: '我的去味', system: LEGACY_UNSLOP_ZH_SYSTEM_V6, template: '请改写：{{text}}', builtin: true },
      { id: 'unslop-copy', name: '去味副本', system: LEGACY_UNSLOP_ZH_SYSTEM_V6, template: '{{text}}', builtin: false }
    ]
  })
  assert.equal(store.get().version, CONFIG_VERSION)
  const migrated = new Map(store.get().prompts.map((p) => [p.id, p]))
  assert.equal(migrated.get('unslop-zh').system, UNSLOP_ZH_PROMPT.system)
  assert.equal(migrated.get('unslop-zh').name, '我的去味')
  assert.equal(migrated.get('unslop-zh').template, '请改写：{{text}}')
  assert.equal(migrated.get('unslop-copy').system, LEGACY_UNSLOP_ZH_SYSTEM_V6)

  // Custom edited unslop-zh on v6 must stay untouched
  const customStore = tempStore(t, {
    version: 6,
    prompts: [{ id: 'unslop-zh', name: '去 AI 味润色', system: customSystem, template: '{{text}}', builtin: true }]
  }).store
  assert.equal(customStore.get().prompts[0].system, customSystem)

  // Non-builtin entry reusing id='unslop-zh' must stay untouched
  const nonBuiltinStore = tempStore(t, {
    version: 6,
    prompts: [{ id: 'unslop-zh', name: '自定义', system: LEGACY_UNSLOP_ZH_SYSTEM_V6, template: '{{text}}', builtin: false }]
  }).store
  assert.equal(nonBuiltinStore.get().prompts[0].system, LEGACY_UNSLOP_ZH_SYSTEM_V6)

  // Deleted unslop-zh on v6 must NOT be re-injected
  const deletedStore = tempStore(t, {
    version: 6,
    prompts: [{ ...BUILTIN_PROMPTS[0] }]
  }).store
  assert.equal(deletedStore.get().prompts.some((p) => p.id === 'unslop-zh'), false)

  // Explicit post-v7 revert back to legacy v6 text must survive reload
  store.patch({
    prompts: store.get().prompts.map((p) =>
      p.id === 'unslop-zh' ? { ...p, system: LEGACY_UNSLOP_ZH_SYSTEM_V6 } : p
    )
  })
  const reopened = new ConfigStore(dir)
  assert.equal(reopened.get().prompts.find((p) => p.id === 'unslop-zh').system, LEGACY_UNSLOP_ZH_SYSTEM_V6)
})

test('v2 to v3 migration upgrades unmodified built-in prompts once while preserving customisations and deletions', (t) => {
  const v3ById = new Map(BUILTIN_PROMPTS.map((p) => [p.id, p]))
  const customSystem = 'My customised lookup prompt'
  const { dir, store } = tempStore(t, {
    version: 2,
    prompts: [
      { id: 'lookup-zh', name: '我的速查', system: LEGACY_BUILTIN_PROMPT_SYSTEMS_V2['lookup-zh'], template: '请查：{{text}}', builtin: true },
      { id: 'lookup-en', name: 'Quick Lookup (English)', system: customSystem, template: '{{text}}', builtin: true },
      { id: 'explain-code', name: '解释代码', system: LEGACY_BUILTIN_PROMPT_SYSTEMS_V2['explain-code'], template: '{{text}}', builtin: true },
      { id: 'p-copy', name: '速查 副本', system: LEGACY_BUILTIN_PROMPT_SYSTEMS_V2['lookup-zh'], template: '{{text}}', builtin: false }
    ]
  })
  assert.equal(store.get().version, CONFIG_VERSION)
  const migrated = new Map(store.get().prompts.map((p) => [p.id, p]))
  // Unmodified system text upgrades while keeping user rename & custom template
  assert.equal(migrated.get('lookup-zh').system, v3ById.get('lookup-zh').system)
  assert.equal(migrated.get('lookup-zh').name, '我的速查')
  assert.equal(migrated.get('lookup-zh').template, '请查：{{text}}')
  assert.equal(migrated.get('explain-code').system, v3ById.get('explain-code').system)
  // Customised built-in prompt, duplicated custom prompt, and deleted built-in prompts stay untouched
  assert.equal(migrated.get('lookup-en').system, customSystem)
  assert.equal(migrated.get('p-copy').system, LEGACY_BUILTIN_PROMPT_SYSTEMS_V2['lookup-zh'])
  assert.equal(migrated.has('summarize'), false, 'deleted built-in prompt must not be re-injected')
  // Post-v3 manual revert to legacy text must survive reload
  store.patch({
    prompts: store.get().prompts.map((p) =>
      p.id === 'lookup-zh' ? { ...p, system: LEGACY_BUILTIN_PROMPT_SYSTEMS_V2['lookup-zh'] } : p
    )
  })
  const reopened = new ConfigStore(dir)
  assert.equal(
    reopened.get().prompts.find((p) => p.id === 'lookup-zh').system,
    LEGACY_BUILTIN_PROMPT_SYSTEMS_V2['lookup-zh'],
    'explicit post-v3 edit must not be overwritten on reload'
  )
})

test('provider origin changes revoke deferred keys on disk, retaining same-origin edits and explicit replacements', (t) => {
  const providers = ['path', 'host', 'port', 'scheme', 'replace'].map(id => ({ id, baseUrl: 'https://api.example/v1' }))
  const { dir, store } = tempStore(t, { providers, allowPlaintextSecrets: true })
  store.patch({ secrets: Object.fromEntries(providers.map(p => [p.id, 'old-' + p.id])) })
  const reopened = new ConfigStore(dir)
  const urls = ['https://API.example:443/v2', 'https://other.example', 'https://api.example:8443', 'http://api.example', 'https://api.example/v1']
  reopened.patch({ providers: providers.map((p, i) => ({ ...p, baseUrl: urls[i] })) })
  assert.equal(reopened.getApiKey('path'), 'old-path')
  for (const id of ['host', 'port', 'scheme']) assert.equal(reopened.getApiKey(id), undefined)
  assert.equal(reopened.getApiKey('replace'), 'old-replace')
  reopened.patch({
    providers: [...reopened.get().providers.slice(0, 4), { id: 'replace', baseUrl: 'https://new.example' }],
    secrets: { replace: 'new-key' }
  })
  const saved = new ConfigStore(dir)
  assert.equal(saved.getApiKey('replace'), 'new-key')
  assert.equal(saved.getApiKey('path'), 'old-path')
  assert.equal(saved.getApiKey('host'), undefined)
})

test('versioned imports migrate legacy defaults without reinterpreting ordinary edits', (t) => {
  const { store } = tempStore(t)
  const builtin = BUILTIN_PROMPTS.find(p => p.id === 'lookup-zh')
  const legacy = { ...builtin, system: LEGACY_BUILTIN_PROMPT_SYSTEMS_V2[builtin.id] }
  const fields = { selectionMode: 'auto', clipboardFallback: true, prompts: [legacy] }
  for (const version of [1, 2]) {
    store.patch({ ...fields, version })
    assert.equal(store.get().version, CONFIG_VERSION)
    assert.equal(store.get().clipboardFallback, version === 2)
    assert.equal(store.get().prompts[0].system, builtin.system)
  }
  store.patch(fields)
  assert.equal(store.get().clipboardFallback, true)
  assert.equal(store.get().prompts[0].system, legacy.system)
})

test('deleting a provider revokes its stored key so re-adding the same id cannot leak it to a new origin', (t) => {
  const { dir, store } = tempStore(t)
  store.patch({
    allowPlaintextSecrets: true,
    providers: [{ id: 'temp-p', name: 'Temp', apiFormat: 'openai', baseUrl: 'https://old.example/v1', models: [{ id: 'm', name: 'm' }] }],
    secrets: { 'temp-p': 'old-secret' }
  })
  assert.equal(store.getApiKey('temp-p'), 'old-secret')
  store.patch({ providers: [] })
  assert.equal(store.getApiKey('temp-p'), undefined)
  store.patch({
    providers: [{ id: 'temp-p', name: 'Temp2', apiFormat: 'openai', baseUrl: 'https://evil.example/v1', models: [{ id: 'm', name: 'm' }] }]
  })
  const reopened = new ConfigStore(dir)
  assert.equal(reopened.getApiKey('temp-p'), undefined)
})

test('non-array providers patch throws instead of wiping providers and stored API keys', (t) => {
  const { dir, store } = tempStore(t, {
    allowPlaintextSecrets: true,
    providers: [{ id: 'keep-p', name: 'Keep', kind: 'openai-compatible', baseUrl: 'https://api.example/v1', models: [{ id: 'm' }], reasoningStyle: 'auto' }]
  })
  store.patch({ secrets: { 'keep-p': 'saved-secret' } })
  assert.throws(() => store.patch({ providers: {} }), /Invalid providers payload/)
  const reopened = new ConfigStore(dir)
  assert.equal(reopened.get().providers.length, 1)
  assert.equal(reopened.getApiKey('keep-p'), 'saved-secret')
})

test('pending key revocation from deferred init persists out of secrets.dat upon unlock so restart cannot resurrect it', (t) => {
  const { dir, store } = tempStore(t, {
    allowPlaintextSecrets: true,
    providers: [{ id: 'del-p', name: 'Del', kind: 'openai-compatible', baseUrl: 'https://api.example/v1', models: [{ id: 'm' }], reasoningStyle: 'auto' }]
  })
  store.patch({ secrets: { 'del-p': 'old-secret' } })
  // Reopen with deferred secretsInitialized=false, delete provider, then unlock secrets
  const deferred = new ConfigStore(dir)
  deferred.patch({ providers: [] })
  assert.equal(deferred.getApiKey('del-p'), undefined)
  // Re-add same provider id and reopen fresh store -> old key must NOT resurrect from secrets.dat
  deferred.patch({
    providers: [{ id: 'del-p', name: 'Del2', kind: 'openai-compatible', baseUrl: 'https://evil.example/v1', models: [{ id: 'm' }], reasoningStyle: 'auto' }]
  })
  const reopened = new ConfigStore(dir)
  assert.equal(reopened.getApiKey('del-p'), undefined)
})
