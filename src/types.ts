/**
 * The task board's durable shape — the one place the data model is defined.
 *
 * This file is the contract between the store, the model tools, the RPC surface
 * and (mirrored, not imported) the browser bundle. The client cannot import from
 * here because the two halves compile against different libs, so `src/client/
 * types.ts` restates the subset it renders; keep the two in step deliberately.
 */

/** Where a task sits in the flow. Four columns is a deliberate ceiling — see docs/DESIGN-0.1.0.md §3.2. */
export const TASK_STATUSES = ['todo', 'doing', 'blocked', 'done'] as const
export type TaskStatus = (typeof TASK_STATUSES)[number]

/** Urgency, rendered as the card's colour bar. */
export const TASK_PRIORITIES = ['P0', 'P1', 'P2', 'P3'] as const
export type TaskPriority = (typeof TASK_PRIORITIES)[number]

/** Who put the task on the board. */
export type TaskOrigin = 'user' | 'ai'

/** Supported issue trackers. */
export const SYNC_PROVIDERS = ['github', 'gitlab'] as const
export type SyncProvider = (typeof SYNC_PROVIDERS)[number]

/** A task's binding to one remote issue. Absent (`null`) until the user pushes it. */
export interface TaskRemote {
  provider: SyncProvider
  /** `owner/repo` for GitHub; the project path or numeric id for GitLab. */
  repo: string
  /** Issue number (GitHub) or issue iid (GitLab). */
  number: number
  url: string
  /** When this plugin last reconciled the pair. */
  syncedAt: string
  /** The remote's own `updated_at` at that moment, for conflict detection. */
  remoteUpdatedAt: string | null
}

/** One task. Every timestamp is an ISO-8601 string in UTC. */
export interface Task {
  id: string
  title: string
  status: TaskStatus
  priority: TaskPriority
  tags: string[]
  assignee: string | null
  /** Free-form markdown body. */
  notes: string
  /** Sparse rank inside a column, so a drag rewrites one card instead of the list. */
  order: number
  createdAt: string
  updatedAt: string
  doneAt: string | null
  createdBy: TaskOrigin
  /** The session that created it, so the UI can offer a jump back. `null` when unknown. */
  sessionId: string | null
  remote: TaskRemote | null
}

/** The on-disk document. */
export interface BoardFile {
  version: 1
  nextId: number
  updatedAt: string
  tasks: Task[]
}

/** Current schema version; bump only with a migration in `store.ts`. */
export const BOARD_VERSION = 1

/**
 * A board plus the revision it was read at.
 *
 * The revision is an opaque token derived from the file's bytes. Every write
 * carries the revision it is based on, so a second writer that raced in between
 * is rejected instead of silently overwritten.
 */
export interface BoardSnapshot {
  board: BoardFile
  revision: string
}

/** Thrown when a write is based on a revision that is no longer current. */
export class BoardConflictError extends Error {
  readonly code = 'conflict'
  constructor(readonly currentRevision: string) {
    super('the task board changed since it was read; reload and retry')
    this.name = 'BoardConflictError'
  }
}

/** Thrown when the file exists but is not a board this version understands. */
export class BoardCorruptError extends Error {
  readonly code = 'corrupt'
  constructor(readonly detail: string) {
    super(`.dsh/tasks.json is not a readable task board: ${detail}`)
    this.name = 'BoardCorruptError'
  }
}

/** An empty board, used when the file does not exist yet. */
export function emptyBoard(now: string): BoardFile {
  return { version: BOARD_VERSION, nextId: 1, updatedAt: now, tasks: [] }
}

/** Column ordering used by every projection (board columns, list view, counts). */
export function compareTasks(a: Task, b: Task): number {
  if (a.order !== b.order) return a.order - b.order
  return a.id.localeCompare(b.id)
}
