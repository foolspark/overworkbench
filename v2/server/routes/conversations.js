// 對話：清單、全文、搜尋、用量、改名、生命週期、萃取知識。讀對話內容一律經該對話 agent 的 SessionStore（conv.storeOf）。
import fs from 'node:fs';
import * as conv from '../../core/conversations.js';
import { explorer } from '../../core/reveal.js';
import { titleExcerpt, startTitleJob } from '../../core/autotitle.js';
import { convmeta, isColor, keyOf } from '../../core/convmeta.js';
import { LEGACY_AGENT } from '../../core/agents/index.js';
import { harvestConversation } from '../../core/harvest.js';
import { startBgJob, pickRunner, bgUnsupported } from '../../core/bgjobs.js';
import { settings, state } from '../../core/settings.js';
import { contextWindowOf } from '../../core/ctxwin.js';
import { unsupported } from '../../core/agents/gate.js';
import { convGate } from '../../core/plugins.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 萃取後長出的內容超過這個量才算「有新內容」（claude 結束時會補寫幾百 bytes 的收尾記錄，不算）
const HARVEST_GROW = 2048;
const harvestedOf = (h, c) => (h ? { at: h.at, fresh: c.size > h.size + HARVEST_GROW } : null);

export default function mount(app, { terms, ptyInfo, jobs, broadcast, convs, findConv, convChanged: changed }) {
  const need = async (req, res) => {
    const c = await findConv(req.params.id);
    if (!c) { res.status(404).json({ ok: false, error: '找不到該對話' }); return null; }
    return c;
  };

  app.get('/api/conversations', async (req, res) => {
    const [list, st] = await Promise.all([convs(!!req.query.fresh), state.get()]);
    const pinned = new Set(st.pinned);
    res.json({ ok: true, list: list.map((c) => ({ ...c, pinned: pinned.has(c.id), harvested: harvestedOf(st.harvested[c.id], c) })), terms: terms.list(), pty: terms.available, ptyMode: ptyInfo.mode, ptyReason: ptyInfo.reason });
  });

  app.get('/api/conversations/:id/messages', async (req, res) => {
    const c = await need(req, res); if (!c) return;
    res.json({ ok: true, conv: c, messages: await conv.storeOf(c).messages(c.file, String(req.query.q || '')) });
  });

  app.get('/api/conversations/:id/usage', async (req, res) => {
    const c = await need(req, res); if (!c) return;
    const u = await conv.storeOf(c).usage(c.file);
    // 分母：store 自己讀得到（codex rollout 的 model_context_window，caps.contextWindow:'rollout'）就用它，否則照舊（claude 的 relay 記錄 → 猜 → 設定值）
    const win = u && u.contextWindow ? { contextWindow: u.contextWindow, windowSource: 'rollout' } : await contextWindowOf(c.id, u ? u.tokens : 0, (await settings.get()).contextWindow);
    res.json({ ok: !!u, ...(u || {}), ...win });
  });

  app.get('/api/search', async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (q.length < 2) return res.json({ ok: true, hits: [] });
    const list = await convs();
    const hits = [];
    for (let i = 0; i < list.length; i += 8) {
      const part = await Promise.all(list.slice(i, i + 8).map(async (c) => { const r = await conv.storeOf(c).search(c.file, q); return r ? { id: c.id, ...r } : null; }));
      hits.push(...part.filter(Boolean));
    }
    res.json({ ok: true, hits: hits.sort((a, b) => b.count - a.count) });
  });

  app.post('/api/conversations/:id/rename', async (req, res) => {
    const c = await need(req, res); if (!c) return;
    const title = await conv.rename(c, req.body && req.body.title);
    changed(); res.json({ ok: true, title });
  });

  // AI 命名：文字經 store.messages()（所有 agent），背景 job 跑 claude -p，結果經 conv.rename 寫回（claude→jsonl、其他→convmeta）（#85）
  app.post('/api/conversations/:id/autotitle', async (req, res) => {
    const p = pickRunner('title', await settings.get()); if (!p) return res.json(bgUnsupported()); // 沒有 runner 做得到（零啟用、claude 關閉且沒有別的）：AC9.5
    const c = await need(req, res); if (!c) return;
    const ex = await titleExcerpt(c);
    if (!ex) return res.json({ ok: false, error: '對話內容太少，無法命名' });
    res.json({ ok: true, job: startTitleJob({ jobs, conv: c, excerpt: ex, changed, note: p.note }) });
  });

  // 分頁顏色（R12）：寫工作台的 convmeta.json，所有 agent 都可以；key 由 server 用記錄的 agent＋id 組（不收前端報的 agent）。
  // claude 分頁的 /color 由前端照舊送進終端（inspector.js），這裡只記 App 的值
  app.post('/api/conversations/:id/color', async (req, res) => {
    const c = await need(req, res); if (!c) return;
    const color = req.body && req.body.color;
    if (!isColor(color)) return res.json({ ok: false, error: '不認得的顏色' });
    if (!keyOf(c.agent || LEGACY_AGENT, c.id)) return res.json({ ok: false, error: '這筆對話的 id 不是 UUID（舊版封存檔），不能記顏色' });
    await convmeta.setColor(c.agent || LEGACY_AGENT, c.id, color);
    changed(); res.json({ ok: true, color });
  });

  app.post('/api/conversations/:id/pin', async (req, res) => {
    const id = req.params.id, on = !!(req.body && req.body.pinned);
    await state.update((s) => { s.pinned = s.pinned.filter((x) => x !== id); if (on) s.pinned.unshift(id); });
    changed(); res.json({ ok: true });
  });

  // 對話有開著的終端時先要求確認（force），再關終端、等 pty 放開檔案才搬。刪除＝送進系統回收區（Windows 資源回收筒／macOS 垃圾桶）
  const OPS = { archive: conv.archive, restore: conv.restore, delete: conv.remove };
  for (const op of Object.keys(OPS)) {
    app.post(`/api/conversations/:id/${op}`, async (req, res) => {
      const c = await need(req, res); if (!c) return;
      // 存檔唯讀的 agent（caps.lifecycle.archive=false，codex）：先擋，不要先關掉它的分頁（#83）；形狀與其他 unsupported 一致（#86）
      if (!conv.lifecycleOk(c)) return res.json({ ...unsupported('歸檔／還原／刪除', c.agent), error: '這個 agent 的對話存檔是唯讀的，不能歸檔、還原或刪除' });
      const live = terms.bySession(c.id);
      if (live) {
        if (!(req.body && req.body.force)) return res.status(409).json({ ok: false, live: true, error: '這個對話正開在分頁中' });
        terms.kill(live.id); broadcast({ t: 'term-closed', id: live.id }); await sleep(600);
      }
      const r = await OPS[op](c);
      changed(); res.json({ ok: true, ...r });
    });
  }

  // 只接受已知對話的 cwd
  app.post('/api/conversations/:id/reveal', async (req, res) => {
    const c = await need(req, res); if (!c) return;
    const dir = c.projectCwd || c.cwd;
    if (!dir || !fs.existsSync(dir)) return res.json({ ok: false, error: '工作目錄不存在' });
    res.json(explorer(dir));
  });

  // 走背景 job（fork 對話），不注入原對話
  app.post('/api/conversations/:id/harvest', async (req, res) => {
    // claude-session：只有 claude runner 做得到；claude 關閉＝unsupported，先於其他檢查（AC10.10）
    const se = await settings.get();
    if (!pickRunner('harvest', se)) return res.json(bgUnsupported());
    const c = await need(req, res); if (!c) return;
    const no = convGate('knowledge', c, se); if (no) return res.json(no); // 以對話的 agent 為準：fork 的是 claude 的存檔（#86）；se＝上面讀的設定（claude 沒啟用也擋，D20）
    const size = c.size;
    res.json(startBgJob(jobs, 'harvest', se, { kind: 'harvest', label: `萃取知識：${c.title}`, key: 'harvest:' + c.id }, async ({ signal, progress }) => {
      const r = await harvestConversation(c, { signal, progress });
      // 記下萃取時的大小：之後對話再長出內容，清單上的「已萃取」標籤加紅點
      await state.update((s) => { delete s.harvested[c.id]; s.harvested[c.id] = { at: Date.now(), size }; });
      changed();
      return r;
    }));
  });
}
