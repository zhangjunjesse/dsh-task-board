/**
 * Evidence for the storage guarantees in docs/DESIGN-0.1.0.md §3.3.
 *
 * These run against the built `lib/`, i.e. the same modules the harness loads,
 * so a passing run is evidence about the shipped artifact and not only about
 * the TypeScript source.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { TaskStore, parseBoard, orderBetween, nextOrderIn } from '../lib/store.js'
import { BoardConflictError, BoardCorruptError } from '../lib/types.js'
import { createTask } from '../lib/board.js'

async function scratch() {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-task-board-'))
  return new TaskStore(join(dir, '.dsh', 'tasks.json'))
}

test('a missing file reads as an empty board rather than an error', async () => {
  const store = await scratch()
  const snapshot = await store.read()
  assert.equal(snapshot.board.tasks.length, 0)
  assert.equal(snapshot.revision, '')
})

test('the first write creates the directory and the file lands whole', async () => {
  const store = await scratch()
  await store.mutate((board) => {
    createTask(board, { title: 'first' }, { origin: 'user', sessionId: 's1' })
  })
  const text = await readFile(store.filePath, 'utf8')
  const parsed = JSON.parse(text)
  assert.equal(parsed.tasks.length, 1)
  assert.equal(parsed.tasks[0].title, 'first')
  assert.equal(parsed.tasks[0].id, 'T-1')
})

test('a write based on a stale revision is rejected instead of overwriting', async () => {
  const store = await scratch()
  const base = await store.mutate((board) => {
    createTask(board, { title: 'base' }, { origin: 'user', sessionId: 's1' })
  })

  // Session A writes, moving the board forward.
  await store.mutate((board) => {
    createTask(board, { title: 'from session A' }, { origin: 'user', sessionId: 'A' })
  }, base.revision)

  // Session B still holds the pre-A revision. Its write must fail, not win.
  await assert.rejects(
    () => store.mutate((board) => {
      createTask(board, { title: 'from session B' }, { origin: 'user', sessionId: 'B' })
    }, base.revision),
    (error) => {
      assert.ok(error instanceof BoardConflictError)
      assert.notEqual(error.currentRevision, base.revision)
      return true
    },
  )

  // A's work survived and B's did not land.
  const after = await store.read()
  const titles = after.board.tasks.map((task) => task.title)
  assert.deepEqual(titles, ['base', 'from session A'])
})

test('a write with no expected revision accepts whatever is on disk', async () => {
  const store = await scratch()
  await store.mutate((board) => {
    createTask(board, { title: 'one' }, { origin: 'ai', sessionId: null })
  })
  await store.mutate((board) => {
    createTask(board, { title: 'two' }, { origin: 'ai', sessionId: null })
  })
  const after = await store.read()
  assert.equal(after.board.tasks.length, 2)
})

test('concurrent in-process writers are serialised, so no update is lost', async () => {
  const store = await scratch()
  await Promise.all(Array.from({ length: 12 }, (_, index) =>
    store.mutate((board) => {
      createTask(board, { title: `task ${index}` }, { origin: 'ai', sessionId: null })
    })))
  const after = await store.read()
  assert.equal(after.board.tasks.length, 12)
  // Ids must still be unique despite the interleaving.
  assert.equal(new Set(after.board.tasks.map((task) => task.id)).size, 12)
})

test('a failed write does not poison the queue for later writers', async () => {
  const store = await scratch()
  await assert.rejects(() => store.mutate(() => { throw new Error('boom') }))
  const snapshot = await store.mutate((board) => {
    createTask(board, { title: 'after the failure' }, { origin: 'user', sessionId: null })
  })
  assert.equal(snapshot.board.tasks.length, 1)
})

test('a hand-edited file keeps its usable rows and drops the unusable ones', () => {
  const board = parseBoard(JSON.stringify({
    version: 1,
    tasks: [
      { id: 'T-1', title: 'kept', status: 'nonsense', priority: 'P9', tags: ['a', 'a', ''], extra: 1 },
      { id: 'T-2' },                                  // no title: unaddressable
      { title: 'no id' },                             // no id: unaddressable
      'garbage',
      { id: 'T-7', title: 'also kept', status: 'done' },
    ],
  }))
  assert.deepEqual(board.tasks.map((task) => task.id), ['T-1', 'T-7'])
  assert.equal(board.tasks[0].status, 'todo')     // unknown status degrades
  assert.equal(board.tasks[0].priority, 'P2')     // unknown priority degrades
  assert.deepEqual(board.tasks[0].tags, ['a'])    // deduped, empties dropped
  assert.ok(board.tasks[1].doneAt !== null)       // a done task always has a completion stamp
})

test('nextId never collides with an id already in a hand-edited file', () => {
  const board = parseBoard(JSON.stringify({ version: 1, nextId: 2, tasks: [{ id: 'T-40', title: 'x' }] }))
  assert.equal(board.nextId, 41)
})

test('an unparsable or future-versioned file raises rather than being overwritten', async () => {
  assert.throws(() => parseBoard('{not json'), BoardCorruptError)
  assert.throws(() => parseBoard('[]'), BoardCorruptError)
  assert.throws(() => parseBoard(JSON.stringify({ version: 99, tasks: [] })), BoardCorruptError)

  const store = await scratch()
  await mkdir(join(store.filePath, '..'), { recursive: true })
  await writeFile(store.filePath, '{ broken', 'utf8')
  await assert.rejects(() => store.read(), BoardCorruptError)
  // The bad bytes are still there: nothing clobbered the user's file.
  assert.equal(await readFile(store.filePath, 'utf8'), '{ broken')
})

test('ranking inserts between neighbours without renumbering', () => {
  assert.equal(orderBetween(null, null), 1000)
  assert.equal(orderBetween(1000, null), 2000)
  assert.equal(orderBetween(null, 1000), 0)
  assert.equal(orderBetween(1000, 2000), 1500)
  // Exhausted gap: still strictly greater than the upper neighbour.
  assert.ok(orderBetween(1000, 1000) > 1000)
})

test('nextOrderIn only considers the target column', () => {
  const tasks = [
    { status: 'todo', order: 5000 },
    { status: 'doing', order: 1000 },
  ]
  assert.equal(nextOrderIn(tasks, 'doing'), 2000)
  assert.equal(nextOrderIn(tasks, 'done'), 1000)
})

test('the store path resolves relative to the workspace and honours an absolute override', () => {
  const relative = TaskStore.pathFor(join('/ws'), undefined)
  assert.ok(relative.endsWith(join('.dsh', 'tasks.json')))
  assert.ok(relative.startsWith(join('/ws')))
  const absolute = TaskStore.pathFor('/ws', join('/shared', 'board.json'))
  assert.equal(absolute, join('/shared', 'board.json'))
})
