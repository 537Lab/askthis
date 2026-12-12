const { test } = require('node:test')
const assert = require('node:assert/strict')
const { loadSource } = require('./load-source.cjs')

class ClipboardItem {
  constructor(data) {
    this.data = data
    this.types = Object.keys(data)
  }
  async getType(type) {
    const value = await this.data[type]
    return typeof value === 'string' ? new Blob([value], { type }) : value
  }
}

function selectionHarness({ probe = 'ASKTHIS_EMPTY', platform = 'darwin', sessionType = 'wayland', oldText = 'old clipboard', oldData = { 'text/plain': oldText }, copiedText, copyError = false, copyResult, snapshotError = false } = {}) {
  const commands = []
  const writes = []
  let text = oldText
  let items = [new ClipboardItem(oldData)]
  let reads = 0
  let snapshots = 0
  const warnings = []
  const execFile = (file, args, options, callback) => {
    const script = args.join(' ')
    commands.push(script)
    const copy = script.includes('keystroke "c"') || file === 'xdotool' || script.includes('keybd_event')
    if (copy && copiedText !== undefined) {
      text = copiedText
      items = [new ClipboardItem({ 'text/plain': copiedText })]
    }
    const result = copyResult ?? (platform === 'darwin' ? (copiedText === undefined ? 'ASKTHIS_UNCHANGED' : 'ASKTHIS_COPIED') : '')
    callback(copy && copyError ? new Error('copy unavailable') : null, copy ? result : probe, '')
  }
  execFile[require('node:util').promisify.custom] = (file, args, options) => new Promise((resolve, reject) => {
    execFile(file, args, options, (error, stdout, stderr) => error ? reject(error) : resolve({ stdout, stderr }))
  })
  const clipboard = {
    readText: async () => { reads++; return text },
    writeText: async (value) => { text = value; writes.push(value) },
    read: async () => {
      snapshots++
      if (snapshotError) throw new Error('clipboard unavailable')
      return items
    },
    write: async (value) => {
      items = value
      text = value[0]?.types.includes('text/plain') ? await (await value[0].getType('text/plain')).text() : ''
      writes.push(text)
    },
    clear: () => { text = ''; items = [] }
  }
  const source = loadSource('src/main/services/selection.ts', {
    electron: { clipboard, ClipboardItem }, 'node:child_process': { execFile }
  }, {
    process: { platform, env: { XDG_SESSION_TYPE: platform === 'linux' ? sessionType : '' } },
    console: { warn: (...args) => warnings.push(args) }
  })
  return { ...source, commands, writes, warnings, clipboard, get items() { return items }, get text() { return text }, get reads() { return reads }, get snapshots() { return snapshots } }
}

test('Wayland auto capture never mislabels old clipboard content as a selection', async () => {
  const h = selectionHarness({ platform: 'linux' })
  const result = await h.captureText('auto')
  assert.equal(result.text, '')
  assert.equal(result.source, 'none')
  assert.equal(h.reads, 0)
  assert.equal(h.snapshots, 0)
})

test('native AX selection is queried without touching clipboard', async () => {
  const h = selectionHarness({ probe: 'ASKTHIS_TEXT\n selected text \n' })
  const result = await h.captureText('auto')
  assert.equal(result.text, 'selected text')
  assert.equal(result.source, 'selection')
  assert.equal(h.commands.length, 1)
  assert.equal(h.reads, 0)
  assert.equal(h.snapshots, 0)
})

test('unsupported AX still copies a fresh selection and restores old clipboard', async () => {
  const h = selectionHarness({ probe: 'ASKTHIS_UNKNOWN', copiedText: 'copied selection' })
  const result = await h.captureText('auto')
  assert.equal(result.text, 'copied selection')
  assert.equal(result.source, 'selection')
  assert.equal(h.commands.length, 2)
  assert.deepEqual(h.writes, ['old clipboard'])
})

test('explicit clipboard mode keeps reading existing clipboard text', async () => {
  const h = selectionHarness()
  const result = await h.captureText('clipboard')
  assert.equal(result.text, 'old clipboard')
  assert.equal(result.source, 'clipboard')
  assert.equal(h.commands.length, 0)
})

test('explicit fallback remains available in auto mode', async () => {
  const h = selectionHarness()
  const result = await h.captureText('auto', true)
  assert.equal(result.text, 'old clipboard')
  assert.equal(result.source, 'clipboard')
})

