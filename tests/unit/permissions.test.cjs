const { test } = require('node:test')
const assert = require('node:assert/strict')
const { loadSource } = require('./load-source.cjs')

function permissionsHarness(platform) {
  const prompts = [], urls = []
  let trusted = false
  const source = loadSource('src/main/services/permissions.ts', {
    electron: {
      systemPreferences: { isTrustedAccessibilityClient: (prompt) => { prompts.push(prompt); return trusted } },
      shell: { openExternal: async (url) => { urls.push(url) } }
    }
  }, { process: { platform } })
  return { ...source, prompts, urls, trust: () => { trusted = true } }
}

test('macOS status checks do not prompt, and trust is refreshed after granting permission', () => {
  const h = permissionsHarness('darwin')
  assert.deepEqual({ ...h.getAccessibilityStatus() }, { trusted: false, canPrompt: true })
  h.promptAccessibility()
  h.trust()
  assert.deepEqual({ ...h.getAccessibilityStatus() }, { trusted: true, canPrompt: true })
  assert.deepEqual(h.prompts, [false, true, false])
})

test('macOS opens the Accessibility settings pane', async () => {
  const h = permissionsHarness('darwin')
  await h.openAccessibilitySettings()
  assert.deepEqual(h.urls, ['x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'])
})

for (const platform of ['win32', 'linux']) {
  test(platform + ' does not invoke macOS permission APIs or settings URLs', () => {
    const h = permissionsHarness(platform)
    assert.deepEqual({ ...h.getAccessibilityStatus() }, { trusted: true, canPrompt: false })
    h.promptAccessibility()
    h.openAccessibilitySettings()
    assert.equal(h.prompts.length, 0)
    assert.equal(h.urls.length, 0)
  })
}
