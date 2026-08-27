/**
 * Composition smoke test for the built host half.
 *
 * This loads `lib/index.js` exactly as the harness would and runs `apply()`
 * against a stub context, so a broken export shape, a schema that throws at
 * construction, or a tool that fails to register is caught here rather than at
 * the next DSH start. It is not a substitute for running the real product path
 * — it proves the module composes, not that the tab renders.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const plugin = await import('../lib/index.js')
const { Context } = await import('@deepseek-ai/cordis')

/**
 * A real Cordis root with only the three services this plugin consumes.
 *
 * Using the real container rather than a hand-rolled object is what makes this
 * a composition test: `ctx.get()` semantics, service publication and the
 * remote service's own registration all behave as they do in the harness.
 */
function stubContext(workspaceRoot, options = {}) {
  const registered = []
  const ctx = new Context()
  ctx.provide('tools', { register: (definition) => { registered.push(definition); return () => {} } }, true)
  ctx.provide('sandboxPolicy', { workspaceRoot, resolve: () => ({ workspaceRoot }) }, true)
  // Live sessions resolve to a session object; `knownSessions: []` models a
  // caller naming a session the harness does not have.
  const known = options.knownSessions
  ctx.provide('sessions', {
    get: (id) => (known === undefined || known.includes(id) ? { id } : undefined),
  }, true)
  return { registered, ctx }
}

test('the built module exports the shape the loader expects', () => {
  assert.equal(plugin.name, 'task-board')
  assert.deepEqual(plugin.inject, ['tools'])
  assert.equal(typeof plugin.apply, 'function')
  // A schemastery schema is a callable validator, not a plain object.
  assert.equal(typeof plugin.Config, 'function')
})

test('the config schema supplies its documented defaults', () => {
  const resolved = new plugin.Config({})
  assert.equal(resolved.storePath, '.dsh/tasks.json')
})

test('apply registers exactly the five task tools', async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-task-board-apply-'))
  const { ctx, registered } = stubContext(workspaceRoot)
  plugin.apply(ctx, new plugin.Config({}))
  const names = registered.map((definition) => definition.name).sort()
  assert.deepEqual(names, ['task_create', 'task_delete', 'task_get', 'task_list', 'task_update'])
  for (const definition of registered) {
    assert.equal(typeof definition.execute, 'function', `${definition.name} needs an execute`)
    assert.ok(typeof definition.description === 'string' && definition.description.length > 40)
  }
})

test('the tools read and write the workspace board end to end', async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-task-board-tools-'))
  const { ctx, registered } = stubContext(workspaceRoot)
  plugin.apply(ctx, new plugin.Config({}))
  const tool = (name) => registered.find((definition) => definition.name === name)
  const exec = { agent: { id: 'sess-1' } }

  const created = await tool('task_create').execute(
    { title: 'wire the panel', priority: 'P1', tags: ['ui'] },
    exec,
  )
  assert.equal(created.id, 'T-1')
  assert.equal(created.priority, 'P1')
  assert.equal(created.createdBy, 'ai', 'a task the model creates must be marked as such')

  // A second, independent "session" must see the same board: that is the point.
  const other = stubContext(workspaceRoot)
  plugin.apply(other.ctx, new plugin.Config({}))
  const listed = await other.registered.find((d) => d.name === 'task_list')
    .execute({}, { agent: { id: 'sess-2' } })
  assert.equal(listed.tasks.length, 1)
  assert.equal(listed.tasks[0].title, 'wire the panel')
  assert.equal(listed.summary.todo, 1)
  assert.ok(listed.path.includes('tasks.json'))

  await tool('task_update').execute({ id: 'T-1', status: 'done' }, exec)
  const got = await tool('task_get').execute({ id: 'T-1' }, exec)
  assert.equal(got.status, 'done')
  assert.ok(got.doneAt !== null)

  await tool('task_delete').execute({ id: 'T-1' }, exec)
  const empty = await tool('task_list').execute({}, exec)
  assert.equal(empty.tasks.length, 0)
})

test('a filtered list respects status and query', async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-task-board-filter-'))
  const { ctx, registered } = stubContext(workspaceRoot)
  plugin.apply(ctx, new plugin.Config({}))
  const tool = (name) => registered.find((definition) => definition.name === name)
  const exec = { agent: { id: 's' } }
  await tool('task_create').execute({ title: 'alpha', status: 'doing' }, exec)
  await tool('task_create').execute({ title: 'beta' }, exec)

  const doing = await tool('task_list').execute({ status: 'doing' }, exec)
  assert.deepEqual(doing.tasks.map((row) => row.title), ['alpha'])
  const query = await tool('task_list').execute({ query: 'BET' }, exec)
  assert.deepEqual(query.tasks.map((row) => row.title), ['beta'])
})

test('a caller naming an unknown session is refused, not silently redirected', async () => {
  // Regression: this used to fall through to sandboxPolicy's DEPLOYMENT root.
  // Observed live against a packaged install, that root is the application
  // directory — a real RPC answered with
  // `C:\Program Files\DSH Desktop\.dsh\tasks.json`. Writing a workspace's
  // tasks there is the worst kind of wrong: the board reads empty, the work
  // looks lost, and nothing raises an error.
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-task-board-unknown-'))
  const { ctx, registered } = stubContext(workspaceRoot, { knownSessions: ['real'] })
  plugin.apply(ctx, new plugin.Config({}))
  const tool = (name) => registered.find((definition) => definition.name === name)

  await assert.rejects(
    () => tool('task_list').execute({}, { agent: { id: 'ghost' } }),
    (error) => {
      assert.match(error.message, /which workspace/i)
      assert.match(error.message, /ghost/)
      return true
    },
  )

  // The known session still resolves normally.
  const ok = await tool('task_list').execute({}, { agent: { id: 'real' } })
  assert.equal(ok.tasks.length, 0)
  assert.ok(ok.path.startsWith(workspaceRoot))
})
