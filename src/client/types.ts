/**
 * Structural mirrors of the DSH client runtime pieces this bundle touches, plus
 * the wire shapes `taskBoard/*` returns.
 *
 * A third-party plugin resolves outside the harness monorepo, so upstream's
 * `declare module` augmentations never reach this Context, and the host's
 * `src/types.ts` cannot be imported (the two halves compile against different
 * libs). Everything below restates only the exact shapes used here; drift stays
 * contained to this file. No Node types may appear — this graph is browser-only.
 */

export type TaskStatus = 'todo' | 'doing' | 'blocked' | 'done'
export type TaskPriority = 'P0' | 'P1' | 'P2' | 'P3'

/** Column order, left to right. Also the order the keyboard shortcuts 1-4 use. */
export const STATUSES: readonly TaskStatus[] = ['todo', 'doing', 'blocked', 'done']
export const PRIORITIES: readonly TaskPriority[] = ['P0', 'P1', 'P2', 'P3']

/** A task's binding to one remote issue. */
export interface TaskRemote {
  provider: 'github' | 'gitlab'
  repo: string
  number: number
  url: string
  syncedAt: string
  remoteUpdatedAt: string | null
}

export interface Task {
  id: string
  title: string
  status: TaskStatus
  priority: TaskPriority
  tags: string[]
  assignee: string | null
  notes: string
  order: number
  createdAt: string
  updatedAt: string
  doneAt: string | null
  createdBy: 'user' | 'ai'
  sessionId: string | null
  remote: TaskRemote | null
}

export interface BoardSummary {
  todo: number
  doing: number
  blocked: number
  done: number
  total: number
}

export interface SyncStatus {
  enabled: boolean
  provider: string | null
  repo: string | null
}

/** One whole-board read, as `taskBoard/board` returns it. */
export interface BoardView {
  revision: string
  path: string
  tasks: Task[]
  summary: BoardSummary
  sync: SyncStatus
  /** `'conflict'` after a rejected write; any other string is a file-level problem. */
  error: string | null
}

export interface ImportCandidate {
  number: number
  title: string
  url: string
  body: string
  labels: string[]
}

/** Fields a create/update call may carry. Absent keys are left untouched. */
export interface TaskPatch {
  title?: string
  status?: TaskStatus
  priority?: TaskPriority
  tags?: string[]
  assignee?: string | null
  notes?: string
}

/** RPC result envelope produced by the api-gateway. */
export type RpcResult<T> =
  | { ok: true, value: T }
  | { ok: false, error: { code?: string, message?: string } }

/** The connection service face: only the generic unary RPC caller is used. */
export interface ConnectionService {
  rpc: {
    call(channel: string, endpoint: string, payload: unknown, signal?: AbortSignal): Promise<unknown>
  }
}

/** Registration options accepted by `ctx.slots.register` (subset). */
export interface SlotRegisterOptions {
  name: string
  id?: string
  order?: number
  label?: string | (() => string)
}

/** The client slots registry face. */
export interface SlotsService {
  register(options: SlotRegisterOptions, component: unknown): () => void
  /** Runs the callback for each declaration lifetime of a slot. */
  inject(key: string, callback: () => () => void): () => void
}

/** The client cordis context this bundle needs. */
export interface Context {
  slots: SlotsService
  connection: ConnectionService
}

/** Props the runtime hands a `conversation.view` entry (session scope). */
export interface ViewProps {
  sessionId: string
}
