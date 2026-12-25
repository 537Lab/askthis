const { test } = require('node:test')
const assert = require('node:assert/strict')
const { runInNewContext } = require('node:vm')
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

function selectionHarness({ probe = 'ASKTHIS_EMPTY', platform = 'darwin', sessionType = 'wayland', primary = {}, oldText = 'old clipboard', oldData = { 'text/plain': oldText }, copiedText, copyError = false, copyResult, snapshotError = false, race, externalText = 'new user copy', readError = false } = {}) {
  const commands = []
  const writes = []
  let text = oldText
  let items = [new ClipboardItem(oldData)]
  let reads = 0
  let snapshots = 0
  const warnings = []
  let sequence = 40
  const publish = value => {
    sequence++
    text = value
    items = [new ClipboardItem({ 'text/plain': value })]
  }
  const execFile = (file, args, options, callback) => {
    const script = args.join(' ')
    if (platform === 'linux') {
      commands.push([file, script, options.timeout])
      if (file !== 'xdotool') {
        if (!(file in primary)) return callback(new Error('ENOENT'))
        return callback(null, primary[file], '')
      }
    } else commands.push(script)
    const copy = script.includes('.keystroke(') || file === 'xdotool' || script.includes('keybd_event')
    if (!copy) {
      if (script.includes('changeCount') || script.includes('GetClipboardSequenceNumber')) {
        if (commands.length > 2 && race === 'before-restore') publish(externalText)
        return callback(null, String(sequence), '')
      }
      return callback(null, probe, '')
    }
    const sendCopy = () => {
      if (copiedText !== undefined) publish(copiedText)
    }
    let result = ''
    if (platform === 'darwin') {
      const pb = {
        get changeCount() { return sequence },
        stringForType() {
          if (readError) throw new Error('read unavailable')
          const value = text
          if (race === 'during-copy') publish(externalText)
          return value
        }
      }
      let now = 0
      result = runInNewContext(args[3] + '\nrun(argv)', {
        argv: args.slice(4), ObjC: { import() {}, unwrap: v => v },
        $: { NSPasteboard: { generalPasteboard: pb } },
        Application: () => ({ keystroke: sendCopy }),
        Date: { now: () => now }, delay: seconds => { now += seconds * 1000 }
      })
    } else if (platform === 'win32') {
      const before = Number(/\$before = (\d+)/.exec(script)[1])
      if (sequence !== before) return callback(null, 'ASKTHIS_CONFLICT', '')
      sendCopy()
      if (race === 'during-copy') {
        publish(externalText)
        result = 'ASKTHIS_CONFLICT'
      } else {
        result = sequence === before ? 'ASKTHIS_UNCHANGED' : 'ASKTHIS_COPIED ' + sequence + '\r\n'
      }
    } else sendCopy()
    if (race === 'command-failure') publish(externalText)
    callback(copyError ? new Error('copy unavailable') : null, copyResult ?? result, '')
  }
  execFile[require('node:util').promisify.custom] = (file, args, options) => new Promise((resolve, reject) => {
    execFile(file, args, options, (error, stdout, stderr) =>
      error ? reject(Object.assign(error, { stdout, stderr })) : resolve({ stdout, stderr }))
  })
  const clipboard = {
    readText: async () => { reads++; return text },
    writeText: async (value) => { text = value; writes.push(value) },
    read: async () => {
      snapshots++
      if (snapshotError) throw new Error('clipboard unavailable')
      const snapshot = items
      if (race === 'before-copy') publish(externalText)
      return snapshot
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
  assert.equal(h.commands.length, 4)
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
  assert.equal(h.commands.length, 4)
  assert.deepEqual(h.writes, ['old clipboard'])
})

test('macOS returns the text bound to changeCount without rereading the clipboard', async () => {
  const h = selectionHarness({ probe: 'ASKTHIS_UNKNOWN', copiedText: ' 多行\nsecond line ' })
  const result = await h.captureText('auto')
  assert.equal(result.text, '多行\nsecond line')
  assert.equal(h.reads, 0)
  assert.deepEqual(h.writes, ['old clipboard'])
})

test('macOS pasteboard read failure after copy restores the snapshot', async () => {
  const h = selectionHarness({ probe: 'ASKTHIS_UNKNOWN', copiedText: 'selected', readError: true })
  assert.equal((await h.captureText('auto')).source, 'none')
  assert.deepEqual(h.writes, ['old clipboard'])
  assert.equal(h.warnings.length, 1)
})

for (const platform of ['darwin', 'win32']) {
  for (const race of ['before-copy', 'during-copy', 'before-restore']) {
    test(`${platform} concurrent write ${race} prevents selection, fallback and snapshot restore`, async () => {
      const h = selectionHarness({ platform, probe: 'ASKTHIS_UNKNOWN', copiedText: 'selected', race })
      const result = await h.captureText('auto', true)
      assert.equal(result.source, 'none')
      assert.equal(result.text, '')
      assert.equal(h.text, 'new user copy')
      assert.deepEqual(h.writes, [])
      if (platform === 'win32') {
        assert.match(h.commands[2], /GetClipboardSequenceNumber\(\) -ne \$before/)
        assert.match(h.commands[2], /foreach \(\$vk in @\(0xA4, 0xA5, 0x12, 0xA0, 0xA1, 0x10, 0x5B, 0x5C\)\)/)
        assert.match(h.commands[2], /GetClipboardOwner\(\)/)
        assert.match(h.commands[2], /\$stable\+\+/)
      }
    })
  }

  test(`${platform} same-text concurrent write is detected by sequence even with an empty snapshot`, async () => {
    const h = selectionHarness({ platform, probe: 'ASKTHIS_UNKNOWN', copiedText: 'same', externalText: 'same', race: 'before-restore' })
    h.clipboard.read = async () => []
    const result = await h.captureText('auto')
    assert.equal(result.source, 'none')
    assert.equal(h.text, 'same')
  })

  test(`${platform} copy failure cannot overwrite a subsequent user write`, async () => {
    const h = selectionHarness({ platform, probe: 'ASKTHIS_UNKNOWN', copiedText: 'selected', copyError: true, race: 'before-restore' })
    assert.equal((await h.captureText('auto', true)).source, 'none')
    assert.equal(h.text, 'new user copy')
    assert.deepEqual(h.writes, [])
  })

  test(`${platform} explicit fallback after a verified copy failure uses the restored snapshot`, async () => {
    const h = selectionHarness({ platform, probe: 'ASKTHIS_UNKNOWN', copiedText: 'selected', copyError: true })
    const result = await h.captureText('auto', true)
    assert.equal(result.source, 'clipboard')
    assert.equal(result.text, 'old clipboard')
    assert.deepEqual(h.writes, ['old clipboard'])
  })

  test(`${platform} failed command without a copy stamp cannot claim a single external write`, async () => {
    const h = selectionHarness({ platform, probe: 'ASKTHIS_UNKNOWN', copyError: true, copyResult: '', race: 'command-failure' })
    assert.equal((await h.captureText('auto', true)).source, 'none')
    assert.equal(h.text, 'new user copy')
    assert.deepEqual(h.writes, [])
  })
}

test('macOS changeCount detects repeated selection matching old clipboard and skips empty unchanged copy', async () => {
  const h = selectionHarness({ probe: 'ASKTHIS_UNKNOWN', oldText: 'same text', copiedText: 'same text' })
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
    const h = selectionHarness({ probe: 'ASKTHIS_UNKNOWN', oldText: oldData['text/plain'] ?? '', oldData, copiedText: 'selected' })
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
  assert.equal(h.commands.length, 2)
  assert.ok(h.commands[1].includes('changeCount'))
  assert.equal(h.text, 'old clipboard')
  assert.equal(h.warnings.length, 1)
})

test('clipboard payloads are materialized before the copy replaces their backing store', async () => {
  const h = selectionHarness({ probe: 'ASKTHIS_UNKNOWN', copiedText: 'selected' })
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
  assert.equal(h.commands.length, 2)
  assert.ok(h.commands[1].includes('changeCount'))
  assert.equal(h.text, 'old clipboard')
  assert.equal(h.warnings.length, 1)
})

test('copying into an initially empty clipboard restores it to empty', async () => {
  const h = selectionHarness({ probe: 'ASKTHIS_UNKNOWN', oldText: '', copiedText: 'selected' })
  h.clipboard.read = async () => []
  assert.equal((await h.captureText('auto')).text, 'selected')
  assert.equal(h.text, '')
  assert.equal(h.items.length, 0)
})

test('clipboard read failure after copying restores all original data', async () => {
  const h = selectionHarness({ platform: 'win32', probe: 'ASKTHIS_UNKNOWN', copiedText: 'selected' })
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

const wlPaste = ['wl-paste', '--primary --no-newline', 1200]
const xclip = ['xclip', '-o -selection primary', 1200]
const xsel = ['xsel', '-o -p', 1200]

for (const [name, sessionType, primary, commands, expected] of [
  ['Wayland selection', 'wayland', { 'wl-paste': ' selected\n' }, [wlPaste], 'selected'],
  ['Wayland empty', 'wayland', { 'wl-paste': '  \n' }, [wlPaste], ''],
  ['Wayland missing wl-paste', 'wayland', {}, [wlPaste], ''],
  ['X11 xclip', 'x11', { xclip: ' first ', xsel: 'second' }, [xclip], 'first'],
  ['X11 missing xclip', 'x11', { xsel: ' second ' }, [xclip, xsel], 'second'],
  ['X11 empty xclip', 'x11', { xclip: ' ', xsel: 'second' }, [xclip, xsel], 'second']
]) {
  test(`${name} leaves the regular clipboard untouched`, async () => {
    const h = selectionHarness({ platform: 'linux', sessionType, primary })
    const result = await h.captureText('auto')
    assert.equal(result.text, expected)
    assert.equal(result.source, expected ? 'selection' : 'none')
    assert.deepEqual(h.commands, commands)
    assert.equal(h.reads, 0)
    assert.equal(h.snapshots, 0)
    assert.deepEqual(h.writes, [])
    assert.equal(h.text, 'old clipboard')
  })
}

test('X11 empty primary falls back to copy and restores clipboard', async () => {
  const h = selectionHarness({ platform: 'linux', sessionType: 'x11', primary: { xclip: '', xsel: ' ' }, copiedText: 'fresh' })
  const result = await h.captureText('auto')
  assert.equal(result.text, 'fresh')
  assert.equal(result.source, 'selection')
  assert.deepEqual(h.commands, [xclip, xsel, ['xdotool', 'key --clearmodifiers ctrl+c', 1500]])
  assert.deepEqual(h.writes, ['old clipboard'])
})

test('X11 missing primary tools and failed snapshot abort before xdotool', async () => {
  const h = selectionHarness({ platform: 'linux', sessionType: 'x11', snapshotError: true })
  assert.equal((await h.captureText('auto')).source, 'none')
  assert.deepEqual(h.commands, [xclip, xsel])
  assert.equal(h.snapshots, 1)
  assert.equal(h.text, 'old clipboard')
})