test('manual mode does not probe selection or clipboard', async () => {
  const h = selectionHarness()
  assert.equal((await h.captureText('manual')).source, 'none')
  assert.equal(h.commands.length, 0)
  assert.equal(h.reads, 0)
})

exports.selectionHarness = selectionHarness

test('auto defaults to a blank input instead of consuming stale clipboard text', async () => {
  const h = selectionHarness()
  const result = await h.captureText('auto')
  assert.equal(result.text, '')
  assert.equal(result.source, 'none')
  assert.equal(h.reads, 0)
})

test('confirmed empty AX selection opens blank without copying or waiting', async () => {
  const h = selectionHarness()
  const result = await h.captureText('auto', false)
  assert.equal(result.text, '')
  assert.equal(result.source, 'none')
  assert.equal(h.commands.length, 1, 'must not send Cmd+C when AX confirms no selection')
  assert.equal(h.reads, 0, 'must not touch the old clipboard')
})

test('Windows confirmed empty UIA selection opens blank without copying or touching clipboard', async () => {
  const h = selectionHarness({ platform: 'win32', probe: 'ASKTHIS_EMPTY\r\n' })
  const result = await h.captureText('auto', false)
  assert.equal(result.text, '')
  assert.equal(result.source, 'none')
  assert.equal(h.commands.length, 1, 'must not send Ctrl+C when UIA confirms no selection')
  assert.equal(h.reads, 0, 'must not touch old clipboard')
})

test('Windows unsupported UIA still copies via keybd_event and restores old clipboard', async () => {
  const h = selectionHarness({ platform: 'win32', probe: 'ASKTHIS_UNKNOWN\r\n', copiedText: 'win selection' })
  const result = await h.captureText('auto')
  assert.equal(result.text, 'win selection')
  assert.equal(result.source, 'selection')
  assert.equal(h.commands.length, 2)
  assert.deepEqual(h.writes, ['old clipboard'])
})

test('macOS changeCount detects repeated selection matching old clipboard and skips empty unchanged copy', async () => {
  const h = selectionHarness({ probe: 'ASKTHIS_UNKNOWN', oldText: 'same text', copiedText: 'same text', copyResult: 'ASKTHIS_COPIED\n' })
  const copied = await h.captureText('auto')
  assert.equal(copied.text, 'same text')
  assert.equal(copied.source, 'selection')

  const unchanged = selectionHarness({ probe: 'ASKTHIS_UNKNOWN', copyResult: 'ASKTHIS_UNCHANGED\n' })
  const empty = await unchanged.captureText('auto')
  assert.equal(empty.text, '')
  assert.equal(empty.source, 'none')
  assert.equal(unchanged.text, 'old clipboard')
  assert.equal(unchanged.writes.length, 0)
})

for (const [name, oldData] of [
  ['image', { 'image/png': new Blob(['image bytes'], { type: 'image/png' }) }],
  ['rich text', { 'text/plain': 'old clipboard', 'text/html': '<b>old clipboard</b>', 'text/rtf': '{\\rtf1 old clipboard}' }],
  ['bookmark and custom format', { 'electron application/bookmark': { title: 'saved', url: 'https://example.test' }, 'electron application/osclipboard;format="custom"': new Blob(['raw bytes']) }]
]) {
  test(`copy fallback restores every ${name} clipboard payload`, async () => {
    const h = selectionHarness({ probe: 'ASKTHIS_UNKNOWN', oldText: oldData['text/plain'] ?? '', oldData, copiedText: 'selected', copyResult: 'ASKTHIS_COPIED' })
    const result = await h.captureText('auto')
    assert.equal(result.text, 'selected')
    assert.equal(result.source, 'selection')
    assert.deepEqual(Array.from(h.items[0].types), Object.keys(oldData))
    for (const type of Object.keys(oldData)) {
      const restored = await h.items[0].getType(type)
      const original = await new ClipboardItem(oldData).getType(type)
      if (type === 'electron application/bookmark') assert.deepEqual(restored, original)
      else assert.deepEqual(Buffer.from(await restored.arrayBuffer()), Buffer.from(await original.arrayBuffer()))
    }
  })
}

