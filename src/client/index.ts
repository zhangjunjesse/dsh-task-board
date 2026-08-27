/**
 * Client half of dsh-task-board: contributes a "任务" tab to `conversation.view`
 * next to Chat and Trajectory. Selecting it swaps the whole conversation body
 * for the workspace task board.
 *
 * The registration is wrapped in `slots.inject` because a bare `register` would
 * throw when this bundle loads before ui-conversation declares the slot. A fresh
 * entry id sits alongside the built-in tabs (reusing a shipped id would replace
 * one); the tab strip orders entries by plugin load order rather than by
 * `order`, so `order: 110` states intent while the real position follows the
 * profile.
 */
import { createApi } from './api.js'
import { createTaskBoardView } from './TaskBoardView.js'
import { installStyles } from './styles.js'
import { t } from './locales.js'
import type { Context } from './types.js'

/** Services required before the panel can register (client runtime provides both). */
export const inject = ['slots', 'connection']

/**
 * Client plugin body.
 * @param ctx - the client cordis context (slots + connection).
 */
export function apply(ctx: Context): void {
  installStyles()
  const TaskBoardView = createTaskBoardView(createApi(ctx.connection))
  ctx.slots.inject('conversation.view', () => ctx.slots.register({
    name: 'conversation.view',
    id: 'task-board',
    order: 110,
    label: () => t('view.label'),
  }, TaskBoardView))
}
