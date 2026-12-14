const { test } = require('node:test')
const assert = require('node:assert/strict')
const { loadSource } = require('./load-source.cjs')

const entry = 'src/main/services/updater.ts'
const { compareSemver, checkLatestRelease } = loadSource(entry, { electron: { net: {} } })
const releases = 'https://github.com/537Lab/askthis/releases'
const reply = data => async () => ({ ok: true, json: async () => data })

test('semver compares numeric components, prereleases, and build metadata', () => {
  const ordered = ['0.4.10', '0.5.0-alpha', '0.5.0-alpha.1', '0.5.0-alpha.beta',
    '0.5.0-beta.2', '0.5.0-beta.10', '0.5.0-rc.1', 'v0.5.0', '0.10.0', '1.0.0']
  for (let i = 1; i < ordered.length; i++) {
    assert.equal(compareSemver(ordered[i - 1], ordered[i]), -1)
    assert.equal(compareSemver(ordered[i], ordered[i - 1]), 1)
  }
  assert.equal(compareSemver('v1.2.3-rc.1+foo', '1.2.3-rc.1+bar'), 0)
  assert.equal(compareSemver('1.2.3', 'v1.2.3'), 0)
})

test('only an explicit call fetches the latest release with a 10s deadline', async () => {
  const calls = []
  const signal = AbortSignal.timeout(10000)
  const net = { async fetch(...args) {
    calls.push(args)
    return reply({ tag_name: 'v0.5.0', html_url: releases + '/tag/v0.5.0', name: 'New', published_at: '2026-01-01' })()
  } }
  const service = loadSource(entry, { electron: { net } }, {
    AbortSignal: { timeout(ms) { assert.equal(ms, 10000); return signal } }
  })
  assert.equal(calls.length, 0)
  const result = await service.checkLatestRelease('0.4.0')
  assert.equal(calls.length, 1)
  const [[url, options]] = calls
  assert.equal(url, 'https://api.github.com/repos/537Lab/askthis/releases/latest')
  assert.equal(options.signal, signal)
  assert.equal(options.credentials, 'omit')
  assert.equal(options.headers.Accept, 'application/vnd.github+json')
  assert.equal(options.headers['User-Agent'], 'AskThis/0.4.0')
  assert.deepEqual({ ...result }, {
    ok: true, status: 'update-available', currentVersion: '0.4.0', latestVersion: '0.5.0',
    releaseUrl: releases + '/tag/v0.5.0', releaseName: 'New', publishedAt: '2026-01-01'
  })
})

test('equal, newer and prerelease local builds', async () => {
  for (const current of ['0.5.0', '0.5.1', '0.6.0-beta']) {
    assert.equal((await checkLatestRelease(current, reply({ tag_name: 'v0.5.0' }))).status, 'up-to-date')
  }
  assert.equal((await checkLatestRelease('0.5.0-beta.1', reply({ tag_name: 'v0.5.0' }))).status, 'update-available')
})

test('missing or unrelated URLs fall back to the project releases page', async () => {
  for (const html_url of [undefined, 42, 'javascript:alert(1)', 'https://github.com.evil.test/537Lab/askthis/',
    'https://github.com/537Lab/askthis-other/', 'https://github.com/537Lab/askthis/%2e%2e/other']) {
    const result = await checkLatestRelease('0.4.0', reply({ tag_name: '0.5.0', html_url }))
    assert.equal(result.releaseUrl, releases)
  }
})

for (const status of [403, 500]) {
  test('HTTP ' + status + ' returns a structured error', async () => {
    const result = await checkLatestRelease('0.4.0', async () => ({ ok: false, status }))
    assert.deepEqual({ ...result }, { ok: false, status: 'error', currentVersion: '0.4.0', error: 'GitHub HTTP ' + status })
  })
}

test('timeout and network rejection return errors', async () => {
  for (const error of [new DOMException('timed out', 'TimeoutError'), new Error('offline')]) {
    const result = await checkLatestRelease('0.4.0', async () => { throw error })
    assert.equal(result.status, 'error')
    assert.ok(result.error.includes(error.message))
  }
})

test('invalid JSON or release tag returns an error', async () => {
  for (const fetch of [async () => ({ ok: true, json: async () => JSON.parse('{') }),
    ...[null, {}, { tag_name: '0.5' }, { tag_name: '0.5.0-beta.01' }, { tag_name: 5 }].map(reply)]) {
    const result = await checkLatestRelease('0.4.0', fetch)
    assert.equal(result.status, 'error')
    assert.equal(result.ok, false)
    assert.ok(result.error)
  }
})
