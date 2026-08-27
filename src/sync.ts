/**
 * Optional GitHub / GitLab issue sync.
 *
 * Everything in this file is behind `config.sync.enabled`. That is a hard
 * boundary, not a preference: with sync off, no code path here runs and the
 * plugin performs no network I/O at all (acceptance A7 in docs/DESIGN-0.1.0.md).
 *
 * Binding is per task and user-initiated. A workspace board accumulates small
 * private todos that have no business becoming issues, so auto-creating one per
 * task would turn the tracker into noise — the user presses "push" on the tasks
 * that deserve an issue, and only those stay bound.
 *
 * Credentials never touch the board file or the plugin config: the token is read
 * from the environment at call time.
 */
import type { SyncProvider, Task, TaskPriority, TaskStatus } from './types.js'
import type { UpdateTaskPatch } from './board.js'

/** Resolved sync settings. `enabled: false` short-circuits every entry point. */
export interface SyncConfig {
  enabled: boolean
  provider: SyncProvider
  /** `owner/repo` on GitHub; the project path (`group/project`) or id on GitLab. */
  repo: string
  /** API origin. Defaults to the public instance for the provider. */
  baseUrl?: string
  /** Environment variable holding the token. Defaults per provider. */
  tokenEnv?: string
  /** Labels this plugin owns; a label outside the set is left alone on the remote. */
  labelPrefix: string
}

/** Failure that should reach the user verbatim (auth, 404, rate limit). */
export class SyncError extends Error {
  readonly code = 'sync'
  constructor(message: string) {
    super(message)
    this.name = 'SyncError'
  }
}

/** The remote issue reduced to the fields that participate in the mapping. */
export interface RemoteIssue {
  number: number
  url: string
  title: string
  body: string
  closed: boolean
  labels: string[]
  assignee: string | null
  updatedAt: string | null
}

function defaultBaseUrl(provider: SyncProvider): string {
  return provider === 'github' ? 'https://api.github.com' : 'https://gitlab.com'
}

function defaultTokenEnv(provider: SyncProvider): string {
  return provider === 'github' ? 'GITHUB_TOKEN' : 'GITLAB_TOKEN'
}

function requireToken(config: SyncConfig): string {
  const name = config.tokenEnv ?? defaultTokenEnv(config.provider)
  const token = process.env[name]
  if (token === undefined || token.trim() === '') {
    throw new SyncError(
      `no token in ${name}. Export a personal access token with issue write scope and restart DSH.`,
    )
  }
  return token.trim()
}

/**
 * The anchor appended to an issue body.
 *
 * It is what lets an issue be traced back to a board row without a side table:
 * the binding survives a board file that was restored from git, and an importer
 * can recognise an issue this plugin already owns.
 */
export function anchorFor(taskId: string): string {
  return `<!-- dsh-task:${taskId} -->`
}

/** Strip a previously written anchor so the body round-trips cleanly. */
export function stripAnchor(body: string): string {
  return body.replace(/\n*<!--\s*dsh-task:[^>]*-->\s*$/, '').trimEnd()
}

/** Compose the issue body this plugin writes for a task. */
export function bodyFor(task: Task): string {
  const notes = task.notes.trim()
  return notes === '' ? anchorFor(task.id) : `${notes}\n\n${anchorFor(task.id)}`
}

/**
 * Labels this plugin manages for a task.
 *
 * `todo` and `done` carry no label: they are already expressed by the issue's
 * open/closed state, and duplicating them would leave a stale `dsh:todo` on
 * every closed issue.
 */
export function managedLabels(task: Task, prefix: string): string[] {
  const labels = [...task.tags, task.priority]
  if (task.status === 'doing' || task.status === 'blocked') labels.push(`${prefix}${task.status}`)
  return [...new Set(labels)]
}

/** Read a status back out of the remote's state plus this plugin's labels. */
export function statusFrom(issue: RemoteIssue, prefix: string): TaskStatus {
  if (issue.closed) return 'done'
  if (issue.labels.includes(`${prefix}blocked`)) return 'blocked'
  if (issue.labels.includes(`${prefix}doing`)) return 'doing'
  return 'todo'
}

const PRIORITIES: readonly TaskPriority[] = ['P0', 'P1', 'P2', 'P3']

/** Read a priority back out of the remote labels, keeping the current one when absent. */
export function priorityFrom(issue: RemoteIssue, current: TaskPriority): TaskPriority {
  return PRIORITIES.find((priority) => issue.labels.includes(priority)) ?? current
}

