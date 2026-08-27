/**
 * dsh-task-board — a workspace-scoped task board shared by every session.
 *
 * Host half. It owns three things:
 *
 * - the store registry (one board file per workspace, see `store.ts`);
 * - the five model tools that let the agent read and manage the board;
 * - the `taskBoard/*` RPC surface the browser panel reads through (`remote.ts`).
 *
 * The client half (`src/client`) contributes the "任务" tab and never talks to
 * the filesystem itself.
 *
 * Note on prompt injection: a one-line board summary in the system prompt was
 * considered and deliberately deferred. `PromptContext.text` is synchronous and
 * the assemble context is not documented to carry the session, so there is no
 * contract-clean way to pick the right workspace's board without guessing.
 * The tools are self-describing, which is the honest version of the same goal.
 */
import { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import {
  createTask,
  deleteTask,
  filterTasks,
  requireTask,
  summarize,
  updateTask,
  type TaskFilter,
} from './board.js'
import { DEFAULT_STORE_PATH } from './store.js'
import { TaskBoardRemote } from './remote.js'
import { SYNC_PROVIDERS, TASK_PRIORITIES, TASK_STATUSES, type Task, type TaskPriority, type TaskStatus } from './types.js'
import type { SyncConfig } from './sync.js'
import { StoreRegistry } from './workspace.js'

export const name = 'task-board'
export const inject = ['tools']

/** Issue-tracker settings. Absent or `enabled: false` means no network I/O at all. */
export interface SyncSettings {
  enabled?: boolean
  provider?: 'github' | 'gitlab'
  repo?: string
  baseUrl?: string
  tokenEnv?: string
  labelPrefix?: string
  /** Schemastery models a nested object as an open dictionary; unknown keys are ignored. */
  [extra: string]: unknown
}

export interface Config {
  storePath?: string
  sync?: SyncSettings
}

export const Config: z<Config> = z.object({
  storePath: z.string()
    .description(
      'Where the board lives. Relative paths resolve against the workspace root (the portable default); '
      + 'an absolute path lets several workspaces share one board.',
    )
    .default(DEFAULT_STORE_PATH),
  sync: z.object({
    enabled: z.boolean()
      .description('Turn on GitHub/GitLab issue sync. Off by default; off means no network requests are made.')
      .default(false),
    provider: z.union([...SYNC_PROVIDERS]).description('Issue tracker to sync with.').default('github'),
    repo: z.string().description('owner/repo on GitHub, or the project path (group/project) or numeric id on GitLab.'),
    baseUrl: z.string().description('API origin for a self-hosted instance. Defaults to the public one.'),
    tokenEnv: z.string().description('Environment variable holding the access token. Defaults to GITHUB_TOKEN / GITLAB_TOKEN.'),
    labelPrefix: z.string()
      .description("Prefix for the status labels this plugin manages on the remote (dsh:doing, dsh:blocked).")
      .default('dsh:'),
  }).description('Optional issue-tracker sync. Credentials are read from the environment, never stored here.'),
})

/** Resolve the config's sync block into the shape `sync.ts` consumes. */
function resolveSync(config: Config): SyncConfig {
  const raw = config.sync
  const provider = raw?.provider === 'gitlab' ? 'gitlab' : 'github'
  const repo = raw?.repo ?? ''
  // A provider with no repository cannot address an issue, so treat it as off
  // rather than failing on the first push with a confusing 404.
  const enabled = raw?.enabled === true && repo !== ''
  return {
    enabled,
    provider,
    repo,
    ...(raw?.baseUrl !== undefined && raw.baseUrl !== '' ? { baseUrl: raw.baseUrl } : {}),
    ...(raw?.tokenEnv !== undefined && raw.tokenEnv !== '' ? { tokenEnv: raw.tokenEnv } : {}),
    labelPrefix: raw?.labelPrefix ?? 'dsh:',
  }
}

/** One task as the tools return it. */
function toRow(task: Task): Record<string, unknown> {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    priority: task.priority,
    tags: task.tags,
    assignee: task.assignee,
    updatedAt: task.updatedAt,
    issue: task.remote?.url ?? null,
  }
}

/** One task in full, for `task_get`. */
function toDetail(task: Task): Record<string, unknown> {
  return { ...toRow(task), notes: task.notes, createdAt: task.createdAt, doneAt: task.doneAt, createdBy: task.createdBy }
}

function renderRows(rows: readonly Record<string, unknown>[], summary: ReturnType<typeof summarize>): string {
  if (rows.length === 0) return '任务看板为空。'
  const lines = rows.map((row) => {
    const tags = Array.isArray(row['tags']) && row['tags'].length > 0 ? ` #${(row['tags'] as string[]).join(' #')}` : ''
    const issue = row['issue'] !== null ? ' ↗' : ''
    return `${row['id']}  [${row['status']}] ${row['priority']}  ${row['title']}${tags}${issue}`
  })
  return `${lines.join('\n')}\n\n共 ${summary.total} 项：${summary.doing} 进行中 / ${summary.todo} 待办 / ${summary.blocked} 阻塞 / ${summary.done} 完成`
}

