// CC-72：打開快取已過期、上下文 ≥ 10 萬的 claude 對話時，在終端右上角放一張不擋操作的小卡，建議先壓縮或開新對話。
// 判定在 cachehint-map.js；開分頁的入口（側欄、對話選單、命令面板）都經過 tabs.js 的 openConversation，由它發 conv-opened。
// 同一對話在這次 App 執行只提示一次；使用者在終端送出任何一句就收起。
import { h, toast, withIcon, icon } from '../util.js';
import { api, bus } from '../api.js';
import { inject, startConversation, activate, T } from '../tabs.js';
import { shouldCheck, hintPlan, hintText, hintActions, compactPlan, isSubmit, COMPACT_CMD } from '../cachehint-map.js';

const seen = new Set(); // 這次執行提示過（或判定過不用提示）的對話 id
const extra = []; // 擴充選項：{ id, icon, label, run({ conv, tab }), when?({ conv, tab }) }（CC-73 的「用詳細接續開新對話」掛在這裡；when 回 false 就不列）
export function registerHintAction(a) { if (a && a.id && !extra.some((x) => x.id === a.id)) extra.push(a); }

const RUN = {
  compact: ({ tab }) => {
    const p = compactPlan(tab);
    if (!p.send) { toast(p.msg, { err: true }); return false; } // 小卡留著，等 claude 回完再按
    if (T.active !== tab.id) activate(tab.id);
    return inject(COMPACT_CMD, { tab });
  },
  new: async ({ conv, tab }) => {
    const t = await startConversation({ cwd: tab.cwd || conv.projectCwd || 'last', agent: conv.agent || 'claude' });
    return !!t;
  },
  skip: () => true,
};

function show(conv, tab, usage) {
  tab.pane.querySelector('.cache-hint')?.remove();
  const close = () => { card.remove(); sub?.dispose(); };
  const acts = hintActions(extra.filter((x) => !x.when || x.when({ conv, tab })).map(({ id, icon: ic, label }) => ({ id, icon: ic, label })));
  const card = h('div.cache-hint', { role: 'status' },
    h('div.ch-msg', icon('triangle-alert'), h('span', hintText(usage))),
    h('div.ch-acts', acts.map((a) => h('button', { type: 'button', on: { click: async (e) => {
      e.stopPropagation();
      const fn = RUN[a.id] || extra.find((x) => x.id === a.id)?.run;
      if (fn && (await fn({ conv, tab })) !== false) close();
    } } }, withIcon(a.icon, a.label)))));
  const sub = tab.term.onData((d) => { if (isSubmit(d)) close(); }); // 使用者送出了一句：不再提示
  tab.pane.append(card);
}

async function check({ conv, tab }) {
  if (!tab?.pane || !shouldCheck({ conv, seen })) return;
  seen.add(conv.id);
  const u = await api.get(`/api/conversations/${conv.id}/usage`);
  const usage = u && u.ok ? u : null;
  if (hintPlan({ conv, usage }).show && tab.pane.isConnected) show(conv, tab, usage);
}

export function wireCacheHint() { bus.on('conv-opened', (m) => { check(m).catch(() => { /* 查不到用量＝不提示 */ }); }); }
