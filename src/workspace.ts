/**
 * Resolving "which board does this caller belong to".
 *
 * The board is workspace-scoped, but every caller arrives with something
 * narrower: a model tool has an execution, the panel has a session id. Both are
 * funnelled through here so there is exactly one answer to the question, and so
 * a session with no cwd still lands on the deployment's workspace root instead
 * of silently getting its own private board.
 *
 * The harness services are reached through `ctx.get()` and structural mirrors
 * rather than the upstream types: a third-party plugin compiles outside the
 * monorepo, so upstream's `declare module` augmentations never reach this
 * Context. Restating only the two members used keeps the drift surface to this
 * file.
 */
import type { Context } from '@deepseek-ai/cordis'
import { TaskStore } from './store.js'

/** The subset of `ctx.sandboxPolicy` this plugin reads. */
interface SandboxPolicyFace {
  readonly workspaceRoot: string
  resolve(request?: { session?: unknown }): { workspaceRoot?: string }
}

/** The subset of `ctx.sessions` this plugin reads. */
interface SessionsFace {
  get(id: string): unknown
}

/** Raised when the caller's workspace cannot be identified. Never guessed around. */
export class UnknownWorkspaceError extends Error {
  readonly code = 'unknown-workspace'
  constructor(detail: string) {
    super(`dsh-task-board cannot tell which workspace this caller belongs to (${detail}), so it will not guess`)
    this.name = 'UnknownWorkspaceError'
  }
}

/**
 * Resolve the workspace root for one session.
 *
 * `sandboxPolicy.resolve()` encodes the harness's own answer — a session's cwd
 * is its workspace boundary, and the configured root is the fallback for a
 * session without one — so this defers to it rather than becoming a second
 * source of truth that could disagree with the sandbox.
 *
 * The one thing it refuses to defer on: a `sessionId` that names no live
 * session. `resolve({})` answers that with the *deployment* root, which on a
 * packaged install is the DSH program directory — observed live as
 * `C:\Program Files\DSH Desktop\.dsh\tasks.json`. Writing a workspace's tasks
 * into the application install directory is silently wrong in the worst way:
 * the board looks empty, the work seems lost, and nothing reports an error.
 * An unresolvable session is not a workspace we know; it throws.
 */
export function workspaceRootFor(ctx: Context, sessionId?: string | null): string | undefined {
  const policy = ctx.get('sandboxPolicy') as SandboxPolicyFace | undefined
  if (policy === undefined) return undefined

  let session: unknown
  const named = sessionId !== undefined && sessionId !== null && sessionId !== ''
  if (named) {
    const sessions = ctx.get('sessions') as SessionsFace | undefined
    if (sessions === undefined) throw new UnknownWorkspaceError('the sessions service is unavailable')
    session = sessions.get(sessionId as string)
    if (session === undefined) throw new UnknownWorkspaceError(`no live session ${sessionId as string}`)
  }

  try {
    // A live session without a cwd legitimately resolves to the deployment
    // root; that is the harness's answer for it, not a guess of ours.
    const resolved = policy.resolve(session === undefined ? {} : { session })
    if (typeof resolved.workspaceRoot === 'string' && resolved.workspaceRoot !== '') {
      return resolved.workspaceRoot
    }
  } catch {
    // resolve() rejects some agentless shapes; fall through to the configured root.
  }
  return typeof policy.workspaceRoot === 'string' && policy.workspaceRoot !== ''
    ? policy.workspaceRoot
    : undefined
}

/**
 * One {@link TaskStore} per board path, for the lifetime of the plugin.
 *
 * Sharing the instance is not an optimisation — it is what makes the store's
 * in-process write queue effective. Two sessions that each built their own
 * store for the same file would serialise against different queues and could
 * interleave a read-modify-write.
 */
export class StoreRegistry {
  private readonly stores = new Map<string, TaskStore>()

  constructor(private readonly ctx: Context, private readonly configuredPath?: string) {}

  /** The store for one session's workspace, or `undefined` when none resolves. */
  for(sessionId?: string | null): TaskStore | undefined {
    const root = workspaceRootFor(this.ctx, sessionId)
    if (root === undefined) return undefined
    const path = TaskStore.pathFor(root, this.configuredPath)
    const existing = this.stores.get(path)
    if (existing !== undefined) return existing
    const store = new TaskStore(path)
    this.stores.set(path, store)
    return store
  }

  /** Same as {@link for}, but fails with an actionable message instead of `undefined`. */
  require(sessionId?: string | null): TaskStore {
    const store = this.for(sessionId)
    if (store === undefined) {
      throw new Error(
        'dsh-task-board cannot resolve a workspace root (the sandboxPolicy service is unavailable), '
        + 'so it does not know which board to use',
      )
    }
    return store
  }
}
