/**
 * Client→Host RPC surface of the task panel (`taskBoard/*`).
 *
 * A plain `TypertRemoteService`: the api-gateway discovers `@Remote` methods by
 * reflecting over live services, so no typert codegen is needed. Wire endpoints
 * are `taskBoard/<method>` on the gateway's `/api` channel, already fenced by
 * the gateway's `trusted-host` authority.
 *
 * SRC dispatch derives wire field names from the METHOD PARAMETER NAMES, so
 * every parameter below must stay a plain identifier — no destructuring, no
 * defaults, no rest — and must not collide with a typert lookup parameter
 * (`session`, `agent`). Return values must be lossless JSON with no `undefined`
 * anywhere: the gateway refuses to encode it, so absence is always `null`.
 *
 * Every mutating method takes `expectedRevision`, the revision the panel's view
 * was built from. That is what turns "another session edited this board while
 * the drawer was open" from a silent overwrite into a conflict the UI reports.
 */
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { Context } from '@deepseek-ai/cordis'
import {
  createTask,
  deleteTask,
  moveTask,
  requireTask,
  summarize,
  updateTask,
  type BoardSummary,
  type UpdateTaskPatch,
} from './board.js'
import { BoardConflictError, TASK_PRIORITIES, TASK_STATUSES, type Task, type TaskPriority, type TaskStatus } from './types.js'
import { listOpenIssues, reconcile, stripAnchor, type SyncConfig } from './sync.js'
import type { StoreRegistry } from './workspace.js'

/** What the panel needs to know about sync without learning the credentials. */
export interface SyncStatusWire {
  enabled: boolean
  provider: string | null
  repo: string | null
}

/** One whole-board read. */
export interface BoardWire {
  revision: string
  path: string
  tasks: Task[]
  summary: BoardSummary
  sync: SyncStatusWire
  /** Non-null when the file exists but could not be parsed; the panel goes read-only. */
  error: string | null
}

/** One importable remote issue. */
export interface ImportCandidateWire {
  number: number
  title: string
  url: string
  body: string
  labels: string[]
}

function coerceStatus(value: unknown): TaskStatus | undefined {
  return TASK_STATUSES.includes(value as TaskStatus) ? value as TaskStatus : undefined
}

function coercePriority(value: unknown): TaskPriority | undefined {
  return TASK_PRIORITIES.includes(value as TaskPriority) ? value as TaskPriority : undefined
}

/**
 * Read a patch off the wire.
 *
 * An absent key means "leave it alone" and must stay absent, so this builds the
 * patch key by key instead of spreading — a spread would turn every unsent
 * field into an explicit `undefined` and, worse, an explicit `null` assignee
 * into an accidental clear.
 */
function coercePatch(raw: unknown): UpdateTaskPatch {
  const patch: UpdateTaskPatch = {}
  if (typeof raw !== 'object' || raw === null) return patch
  const source = raw as Record<string, unknown>
  if (typeof source['title'] === 'string') patch.title = source['title']
  const status = coerceStatus(source['status'])
  if (status !== undefined) patch.status = status
  const priority = coercePriority(source['priority'])
  if (priority !== undefined) patch.priority = priority
  if (Array.isArray(source['tags'])) {
    patch.tags = source['tags'].filter((tag): tag is string => typeof tag === 'string')
  }
  if ('assignee' in source) {
    const assignee = source['assignee']
    patch.assignee = typeof assignee === 'string' && assignee !== '' ? assignee : null
  }
  if (typeof source['notes'] === 'string') patch.notes = source['notes']
  return patch
}

/** `ctx.taskBoard` — the panel's own remote service. */
export class TaskBoardRemote extends TypertRemoteService {
  constructor(
    ctx: Context,
    private readonly stores: StoreRegistry,
    private readonly sync: SyncConfig,
  ) {
    super(ctx, 'taskBoard')
  }

  private syncStatus(): SyncStatusWire {
    return this.sync.enabled
      ? { enabled: true, provider: this.sync.provider, repo: this.sync.repo }
      : { enabled: false, provider: null, repo: null }
  }