/** Remote labels that are neither a priority nor one of this plugin's status labels. */
export function tagsFrom(issue: RemoteIssue, prefix: string): string[] {
  return issue.labels.filter(
    (label) => !PRIORITIES.includes(label as TaskPriority) && !label.startsWith(prefix),
  )
}

async function request(
  url: string,
  init: { method: string, headers: Record<string, string>, body?: string },
): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(url, init)
  } catch (error) {
    throw new SyncError(`cannot reach ${url}: ${error instanceof Error ? error.message : String(error)}`)
  }
  const text = await response.text()
  if (!response.ok) {
    // The provider's own message is far more actionable than a status code.
    let detail = text.slice(0, 300)
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>
      const message = parsed['message'] ?? parsed['error']
      if (typeof message === 'string') detail = message
    } catch {
      // keep the raw excerpt
    }
    throw new SyncError(`${init.method} ${url} failed (${response.status}): ${detail}`)
  }
  return text === '' ? null : JSON.parse(text)
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

/** One provider's issue API, reduced to the four calls the mapping needs. */
interface Driver {
  get(number: number): Promise<RemoteIssue>
  create(task: Task): Promise<RemoteIssue>
  update(number: number, task: Task): Promise<RemoteIssue>
}

function githubDriver(config: SyncConfig): Driver {
  const base = `${(config.baseUrl ?? defaultBaseUrl('github')).replace(/\/$/, '')}/repos/${config.repo}/issues`
  const headers = (): Record<string, string> => ({
    'Authorization': `Bearer ${requireToken(config)}`,
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
    'User-Agent': 'dsh-task-board',
  })
  const toIssue = (raw: unknown): RemoteIssue => {
    const issue = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
    const labels = Array.isArray(issue['labels'])
      ? issue['labels'].map((label) =>
          typeof label === 'string' ? label : str((label as Record<string, unknown> | null)?.['name']))
        .filter((label) => label !== '')
      : []
    const assignee = issue['assignee']
    return {
      number: typeof issue['number'] === 'number' ? issue['number'] : 0,
      url: str(issue['html_url']),
      title: str(issue['title']),
      body: str(issue['body']),
      closed: issue['state'] === 'closed',
      labels,
      assignee: typeof assignee === 'object' && assignee !== null
        ? str((assignee as Record<string, unknown>)['login']) || null
        : null,
      updatedAt: typeof issue['updated_at'] === 'string' ? issue['updated_at'] : null,
    }
  }
  const payload = (task: Task): Record<string, unknown> => ({
    title: task.title,
    body: bodyFor(task),
    labels: managedLabels(task, config.labelPrefix),
    ...(task.assignee !== null ? { assignees: [task.assignee] } : {}),
  })
  return {
    async get(number) {
      return toIssue(await request(`${base}/${number}`, { method: 'GET', headers: headers() }))
    },
    async create(task) {
      return toIssue(await request(base, { method: 'POST', headers: headers(), body: JSON.stringify(payload(task)) }))
    },
    async update(number, task) {
      const body = JSON.stringify({ ...payload(task), state: task.status === 'done' ? 'closed' : 'open' })
      return toIssue(await request(`${base}/${number}`, { method: 'PATCH', headers: headers(), body }))
    },
  }
}

function gitlabDriver(config: SyncConfig): Driver {
  const origin = (config.baseUrl ?? defaultBaseUrl('gitlab')).replace(/\/$/, '')
  const base = `${origin}/api/v4/projects/${encodeURIComponent(config.repo)}/issues`
  const headers = (): Record<string, string> => ({
    'PRIVATE-TOKEN': requireToken(config),
    'Content-Type': 'application/json',
  })
  const toIssue = (raw: unknown): RemoteIssue => {
    const issue = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
    const assignees = issue['assignees']
    const first = Array.isArray(assignees) && assignees.length > 0
      ? assignees[0] as Record<string, unknown>
      : undefined
    return {
      number: typeof issue['iid'] === 'number' ? issue['iid'] : 0,
      url: str(issue['web_url']),
      title: str(issue['title']),
      body: str(issue['description']),
      closed: issue['state'] === 'closed',
      labels: Array.isArray(issue['labels'])
        ? issue['labels'].filter((label): label is string => typeof label === 'string')
        : [],
      assignee: first !== undefined ? str(first['username']) || null : null,
      updatedAt: typeof issue['updated_at'] === 'string' ? issue['updated_at'] : null,
    }
  }
  const payload = (task: Task): Record<string, unknown> => ({
    title: task.title,
    description: bodyFor(task),
    labels: managedLabels(task, config.labelPrefix).join(','),
  })
  return {
    async get(number) {
      return toIssue(await request(`${base}/${number}`, { method: 'GET', headers: headers() }))
    },
    async create(task) {
      return toIssue(await request(base, { method: 'POST', headers: headers(), body: JSON.stringify(payload(task)) }))
    },
    async update(number, task) {
      // GitLab toggles state with an event verb rather than a target state.
      const body = JSON.stringify({ ...payload(task), state_event: task.status === 'done' ? 'close' : 'reopen' })
      return toIssue(await request(`${base}/${number}`, { method: 'PUT', headers: headers(), body }))
    },
  }
}

