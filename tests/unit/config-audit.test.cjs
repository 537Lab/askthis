const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { loadSource } = require('./load-source.cjs')
const { ConfigStore } = loadSource('src/main/store.ts', { electron: { safeStorage: {} } })

function temp(t, config) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'askthis-config-audit-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  if (config) fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config))
  return dir
}
function provider(id = 'p', models = [{ id: 'm' }]) {
  return { id, name: id, kind: 'openai-compatible', baseUrl: 'http://localhost:1234/v1', reasoningStyle: 'auto', models }
}

test('removing the last active model clears the persisted selection', (t) => {
  const dir = temp(t), store = new ConfigStore(dir)
  store.patch({ providers: [provider()], activeProviderId: 'p', activeModelId: 'm' })
  store.patch({ providers: [provider('p', [])] })
  assert.equal(store.get().activeModelId, '')
  assert.equal(new ConfigStore(dir).get().activeModelId, '')
})

test('invalid imported booleans and prompts cannot reach request/UI consumers', (t) => {
  const dir = temp(t), store = new ConfigStore(dir)
  store.patch({ launchAtLogin: 'false', hideOnBlur: 'false', historyEnabled: 'false', showReasoning: 'false',
    prompts: [{ id: 'broken', name: {}, system: 5, template: {} }], activePromptId: 'broken' })
  assert.equal(store.get().launchAtLogin, false)
  assert.equal(store.get().hideOnBlur, false)
  assert.equal(store.get().historyEnabled, true)
  assert.equal(store.get().showReasoning, true)
  assert.ok(store.get().prompts.length)
  assert.ok(store.get().prompts.every((p) => typeof p.template === 'string' && typeof p.system === 'string' && typeof p.name === 'string'))
  assert.ok(new ConfigStore(dir).get().prompts.some((p) => p.id === store.get().activePromptId))
})

test('imported provider and model ids stay unique and reasoning stays boolean', (t) => {
  const store = new ConfigStore(temp(t))
  store.patch({ providers: [provider('', []), provider('p', [{ id: '' }, { id: 'm', reasoning: 'false', label: {} }, { id: 'm' }]), provider('p')], activeProviderId: 'p', activeModelId: 'm' })
  assert.equal(store.get().providers.length, 1)
  assert.equal(store.get().providers[0].models.length, 1)
  assert.equal(store.get().providers[0].models[0].reasoning, undefined)
  assert.equal(store.get().providers[0].models[0].label, undefined)
})

test('non-finite temperature and inherited legacy style names normalize safely', (t) => {
  const store = new ConfigStore(temp(t))
  store.patch({ temperature: NaN, providers: [{ ...provider(), reasoningStyle: 'toString' }] })
  assert.equal(store.get().temperature, null)
  assert.equal(store.get().providers[0].reasoningStyle, 'auto')
})

test('unknown imported fields are never persisted or re-exported', (t) => {
  const dir = temp(t, { version: 2, apiKey: 'fixture-only', security: {}, providers: [{ ...provider(), models: [{ id: 'm', apiKey: 'fixture-only' }] }], prompts: [{ id: 'p', name: 'P', system: '', template: '{{text}}', apiKey: 'fixture-only' }] })
  const store = new ConfigStore(dir)
  assert.equal(Object.hasOwn(store.getPublic(), 'apiKey'), false)
  assert.equal(fs.readFileSync(path.join(dir, 'config.json'), 'utf8').includes('fixture-only'), false)
})

test('invalid persisted JSON is preserved and reported rather than overwritten', (t) => {
  const dir = temp(t), filename = path.join(dir, 'config.json')
  for (const content of ['{"version":', '[]', 'null', '"text"']) {
    fs.writeFileSync(filename, content)
    assert.throws(() => new ConfigStore(dir))
    assert.equal(fs.readFileSync(filename, 'utf8'), content)
  }
})

