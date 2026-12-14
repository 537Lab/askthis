const { test } = require('node:test')
const assert = require('node:assert/strict')
const { loadSource } = require('./load-source.cjs')
const { RELEASES_URL } = loadSource('src/shared/constants.ts')
const { t } = loadSource('src/shared/i18n.ts')
const translate = (key, vars) => t('en-US', key, vars)

function mount(checkUpdates) {
  const opened = [], slots = []
  let cursor, effect, writes = 0
  const app = { checkUpdates, platformInfo: async () => ({}), openExternal: (url) => opened.push(url) }
  const { AboutSection } = loadSource('src/renderer/src/settings/sections/About.tsx', {
    react: {
      useEffect: (fn) => { effect = fn },
      useRef: (value) => slots[cursor++] ??= { current: value },
      useState(initial) {
        const index = cursor++
        if (!(index in slots)) slots[index] = initial
        return [slots[index], (value) => { writes++; slots[index] = value }]
      }
    },
    '../store': { useSettingsStore: () => null },
    '../../shared/ui': { useT: () => translate, Section: 'section', Row: 'div', Button: 'button' },
    '../../shared/icons': { LogoIcon: 'svg', CheckIcon: 'svg', CopyIcon: 'svg' }
  }, { window: { api: { app } } })

  function render() {
    cursor = 0
    const nodes = []
    function visit(node) {
      nodes.push(node)
      if (node?.props) [node.props.children].flat().forEach(visit)
    }
    visit(AboutSection())
    return {
      button: (label) => nodes.find((n) => n?.type === 'button' && n.props.children === label)?.props,
      has: (label) => nodes.includes(label)
    }
  }
  render()
  const unmount = effect()
  return { render, opened, unmount, writes: () => writes, check: () => render().button(translate('about.checkUpdates')).onClick() }
}

test('check runs only on click, disables while busy and shows current version', async () => {
  let calls = 0
  const h = mount(async () => {
    calls++
    return { ok: true, status: 'up-to-date', currentVersion: '0.5.0' }
  })
  assert.equal(calls, 0)
  const pending = h.check()
  assert.equal(h.render().button(translate('about.checkingUpdates')).disabled, true)
  await pending
  assert.equal(calls, 1)
  assert.ok(h.render().has('Up to date (v0.5.0)'))
  assert.equal(h.render().button(translate('about.checkUpdates')).disabled, false)
  assert.deepEqual(h.opened, [])
})

test('available update opens the release only on Download, with a missing URL fallback', async () => {
  for (const releaseUrl of [RELEASES_URL + '/tag/v0.6.0', undefined]) {
    const h = mount(async () => ({ ok: true, status: 'update-available', currentVersion: '0.5.0', latestVersion: '0.6.0', releaseUrl }))
    await h.check()
    assert.ok(h.render().has('Update available: v0.6.0'))
    const download = h.render().button('Download')
    assert.equal(download.variant, 'primary')
    assert.deepEqual(h.opened, [])
    download.onClick()
    assert.deepEqual(h.opened, [releaseUrl || RELEASES_URL])
  }
})

test('service errors and rejected IPC offer manual Releases navigation', async () => {
  for (const check of [async () => ({ ok: false, status: 'error', currentVersion: '0.5.0' }), async () => { throw new Error('IPC failed') }]) {
    const h = mount(check)
    await h.check()
    assert.ok(h.render().has(translate('about.updateCheckFailed')))
    assert.deepEqual(h.opened, [])
    h.render().button('GitHub Releases').onClick()
    assert.deepEqual(h.opened, [RELEASES_URL])
  }
})

test('pending responses do not write state after unmount', async () => {
  const h = mount(async () => ({ ok: true, status: 'up-to-date', currentVersion: '0.5.0' }))
  const pending = h.check()
  h.unmount()
  const before = h.writes()
  await pending
  assert.equal(h.writes(), before)
})
