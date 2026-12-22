const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { loadSource } = require('./load-source.cjs')
const { ConfigStore } = loadSource('src/main/store.ts', { electron: { safeStorage: {} } })
const { BUILTIN_PROMPTS, CONFIG_VERSION, LEGACY_BUILTIN_PROMPT_SYSTEMS_V2 } = loadSource('src/shared/defaults.ts')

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
