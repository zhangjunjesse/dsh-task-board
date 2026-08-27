/**
 * Evidence for the board rules the tools and the panel both depend on.
 *
 * These are the invariants a user would notice if they broke: a finished task
 * that claims no completion time, a reopened task that still claims one, a
 * dragged card that lands in the wrong place, a filter that matches the wrong
 * rows.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  createTask,
  deleteTask,
  columnTasks,
  filterTasks,
  moveTask,
  requireTask,
  summarize,
  updateTask,
  TaskNotFoundError,
} from '../lib/board.js'
import { emptyBoard } from '../lib/types.js'

function board(...titles) {
  const doc = emptyBoard(new Date().toISOString())
  for (const title of titles) createTask(doc, { title }, { origin: 'user', sessionId: 's1' })
  return doc
}

test('a new task lands in todo at P2 with an ai/user provenance stamp', () => {
  const doc = emptyBoard(new Date().toISOString())
  const task = createTask(doc, { title: '  trim me  ' }, { origin: 'ai', sessionId: 'sess-9' })
  assert.equal(task.id, 'T-1')
  assert.equal(task.title, 'trim me')
  assert.equal(task.status, 'todo')
  assert.equal(task.priority, 'P2')
  assert.equal(task.createdBy, 'ai')
  assert.equal(task.sessionId, 'sess-9')
  assert.equal(task.remote, null)
  assert.equal(doc.nextId, 2)
})

test('a task created straight into done is stamped as finished', () => {
  const doc = emptyBoard(new Date().toISOString())
  const task = createTask(doc, { title: 'already done', status: 'done' }, { origin: 'user', sessionId: null })
  assert.ok(task.doneAt !== null)
})

test('an empty title is refused on create and on update', () => {
  const doc = board('real')
  assert.throws(() => createTask(doc, { title: '   ' }, { origin: 'user', sessionId: null }))
  assert.throws(() => updateTask(doc, 'T-1', { title: '  ' }))
  assert.equal(requireTask(doc, 'T-1').title, 'real')
})

test('finishing stamps doneAt and reopening clears it', () => {
  const doc = board('ship it')
  const done = updateTask(doc, 'T-1', { status: 'done' })
  assert.ok(done.doneAt !== null)
  const reopened = updateTask(doc, 'T-1', { status: 'doing' })
  assert.equal(reopened.doneAt, null, 'a reopened task must not still claim a completion time')
})

test('a status change re-ranks the card to the bottom of its new column', () => {
  const doc = board('a', 'b', 'c')
  updateTask(doc, 'T-1', { status: 'doing' })
  updateTask(doc, 'T-2', { status: 'doing' })
  assert.deepEqual(columnTasks(doc, 'doing').map((task) => task.id), ['T-1', 'T-2'])
})

test('an omitted field is left alone; an empty assignee clears it', () => {
  const doc = board('x')
  updateTask(doc, 'T-1', { assignee: 'ann', tags: ['api'], notes: 'hello' })
  updateTask(doc, 'T-1', { priority: 'P0' })
  const task = requireTask(doc, 'T-1')
  assert.equal(task.assignee, 'ann')
  assert.deepEqual(task.tags, ['api'])
  assert.equal(task.notes, 'hello')
  assert.equal(task.priority, 'P0')
  updateTask(doc, 'T-1', { assignee: null })
  assert.equal(requireTask(doc, 'T-1').assignee, null)
})

test('tags are deduped and trimmed on update', () => {
  const doc = board('x')
  updateTask(doc, 'T-1', { tags: [' api ', 'api', '', 'ui'] })
  assert.deepEqual(requireTask(doc, 'T-1').tags, ['api', 'ui'])
})

test('a drag lands the card above the named neighbour', () => {
  const doc = board('a', 'b', 'c')
  moveTask(doc, 'T-3', 'todo', 'T-1')
  assert.deepEqual(columnTasks(doc, 'todo').map((task) => task.id), ['T-3', 'T-1', 'T-2'])
  moveTask(doc, 'T-3', 'todo', null)
  assert.deepEqual(columnTasks(doc, 'todo').map((task) => task.id), ['T-1', 'T-2', 'T-3'])
})

test('a cross-column drag changes status and completion together', () => {
  const doc = board('a', 'b')
  moveTask(doc, 'T-1', 'done', null)
  assert.equal(requireTask(doc, 'T-1').status, 'done')
  assert.ok(requireTask(doc, 'T-1').doneAt !== null)
  moveTask(doc, 'T-1', 'todo', null)
  assert.equal(requireTask(doc, 'T-1').doneAt, null)
})

test('an unknown id fails by name rather than silently doing nothing', () => {
  const doc = board('a')
  assert.throws(() => requireTask(doc, 'T-99'), TaskNotFoundError)
  assert.throws(() => updateTask(doc, 'T-99', { title: 'x' }), TaskNotFoundError)
  assert.throws(() => deleteTask(doc, 'T-99'), TaskNotFoundError)
})

test('filters compose, and the query searches title, notes and tags', () => {
  const doc = emptyBoard(new Date().toISOString())
  createTask(doc, { title: 'fix parser', tags: ['bug'], priority: 'P0' }, { origin: 'user', sessionId: null })
  createTask(doc, { title: 'write docs', notes: 'about the PARSER', tags: ['docs'] }, { origin: 'user', sessionId: null })
  createTask(doc, { title: 'unrelated', assignee: 'ann' }, { origin: 'user', sessionId: null })

  assert.deepEqual(filterTasks(doc, { query: 'parser' }).map((task) => task.id), ['T-1', 'T-2'])
  assert.deepEqual(filterTasks(doc, { tag: 'docs' }).map((task) => task.id), ['T-2'])
  assert.deepEqual(filterTasks(doc, { assignee: 'ann' }).map((task) => task.id), ['T-3'])
  assert.deepEqual(filterTasks(doc, { query: 'parser', tag: 'bug' }).map((task) => task.id), ['T-1'])
  assert.deepEqual(filterTasks(doc, { status: 'done' }), [])
})

test('the summary counts every column and the total', () => {
  const doc = board('a', 'b', 'c', 'd')
  updateTask(doc, 'T-2', { status: 'doing' })
  updateTask(doc, 'T-3', { status: 'blocked' })
  updateTask(doc, 'T-4', { status: 'done' })
  assert.deepEqual(summarize(doc), { todo: 1, doing: 1, blocked: 1, done: 1, total: 4 })
})

test('deleting returns the removed row so a caller can offer an undo', () => {
  const doc = board('a', 'b')
  const removed = deleteTask(doc, 'T-1')
  assert.equal(removed.title, 'a')
  assert.deepEqual(doc.tasks.map((task) => task.id), ['T-2'])
})
