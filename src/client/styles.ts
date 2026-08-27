/**
 * The panel's stylesheet, injected once per page.
 *
 * Colours come from the shell's theme tokens (`--dsw-alias-*`) rather than
 * literals, so the panel follows light/dark and any theme override without this
 * bundle knowing which one is active. The only literal colours are the four
 * priority accents and the status dots, which carry meaning of their own and
 * must stay recognisable across themes.
 *
 * Everything is scoped under `.tb-root`. No product DOM is selected and no
 * global element rule is emitted, so the panel cannot restyle the rest of the
 * shell.
 */

const STYLE_ID = 'dsh-task-board-styles'

const CSS = `
.tb-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
}
.tb-root * { box-sizing: border-box; }

/* ---------- toolbar ---------- */
.tb-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  flex: 0 0 auto;
  flex-wrap: wrap;
}
.tb-seg {
  display: inline-flex;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 7px;
  overflow: hidden;
}
.tb-seg button {
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  padding: 4px 11px;
  font-size: 12px;
  cursor: pointer;
}
.tb-seg button.is-on {
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
}
.tb-search {
  flex: 1 1 180px;
  min-width: 120px;
  padding: 5px 10px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  color: inherit;
  font: inherit;
  font-size: 12px;
}
.tb-search:focus { outline: none; border-color: var(--dsw-alias-brand-primary); }
.tb-chip {
  border: 1px solid var(--dsw-alias-border-l1);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  border-radius: 999px;
  padding: 3px 10px;
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}
.tb-chip.is-on {
  border-color: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-brand-primary);
}
.tb-primary {
  border: 0;
  border-radius: 7px;
  background: var(--dsw-alias-brand-primary);
  color: #fff;
  padding: 5px 13px;
  font-size: 12px;
  cursor: pointer;
}
.tb-ghost {
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 7px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  padding: 4px 11px;
  font-size: 12px;
  cursor: pointer;
}
.tb-ghost:hover { color: var(--dsw-alias-label-primary); }
.tb-hint {
  margin-left: auto;
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  opacity: .7;
  white-space: nowrap;
}

/* ---------- notices ---------- */
.tb-notice {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 14px;
  font-size: 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
}
.tb-notice.is-warn { color: var(--dsw-alias-state-warn-primary); }
.tb-notice.is-error { color: var(--dsw-alias-state-error-primary); }

/* ---------- body ---------- */
.tb-body { flex: 1 1 auto; min-height: 0; display: flex; }
.tb-main { flex: 1 1 auto; min-width: 0; overflow: auto; }

/* ---------- board ---------- */
.tb-columns {
  display: grid;
  grid-template-columns: repeat(4, minmax(200px, 1fr));
  gap: 12px;
  padding: 14px;
  align-items: start;
  min-height: 100%;
}
.tb-column {
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  display: flex;
  flex-direction: column;
  min-height: 120px;
}
.tb-column.is-over { border-color: var(--dsw-alias-brand-primary); }
.tb-column-head {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 9px 11px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.tb-dot { width: 7px; height: 7px; border-radius: 50%; flex: 0 0 auto; }
.tb-dot.s-todo { background: #8a8f98; }
.tb-dot.s-doing { background: #3b82f6; }
.tb-dot.s-blocked { background: #ef4444; }
.tb-dot.s-done { background: #22c55e; }
.tb-count { margin-left: auto; opacity: .65; }
.tb-column-body { padding: 8px; display: flex; flex-direction: column; gap: 7px; }
.tb-column-empty {
  border: 1px dashed var(--dsw-alias-border-l1);
  border-radius: 8px;
  padding: 14px;
  text-align: center;
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  opacity: .6;
}

/* ---------- card ---------- */
.tb-card {
  position: relative;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  padding: 8px 10px 8px 13px;
  cursor: pointer;
  overflow: hidden;
}
.tb-card:hover { border-color: var(--dsw-alias-border-l2); }
.tb-card.is-selected { border-color: var(--dsw-alias-brand-primary); }
.tb-card.is-dragging { opacity: .45; }
.tb-card::before {
  content: '';
  position: absolute;
  left: 0; top: 0; bottom: 0;
  width: 3px;
}
.tb-card.p-P0::before { background: #ef4444; }
.tb-card.p-P1::before { background: #f59e0b; }
.tb-card.p-P2::before { background: #3b82f6; }
.tb-card.p-P3::before { background: #6b7280; }
.tb-card-title { line-height: 1.45; word-break: break-word; }
.tb-card.s-done .tb-card-title { opacity: .55; text-decoration: line-through; }
.tb-card-meta {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 6px;
  flex-wrap: wrap;
  font-size: 10px;
  color: var(--dsw-alias-label-secondary);
}
.tb-tag {
  background: var(--dsw-alias-bg-base);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 4px;
  padding: 0 5px;
  line-height: 16px;
}
.tb-id { opacity: .55; font-variant-numeric: tabular-nums; }
.tb-badge-ai { color: var(--dsw-alias-brand-primary); opacity: .85; }
.tb-link { color: var(--dsw-alias-brand-primary); text-decoration: none; }
.tb-link:hover { text-decoration: underline; }

/* ---------- list view ---------- */
.tb-list { padding: 8px 14px 14px; display: flex; flex-direction: column; }
.tb-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 6px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  cursor: pointer;
}
.tb-row:hover { background: var(--dsw-alias-bg-layer-1); }
.tb-row.is-selected { background: var(--dsw-alias-bg-layer-2); }
.tb-row-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tb-row.s-done .tb-row-title { opacity: .55; text-decoration: line-through; }
.tb-prio { font-size: 10px; font-weight: 600; letter-spacing: .3px; }
.tb-prio.p-P0 { color: #ef4444; }
.tb-prio.p-P1 { color: #f59e0b; }
.tb-prio.p-P2 { color: #3b82f6; }
.tb-prio.p-P3 { color: #6b7280; }

/* ---------- empty state ---------- */
.tb-empty {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 40px 24px;
  text-align: center;
}
.tb-empty h3 { margin: 0; font-size: 15px; font-weight: 600; }
.tb-empty p { margin: 0; max-width: 420px; font-size: 12px; color: var(--dsw-alias-label-secondary); line-height: 1.6; }
.tb-empty-actions { display: flex; gap: 8px; margin-top: 6px; flex-wrap: wrap; justify-content: center; }

/* ---------- drawer ---------- */
.tb-drawer {
  flex: 0 0 340px;
  width: 340px;
  border-left: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.tb-drawer-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.tb-drawer-body { flex: 1 1 auto; overflow: auto; padding: 12px; display: flex; flex-direction: column; gap: 12px; }
.tb-field { display: flex; flex-direction: column; gap: 5px; }
.tb-label { font-size: 11px; color: var(--dsw-alias-label-secondary); }
.tb-input, .tb-textarea, .tb-select {
  width: 100%;
  padding: 6px 9px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-base);
  color: inherit;
  font: inherit;
  font-size: 12px;
}
.tb-input:focus, .tb-textarea:focus, .tb-select:focus {
  outline: none;
  border-color: var(--dsw-alias-brand-primary);
}
.tb-title-input { font-size: 14px; font-weight: 600; }
.tb-textarea { min-height: 140px; resize: vertical; line-height: 1.6; }
.tb-duo { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.tb-md { font-size: 12px; line-height: 1.7; word-break: break-word; }
.tb-md h1, .tb-md h2, .tb-md h3 { margin: 10px 0 4px; font-size: 13px; }
.tb-md p { margin: 6px 0; }
.tb-md ul, .tb-md ol { margin: 6px 0; padding-left: 20px; }
.tb-md code {
  background: var(--dsw-alias-bg-layer-2);
  border-radius: 4px;
  padding: 1px 4px;
  font-size: 11px;
}
.tb-md pre {
  background: var(--dsw-alias-bg-layer-2);
  border-radius: 7px;
  padding: 9px;
  overflow: auto;
  margin: 7px 0;
}
.tb-md pre code { background: none; padding: 0; }
.tb-md blockquote {
  margin: 7px 0;
  padding-left: 10px;
  border-left: 2px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-secondary);
}
.tb-sync {
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  padding: 9px 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
}
.tb-sync-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.tb-meta { font-size: 11px; color: var(--dsw-alias-label-secondary); line-height: 1.7; opacity: .8; }
.tb-danger {
  border: 1px solid var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
  background: transparent;
  border-radius: 7px;
  padding: 5px 11px;
  font-size: 12px;
  cursor: pointer;
  align-self: flex-start;
}

/* ---------- inline composer ---------- */
.tb-compose { padding: 10px 14px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.tb-compose input {
  width: 100%;
  padding: 7px 11px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-bg-layer-1);
  color: inherit;
  font: inherit;
  font-size: 13px;
}
.tb-compose input:focus { outline: none; }

/* ---------- import dialog ---------- */
.tb-modal-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, .35);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 20;
}
.tb-modal {
  width: min(560px, 90%);
  max-height: 76%;
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-overlay);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 12px;
  overflow: hidden;
}
.tb-modal-head { padding: 12px 14px; border-bottom: 1px solid var(--dsw-alias-border-l1); font-size: 13px; font-weight: 600; }
.tb-modal-body { flex: 1 1 auto; overflow: auto; padding: 8px 14px; }
.tb-modal-foot { padding: 10px 14px; border-top: 1px solid var(--dsw-alias-border-l1); display: flex; gap: 8px; justify-content: flex-end; }
.tb-issue { display: flex; gap: 9px; align-items: flex-start; padding: 7px 0; border-bottom: 1px solid var(--dsw-alias-border-l1); font-size: 12px; }
.tb-issue:last-child { border-bottom: 0; }
`

/**
 * Insert the stylesheet once.
 *
 * Guarded by element id rather than a module flag: the bundle can be evaluated
 * again after a hot reload, and a second identical `<style>` would leave a
 * stale copy behind when the first is removed.
 */
export function installStyles(): void {
  if (typeof document !== 'object' || document === null) return
  if (document.getElementById(STYLE_ID) !== null) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = CSS
  document.head.appendChild(style)
}
