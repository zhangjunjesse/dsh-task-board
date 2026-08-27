/**
 * Pure operations over an in-memory board.
 *
 * Everything here mutates a {@link BoardFile} that a {@link TaskStore.mutate}
 * callback owns, and nothing here touches the filesystem, the network or a
 * Cordis context. That split is what lets the model tools and the panel's RPC
 * share one definition of "what updating a task means" — and what makes these
 * rules testable without a harness.
 */
import { compareTasks, type BoardFile, type Task, type TaskPriority, type TaskStatus } from './types.js'
import { nextOrderIn, orderBetween } from './store.js'

/** Thrown when an id does not exist on the board. */
export class TaskNotFoundError extends Error {
  readonly code = 'not-found'
  constructor(readonly id: string) {
    super(`no task ${id} on this board`)
    this.name = 'TaskNotFoundError'
  }
}

/** Fields accepted when creating a task. Everything but the title is optional. */
export interface CreateTaskInput {
  title: string
  status?: TaskStatus
  priority?: TaskPriority
  tags?: string[]
  assignee?: string | null
  notes?: string
}

/**
 * Fields accepted when updating a task.
 *
 * A key that is absent means "leave it alone"; an explicit `null` on a nullable
 * field means "clear it". Distinguishing those two is why this is not a
 * `Partial<Task>` spread.
 */
export interface UpdateTaskPatch {
  title?: string
  status?: TaskStatus
  priority?: TaskPriority
  tags?: string[]
  assignee?: string | null
  notes?: string
}

/** Who is writing, recorded on the task for later provenance. */
export interface WriteContext {
  origin: 'user' | 'ai'
  sessionId: string | null
}

function nowIso(): string {
  return new Date().toISOString()
}

/** Every task in stable display order. */
export function allTasks(board: BoardFile): Task[] {
  return [...board.tasks].sort(compareTasks)
}

/** The tasks of one column, in display order. */
export function columnTasks(board: BoardFile, status: TaskStatus): Task[] {
  return board.tasks.filter((task) => task.status === status).sort(compareTasks)
}

/** Locate a task or fail with a message that names the id. */
export function requireTask(board: BoardFile, id: string): Task {
  const task = board.tasks.find((candidate) => candidate.id === id)
  if (task === undefined) throw new TaskNotFoundError(id)
  return task
}

/** Add a task to the bottom of its column. */
export function createTask(board: BoardFile, input: CreateTaskInput, who: WriteContext): Task {
  const title = input.title.trim()
  if (title === '') throw new Error('a task needs a title')
  const now = nowIso()
  const status = input.status ?? 'todo'
  const task: Task = {
    id: `T-${board.nextId}`,
    title,
    status,
    priority: input.priority ?? 'P2',
    tags: input.tags ?? [],
    assignee: input.assignee ?? null,
    notes: input.notes ?? '',
    order: nextOrderIn(board.tasks, status),
    createdAt: now,
    updatedAt: now,
    doneAt: status === 'done' ? now : null,
    createdBy: who.origin,
    sessionId: who.sessionId,
    remote: null,
  }
  board.nextId += 1
  board.tasks.push(task)
  return task
}

/**
 * Apply a patch to one task.
 *
 * Moving into `done` stamps `doneAt`; moving back out clears it, so "when was
 * this finished" never lies about a task that was reopened. A status change
 * also re-ranks the card to the bottom of its new column, which is where a
 * reader expects a just-moved card to appear.
 */
export function updateTask(board: BoardFile, id: string, patch: UpdateTaskPatch): Task {
  const task = requireTask(board, id)
  if (patch.title !== undefined) {
    const title = patch.title.trim()
    if (title === '') throw new Error('a task needs a title')
    task.title = title
  }
  if (patch.status !== undefined && patch.status !== task.status) {
    task.status = patch.status
    task.order = nextOrderIn(board.tasks, patch.status)
    task.doneAt = patch.status === 'done' ? nowIso() : null
  }
  if (patch.priority !== undefined) task.priority = patch.priority
  if (patch.tags !== undefined) task.tags = [...new Set(patch.tags.map((tag) => tag.trim()).filter((tag) => tag !== ''))]
  if (patch.assignee !== undefined) task.assignee = patch.assignee === null || patch.assignee === '' ? null : patch.assignee
  if (patch.notes !== undefined) task.notes = patch.notes
  task.updatedAt = nowIso()
  return task
}

/** Remove a task. Returns the removed row so a caller can offer an undo. */
export function deleteTask(board: BoardFile, id: string): Task {
  const index = board.tasks.findIndex((task) => task.id === id)
  if (index === -1) throw new TaskNotFoundError(id)
  return board.tasks.splice(index, 1)[0] as Task
}

/**
 * Drop a card into a column at an explicit position (the drag-and-drop path).
 *
 * `beforeId` is the card the dragged one lands above; `null` means the bottom
 * of the column. Only the moved card's `order` changes.
 */
export function moveTask(board: BoardFile, id: string, status: TaskStatus, beforeId: string | null): Task {
  const task = requireTask(board, id)
  const column = columnTasks(board, status).filter((candidate) => candidate.id !== id)
  let above: number | null = null
  let below: number | null = null
  if (beforeId === null) {
    above = column.length > 0 ? (column[column.length - 1] as Task).order : null
  } else {
    const index = column.findIndex((candidate) => candidate.id === beforeId)
    if (index === -1) {
      above = column.length > 0 ? (column[column.length - 1] as Task).order : null
    } else {
      below = (column[index] as Task).order
      above = index > 0 ? (column[index - 1] as Task).order : null
    }
  }
  if (status !== task.status) {
    task.status = status
    task.doneAt = status === 'done' ? nowIso() : null
  }
  task.order = orderBetween(above, below)
  task.updatedAt = nowIso()
  return task
}

/** Filter accepted by the list tool and the panel's search box. */
export interface TaskFilter {
  status?: TaskStatus
  tag?: string
  assignee?: string
  /** Case-insensitive substring over title, notes and tags. */
  query?: string
}

/** Apply a filter in display order. */
export function filterTasks(board: BoardFile, filter: TaskFilter): Task[] {
  const query = filter.query?.trim().toLowerCase()
  return allTasks(board).filter((task) => {
    if (filter.status !== undefined && task.status !== filter.status) return false
    if (filter.tag !== undefined && !task.tags.includes(filter.tag)) return false
    if (filter.assignee !== undefined && task.assignee !== filter.assignee) return false
    if (query !== undefined && query !== '') {
      const haystack = `${task.title}\n${task.notes}\n${task.tags.join(' ')}`.toLowerCase()
      if (!haystack.includes(query)) return false
    }
    return true
  })
}

/** Per-status counts, for the tab badge and the prompt context line. */
export interface BoardSummary {
  todo: number
  doing: number
  blocked: number
  done: number
  total: number
}

export function summarize(board: BoardFile): BoardSummary {
  const summary: BoardSummary = { todo: 0, doing: 0, blocked: 0, done: 0, total: board.tasks.length }
  for (const task of board.tasks) summary[task.status] += 1
  return summary
}