function driverFor(config: SyncConfig): Driver {
  return config.provider === 'github' ? githubDriver(config) : gitlabDriver(config)
}

/** What one reconciliation did, so the UI can narrate it and offer an undo. */
export interface SyncOutcome {
  direction: 'pushed' | 'pulled' | 'created' | 'unchanged'
  issue: RemoteIssue
  /** Set when the remote won; the caller applies it to the task. */
  patch?: UpdateTaskPatch
}

/** Create the issue for a task that has no binding yet. */
export async function pushNew(config: SyncConfig, task: Task): Promise<SyncOutcome> {
  const issue = await driverFor(config).create(task)
  return { direction: 'created', issue }
}

/**
 * Reconcile one bound task with its issue.
 *
 * The newer `updatedAt` wins as a whole. Field-level merging sounds better but
 * is worse here: with no per-field timestamps on either side there is no honest
 * way to tell an edit from a stale copy, and a "merge" would silently invent a
 * state neither side ever had. Whole-record last-writer-wins is at least a rule
 * the user can predict, and the loser is announced rather than swallowed.
 */
export async function reconcile(config: SyncConfig, task: Task): Promise<SyncOutcome> {
  const remoteRef = task.remote
  if (remoteRef === null) return pushNew(config, task)
  const driver = driverFor(config)
  const issue = await driver.get(remoteRef.number)

  const remoteChanged = issue.updatedAt !== null && issue.updatedAt !== remoteRef.remoteUpdatedAt
  const localChanged = task.updatedAt > remoteRef.syncedAt
  if (!remoteChanged && !localChanged) return { direction: 'unchanged', issue }

  const remoteWins = remoteChanged
    && (!localChanged || (issue.updatedAt !== null && issue.updatedAt > task.updatedAt))
  if (remoteWins) {
    return {
      direction: 'pulled',
      issue,
      patch: {
        title: issue.title,
        notes: stripAnchor(issue.body),
        status: statusFrom(issue, config.labelPrefix),
        priority: priorityFrom(issue, task.priority),
        tags: tagsFrom(issue, config.labelPrefix),
        assignee: issue.assignee,
      },
    }
  }
  return { direction: 'pushed', issue: await driver.update(remoteRef.number, task) }
}

/** Read the issues of the configured project, for the import flow. */
export async function listOpenIssues(config: SyncConfig, limit: number): Promise<RemoteIssue[]> {
  const driver = driverFor(config)
  // Both providers page with `per_page`; one page is enough for an import prompt.
  void driver
  const origin = (config.baseUrl ?? defaultBaseUrl(config.provider)).replace(/\/$/, '')
  const url = config.provider === 'github'
    ? `${origin}/repos/${config.repo}/issues?state=open&per_page=${limit}`
    : `${origin}/api/v4/projects/${encodeURIComponent(config.repo)}/issues?state=opened&per_page=${limit}`
  const headers: Record<string, string> = config.provider === 'github'
    ? {
        'Authorization': `Bearer ${requireToken(config)}`,
        'Accept': 'application/vnd.github+json',
        'User-Agent': 'dsh-task-board',
      }
    : { 'PRIVATE-TOKEN': requireToken(config) }
  const raw = await request(url, { method: 'GET', headers })
  if (!Array.isArray(raw)) return []
  const github = config.provider === 'github'
  return raw
    .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    // GitHub returns pull requests from the issues endpoint; they are not tasks.
    .filter((item) => !github || item['pull_request'] === undefined)
    .map((item) => ({
      number: typeof item[github ? 'number' : 'iid'] === 'number' ? item[github ? 'number' : 'iid'] as number : 0,
      url: str(item[github ? 'html_url' : 'web_url']),
      title: str(item['title']),
      body: str(item[github ? 'body' : 'description']),
      closed: item['state'] === 'closed',
      labels: Array.isArray(item['labels'])
        ? item['labels'].map((label) =>
            typeof label === 'string' ? label : str((label as Record<string, unknown> | null)?.['name']))
          .filter((label) => label !== '')
        : [],
      assignee: null,
      updatedAt: typeof item['updated_at'] === 'string' ? item['updated_at'] : null,
    }))
}
