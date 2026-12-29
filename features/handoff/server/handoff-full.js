// 詳細接續（T-026，handoff 插件，docs/AI/handoff-full.md）：
//   POST /api/handoff/:id/brief  → 開 job（key handoff-brief:<id>）：壓縮過就用壓縮摘要，否則本機擷取事實（CC-83 不叫模型），寫 <id>-brief.md，零注入
// 守門：遠端 listener 一律 403（安全底線 3）；id 不是 UUID 一律 400（防路徑穿越）；不是 claude 對話 404。
// 插件開關與 claude 是否啟用由 apiGate 依 plugin.json 的 contributes.api 擋（關閉時回 off／unsupported）。
import { SID_RE, runBrief } from '../../../v2/core/fullho.js';
import { knownDirsOf } from '../../../v2/server/routes/known-dirs.js';

export default function mountHandoffFull(app, ctx) {
  const { jobs, findConv, isRemote = () => false } = ctx;
  const { resolveDir } = knownDirsOf(ctx);
  app.use('/api/handoff', (req, res, next) => (isRemote(req) ? res.status(403).json({ ok: false, error: '只能在這台電腦上操作' }) : next()));
  const need = async (req, res) => {
    const id = String(req.params.id || '');
    if (!SID_RE.test(id)) { res.status(400).json({ ok: false, error: '對話 id 格式不對' }); return null; }
    const c = await findConv(id).catch(() => null);
    if (!c || (c.agent || 'claude') !== 'claude') { res.status(404).json({ ok: false, error: '找不到這筆 claude 對話' }); return null; }
    return c;
  };

  app.post('/api/handoff/:id/brief', async (req, res) => {
    const c = await need(req, res); if (!c) return;
    const dir = await resolveDir(c.cwd || c.projectCwd); // 只限已知專案目錄才讀 ISSUES.md 與 git
    const job = jobs.start({ kind: 'handoff-brief', label: `詳細接續：${c.title || c.id.slice(0, 8)}`, key: `handoff-brief:${c.id}` },
      ({ progress }) => runBrief({ conv: c, dir, progress }));
    res.json({ ok: true, job });
  });
}
