// 沒發布過的 commit（資訊欄「整理未 push」按鈕）。只認已知專案目錄；App 不 push。
// 整理走背景 job（拋棄式 worktree＋獨立 claude -p），不注入對話、不碰使用者的工作目錄。
import fs from 'node:fs';
import * as git from '../../core/git.js';
import { settings } from '../../core/settings.js';
import { startBgJob, pickRunner, bgUnsupported } from '../../core/bgjobs.js';
import { knownDirsOf } from './known-dirs.js';
import { openUrl } from '../../core/browser.js';
import { openDir } from '../../core/reveal.js';

export default function mount(app, ctx) {
  const { resolveDir } = knownDirsOf(ctx);
  const isRemote = ctx.isRemote || (() => false);
  app.get('/api/git/status', async (req, res) => {
    const dir = await resolveDir(req.query.dir);
    if (!dir) return res.json({ ok: false, error: '不是已知的專案目錄' });
    res.json({ ok: true, dir, ...(await git.unpushed(dir)) });
  });
  // 資訊欄的「所在分支」：不屬於「開發流程」插件（不在 /api/git 底下，插件關著也查得到）
  app.get('/api/branch', async (req, res) => {
    const dir = await resolveDir(req.query.dir);
    if (!dir) return res.json({ ok: false, error: '不是已知的專案目錄' });
    const b = await git.branchOf(dir);
    // web：點分支要開的網頁（沒有就不給點）；local：這個請求來自這台電腦（遠端裝置不能叫這台開 Finder，網頁則由裝置自己開）
    res.json({ ok: true, dir, ...(b || { branch: null, detached: false }), web: b ? await git.branchPage(dir, b) : null, local: !isRemote(req) });
  });
  // 在這台電腦開分支頁：網址由伺服器重算，不收前端送來的網址
  app.post('/api/branch/open', async (req, res) => {
    if (isRemote(req)) return res.status(403).json({ ok: false, error: '只能在這台電腦上操作' });
    const dir = await resolveDir(req.body?.dir);
    if (!dir) return res.json({ ok: false, error: '不是已知的專案目錄' });
    const url = await git.branchPage(dir, await git.branchOf(dir));
    if (!url) return res.json({ ok: false, error: '這個專案沒有可開啟的遠端網頁' });
    try { await openUrl(url); res.json({ ok: true, url }); } catch (e) { res.json({ ok: false, url, error: String(e.message || e) }); }
  });
  // 資訊欄點專案路徑：用系統的檔案管理員開這個資料夾（只限這台電腦）
  app.post('/api/reveal-dir', async (req, res) => {
    if (isRemote(req)) return res.status(403).json({ ok: false, error: '只能在這台電腦上操作' });
    const dir = await resolveDir(req.body?.dir);
    if (!dir) return res.json({ ok: false, error: '不是已知的專案目錄' });
    if (!fs.existsSync(dir)) return res.json({ ok: false, error: '資料夾不存在' });
    res.json(openDir(dir));
  });
  app.post('/api/git/reorganize', async (req, res) => {
    const se = await settings.get();
    if (!pickRunner('reorganize', se)) return res.json(bgUnsupported()); // 先於其他檢查：沒有 runner 做得到（claude 關閉）＝這個功能不存在（AC10.7）
    const dir = await resolveDir(req.body?.dir);
    if (!dir) return res.json({ ok: false, error: '不是已知的專案目錄' });
    // 誰跑、用哪個模型由 bgjobs.js 決定；沒有做得到的 runner → { ok:false, unsupported:true }（AC10.7）
    res.json(startBgJob(ctx.jobs, 'reorganize', se, { kind: 'reorganize', label: `整理未 push：${dir.split(/[\/]/).pop()}`, key: 'reorganize:' + dir.toLowerCase() },
      ({ signal, progress }) => git.reorganize(dir, { signal, progress })));
  });
}
