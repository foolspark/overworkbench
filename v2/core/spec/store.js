// v2/core/spec/store.js — 執行紀錄與偏好。原子寫入（tmp → rename）；資料夾在 ~/.claude/cc-client/spec/。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

// 舊紀錄升級後的提示（T-015 AC11.1）
export const UPGRADED = '流程已更新，按重試從「草案與審查」繼續';

export function createStore(dataDir) {
  const runsDir = path.join(dataDir, 'runs');
  fs.mkdirSync(runsDir, { recursive: true });
  const prefsFile = path.join(dataDir, 'prefs.json');

  const writeJson = (file, v) => {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(v, null, 1));
    fs.renameSync(tmp, file);
  };
  const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
  const runFile = (id) => path.join(runsDir, id, 'run.json');
  // T-015 R11：七步流程（有 planAsk「草案提問」、review「定案審查」）的舊紀錄。
  // 已完成的照存檔顯示（寫出的 spec 檔與 steps.spec 不動，舊的兩步拿掉——之後重跑或調整才不會被當成跑到一半的舊紀錄）；
  // 還沒完成的：已回答的 PQ／GAP 決策保留、沒回答的題丟掉，
  // 已有草案的改成停在「草案與審查」等重試（以既有草案為底修訂，舊審查的缺口與修正交給修訂），還沒有草案的照新流程往下跑
  const upgrade = (run) => {
    const st = run?.steps;
    if (!st || (!st.planAsk && !st.review)) return run;
    if (run.status === 'done' && !run.adjusting) { delete st.planAsk; delete st.review; delete run.reviewRound; return run; }
    const decided = new Set((run.decisions || []).map((d) => d.q));
    run.questions = (run.questions || []).filter((q) => !['planAsk', 'review'].includes(q.step) || decided.has(q.id));
    const old = st.review?.out;
    delete st.planAsk; delete st.review; delete run.reviewRound;
    if (!st.plan?.out) {
      if (['planAsk', 'review'].includes(run.waiting?.step)) Object.assign(run, { waiting: null, status: 'error', error: UPGRADED });
      return run;
    }
    const review = old ? { checklist: old.checklist || [], escapes: [], fixes: [...(old.fixes || []), ...(old.gaps || []).map((g) => ({ target: g.ac || g.slice || 'spec', problem: g.missing, suggestion: g.suggestion || '' }))] } : null;
    st.plan = { ...st.plan, status: 'error', error: UPGRADED, reviseBase: { draft: st.plan.out, review } };
    st.spec = { status: 'pending', log: [] };
    Object.assign(run, { waiting: null, status: 'error', error: UPGRADED });
    return run;
  };
  // usage-cli 擁有的欄位（devCost、outcome）另存 runs/<id>/devcost.json：CLI 只寫這個檔、引擎只寫 run.json，
  // 兩個行程各自整檔原子寫入自己的檔，不會互相蓋掉對方的讀改寫；讀 run 時疊上去（run.json 裡可能留著的舊副本以它為準）
  const costFile = (id) => path.join(runsDir, id, 'devcost.json');
  const CLI_KEYS = ['devCost', 'outcome'];
  const readCost = (id) => { const c = /^[\w-]+$/.test(String(id)) ? readJson(costFile(id), null) : null; return c && typeof c === 'object' ? c : null; };
  const overlay = (run, id) => { const c = run && readCost(id); if (c) for (const k of CLI_KEYS) if (c[k] !== undefined) run[k] = c[k]; return run; };
  const readRun = (id) => overlay(upgrade(readJson(runFile(id), null)), id);

  return {
    dataDir,
    newId: () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12) + '-' + randomUUID().slice(0, 6),
    // 整份存檔前保留磁碟上的 devCost（T-039 AC3.6）：有 devcost.json 就把 CLI 的欄位（devCost、outcome）設到 run；
    // 沒有就退回舊做法（run.json 裡的 devCost，舊版 usage-cli 寫在那）；回傳同一個 run；讀不到原樣回傳；不寫檔
    mergeDevCost(run) {
      if (readCost(run?.id)) return overlay(run, run.id);
      const disk = /^[\w-]+$/.test(String(run?.id)) ? readJson(runFile(run.id), null) : null;
      if (disk && disk.devCost !== undefined) run.devCost = disk.devCost;
      return run;
    },
    // usage-cli 的回填出口：只寫 devcost.json（devCost、outcome），不碰 run.json；回傳寫入的內容
    saveDevCost(id, { devCost, outcome } = {}) {
      if (!/^[\w-]+$/.test(String(id))) throw new Error(`run id 不合法：${id}`);
      const v = { ...(readCost(id) || {}), ...(devCost !== undefined ? { devCost } : {}), ...(outcome !== undefined ? { outcome } : {}) };
      fs.mkdirSync(path.dirname(costFile(id)), { recursive: true });
      writeJson(costFile(id), v);
      return v;
    },
    saveRun(run) {
      fs.mkdirSync(path.dirname(runFile(run.id)), { recursive: true });
      run.updatedAt = new Date().toISOString();
      writeJson(runFile(run.id), run);
    },
    // 簡易版本（T-022 R4）：每次規格變動存一份到 runs/<id>/versions/<序號>-<step>-<label>.json；只寫不讀，不動 run.json。
    // 檔名只用英數（Node 25 的 rmSync 刪非 ASCII 路徑會靜默失敗）；移除紀錄時整個資料夾跟著搬進 trash
    saveVersion(run, { step, label, data, patch }) {
      const dir = path.join(path.dirname(runFile(run.id)), 'versions');
      fs.mkdirSync(dir, { recursive: true });
      const n = fs.readdirSync(dir).filter((f) => /^\d{3}-/.test(f)).length + 1;
      const file = path.join(dir, `${String(n).padStart(3, '0')}-${step}-${label}.json`);
      fs.writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), step, label, data, ...(patch ? { patch } : {}) }, null, 1));
      return file;
    },
    loadRun: (id) => (/^[\w-]+$/.test(id) ? readRun(id) : null),
    listRuns() {
      let names = [];
      try { names = fs.readdirSync(runsDir); } catch { /* */ }
      return names.map(readRun).filter(Boolean)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    },
    // 移除＝搬進 spec/trash/（不真的刪，要救回來就搬回 runs/）；withFile 時連輸出的 spec 檔一起搬
    removeRun(id, { withFile = false } = {}) {
      const run = this.loadRun(id);
      if (!run) return null;
      const dest = path.join(dataDir, 'trash', `${id}-${Date.now()}`);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.renameSync(path.dirname(runFile(id)), dest);
      const f = run.result?.file;
      if (withFile && f && fs.existsSync(f)) {
        try { fs.renameSync(f, path.join(dest, path.basename(f))); } catch { fs.copyFileSync(f, path.join(dest, path.basename(f))); fs.unlinkSync(f); }
      }
      return dest;
    },
    // 漏問＝流程缺陷（T-015 R8）：跨 run 累計，一行一件，之後拿來改第 1～3 步的提示詞
    appendEscapes(run, escapes) {
      const date = new Date().toISOString().slice(0, 10);
      const lines = (escapes || []).map((e) => JSON.stringify({ date, runId: run.id, ticket: run.input?.ticketId || '', project: run.input?.project || '', missing: String(e?.missing || ''), suggestion: String(e?.suggestion || ''), shouldBeAsked: String(e?.shouldBeAsked || '') }));
      if (lines.length) fs.appendFileSync(path.join(dataDir, 'escapes.jsonl'), lines.join('\n') + '\n');
    },
    // 開發段違反項（T-039 R7）：寫 dev-escapes.jsonl（和 escapes.jsonl 同資料夾，不回流提示詞）；
    // 依 run、clause、file、line、what 去重（含同批內），只附加新的，回傳實際寫入筆數
    appendDevEscapes(rows) {
      const f = path.join(dataDir, 'dev-escapes.jsonl');
      const key = (e) => JSON.stringify([e?.run, e?.clause, e?.file, e?.line, e?.what]);
      const seen = new Set();
      let text = '';
      try { text = fs.readFileSync(f, 'utf8'); } catch { /* 沒檔 */ }
      for (const l of text.split(/\r?\n/)) { if (!l.trim()) continue; try { seen.add(key(JSON.parse(l))); } catch { /* 壞行略過 */ } }
      const at = new Date().toISOString();
      const lines = [];
      for (const r of Array.isArray(rows) ? rows : []) {
        if (!r || typeof r !== 'object') continue;
        const k = key(r);
        if (seen.has(k)) continue;
        seen.add(k);
        lines.push(JSON.stringify({ ...r, at }));
      }
      // 上次寫到一半留下沒換行的尾行：先補換行，新紀錄才不會接在壞行後面一起變成讀不了
      const lead = text && !text.endsWith('\n') ? '\n' : '';
      if (lines.length) { fs.mkdirSync(dataDir, { recursive: true }); fs.appendFileSync(f, lead + lines.join('\n') + '\n'); }
      return lines.length;
    },
    // 同專案最新的 n 件漏問（T-019 R3，新的在前）；專案路徑比對不分大小寫、不管斜線方向
    recentEscapes(project, n = 10) {
      const key = (p) => String(p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
      let text = '';
      try { text = fs.readFileSync(path.join(dataDir, 'escapes.jsonl'), 'utf8'); } catch { return []; }
      const rows = [];
      for (const l of text.split(/\r?\n/)) { if (!l.trim()) continue; try { const e = JSON.parse(l); if (key(e.project) === key(project)) rows.push(e); } catch { /* 壞行略過 */ } }
      return rows.slice(-n).reverse();
    },
    // 同專案最新的 n 筆「沒照建議」的人工作答（CC-117，新的在前）：改選、另外指定；給出題提示詞參考使用者的取捨傾向
    recentOverrides(project, n = 10) {
      const key = (p) => String(p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
      const out = [];
      for (const r of this.listRuns()) {
        if (key(r.input?.project) !== key(project)) continue;
        const qs = new Map((Array.isArray(r.questions) ? r.questions : []).map((q) => [q.id, q]));
        for (const d of [...(Array.isArray(r.decisions) ? r.decisions : [])].reverse()) {
          if (out.length >= n) return out;
          if (d?.by === 'AI' || (d?.basis !== '改選' && d?.basis !== '另外指定')) continue;
          const rec = (qs.get(d.q)?.options || []).find((o) => o.recommended);
          out.push({ question: String(d.question || ''), recommended: String(rec?.text || ''), chose: String(d.text || '') });
        }
      }
      return out;
    },
    prefs: () => readJson(prefsFile, { recentProjects: [] }),
    setPrefs(patch) { const p = { ...this.prefs(), ...patch }; writeJson(prefsFile, p); return p; },
  };
}
