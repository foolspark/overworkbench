// tabs/title.js — 分頁標題與 Terminal 分頁徽章（T-040 R8 從 tabs.js 拆出；門面 re-export tabTitle、shellBadge）
import { h, icon } from '../util.js';
import { S } from '../store.js';
import { isShell } from './state.js';

const baseName = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p || '';
export function tabTitle(t) {
  if (isShell(t)) return `Terminal · ${baseName(t.cwd) || '~'}`;
  const c = t.sessionId && S.byId.get(t.sessionId);
  return (c && c.title) || t.title || '新對話';
}
// Terminal 分頁的徽章：一律顯示（跟 agent 徽章同一個樣式，顏色用次要字色）
export function shellBadge() {
  const el = h('span.abadge', { title: 'Terminal', role: 'img', 'aria-label': 'Terminal' }, icon('terminal'));
  el.style.setProperty('--agent-color', 'var(--dim)');
  return el;
}
