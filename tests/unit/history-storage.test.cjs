const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { loadSource } = require('./load-source.cjs')

const { HistoryStore } = loadSource('src/main/services/history.ts')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'askthis-history-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const first = { id: 'one', sessionId: 's1', ts: 1, source: 'manual', question: 'Q1', answer: 'A1', model: 'local' }
const second = { ...first, id: 'two', sessionId: 's2', ts: 2, question: 'Q2' }

for (const [operation, mutate] of Object.entries({
  add: (history) => history.add(second, 1),
  update: (history) => history.upsertBySession({ ...first, id: 'changed', answer: 'new' }, 2),
  delete: (history) => history.remove(first.id),
  batchDelete: (history) => history.removeMany([first.id, second.id]),
  clear: (history) => history.clear()
})) {
  test(`failed history ${operation} keeps the last saved state and publishes no change`, (t) => {
    const dir = tempDir(t)
    new HistoryStore(dir).add(first, 1)
    const { HistoryStore: FailingStore } = loadSource('src/main/services/history.ts', {
      'node:fs': { ...fs, renameSync() { throw new Error('disk full') } }
    })
    const history = new FailingStore(dir)
    let changes = 0
    history.onChange(() => changes++)
    assert.throws(() => mutate(history), /disk full/)
    assert.equal(changes, 0)
    assert.deepEqual(Array.from(history.list(), row => ({ ...row })), [first])
    assert.deepEqual(Array.from(new HistoryStore(dir).list(), row => ({ ...row })), [first])
    assert.deepEqual(fs.readdirSync(dir), ['history.json'])
  })
}

test('history publishes the durable state on each successful mutation', (t) => {
  const dir = tempDir(t)
  const history = new HistoryStore(dir)
  const changes = []
  history.onChange(() => {
    const rows = Array.from(history.list(), row => ({ ...row }))
    assert.deepEqual(rows, Array.from(new HistoryStore(dir).list(), row => ({ ...row })))
    changes.push(rows.map(row => row.id))
  })
  history.add(first, 1)
  history.upsertBySession(second, 2)
  history.upsertBySession({ ...first, id: 'changed', answer: 'new' }, 2)
  assert.equal(history.list()[0].answer, 'new')
  assert.equal(history.remove('missing'), false)
  assert.equal(history.remove('one'), true)
  history.clear()
  assert.deepEqual(changes, [['one'], ['two', 'one'], ['one', 'two'], ['two'], []])
})

test('a temporary read failure cannot turn a new answer into a replacement for existing history', (t) => {
  const dir = tempDir(t)
  const file = path.join(dir, 'history.json')
  fs.writeFileSync(file, JSON.stringify([first]))
  let readable = false
  const { HistoryStore } = loadSource('src/main/services/history.ts', {
    'node:fs': { ...fs, readFileSync(...args) {
      if (!readable) throw Object.assign(new Error('temporarily unavailable'), { code: 'EIO' })
      return fs.readFileSync(...args)
    } }
  })
  const history = new HistoryStore(dir)
  assert.throws(() => history.upsertBySession(second, 2), /temporarily unavailable/)
  assert.throws(() => history.list(), /temporarily unavailable/)
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), [first])
  readable = true
  assert.equal(history.list()[0].id, first.id)
  history.upsertBySession(second, 2)
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), [second, first])
})

test('invalid JSON is preserved on automatic saves and can be explicitly cleared', (t) => {
  const dir = tempDir(t)
  const file = path.join(dir, 'history.json')
  const truncated = JSON.stringify([first]).slice(0, -2)
  fs.writeFileSync(file, truncated)
  const history = new HistoryStore(dir)
  assert.throws(() => history.list(), /Invalid history.json/)
  assert.throws(() => history.upsertBySession(second, 2), /Invalid history.json/)
  assert.throws(() => history.removeMany([first.id]), /Invalid history.json/)
  assert.equal(fs.readFileSync(file, 'utf8'), truncated)
  history.clear()
  assert.equal(new HistoryStore(dir).list().length, 0)
})

test('batch delete commits once and ignores duplicate or missing IDs', (t) => {
  const dir = tempDir(t)
  const file = path.join(dir, 'history.json')
  const keep = { ...first, id: 'keep' }
  fs.writeFileSync(file, JSON.stringify([second, keep, first]))
  let writes = 0
  const { HistoryStore } = loadSource('src/main/services/history.ts', {
    'node:fs': { ...fs, renameSync(...args) {
      writes++
      fs.renameSync(...args)
    } }
  })
  const history = new HistoryStore(dir)
  let changes = 0
  history.onChange(() => {
    changes++
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), [keep])
    assert.deepEqual(Array.from(history.list(), row => row.id), ['keep'])
  })
  assert.deepEqual([...history.removeMany(['one', 'missing', 'two', 'one'])], ['two', 'one'])
  assert.deepEqual([...history.removeMany(['two'])], [])
  assert.deepEqual([...history.removeMany([])], [])
  assert.equal(changes, 1)
  assert.equal(writes, 1)
})