test('failed config writes leave memory, disk and listeners unchanged', (t) => {
  let fail = false
  const real = loadSource('src/main/utils/fs.ts')
  const { ConfigStore: FailingStore } = loadSource('src/main/store.ts', { electron: { safeStorage: {} }, './utils/fs': { ...real, writeFileAtomic: (...args) => { if (fail) throw new Error('disk full'); return real.writeFileAtomic(...args) } } })
  const dir = temp(t), store = new FailingStore(dir), before = store.get()
  const disk = fs.readFileSync(path.join(dir, 'config.json'), 'utf8')
  let changes = 0
  store.onChange(() => changes++)
  fail = true
  assert.throws(() => store.patch({ theme: 'dark' }), /disk full/)
  assert.equal(store.get(), before)
  assert.equal(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'), disk)
  assert.equal(changes, 0)
})

function secretStore(t, { encrypted = false, available = false, broken = false } = {}) {
  const dir = temp(t), data = JSON.stringify({ a: 'old-a', b: 'old-b' })
  fs.writeFileSync(path.join(dir, 'secrets.dat'), JSON.stringify({ encrypted, data: encrypted ? Buffer.from(data).toString('base64') : data }))
  const { ConfigStore: SecretStore } = loadSource('src/main/store.ts', { electron: { safeStorage: {
    isEncryptionAvailable: () => available,
    encryptString: (text) => Buffer.from(text),
    decryptString: (buf) => { if (broken) throw new Error('keychain locked'); return buf.toString() }
  } } })
  return { dir, store: new SecretStore(dir), SecretStore }
}

test('saving before deferred initialization preserves other persisted keys', (t) => {
  const { dir, store, SecretStore } = secretStore(t, { encrypted: true, available: true })
  store.patch({ secrets: { a: 'new-a' } })
  assert.equal(store.getApiKey('b'), 'old-b')
  assert.equal(new SecretStore(dir).getApiKey('b'), 'old-b')
  assert.equal(new SecretStore(dir).getApiKey('a'), 'new-a')
})

test('a combined plaintext opt-in and key edit uses the new preference', (t) => {
  const { dir, store, SecretStore } = secretStore(t)
  store.patch({ allowPlaintextSecrets: true, secrets: { a: 'new-a' } })
  assert.equal(new SecretStore(dir).getApiKey('a'), 'new-a')
  assert.equal(new SecretStore(dir).getApiKey('b'), 'old-b')
})

test('enabling plaintext persists memory keys; disabling removes plaintext', (t) => {
  const { dir, store, SecretStore } = secretStore(t)
  store.patch({ secrets: { a: 'new-a', b: null } })
  assert.equal(fs.existsSync(path.join(dir, 'secrets.dat')), false)
  store.patch({ allowPlaintextSecrets: true })
  assert.equal(new SecretStore(dir).getApiKey('a'), 'new-a')
  assert.equal(new SecretStore(dir).getApiKey('b'), undefined)
  store.patch({ allowPlaintextSecrets: false })
  assert.equal(fs.existsSync(path.join(dir, 'secrets.dat')), false)
  assert.equal(store.getApiKey('a'), 'new-a')
})

test('unreadable encrypted keys block replacement without damaging the file', (t) => {
  for (const options of [{ encrypted: true }, { encrypted: true, available: true, broken: true }]) {
    const { dir, store } = secretStore(t, options)
    const before = fs.readFileSync(path.join(dir, 'secrets.dat'), 'utf8')
    assert.throws(() => store.patch({ secrets: { a: 'replacement' } }))
    assert.equal(fs.readFileSync(path.join(dir, 'secrets.dat'), 'utf8'), before)
  }
})

test('deferred key initialization publishes updated public key state once', (t) => {
  const { store } = secretStore(t, { encrypted: true, available: true })
  store.patch({ providers: [provider('a')] })
  assert.equal(store.getPublic().providers[0].hasKey, false)
  let changes = 0
  store.onChange(() => { changes++; assert.equal(store.getPublic().providers[0].hasKey, true) })
  store.initSecrets()
  store.initSecrets()
  assert.equal(changes, 1)
})

test('failed secret writes restore previous configuration and key state', (t) => {
  const dir = temp(t), real = loadSource('src/main/utils/fs.ts')
  const { ConfigStore: FailingStore } = loadSource('src/main/store.ts', { electron: { safeStorage: { isEncryptionAvailable: () => true, encryptString: (text) => Buffer.from(text) } }, './utils/fs': { ...real, writeFileAtomic: (file, ...args) => { if (file.endsWith('secrets.dat')) throw new Error('secret write failed'); return real.writeFileAtomic(file, ...args) } } })
  const store = new FailingStore(dir), before = store.get()
  const disk = fs.readFileSync(path.join(dir, 'config.json'), 'utf8')
  assert.throws(() => store.patch({ theme: 'dark', secrets: { p: 'new-key' } }), /secret write failed/)
  assert.equal(store.get(), before)
  assert.equal(store.getApiKey('p'), undefined)
  assert.equal(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'), disk)
})

test('failed config writes never persist a combined key edit', (t) => {
  let fail = false
  const dir = temp(t), real = loadSource('src/main/utils/fs.ts')
  const { ConfigStore: FailingStore } = loadSource('src/main/store.ts', { electron: { safeStorage: { isEncryptionAvailable: () => true, encryptString: (text) => Buffer.from(text) } }, './utils/fs': { ...real, writeFileAtomic: (file, ...args) => { if (fail && file.endsWith('config.json')) throw new Error('config write failed'); return real.writeFileAtomic(file, ...args) } } })
  const store = new FailingStore(dir)
  fail = true
  assert.throws(() => store.patch({ theme: 'dark', secrets: { p: 'new-key' } }), /config write failed/)
  assert.equal(store.getApiKey('p'), undefined)
  assert.equal(fs.existsSync(path.join(dir, 'secrets.dat')), false)
})

test('keychain becoming unavailable after loading never deletes encrypted keys', (t) => {
  let available = true
  const dir = temp(t), data = Buffer.from(JSON.stringify({ p: 'old-key' })).toString('base64')
  fs.writeFileSync(path.join(dir, 'secrets.dat'), JSON.stringify({ encrypted: true, data }))
  const { ConfigStore: ChangingStore } = loadSource('src/main/store.ts', { electron: { safeStorage: { isEncryptionAvailable: () => available, decryptString: (buf) => buf.toString() } } })
  const store = new ChangingStore(dir)
  store.initSecrets()
  available = false
  const before = fs.readFileSync(path.join(dir, 'secrets.dat'), 'utf8')
  assert.throws(() => store.patch({ secrets: { p: 'new-key' } }), /refusing to replace encrypted keys/)
  assert.equal(fs.readFileSync(path.join(dir, 'secrets.dat'), 'utf8'), before)
  assert.equal(store.getApiKey('p'), 'old-key')
})
