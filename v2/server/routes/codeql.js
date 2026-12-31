// v2/server/routes/codeql.js — CodeQL 自動修正（CC-149 先行版）：只給前端指令的絕對路徑，流程在對話裡由 AI 跑 codeql-cli.js。
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../../core/codeql/codeql-cli.js', import.meta.url)).replace(/\\/g, '/');

export default function mountCodeql(app) {
  app.get('/api/codeql/meta', (req, res) => res.json({ ok: true, cli }));
}