  /**
   * The whole board for this session's workspace.
   *
   * A corrupt file comes back as `error` with an empty task list rather than a
   * thrown RPC: the panel must be able to tell the user what is wrong with
   * their file, and it must not offer edits that would overwrite it.
   */
  @Remote
  async board(sessionId: string): Promise<BoardWire> {
    const store = this.stores.require(sessionId)
    try {
      const snapshot = await store.read()
      return {
        revision: snapshot.revision,
        path: store.filePath,
        tasks: snapshot.board.tasks,
        summary: summarize(snapshot.board),
        sync: this.syncStatus(),
        error: null,
      }
    } catch (error) {
      return {
        revision: '',
        path: store.filePath,
        tasks: [],
        summary: { todo: 0, doing: 0, blocked: 0, done: 0, total: 0 },
        sync: this.syncStatus(),
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  /**
   * The current revision only.
   *
   * The panel polls this while it is open so an edit made in another session
   * shows up without the user reloading. It re-hashes a small file already in
   * the page cache, which is why polling here is affordable where shipping the
   * whole board every few seconds would not be.
   */
  @Remote
  async revision(sessionId: string): Promise<string> {
    return this.stores.require(sessionId).revision()
  }

  @Remote
  async create(sessionId: string, expectedRevision: string, input: unknown): Promise<BoardWire> {
    const source = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
    const title = typeof source['title'] === 'string' ? source['title'] : ''
    const patch = coercePatch(input)
    return this.write(sessionId, expectedRevision, (board) => {
      createTask(board, {
        title,
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
        ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
        ...(patch.assignee !== undefined ? { assignee: patch.assignee } : {}),
        ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
      }, { origin: 'user', sessionId })
    })
  }

  @Remote
  async update(sessionId: string, expectedRevision: string, taskId: string, patch: unknown): Promise<BoardWire> {
    const coerced = coercePatch(patch)
    return this.write(sessionId, expectedRevision, (board) => {
      updateTask(board, taskId, coerced)
    })
  }

  /** Drag-and-drop: land `taskId` in `status`, above `beforeId` (`''` = bottom). */
  @Remote
  async move(
    sessionId: string,
    expectedRevision: string,
    taskId: string,
    status: string,
    beforeId: string,
  ): Promise<BoardWire> {
    const target = coerceStatus(status)
    if (target === undefined) throw new Error(`unknown status ${status}`)
    return this.write(sessionId, expectedRevision, (board) => {
      moveTask(board, taskId, target, beforeId === '' ? null : beforeId)
    })
  }

  @Remote
  async remove(sessionId: string, expectedRevision: string, taskId: string): Promise<BoardWire> {
    return this.write(sessionId, expectedRevision, (board) => {
      deleteTask(board, taskId)
    })
  }

  /**
   * Reconcile one task with its issue, creating the issue when unbound.
   *
   * Sync is deliberately absent from the model's tool set and lives only here:
   * pushing to a team's tracker is an act with an audience, and it stays a
   * human decision.
   */
  @Remote
  async syncTask(sessionId: string, taskId: string): Promise<BoardWire> {
    if (!this.sync.enabled) throw new Error('issue sync is disabled in this plugin configuration')
    const store = this.stores.require(sessionId)
    const snapshot = await store.read()
    const task = requireTask(snapshot.board, taskId)
    const outcome = await reconcile(this.sync, task)
    const now = new Date().toISOString()
    await store.mutate((board) => {
      const live = requireTask(board, taskId)
      if (outcome.patch !== undefined) updateTask(board, taskId, outcome.patch)
      live.remote = {
        provider: this.sync.provider,
        repo: this.sync.repo,
        number: outcome.issue.number,
        url: outcome.issue.url,
        syncedAt: now,
        remoteUpdatedAt: outcome.issue.updatedAt,
      }
    })
    return this.board(sessionId)
  }

  /** Drop the binding without touching the remote issue. */
  @Remote
  async unlink(sessionId: string, expectedRevision: string, taskId: string): Promise<BoardWire> {
    return this.write(sessionId, expectedRevision, (board) => {
      requireTask(board, taskId).remote = null
    })
  }

  /** Open issues of the configured project that are not on the board yet. */
  @Remote
  async importable(sessionId: string, limit: number): Promise<ImportCandidateWire[]> {
    if (!this.sync.enabled) return []
    const store = this.stores.require(sessionId)
    const snapshot = await store.read()
    const bound = new Set(
      snapshot.board.tasks
        .filter((task) => task.remote !== null)
        .map((task) => `${(task.remote as NonNullable<Task['remote']>).number}`),
    )
    const cap = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 100) : 30
    const issues = await listOpenIssues(this.sync, cap)
    return issues
      .filter((issue) => !bound.has(`${issue.number}`))
      .map((issue) => ({
        number: issue.number,
        title: issue.title,
        url: issue.url,
        body: stripAnchor(issue.body),
        labels: issue.labels,
      }))
  }

  /** Create bound tasks for the selected issue numbers. */
  @Remote
  async importIssues(sessionId: string, expectedRevision: string, numbers: unknown): Promise<BoardWire> {
    if (!this.sync.enabled) throw new Error('issue sync is disabled in this plugin configuration')
    const wanted = new Set(
      (Array.isArray(numbers) ? numbers : []).filter((value): value is number => typeof value === 'number'),
    )
    if (wanted.size === 0) return this.board(sessionId)
    const issues = (await listOpenIssues(this.sync, 100)).filter((issue) => wanted.has(issue.number))
    const now = new Date().toISOString()
    return this.write(sessionId, expectedRevision, (board) => {
      for (const issue of issues) {
        const task = createTask(board, {
          title: issue.title,
          notes: stripAnchor(issue.body),
          tags: issue.labels,
        }, { origin: 'user', sessionId })
        task.remote = {
          provider: this.sync.provider,
          repo: this.sync.repo,
          number: issue.number,
          url: issue.url,
          syncedAt: now,
          remoteUpdatedAt: issue.updatedAt,
        }
      }
    })
  }

  /**
   * Run one mutation and answer with the resulting board.
   *
   * Returning the whole board rather than the changed row keeps the panel from
   * ever holding a half-applied view, and it makes the new revision available
   * for the next write without an extra round trip. The board is small enough
   * that the simplicity is worth more than the bytes.
   */
  private async write(
    sessionId: string,
    expectedRevision: string,
    apply: (board: import('./types.js').BoardFile) => void,
  ): Promise<BoardWire> {
    const store = this.stores.require(sessionId)
    try {
      const snapshot = await store.mutate(apply, expectedRevision === '' ? undefined : expectedRevision)
      return {
        revision: snapshot.revision,
        path: store.filePath,
        tasks: snapshot.board.tasks,
        summary: summarize(snapshot.board),
        sync: this.syncStatus(),
        error: null,
      }
    } catch (error) {
      if (error instanceof BoardConflictError) {
        // Hand the panel the board it should have been editing, flagged.
        const fresh = await this.board(sessionId)
        return { ...fresh, error: 'conflict' }
      }
      throw error
    }
  }
}
