/**
 * The durable task board: one JSON file per workspace, read and written by every
 * session in that workspace.
 *
 * Three properties this file is responsible for:
 *
 * 1. **Sharing is a consequence, not a mechanism.** Every session resolves the
 *    same absolute path, so "all sessions see the same board" needs no sync
 *    protocol — it needs the path to be right and the writes to be safe.
 * 2. **No torn files.** Writes go to a sibling temp file and land with a single
 *    `rename`, so a crash mid-write leaves the previous board intact.
 * 3. **No silent lost updates.** Every write declares the revision it was based
 *    on. In-process writers are serialised through one promise chain; a writer
 *    from another process is caught by the revision compare-and-swap and gets a
 *    {@link BoardConflictError} instead of clobbering the other's work.
 *
 * Hand-edited files are expected (the whole point of a visible JSON file), so
 * parsing is defensive: unknown keys are dropped, malformed fields fall back to
 * a valid default, and a file that cannot be understood at all raises
 * {@link BoardCorruptError} rather than being overwritten.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import {
  BOARD_VERSION,
  BoardConflictError,
  BoardCorruptError,
  TASK_PRIORITIES,
  TASK_STATUSES,
  emptyBoard,
  type BoardFile,
  type BoardSnapshot,
  type SyncProvider,
  type Task,
  type TaskPriority,
  type TaskRemote,
  type TaskStatus,
} from './types.js'

/** Gap between two adjacent cards, so an insert between them needs no renumber. */
const ORDER_STEP = 1000

/** Default location, relative to the workspace root. */
export const DEFAULT_STORE_PATH = '.dsh/tasks.json'

function nowIso(): string {
  return new Date().toISOString()
}

function revisionOf(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

function asString(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function asStatus(value: unknown): TaskStatus {
  return TASK_STATUSES.includes(value as TaskStatus) ? value as TaskStatus : 'todo'
}

function asPriority(value: unknown): TaskPriority {
  return TASK_PRIORITIES.includes(value as TaskPriority) ? value as TaskPriority : 'P2'
}

function asTags(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const tag = item.trim()
    if (tag !== '') seen.add(tag)
  }
  return [...seen]
}

function asRemote(value: unknown): TaskRemote | null {
  if (typeof value !== 'object' || value === null) return null
  const raw = value as Record<string, unknown>
  const provider = raw['provider']
  if (provider !== 'github' && provider !== 'gitlab') return null
  const number = raw['number']
  const repo = raw['repo']
  if (typeof number !== 'number' || !Number.isFinite(number)) return null
  if (typeof repo !== 'string' || repo === '') return null
  return {
    provider: provider as SyncProvider,
    repo,
    number,
    url: asString(raw['url'], ''),
    syncedAt: asString(raw['syncedAt'], ''),
    remoteUpdatedAt: asNullableString(raw['remoteUpdatedAt']),
  }
}

/**
 * Re-shape one parsed entry onto {@link Task}.
 *
 * Returns `null` for an entry with no usable identity or title — a row that
 * cannot be addressed is worse than a dropped row, because the UI would render
 * an uneditable ghost.
 */
function normalizeTask(value: unknown, index: number): Task | null {
  if (typeof value !== 'object' || value === null) return null
  const raw = value as Record<string, unknown>
  const id = asNullableString(raw['id'])
  const title = typeof raw['title'] === 'string' ? raw['title'].trim() : ''
  if (id === null || title === '') return null
  const created = asString(raw['createdAt'], nowIso())
  const status = asStatus(raw['status'])
  return {
    id,
    title,
    status,
    priority: asPriority(raw['priority']),
    tags: asTags(raw['tags']),
    assignee: asNullableString(raw['assignee']),
    notes: asString(raw['notes'], ''),
    order: typeof raw['order'] === 'number' && Number.isFinite(raw['order'])
      ? raw['order']
      : (index + 1) * ORDER_STEP,
    createdAt: created,
    updatedAt: asString(raw['updatedAt'], created),
    doneAt: status === 'done' ? asNullableString(raw['doneAt']) ?? created : null,
    createdBy: raw['createdBy'] === 'ai' ? 'ai' : 'user',
    sessionId: asNullableString(raw['sessionId']),
    remote: asRemote(raw['remote']),
  }
}

/**
 * Parse a board document defensively.
 *
 * @throws {BoardCorruptError} when the text is not JSON, is not an object, or
 *   declares a schema version this build has no migration for.
 */
export function parseBoard(text: string): BoardFile {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new BoardCorruptError(error instanceof Error ? error.message : String(error))
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new BoardCorruptError('top level is not an object')
  }
  const raw = parsed as Record<string, unknown>
  const version = raw['version']
  if (version !== undefined && version !== BOARD_VERSION) {
    throw new BoardCorruptError(
      `unsupported version ${String(version)} (this build understands ${BOARD_VERSION}); upgrade dsh-task-board`,
    )
  }
  const tasks: Task[] = []
  if (Array.isArray(raw['tasks'])) {
    let index = 0
    for (const item of raw['tasks']) {
      const task = normalizeTask(item, index)
      if (task !== null) tasks.push(task)
      index += 1
    }
  }
  // A hand-edited file may reuse or omit ids; make the counter safe regardless.
  let highest = 0
  for (const task of tasks) {
    const match = /^T-(\d+)$/.exec(task.id)
    if (match !== null) highest = Math.max(highest, Number(match[1]))
  }
  const declared = raw['nextId']
  const nextId = typeof declared === 'number' && Number.isFinite(declared)
    ? Math.max(Math.floor(declared), highest + 1)
    : highest + 1
  return {
    version: BOARD_VERSION,
    nextId,
    updatedAt: asString(raw['updatedAt'], nowIso()),
    tasks,
  }
}

