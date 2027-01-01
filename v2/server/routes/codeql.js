// v2/server/routes/codeql.js — 修正清單（CC-149 先行版）：面板的清單、重新整理、開始修正、放棄、清理，以及 CodeRabbit API key（值只進系統憑證庫、不回前端）。
// 實際工作都在子行程跑 codeql-cli.js（gh／git 同步呼叫不卡伺服器）；同一個 repo 的 collect／start／release／clean 依序執行。
// 開過面板的 repo 記在 cc-client/codeql-repos.json，App 開啟後在背景各抓一次（距上次不到 1 小時就略過）。遠端裝置一律 403。
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../../core/store.js';
import { DATA_DIR } from '../../core/paths.js';
import { saveCrKey, removeCrKey, hasCrKey } from '../../core/codeql/codeql.js';
import { runCli, repoKey, CLI as cli } from '../../core/codeql/run.js';

const LOCAL_ONLY = '只能在主機上操作';
const STALE_MS = 60 * 60 * 1000;
const BOOT_DELAY_MS = 30 * 1000;

export default function mountCodeql(app, ctx = {}) {
  const isRemote = ctx.isRemote || (() => false);
  const broadcast = ctx.broadcast || (() => {});
  const repos = new Store(path.join(DATA_DIR, 'codeql-repos.json'), (v) => ({ repos: Array.isArray(v?.repos) ? v.repos : [] }));
  const locks = new Map();
  // 鎖定鍵＝共用 git 目錄：同一個 repo 從根目錄、子目錄或 worktree 進來都排同一條隊（改的是同一份 .git/cc-codeql）
  const serial = async (dir, fn) => {
    const k = await repoKey(dir);
    const p = (locks.get(k) || Promise.resolve()).then(fn, fn);
    locks.set(k, p.catch(() => {}));
    return p;
  };
  const dirOf = (req) => { const d = String(req.query.dir || req.body?.dir || ''); return d && path.isAbsolute(d) && fs.existsSync(d) && fs.statSync(d).isDirectory() ? path.resolve(d) : null; };
  const remember = (dir) => repos.update((s) => { if (!s.repos.some((r) => r.dir.toLowerCase() === dir.toLowerCase())) s.repos.push({ dir }); }).catch(() => {});
  const doCollect = (dir) => serial(dir, () => runCli(dir, ['collect'])).then((r) => { broadcast({ t: 'codeql', dir }); return r; });

  // 遠端裝置：key 的查詢以外全部 403（清單裡有程式碼片段與審查內容，也不能叫主機跑 gh／git）
  app.use('/api/codeql', (req, res, next) => (isRemote(req) && !(req.method === 'GET' && req.path === '/key') ? res.status(403).json({ ok: false, error: LOCAL_ONLY }) : next()));
  app.get('/api/codeql/meta', (req, res) => res.json({ ok: true, cli }));
  app.get('/api/codeql/inbox', async (req, res) => {
    const dir = dirOf(req);
    if (!dir) return res.status(400).json({ ok: false, error: '資料夾不存在' });
    remember(dir);
    res.json(await runCli(dir, ['list']));
  });
  app.post('/api/codeql/collect', async (req, res) => {
    const dir = dirOf(req);
    if (!dir) return res.status(400).json({ ok: false, error: '資料夾不存在' });
    remember(dir);
    res.json(await doCollect(dir));
  });
  app.post('/api/codeql/start', async (req, res) => {
    const dir = dirOf(req), keys = req.body?.keys;
    if (!dir || !Array.isArray(keys) || !keys.length) return res.status(400).json({ ok: false, error: '要給資料夾與項目' });
    const r = await serial(dir, () => runCli(dir, ['start'], keys.map(String)));
    broadcast({ t: 'codeql', dir });
    res.json({ ...r, cli });
  });
  for (const op of ['release', 'clean']) {
    app.post(`/api/codeql/${op}`, async (req, res) => {
      const dir = dirOf(req), id = String(req.body?.run || '');
      if (!dir || !/^[\w-]+$/.test(id)) return res.status(400).json({ ok: false, error: '要給資料夾與修正紀錄' });
      const r = await serial(dir, () => runCli(dir, [op, '--run', id]));
      broadcast({ t: 'codeql', dir });
      res.json(r);
    });
  }
  const fail = (res, e) => res.status(e.code === 'invalid' ? 400 : 500).json({ ok: false, error: String(e.message || e) });
  app.get('/api/codeql/key', async (req, res) => res.json({ ok: true, saved: await hasCrKey() }));
  app.post('/api/codeql/key', async (req, res) => { try { await saveCrKey(req.body?.value); res.json({ ok: true, saved: true }); } catch (e) { fail(res, e); } });
  app.post('/api/codeql/key/remove', async (req, res) => { try { await removeCrKey(); res.json({ ok: true, saved: false }); } catch (e) { fail(res, e); } });

  // App 開啟後背景抓一次：只抓開過面板的 repo，距上次不到 1 小時略過；自檢與測試（CC_BOOT_TEST／CC_NO_CODEQL_SCAN）不抓
  if (!process.env.CC_BOOT_TEST && !process.env.CC_NO_CODEQL_SCAN) {
    setTimeout(async () => {
      for (const { dir } of (await repos.get()).repos) {
        if (!fs.existsSync(dir)) continue;
        const v = await runCli(dir, ['list']);
        if (v.ok && v.fetchedAt && Date.now() - Date.parse(v.fetchedAt) < STALE_MS) continue;
        await doCollect(dir);
      }
    }, BOOT_DELAY_MS).unref();
  }
}
