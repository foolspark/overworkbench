// 更新檢查：GET 取目前狀態、POST check 立刻檢查、POST open-release 用瀏覽器開 Release 頁。
import { RELEASE_REPO } from '../../core/update.js';
import { openUrl } from '../../core/browser.js';

const RELEASE_PREFIX = `https://github.com/${RELEASE_REPO}/releases/`;


export default function mount(app, { updater, broadcast }) {
  app.get('/api/update', async (req, res) => res.json({ ok: true, status: await updater.get() }));
  app.post('/api/update/check', async (req, res) => {
    const status = await updater.check();
    broadcast({ t: 'update', status });
    res.json({ ok: true, status });
  });
  // 只開狀態裡記的 Release 網址，且限本 repo 的 releases 路徑
  app.post('/api/update/open-release', async (req, res) => {
    const url = (await updater.get()).url;
    if (!url || !url.startsWith(RELEASE_PREFIX)) return res.json({ ok: false, error: '沒有可開啟的 Release 頁面' });
    try { await openUrl(url); res.json({ ok: true, url }); } catch (e) { res.json({ ok: false, url, error: String(e.message || e) }); }
  });
}
