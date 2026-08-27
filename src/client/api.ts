/**
 * Thin client over the plugin's own `taskBoard/*` remote methods.
 *
 * The api-gateway dispatches `/api/<namespace>/<method>` and requires the
 * payload to be exactly `{ args: { … } }`; it answers with `{ ok:true, value }`
 * or `{ ok:false, error }`, which is re-validated here rather than trusted.
 *
 * Every wire value is re-shaped through a whitelist before it reaches React: a
 * host newer than this bundle may add fields, and a malformed one must degrade
 * to a rendered fallback instead of throwing inside a component.
 */
import {
  PRIORITIES,
  STATUSES,
  type BoardSummary,
  type BoardView,
  type ConnectionService,
  type ImportCandidate,
  type RpcResult,
  type SyncStatus,
  type Task,
  type TaskPatch,
  type TaskPriority,
  type TaskRemote,
  type TaskStatus,
} from './types.js'

/** One wire failure, carrying the gateway's error code when it supplied one. */
export class TaskBoardApiError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'TaskBoardApiError'
  }
}

function isResult(value: unknown): value is RpcResult<unknown> {
  return typeof value === 'object' && value !== null && 'ok' in value
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function strOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function toStatus(value: unknown): TaskStatus {
  return STATUSES.includes(value as TaskStatus) ? value as TaskStatus : 'todo'
}

function toPriority(value: unknown): TaskPriority {
  return PRIORITIES.includes(value as TaskPriority) ? value as TaskPriority : 'P2'
}

function toRemote(value: unknown): TaskRemote | null {
  const raw = record(value)
  const provider = raw['provider']
  if (provider !== 'github' && provider !== 'gitlab') return null
  return {
    provider,
    repo: str(raw['repo']),
    number: num(raw['number']),
    url: str(raw['url']),
    syncedAt: str(raw['syncedAt']),
    remoteUpdatedAt: strOrNull(raw['remoteUpdatedAt']),
  }
}

function toTask(value: unknown): Task | null {
  const raw = record(value)
  const id = strOrNull(raw['id'])
  if (id === null) return null
  const created = str(raw['createdAt'])
  return {
    id,
    title: str(raw['title'], id),
    status: toStatus(raw['status']),
    priority: toPriority(raw['priority']),
    tags: strings(raw['tags']),
    assignee: strOrNull(raw['assignee']),
    notes: str(raw['notes']),
    order: num(raw['order']),
    createdAt: created,
    updatedAt: str(raw['updatedAt'], created),
    doneAt: strOrNull(raw['doneAt']),
    createdBy: raw['createdBy'] === 'ai' ? 'ai' : 'user',
    sessionId: strOrNull(raw['sessionId']),
    remote: toRemote(raw['remote']),
  }
}

function toSummary(value: unknown): BoardSummary {
  const raw = record(value)
  return {
    todo: num(raw['todo']),
    doing: num(raw['doing']),
    blocked: num(raw['blocked']),
    done: num(raw['done']),
    total: num(raw['total']),
  }
}

function toSync(value: unknown): SyncStatus {
  const raw = record(value)
  return {
    enabled: raw['enabled'] === true,
    provider: strOrNull(raw['provider']),
    repo: strOrNull(raw['repo']),
  }
}

function toBoard(value: unknown): BoardView {
  const raw = record(value)
  const tasks: Task[] = []
  if (Array.isArray(raw['tasks'])) {
    for (const item of raw['tasks']) {
      const task = toTask(item)
      if (task !== null) tasks.push(task)
    }
  }
  return {
    revision: str(raw['revision']),
    path: str(raw['path']),
    tasks,
    summary: toSummary(raw['summary']),
    sync: toSync(raw['sync']),
    error: strOrNull(raw['error']),
  }
}

/** The panel's API surface, bound to one connection service. */
export interface TaskBoardApi {
  board(sessionId: string, signal?: AbortSignal): Promise<BoardView>
  revision(sessionId: string, signal?: AbortSignal): Promise<string>
  create(sessionId: string, revision: string, input: TaskPatch & { title: string }): Promise<BoardView>
  update(sessionId: string, revision: string, taskId: string, patch: TaskPatch): Promise<BoardView>
  move(sessionId: string, revision: string, taskId: string, status: TaskStatus, beforeId: string): Promise<BoardView>
  remove(sessionId: string, revision: string, taskId: string): Promise<BoardView>
  syncTask(sessionId: string, taskId: string): Promise<BoardView>
  unlink(sessionId: string, revision: string, taskId: string): Promise<BoardView>
  importable(sessionId: string, limit: number, signal?: AbortSignal): Promise<ImportCandidate[]>
  importIssues(sessionId: string, revision: string, numbers: number[]): Promise<BoardView>
}

/** Bind the API surface to the client runtime's connection service. */
export function createApi(connection: ConnectionService): TaskBoardApi {
  async function call<T>(method: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    let raw: unknown
    try {
      raw = await connection.rpc.call('/api', `taskBoard/${method}`, { args }, signal)
    } catch (error) {
      throw new TaskBoardApiError('network', error instanceof Error ? error.message : String(error))
    }
    if (!isResult(raw)) throw new TaskBoardApiError('protocol', `malformed response for taskBoard/${method}`)
    if (!raw.ok) {
      throw new TaskBoardApiError(raw.error?.code ?? 'internal', raw.error?.message ?? `taskBoard/${method} failed`)
    }
    return raw.value as T
  }

  const asBoard = (method: string, args: Record<string, unknown>) =>
    call<unknown>(method, args).then(toBoard)

  return {
    board: (sessionId, signal) => call<unknown>('board', { sessionId }, signal).then(toBoard),
    revision: (sessionId, signal) => call<unknown>('revision', { sessionId }, signal).then((value) => str(value)),
    create: (sessionId, revision, input) =>
      asBoard('create', { sessionId, expectedRevision: revision, input }),
    update: (sessionId, revision, taskId, patch) =>
      asBoard('update', { sessionId, expectedRevision: revision, taskId, patch }),
    move: (sessionId, revision, taskId, status, beforeId) =>
      asBoard('move', { sessionId, expectedRevision: revision, taskId, status, beforeId }),
    remove: (sessionId, revision, taskId) =>
      asBoard('remove', { sessionId, expectedRevision: revision, taskId }),
    syncTask: (sessionId, taskId) => asBoard('syncTask', { sessionId, taskId }),
    unlink: (sessionId, revision, taskId) =>
      asBoard('unlink', { sessionId, expectedRevision: revision, taskId }),
    importable: async (sessionId, limit, signal) => {
      const raw = await call<unknown>('importable', { sessionId, limit }, signal)
      if (!Array.isArray(raw)) return []
      return raw.map((item) => {
        const entry = record(item)
        return {
          number: num(entry['number']),
          title: str(entry['title']),
          url: str(entry['url']),
          body: str(entry['body']),
          labels: strings(entry['labels']),
        }
      }).filter((candidate) => candidate.number > 0)
    },
    importIssues: (sessionId, revision, numbers) =>
      asBoard('importIssues', { sessionId, expectedRevision: revision, numbers }),
  }
}
