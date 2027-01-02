// 用量額度（插件 quota，#57）：GET /api/quota 回解析後的額度（不含 token）；POST /api/quota/refresh＝手動重新整理（唯一會在讀憑證失敗後再讀的路）；
// GET /api/quota/raw＝最後一次原始回應（已遮 token，除錯用）。插件沒開時 apiGate 先擋成 { ok:false, off:true }，core 也會自己再擋一次。
import { agentOf } from '../../../v2/core/agents/gate.js';
// 分頁是 codex（x-cc-agent）就讀 codex 的 rollout；其他（含沒帶）照舊走 claude 的 endpoint
const pick = (quota, req, opt) => (agentOf(req) === 'codex' ? quota.getCodex() : quota.get(opt));
export default function mount(app, { quota }) {
  app.get('/api/quota', async (req, res) => res.json(await pick(quota, req)));
  app.post('/api/quota/refresh', async (req, res) => res.json(await pick(quota, req, { force: true })));
  app.get('/api/quota/raw', async (req, res) => {
    const r = await quota.get(); // 沒開（off）或 claude 沒啟用（unsupported，manifest 多了 codex 後 apiGate 不再先擋）時原樣回，也順便確認狀態
    if (r.ok === false) return res.json(r);
    res.json({ ok: true, text: quota.raw() });
  });
}
