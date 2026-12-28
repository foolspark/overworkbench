// 更新檢查：GET 取目前狀態、POST check 立刻檢查、POST open-release 用瀏覽器開 Release 頁、POST open-download 用瀏覽器下載這個平台的安裝檔。
import { RELEASE_REPO, DOWNLOAD_PREFIX } from '../../core/update.js';
import { openUrl } from '../../core/browser.js';

const RELEASE_PREFIX = `https://github.com/${RELEASE_REPO}/releases/`;
const LOCAL_ONLY = '只能在這台電腦上操作';


export default function mount(app, { updater, broadcast, isRemote }) {
  // local：是不是從這台電腦連的；遠端時前端改在手機上直接開 Release 連結、不顯示下載鈕
  app.get('/api/update', async (req, res) => res.json({ ok: true, status: await updater.get(), local: !isRemote?.(req) }));
  app.post('/api/update/check', async (req, res) => {
    const status = await updater.check();
    broadcast({ t: 'update', status });
    res.json({ ok: true, status });
  });
  // 只開狀態裡記的 Release 網址，且限本 repo 的 releases 路徑；遠端裝置不能叫主機開瀏覽器（安全底線 3）
  app.post('/api/update/open-release', async (req, res) => {
    if (isRemote?.(req)) return res.status(403).json({ ok: false, error: LOCAL_ONLY });
    const url = (await updater.get()).url;
    if (!url || !url.startsWith(RELEASE_PREFIX)) return res.json({ ok: false, error: '沒有可開啟的 Release 頁面' });
    try { await openUrl(url); res.json({ ok: true, url }); } catch (e) { res.json({ ok: false, url, error: String(e.message || e) }); }
  });
  // 只開狀態裡記的安裝檔網址（限本 repo 的 releases/download）；遠端裝置不能叫主機下載（安全底線 3）
  app.post('/api/update/open-download', async (req, res) => {
    if (isRemote?.(req)) return res.status(403).json({ ok: false, error: LOCAL_ONLY });
    const url = (await updater.get()).download?.url;
    if (!url || !url.startsWith(DOWNLOAD_PREFIX)) return res.json({ ok: false, error: '沒有可下載的安裝檔' });
    try { await openUrl(url); res.json({ ok: true, url }); } catch (e) { res.json({ ok: false, url, error: String(e.message || e) }); }
  });
}
