// v2/server/routes/codeql.js — 自動修正（CC-149 先行版）：給前端指令的絕對路徑，存／刪／查 CodeRabbit API key（值只進系統憑證庫、不回前端）。
// 流程在對話裡由 AI 跑 codeql-cli.js；遠端裝置只能查、不能存刪 key。
import { fileURLToPath } from 'node:url';
import { saveCrKey, removeCrKey, hasCrKey } from '../../core/codeql/codeql.js';

const cli = fileURLToPath(new URL('../../core/codeql/codeql-cli.js', import.meta.url)).replace(/\\/g, '/');
const LOCAL_ONLY = '只能在主機上設定';

export default function mountCodeql(app, ctx = {}) {
  const isRemote = ctx.isRemote || (() => false);
  const fail = (res, e) => res.status(e.code === 'invalid' ? 400 : 500).json({ ok: false, error: String(e.message || e) });
  app.get('/api/codeql/meta', (req, res) => res.json({ ok: true, cli }));
  app.get('/api/codeql/key', async (req, res) => res.json({ ok: true, saved: await hasCrKey() }));
  app.post('/api/codeql/key', async (req, res) => {
    if (isRemote(req)) return res.status(403).json({ ok: false, error: LOCAL_ONLY });
    try { await saveCrKey(req.body?.value); res.json({ ok: true, saved: true }); } catch (e) { fail(res, e); }
  });
  app.post('/api/codeql/key/remove', async (req, res) => {
    if (isRemote(req)) return res.status(403).json({ ok: false, error: LOCAL_ONLY });
    try { await removeCrKey(); res.json({ ok: true, saved: false }); } catch (e) { fail(res, e); }
  });
}
