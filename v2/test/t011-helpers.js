// T-011 測試共用：只掛指定路由的迷你 express（isRemote 由 header 決定）、記下每次呼叫的假 claude／假 git／假回收區。
// 不是 *.test.js：由 registry／packs／discover 測試 import。全部只碰拋棄式 CC_HOME。
import express from 'express';
import http from 'node:http';
import { listenLocal } from '../server/badport.js';

// 'x-test-remote: 1' 的請求當成從遠端入口進來（真的 server 看 listener；這裡只測路由自己的 403）
export async function miniApp(mounts, ctx = {}) {
  const { JobManager } = await import('../core/jobs.js');
  const events = [];
  const jobs = ctx.jobs || new JobManager({ onEvent: (j) => events.push(j) });
  const app = express();
  app.use(express.json({ limit: '4mb' }));
  const full = { jobs, broadcast: (m) => events.push(m), isRemote: (req) => req.get('x-test-remote') === '1', remote: { sync() {} }, quota: { reset() {} }, storeWatch: { syncHome: async () => {}, sync: async () => {} }, ...ctx };
  for (const m of mounts) m(app, full);
  const srv = await listenLocal(http.createServer(app), 0); // CC-87：避開 bad port
  const base = `http://127.0.0.1:${srv.address().port}`;
  const H = { 'content-type': 'application/json' };
  const req = async (method, p, body, { remote = false } = {}) => {
    const r = await fetch(base + p, { method, headers: { ...H, ...(remote ? { 'x-test-remote': '1' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, ...(await r.json().catch(() => ({}))) };
  };
  // 等長任務結束（done／error／cancelled）
  const waitJob = async (id, ms = 10000) => {
    const t0 = Date.now();
    for (;;) { const j = jobs.get(id); if (j && j.status !== 'running') return j; if (Date.now() - t0 > ms) throw new Error('job 逾時'); await new Promise((r) => setTimeout(r, 10)); }
  };
  return { app, base, jobs, events, waitJob, close: () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(r); }),
    get: (p, o) => req('GET', p, undefined, o), post: (p, b, o) => req('POST', p, b ?? {}, o), patch: (p, b, o) => req('PATCH', p, b ?? {}, o) };
}

// 假 claude：rules 依序比對 args（字串陣列的前綴或函式），回第一個符合的 { code, out }；沒符合＝{ code:0, out:'{}' }
export function fakeClaude(rules = []) {
  const calls = [];
  const fn = async (args, { cwd } = {}) => {
    calls.push({ args: [...args], cwd: cwd || null });
    for (const r of rules) {
      const hit = typeof r.when === 'function' ? r.when(args) : r.when.every((x, i) => args[i] === x);
      if (hit) { const v = typeof r.reply === 'function' ? r.reply(args, calls) : r.reply; return { code: v.code ?? 0, out: typeof v.out === 'string' ? v.out : JSON.stringify(v.out ?? {}), err: v.err || '' }; }
    }
    return { code: 0, out: '{}', err: '' };
  };
  fn.calls = calls;
  fn.seq = () => calls.map((c) => c.args.join(' '));
  return fn;
}