/** Serialise a board the way it is written to disk (stable, diff-friendly). */
export function serializeBoard(board: BoardFile): string {
  return `${JSON.stringify(board, null, 2)}\n`
}

/** The next free rank at the bottom of one column. */
export function nextOrderIn(tasks: readonly Task[], status: TaskStatus): number {
  let max = 0
  for (const task of tasks) {
    if (task.status === status) max = Math.max(max, task.order)
  }
  return max + ORDER_STEP
}

/**
 * Rank a card between two neighbours.
 *
 * Both bounds are the `order` of the card that will sit above / below it, or
 * `null` at the ends of the column. Returning the midpoint keeps the write to a
 * single row; the caller renumbers only when the gap is exhausted.
 */
export function orderBetween(above: number | null, below: number | null): number {
  if (above === null && below === null) return ORDER_STEP
  if (above === null) return (below as number) - ORDER_STEP
  if (below === null) return above + ORDER_STEP
  const mid = (above + below) / 2
  // Floats run out of room after ~50 halvings; fall back to a clean step.
  return Number.isFinite(mid) && mid !== above && mid !== below ? mid : above + 1
}

/** The workspace-scoped board file. One instance per resolved path. */
export class TaskStore {
  /** Serialises in-process writers so two sessions never interleave a read-modify-write. */
  private chain: Promise<unknown> = Promise.resolve()

  constructor(readonly filePath: string) {}

  /**
   * Resolve the board path for one workspace.
   *
   * A configured path may be absolute (a shared board outside the repository)
   * or relative to the workspace root (the default, and the portable choice).
   */
  static pathFor(workspaceRoot: string, configured?: string): string {
    const rel = configured !== undefined && configured.trim() !== '' ? configured.trim() : DEFAULT_STORE_PATH
    return isAbsolute(rel) ? rel : join(workspaceRoot, rel)
  }

  /** Read the current board. A missing file is an empty board, not an error. */
  async read(): Promise<BoardSnapshot> {
    let text: string
    try {
      text = await readFile(this.filePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { board: emptyBoard(nowIso()), revision: '' }
      }
      throw error
    }
    return { board: parseBoard(text), revision: revisionOf(text) }
  }

  /**
   * Read the file's current revision without parsing it.
   *
   * The panel polls this every few seconds to notice writes from another
   * session; it is a hash of bytes already in the page cache, so it costs far
   * less than shipping the whole board on every tick.
   */
  async revision(): Promise<string> {
    try {
      return revisionOf(await readFile(this.filePath, 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
      throw error
    }
  }

  /**
   * Apply one change to the board.
   *
   * `expectedRevision` is the revision the caller's view was built from. Pass
   * `undefined` to accept whatever is on disk (correct for a model tool, which
   * has no stale view to protect); pass the panel's revision to make a stale UI
   * write fail loudly instead of reverting someone else's edit.
   *
   * @throws {BoardConflictError} when `expectedRevision` no longer matches.
   */
  async mutate(
    apply: (board: BoardFile) => void,
    expectedRevision?: string,
  ): Promise<BoardSnapshot> {
    const run = async (): Promise<BoardSnapshot> => {
      const current = await this.read()
      if (expectedRevision !== undefined && expectedRevision !== current.revision) {
        throw new BoardConflictError(current.revision)
      }
      apply(current.board)
      current.board.version = BOARD_VERSION
      current.board.updatedAt = nowIso()
      const text = serializeBoard(current.board)
      await this.writeAtomic(text)
      return { board: current.board, revision: revisionOf(text) }
    }
    // Queue behind any in-flight write, but never let one failure poison the chain.
    const result = this.chain.then(run, run)
    this.chain = result.catch(() => undefined)
    return result
  }

  /** Write via a sibling temp file so readers never observe a partial board. */
  private async writeAtomic(text: string): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true })
    const temp = `${this.filePath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
    try {
      await writeFile(temp, text, 'utf8')
      await rename(temp, this.filePath)
    } catch (error) {
      await unlink(temp).catch(() => undefined)
      throw error
    }
  }
}
