/**
 * The "任务" conversation view: the whole task board for this session's
 * workspace.
 *
 * Three behaviours here exist specifically because the board is *shared*:
 *
 * - **Polling the revision, not the board.** While the tab is open it asks the
 *   host every few seconds for a hash of the file. When nothing changed that is
 *   a cheap no-op; when it changes the panel reloads. Shipping the whole board
 *   on a timer would be wasteful, and not polling at all would leave the user
 *   staring at a board another session already moved on from.
 * - **Reload silently, warn while editing.** A remote change is applied
 *   immediately when the drawer is closed, because that is just "the board is
 *   current". With the drawer open it becomes a banner instead: yanking fields
 *   out from under someone mid-edit is worse than a slightly stale view.
 * - **Every write carries the revision it was based on.** A rejected write
 *   comes back as a conflict notice with the fresh board, so a stale edit is
 *   announced rather than silently winning over someone else's.
 */
import React from 'react'
import { TaskDrawer } from './TaskDrawer.js'
import { t } from './locales.js'
import { TaskBoardApiError, type TaskBoardApi } from './api.js'
import {
  PRIORITIES,
  STATUSES,
  type BoardView,
  type ImportCandidate,
  type Task,
  type TaskPatch,
  type TaskPriority,
  type TaskStatus,
  type ViewProps,
} from './types.js'

/** How often the open panel checks whether another session wrote the file. */
const POLL_MS = 3000

/** Cards are compared by rank, then id, matching the host's own ordering. */
function byOrder(a: Task, b: Task): number {
  return a.order !== b.order ? a.order - b.order : a.id.localeCompare(b.id)
}

function matches(task: Task, query: string, priority: TaskPriority | null, tag: string | null): boolean {
  if (priority !== null && task.priority !== priority) return false
  if (tag !== null && !task.tags.includes(tag)) return false
  if (query !== '') {
    const haystack = `${task.id}\n${task.title}\n${task.notes}\n${task.tags.join(' ')}`.toLowerCase()
    if (!haystack.includes(query)) return false
  }
  return true
}