/** The `exec` shape the tool pipeline hands `execute`; only the agent id is read. */
interface ToolExec {
  agent?: { id?: string }
}

function sessionOf(exec: ToolExec | undefined): string | null {
  const id = exec?.agent?.id
  return typeof id === 'string' && id !== '' ? id : null
}

const STATUS_ENUM = [...TASK_STATUSES]
const PRIORITY_ENUM = [...TASK_PRIORITIES]

export function apply(ctx: Context, config: Config) {
  const stores = new StoreRegistry(ctx, config.storePath)
  const sync = resolveSync(config)

  // The panel's RPC surface. Constructing it registers `ctx.taskBoard` on this
  // plugin's fiber, so unloading the plugin takes the endpoints with it.
  new TaskBoardRemote(ctx, stores, sync)

  ctx.tools.register(defineTool({
    name: 'task_list',
    description:
      'List tasks from this workspace\'s shared task board. The board is durable and shared by EVERY session in '
      + 'the workspace (including sessions started later and by other people via the repository), so it is the '
      + 'right place to look for "what are we working on", "what is blocked", and "what did we decide to do next" '
      + '— unlike todo_write, which is private to one conversation and disappears with it. '
      + 'Returns compact rows without the notes body; call task_get for one task in full.',
    parameters: {
      status: { type: 'string', enum: STATUS_ENUM, description: 'Only tasks in this column.' },
      tag: { type: 'string', description: 'Only tasks carrying this tag.' },
      assignee: { type: 'string', description: 'Only tasks assigned to this person.' },
      query: { type: 'string', description: 'Case-insensitive substring over title, notes and tags.' },
      limit: { type: 'integer', description: 'Maximum rows to return (default 50).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          tasks: { type: 'json', description: 'Matching rows: { id, title, status, priority, tags, assignee, updatedAt, issue }.' },
          summary: { type: 'json', description: 'Counts per column: { todo, doing, blocked, done, total }.' },
          path: { type: 'string', description: 'Absolute path of the board file backing this workspace.' },
          truncated: { type: 'boolean', description: 'True when more tasks matched than the limit returned.' },
        },
      },
      render: (_args: any, value: any) => [{
        type: 'text',
        text: renderRows(value?.tasks ?? [], value?.summary ?? { todo: 0, doing: 0, blocked: 0, done: 0, total: 0 }),
      }],
    },
    async execute(args: any, exec) {
      const store = stores.require(sessionOf(exec as ToolExec))
      const snapshot = await store.read()
      const filter: TaskFilter = {
        ...(TASK_STATUSES.includes(args.status) ? { status: args.status as TaskStatus } : {}),
        ...(typeof args.tag === 'string' && args.tag !== '' ? { tag: args.tag } : {}),
        ...(typeof args.assignee === 'string' && args.assignee !== '' ? { assignee: args.assignee } : {}),
        ...(typeof args.query === 'string' && args.query !== '' ? { query: args.query } : {}),
      }
      const matched = filterTasks(snapshot.board, filter)
      const limit = Number.isSafeInteger(args.limit) && args.limit > 0 ? Math.min(args.limit, 200) : 50
      return {
        tasks: matched.slice(0, limit).map(toRow),
        summary: summarize(snapshot.board),
        path: store.filePath,
        truncated: matched.length > limit,
      } as any
    },
    presentCall: () => ({ card: 'generic', title: '读取任务看板', kind: 'other', rawInput: {} }),
  }))

  ctx.tools.register(defineTool({
    name: 'task_get',
    description: 'Read one task from the workspace task board in full, including its markdown notes and issue link.',
    parameters: {
      id: { type: 'string', description: 'Task id, e.g. T-12.', required: true },
    },
    output: {
      schema: { type: 'object', additionalProperties: true, properties: {} },
      render: (_args: any, value: any) => [{
        type: 'text',
        text: `${value?.id} [${value?.status}] ${value?.priority} ${value?.title}\n\n${value?.notes || '(无描述)'}`,
      }],
    },
    async execute(args: any, exec) {
      const store = stores.require(sessionOf(exec as ToolExec))
      const snapshot = await store.read()
      return toDetail(requireTask(snapshot.board, String(args.id))) as any
    },
    presentCall: (args: any) => ({ card: 'generic', title: `任务 ${args?.id ?? ''}`, kind: 'other', rawInput: {} }),
  }))

  ctx.tools.register(defineTool({
    name: 'task_create',
    description:
      'Add a task to this workspace\'s shared task board. Use it when work is agreed but not done yet and should '
      + 'survive this conversation — the user and every later session will see it. Do NOT use it as a scratch '
      + 'checklist for the current turn; that is what todo_write is for.',
    parameters: {
      title: { type: 'string', description: 'Short imperative summary of the work.', required: true },
      status: { type: 'string', enum: STATUS_ENUM, description: 'Starting column (default todo).' },
      priority: { type: 'string', enum: PRIORITY_ENUM, description: 'Urgency (default P2).' },
      tags: { type: 'array', items: { type: 'string' }, description: 'Free-form labels.' },
      assignee: { type: 'string', description: 'Who owns it.' },
      notes: { type: 'string', description: 'Markdown body: context, acceptance criteria, links.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true, properties: {} },
      render: (_args: any, value: any) => [{ type: 'text', text: `已创建 ${value?.id}：${value?.title}` }],
    },
    async execute(args: any, exec) {
      const sessionId = sessionOf(exec as ToolExec)
      const store = stores.require(sessionId)
      let created: Task | undefined
      await store.mutate((board) => {
        created = createTask(board, {
          title: String(args.title ?? ''),
          ...(TASK_STATUSES.includes(args.status) ? { status: args.status as TaskStatus } : {}),
          ...(TASK_PRIORITIES.includes(args.priority) ? { priority: args.priority as TaskPriority } : {}),
          ...(Array.isArray(args.tags) ? { tags: args.tags.filter((tag: unknown) => typeof tag === 'string') } : {}),
          ...(typeof args.assignee === 'string' ? { assignee: args.assignee } : {}),
          ...(typeof args.notes === 'string' ? { notes: args.notes } : {}),
        }, { origin: 'ai', sessionId })
      })
      return toDetail(created as Task) as any
    },
    presentCall: (args: any) => ({ card: 'generic', title: `新建任务：${args?.title ?? ''}`, kind: 'other', rawInput: {} }),
  }))

  ctx.tools.register(defineTool({
    name: 'task_update',
    description:
      'Change fields of one task on the workspace task board. Omit a field to leave it alone. Moving a task to '
      + 'done stamps its completion time automatically. Use this to record progress as you work, so the board '
      + 'stays true without the user having to restate it.',
    parameters: {
      id: { type: 'string', description: 'Task id, e.g. T-12.', required: true },
      title: { type: 'string', description: 'New title.' },
      status: { type: 'string', enum: STATUS_ENUM, description: 'New column.' },
      priority: { type: 'string', enum: PRIORITY_ENUM, description: 'New urgency.' },
      tags: { type: 'array', items: { type: 'string' }, description: 'Replacement tag list (not merged).' },
      assignee: { type: 'string', description: 'New owner; pass an empty string to clear it.' },
      notes: { type: 'string', description: 'Replacement markdown body (not appended).' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true, properties: {} },
      render: (_args: any, value: any) => [{ type: 'text', text: `已更新 ${value?.id} → [${value?.status}] ${value?.title}` }],
    },
    async execute(args: any, exec) {
      const store = stores.require(sessionOf(exec as ToolExec))
      let updated: Task | undefined
      await store.mutate((board) => {
        updated = updateTask(board, String(args.id), {
          ...(typeof args.title === 'string' ? { title: args.title } : {}),
          ...(TASK_STATUSES.includes(args.status) ? { status: args.status as TaskStatus } : {}),
          ...(TASK_PRIORITIES.includes(args.priority) ? { priority: args.priority as TaskPriority } : {}),
          ...(Array.isArray(args.tags) ? { tags: args.tags.filter((tag: unknown) => typeof tag === 'string') } : {}),
          ...(typeof args.assignee === 'string' ? { assignee: args.assignee === '' ? null : args.assignee } : {}),
          ...(typeof args.notes === 'string' ? { notes: args.notes } : {}),
        })
      })
      return toDetail(updated as Task) as any
    },
    presentCall: (args: any) => ({ card: 'generic', title: `更新任务 ${args?.id ?? ''}`, kind: 'other', rawInput: {} }),
  }))

  ctx.tools.register(defineTool({
    name: 'task_delete',
    description:
      'Remove a task from the workspace task board. Prefer moving it to done when the work actually happened — '
      + 'deletion is for tasks created by mistake, since the board is the shared record other sessions rely on.',
    parameters: {
      id: { type: 'string', description: 'Task id, e.g. T-12.', required: true },
    },
    output: {
      schema: { type: 'object', additionalProperties: true, properties: {} },
      render: (_args: any, value: any) => [{ type: 'text', text: `已删除 ${value?.id}：${value?.title}` }],
    },
    async execute(args: any, exec) {
      const store = stores.require(sessionOf(exec as ToolExec))
      let removed: Task | undefined
      await store.mutate((board) => {
        removed = deleteTask(board, String(args.id))
      })
      return { id: (removed as Task).id, title: (removed as Task).title } as any
    },
    presentCall: (args: any) => ({ card: 'generic', title: `删除任务 ${args?.id ?? ''}`, kind: 'other', rawInput: {} }),
  }))
}