test('failed clipboard snapshot aborts before sending a destructive copy', async () => {
  const h = selectionHarness({ probe: 'ASKTHIS_UNKNOWN', snapshotError: true, copiedText: 'selected' })
  assert.equal((await h.captureText('auto')).source, 'none')
  assert.equal(h.commands.length, 1)
  assert.equal(h.text, 'old clipboard')
  assert.equal(h.warnings.length, 1)
})

test('clipboard payloads are materialized before the copy replaces their backing store', async () => {
  const h = selectionHarness({ probe: 'ASKTHIS_UNKNOWN', copiedText: 'selected', copyResult: 'ASKTHIS_COPIED' })
  h.clipboard.read = async () => [{ types: ['text/plain'], getType: async () => new Blob([h.text]) }]
  assert.equal((await h.captureText('auto')).text, 'selected')
  assert.equal(h.text, 'old clipboard')
})

test('copy command failure after changing the clipboard still restores the original', async () => {
  const h = selectionHarness({ probe: 'ASKTHIS_UNKNOWN', copiedText: 'selected', copyError: true })
  assert.equal((await h.captureText('auto')).source, 'none')
  assert.equal(h.text, 'old clipboard')
  assert.equal(h.warnings.length, 1)
})

test('failed payload snapshot aborts before any clipboard mutation', async () => {
  const h = selectionHarness({ probe: 'ASKTHIS_UNKNOWN', copiedText: 'selected' })
  h.clipboard.read = async () => [{ types: ['image/png'], getType: async () => { throw new Error('payload unavailable') } }]
  assert.equal((await h.captureText('auto')).source, 'none')
  assert.equal(h.commands.length, 1)
  assert.equal(h.text, 'old clipboard')
  assert.equal(h.warnings.length, 1)
})

test('copying into an initially empty clipboard restores it to empty', async () => {
  const h = selectionHarness({ probe: 'ASKTHIS_UNKNOWN', oldText: '', copiedText: 'selected', copyResult: 'ASKTHIS_COPIED' })
  h.clipboard.read = async () => []
  assert.equal((await h.captureText('auto')).text, 'selected')
  assert.equal(h.text, '')
  assert.equal(h.items.length, 0)
})

test('clipboard read failure after copying restores all original data', async () => {
  const h = selectionHarness({ probe: 'ASKTHIS_UNKNOWN', copiedText: 'selected', copyResult: 'ASKTHIS_COPIED' })
  h.clipboard.readText = async () => { throw new Error('read unavailable') }
  assert.equal((await h.captureText('auto')).source, 'none')
  assert.equal(h.text, 'old clipboard')
  assert.equal(h.warnings.length, 1)
})

test('copy timeout restores rich clipboard without consuming old text as a selection', async () => {
  const h = selectionHarness({ platform: 'win32', probe: 'ASKTHIS_UNKNOWN', oldData: { 'text/plain': 'old clipboard', 'text/html': '<b>old clipboard</b>' } })
  assert.equal((await h.captureText('auto')).source, 'none')
  assert.equal(h.text, 'old clipboard')
  assert.deepEqual(Array.from(h.items[0].types), ['text/plain', 'text/html'])
})

test('explicit fallback after an unchanged copy reads the restored original clipboard', async () => {
  const h = selectionHarness({ probe: 'ASKTHIS_UNKNOWN', copyResult: 'ASKTHIS_UNCHANGED' })
  const result = await h.captureText('auto', true)
  assert.equal(result.source, 'clipboard')
  assert.equal(result.text, 'old clipboard')
})

test('unexpected macOS copy output cannot relabel stale clipboard content as a selection', async () => {
  const h = selectionHarness({ probe: 'ASKTHIS_UNKNOWN', copyResult: 'unexpected result' })
  assert.equal((await h.captureText('auto')).source, 'none')
  assert.equal(h.text, 'old clipboard')
  assert.equal(h.warnings.length, 1)
})

for (const platform of ['win32', 'linux']) {
  test(`${platform} copy detects a selection identical to the previous clipboard`, async () => {
    const h = selectionHarness({ platform, sessionType: 'x11', probe: 'ASKTHIS_UNKNOWN', oldText: 'same text', copiedText: 'same text' })
    const result = await h.captureText('auto')
    assert.equal(result.text, 'same text')
    assert.equal(result.source, 'selection')
    assert.equal(h.text, 'same text')
  })
}