/** True when focus is in a field, so a bare keystroke must not be a shortcut. */
function isTyping(target: EventTarget | null): boolean {
  if (target === null || !(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

/** Build the view component, bound to one API surface. */
export function createTaskBoardView(api: TaskBoardApi): React.FC<ViewProps> {
  return function TaskBoardView({ sessionId }: ViewProps): React.ReactElement {
    const [board, setBoard] = React.useState<BoardView | null>(null)
    const [failure, setFailure] = React.useState<string | null>(null)
    const [stale, setStale] = React.useState(false)
    const [conflict, setConflict] = React.useState(false)
    const [mode, setMode] = React.useState<'board' | 'list'>('board')
    const [query, setQuery] = React.useState('')
    const [priority, setPriority] = React.useState<TaskPriority | null>(null)
    const [tag, setTag] = React.useState<string | null>(null)
    const [selectedId, setSelectedId] = React.useState<string | null>(null)
    const [composing, setComposing] = React.useState(false)
    const [draft, setDraft] = React.useState('')
    const [dragId, setDragId] = React.useState<string | null>(null)
    const [overStatus, setOverStatus] = React.useState<TaskStatus | null>(null)
    const [syncingId, setSyncingId] = React.useState<string | null>(null)
    const [importOpen, setImportOpen] = React.useState(false)
    const [candidates, setCandidates] = React.useState<ImportCandidate[] | null>(null)
    const [picked, setPicked] = React.useState<number[]>([])

    const searchRef = React.useRef<HTMLInputElement | null>(null)
    const draftRef = React.useRef<HTMLInputElement | null>(null)
    // Read inside the poll timer, which must not re-subscribe on every render.
    const revisionRef = React.useRef('')
    const drawerOpenRef = React.useRef(false)
    const loadedRef = React.useRef(false)
    revisionRef.current = board?.revision ?? ''
    drawerOpenRef.current = selectedId !== null
    loadedRef.current = board !== null

    const absorb = React.useCallback((next: BoardView) => {
      setBoard(next)
      setStale(false)
      setFailure(null)
      setConflict(next.error === 'conflict')
    }, [])

    const report = React.useCallback((error: unknown) => {
      setFailure(error instanceof TaskBoardApiError || error instanceof Error ? error.message : String(error))
    }, [])

    const reload = React.useCallback(async (signal?: AbortSignal) => {
      try {
        absorb(await api.board(sessionId, signal))
      } catch (error) {
        if (signal?.aborted !== true) report(error)
      }
    }, [sessionId, absorb, report])

    React.useEffect(() => {
      const controller = new AbortController()
      void reload(controller.signal)
      return () => controller.abort()
    }, [reload])

    // Notice writes from other sessions (and from the model) while open — and
    // recover from a failed first load.
    //
    // The recovery half is not decoration. The panel mounts as soon as its tab
    // is selected, which can be before the host half has finished registering
    // its RPC namespace (a page held open across a DSH restart hits this every
    // time), and that first call comes back 404. Without a retry the board stays
    // null forever behind an error banner, because a revision poll that only
    // reacts to *changes* never re-attempts the load it never made.
    React.useEffect(() => {
      let cancelled = false
      const timer = window.setInterval(() => {
        void (async () => {
          try {
            if (!loadedRef.current) { await reload(); return }
            const current = await api.revision(sessionId)
            if (cancelled || current === revisionRef.current) return
            if (drawerOpenRef.current) setStale(true)
            else await reload()
          } catch {
            // A transient RPC failure is not worth a banner; the next tick retries.
          }
        })()
      }, POLL_MS)
      return () => { cancelled = true; window.clearInterval(timer) }
    }, [sessionId, reload])

    const revision = board?.revision ?? ''
    const readOnly = board?.error !== null && board?.error !== undefined && board.error !== 'conflict'

    const run = React.useCallback(async (operation: () => Promise<BoardView>) => {
      try {
        absorb(await operation())
      } catch (error) {
        report(error)
      }
    }, [absorb, report])

    const createTask = (title: string): void => {
      const trimmed = title.trim()
      if (trimmed === '') return
      void run(() => api.create(sessionId, revision, { title: trimmed }))
    }

    const patchTask = (taskId: string, patch: TaskPatch): void => {
      void run(() => api.update(sessionId, revision, taskId, patch))
    }

    const removeTask = (taskId: string): void => {
      setSelectedId(null)
      void run(() => api.remove(sessionId, revision, taskId))
    }

    const syncTask = (taskId: string): void => {
      setSyncingId(taskId)
      void (async () => {
        try {
          absorb(await api.syncTask(sessionId, taskId))
        } catch (error) {
          report(error)
        } finally {
          setSyncingId(null)
        }
      })()
    }

    const tasks = board?.tasks ?? []
    const normalizedQuery = query.trim().toLowerCase()
    const visible = React.useMemo(
      () => tasks.filter((task) => matches(task, normalizedQuery, priority, tag)).sort(byOrder),
      [tasks, normalizedQuery, priority, tag],
    )
    const selected = selectedId === null ? null : tasks.find((task) => task.id === selectedId) ?? null
    const allTags = React.useMemo(() => {
      const set = new Set<string>()
      for (const task of tasks) for (const item of task.tags) set.add(item)
      return [...set].sort()
    }, [tasks])

    // Keyboard shortcuts. Bound to the window but inert while a field has focus,
    // so typing a task title never triggers "new task" or a status change.
    React.useEffect(() => {
      const onKey = (event: KeyboardEvent): void => {
        if (event.metaKey || event.ctrlKey || event.altKey) return
        if (event.key === 'Escape') {
          if (composing) { setComposing(false); setDraft('') }
          else if (importOpen) setImportOpen(false)
          else setSelectedId(null)
          return
        }
        if (isTyping(event.target)) return
        if (event.key === 'n' || event.key === 'N') {
          event.preventDefault()
          setComposing(true)
          window.setTimeout(() => draftRef.current?.focus(), 0)
          return
        }
        if (event.key === '/') {
          event.preventDefault()
          searchRef.current?.focus()
          return
        }
        if (selected !== null && event.key >= '1' && event.key <= '4') {
          const next = STATUSES[Number(event.key) - 1]
          if (next !== undefined && next !== selected.status) {
            event.preventDefault()
            patchTask(selected.id, { status: next })
          }
          return
        }
        if (selected !== null && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
          const index = visible.findIndex((task) => task.id === selected.id)
          const target = visible[index + (event.key === 'ArrowDown' ? 1 : -1)]
          if (target !== undefined) { event.preventDefault(); setSelectedId(target.id) }
        }
      }
      window.addEventListener('keydown', onKey)
      return () => window.removeEventListener('keydown', onKey)
    })

    const openImport = (): void => {
      setImportOpen(true)
      setCandidates(null)
      setPicked([])
      void (async () => {
        try {
          setCandidates(await api.importable(sessionId, 50))
        } catch (error) {
          report(error)
          setCandidates([])
        }
      })()
    }

    const drop = (status: TaskStatus, beforeId: string): void => {
      const id = dragId
      setDragId(null)
      setOverStatus(null)
      if (id === null || id === beforeId) return
      void run(() => api.move(sessionId, revision, id, status, beforeId))
    }

    const renderCard = (task: Task): React.ReactElement => (
      <div
        key={task.id}
        className={[
          'tb-card',
          `p-${task.priority}`,
          `s-${task.status}`,
          task.id === selectedId ? 'is-selected' : '',
          task.id === dragId ? 'is-dragging' : '',
        ].filter((name) => name !== '').join(' ')}
        draggable={!readOnly}
        onDragStart={() => setDragId(task.id)}
        onDragEnd={() => { setDragId(null); setOverStatus(null) }}
        onDragOver={(event) => { if (dragId !== null) event.preventDefault() }}
        onDrop={(event) => { event.stopPropagation(); drop(task.status, task.id) }}
        onClick={() => setSelectedId(task.id === selectedId ? null : task.id)}
      >
        <div className="tb-card-title">{task.title}</div>
        <div className="tb-card-meta">
          <span className="tb-id">{task.id}</span>
          {task.tags.map((item) => <span key={item} className="tb-tag">{item}</span>)}
          {task.assignee !== null && <span>@{task.assignee}</span>}
          {task.createdBy === 'ai' && <span className="tb-badge-ai" title="AI">✦</span>}
          {task.remote !== null && (
            <a
              className="tb-link"
              href={task.remote.url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(event) => event.stopPropagation()}
            >↗{task.remote.number}</a>
          )}
        </div>
      </div>
    )

    const board_ = (
      <div className="tb-columns">
        {STATUSES.map((status) => {
          const column = visible.filter((task) => task.status === status)
          return (
            <section
              key={status}
              className={`tb-column${overStatus === status ? ' is-over' : ''}`}
              onDragOver={(event) => { if (dragId !== null) { event.preventDefault(); setOverStatus(status) } }}
              onDragLeave={() => setOverStatus((current) => (current === status ? null : current))}
              onDrop={() => drop(status, '')}
            >
              <header className="tb-column-head">
                <span className={`tb-dot s-${status}`} />
                {t(`status.${status}`)}
                <span className="tb-count">{column.length}</span>
              </header>
              <div className="tb-column-body">
                {column.length === 0
                  ? <div className="tb-column-empty">{t('column.empty')}</div>
                  : column.map(renderCard)}
              </div>
            </section>
          )
        })}
      </div>
    )

    const list = (
      <div className="tb-list">
        {visible.map((task) => (
          <div
            key={task.id}
            className={`tb-row s-${task.status}${task.id === selectedId ? ' is-selected' : ''}`}
            onClick={() => setSelectedId(task.id === selectedId ? null : task.id)}
          >
            <span className={`tb-dot s-${task.status}`} />
            <span className={`tb-prio p-${task.priority}`}>{task.priority}</span>
            <span className="tb-id">{task.id}</span>
            <span className="tb-row-title">{task.title}</span>
            {task.tags.map((item) => <span key={item} className="tb-tag">{item}</span>)}
            {task.remote !== null && (
              <a
                className="tb-link"
                href={task.remote.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(event) => event.stopPropagation()}
              >↗</a>
            )}
          </div>
        ))}
      </div>
    )

    const empty = (
      <div className="tb-empty">
        <h3>{t('board.empty.title')}</h3>
        <p>{t('board.empty.body')}</p>
        <div className="tb-empty-actions">
          <button
            type="button"
            className="tb-primary"
            onClick={() => { setComposing(true); window.setTimeout(() => draftRef.current?.focus(), 0) }}
          >{t('board.empty.create')}</button>
          {board?.sync.enabled === true && (
            <button type="button" className="tb-ghost" onClick={openImport}>{t('board.empty.import')}</button>
          )}
        </div>
        <p style={{ opacity: .7 }}>{t('board.empty.askHint')}</p>
      </div>
    )

    return (
      <div className="tb-root" style={{ position: 'relative' }}>
        <div className="tb-toolbar">
          <div className="tb-seg">
            <button type="button" className={mode === 'board' ? 'is-on' : ''} onClick={() => setMode('board')}>
              {t('toolbar.view.board')}
            </button>
            <button type="button" className={mode === 'list' ? 'is-on' : ''} onClick={() => setMode('list')}>
              {t('toolbar.view.list')}
            </button>
          </div>
          <input
            ref={searchRef}
            className="tb-search"
            value={query}
            placeholder={t('toolbar.search')}
            onChange={(event) => setQuery(event.target.value)}
          />
          {PRIORITIES.map((item) => (
            <button
              key={item}
              type="button"
              className={`tb-chip${priority === item ? ' is-on' : ''}`}
              onClick={() => setPriority(priority === item ? null : item)}
            >{item}</button>
          ))}
          {allTags.slice(0, 6).map((item) => (
            <button
              key={item}
              type="button"
              className={`tb-chip${tag === item ? ' is-on' : ''}`}
              onClick={() => setTag(tag === item ? null : item)}
            >{item}</button>
          ))}
          <button
            type="button"
            className="tb-primary"
            disabled={readOnly}
            onClick={() => { setComposing(true); window.setTimeout(() => draftRef.current?.focus(), 0) }}
          >{t('toolbar.new')}</button>
          {board?.sync.enabled === true && (
            <button type="button" className="tb-ghost" onClick={openImport}>{t('board.empty.import')}</button>
          )}
          <span className="tb-hint">{t('toolbar.hint')}</span>
        </div>

        {composing && (
          <div className="tb-compose">
            <input
              ref={draftRef}
              value={draft}
              placeholder={t('new.placeholder')}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={() => { if (draft.trim() === '') setComposing(false) }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  createTask(draft)
                  setDraft('')
                } else if (event.key === 'Escape') {
                  setComposing(false)
                  setDraft('')
                }
              }}
            />
          </div>
        )}

        {stale && (
          <div className="tb-notice is-warn">
            {t('board.stale')}
            <button type="button" className="tb-ghost" onClick={() => void reload()}>{t('board.stale.reload')}</button>
          </div>
        )}
        {conflict && <div className="tb-notice is-warn">{t('board.conflict')}</div>}
        {readOnly && <div className="tb-notice is-error">{t('board.corrupt')} {board?.error}</div>}
        {failure !== null && (
          <div className="tb-notice is-error">
            {t('error.generic')}{failure}
            <button type="button" className="tb-ghost" onClick={() => void reload()}>{t('board.retry')}</button>
          </div>
        )}

        <div className="tb-body">
          <div className="tb-main">
            {board === null
              ? <div className="tb-empty"><p>{t('board.loading')}</p></div>
              : tasks.length === 0
                ? empty
                : mode === 'board' ? board_ : list}
          </div>
          {selected !== null && (
            <TaskDrawer
              task={selected}
              sync={board?.sync ?? { enabled: false, provider: null, repo: null }}
              syncing={syncingId === selected.id}
              readOnly={readOnly}
              onPatch={(patch) => patchTask(selected.id, patch)}
              onDelete={() => removeTask(selected.id)}
              onSync={() => syncTask(selected.id)}
              onUnlink={() => void run(() => api.unlink(sessionId, revision, selected.id))}
              onClose={() => setSelectedId(null)}
            />
          )}
        </div>

        {importOpen && (
          <div className="tb-modal-backdrop" onClick={() => setImportOpen(false)}>
            <div className="tb-modal" onClick={(event) => event.stopPropagation()}>
              <div className="tb-modal-head">{t('import.title')}</div>
              <div className="tb-modal-body">
                {candidates === null
                  ? <p className="tb-meta">{t('board.loading')}</p>
                  : candidates.length === 0
                    ? <p className="tb-meta">{t('import.empty')}</p>
                    : candidates.map((issue) => (
                      <label key={issue.number} className="tb-issue">
                        <input
                          type="checkbox"
                          checked={picked.includes(issue.number)}
                          onChange={(event) => setPicked(event.target.checked
                            ? [...picked, issue.number]
                            : picked.filter((value) => value !== issue.number))}
                        />
                        <span>
                          <strong>#{issue.number}</strong> {issue.title}
                          {issue.labels.length > 0 && (
                            <span> {issue.labels.map((label) => (
                              <span key={label} className="tb-tag">{label}</span>
                            ))}</span>
                          )}
                        </span>
                      </label>
                    ))}
              </div>
              <div className="tb-modal-foot">
                <button type="button" className="tb-ghost" onClick={() => setImportOpen(false)}>{t('import.cancel')}</button>
                <button
                  type="button"
                  className="tb-primary"
                  disabled={picked.length === 0}
                  onClick={() => {
                    setImportOpen(false)
                    void run(() => api.importIssues(sessionId, revision, picked))
                  }}
                >{t('import.confirm')}</button>
              </div>
            </div>
          </div>
        )}
      </div>
    )
  }
}
