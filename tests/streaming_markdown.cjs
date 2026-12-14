// After npm run build, run: node tests/streaming_markdown.cjs
// Use Chromium's real DOM selection and scrolling, with no global hotkeys or system clipboard.
const { app, BrowserWindow, ipcMain } = require('electron')
const assert = require('node:assert/strict')
const path = require('node:path')
const { once } = require('node:events')

if (!process.versions.electron) {
  const fs = require('node:fs')
  const profile = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'askthis-stream-'))
  try {
    require('node:child_process').execFileSync(require('electron'), ['--user-data-dir=' + profile, __filename], {
      stdio: 'inherit', timeout: 45000
    })
  } finally {
    fs.rmSync(profile, { recursive: true, force: true })
  }
  return
}

app.dock?.hide()
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 320, height: 560, show: false, frame: false,
    webPreferences: { preload: path.resolve('out/preload/index.js'), backgroundThrottling: false, partition: 'reading' }
  })
  const page = win.webContents
  const evaluate = (js) => page.executeJavaScript(js)
  const painted = () => evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
  ipcMain.handle('config:get', () => ({ locale: 'en-US', activeModelId: 'Preview', prompts: [] }))
  const ready = once(ipcMain, 'popup:resize', { signal: AbortSignal.timeout(10000) })
  await win.loadFile(path.resolve('out/renderer/popup.html'))
  await ready
  page.send('popup:activate', { text: 'Compare', source: 'selection', autoQuery: true })
  page.send('query:event', { type: 'start', requestId: 'test', model: 'Preview' })
  const append = async (delta) => {
    page.send('query:event', { type: 'delta', requestId: 'test', channel: 'text', delta })
    await painted()
  }

  await append('| Name | Client | Server | Version | Response | Platform |\n|---|---|---|---|---|---|\n| First | Component | Container | 10.2.0 | 150 ms | Mac |')
  const offset = await evaluate(`{
    const table = document.querySelector('table')
    table.scrollLeft = 60
    getSelection().selectAllChildren(table.querySelector('td'))
    table.scrollLeft
  }`)
  assert.ok(offset > 0)
  await append('\n| Second | Desktop | Service | 11.3.0 | 215 ms | Linux |')
  assert.equal(await evaluate('document.querySelector("table").scrollLeft'), offset)
  assert.equal(await evaluate('String(getSelection())'), 'First')

  await append('\n\nCompare **latency')
  await evaluate("{ const first = document.querySelector('p').firstChild; getSelection().setBaseAndExtent(first, 0, first, 7) }")
  await append('** first.\n\n```type')
  assert.equal(await evaluate('String(getSelection())'), 'Compare')
  await append('script\nconst delay = 150;\n```\n\n<pre>plain</pre>')
  assert.equal(await evaluate("document.querySelector('.at-code-bar span').textContent"), 'typescript')
  const copies = []
  ipcMain.handle('popup:copy', (_, value) => { copies.push(value) })
  await evaluate("document.querySelectorAll('.at-code-copy').forEach(b => b.click())")
  assert.deepEqual(copies, ['const delay = 150;', 'plain'])
  const sentence = 'Half is $\\frac{1}{2}$.'
  await append('\n\n' + sentence)
  const copySelection = (selector) => evaluate(`{
    const node = document.querySelector('${selector}')
    if (node.matches('blockquote')) {
      getSelection().setBaseAndExtent(node.firstElementChild, 0, node.lastElementChild, node.lastElementChild.childNodes.length)
    } else getSelection().selectAllChildren(node)
    const data = new DataTransfer()
    const native = node.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }))
    const html = data.getData('text/html')
    ;[native, data.getData('text/plain'), html.includes('<math'), html.includes('<blockquote>')]
  }`)
  assert.deepEqual(await copySelection('p:last-child'), [false, sentence, true, false])
  assert.deepEqual(await copySelection('mn'), [true, '', false, false])
  assert.equal(await evaluate('String(getSelection())'), '1')

  await append('\n\n> See $x^2$.\n>\n> ## Result')
  assert.deepEqual(await copySelection('blockquote'), [false, 'See $x^2$.\n\nResult', true, true])

  const url = 'https://example.org/docs/getting-started-with-structured-output/intro/FAQ_(zh_Hans)'
  await append('\n\n' + url + '\n\nSee [guide](' + url)
  assert.equal(await evaluate("document.querySelectorAll('a').length"), 1)
  const height = await evaluate("document.querySelector('p:last-child').offsetHeight")
  await append(')')
  assert.equal(await evaluate("document.querySelector('p:last-child a').href"), url)
  assert.equal(await evaluate("document.querySelector('p:last-child').offsetHeight"), height)
  await append('\n\nSee [notes](' + url)
  page.send('query:event', { type: 'aborted', requestId: 'test' })
  await painted()
  assert.equal(await evaluate("document.querySelector('p:last-child').innerText"), 'See [notes](' + url)
  console.log('PASS streaming table, selection, formatting, code copy, TeX copy and split links')
  app.exit(0)
}).catch(error => {
  console.error(error)
  app.exit(1)
})
