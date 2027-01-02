// v2/test/spec-pipeline-setup.js — spec-pipeline*.test.js 共用的拋棄式專案、假 claude 引擎與等待工具。
// 從 spec-pipeline.test.js 拆出（CC-124 C1）：原本 26 支在一個檔裡序列跑約 114 秒（每次 AI 呼叫都 spawn 一次假 claude），
// 拆成 3 個檔讓 node --test 平行跑；每個測試檔是獨立行程，各自有一份這裡的 before／after 與暫存資料夾。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createStore } from '../core/spec/store.js';
import { createEngine, suggestTicketId, ymd } from '../core/spec/flow/pipeline.js';
import { runClaude } from '../core/spec/flow/claude.js';
import { SCAN_ANGLES } from '../core/spec/flow/prompts.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export let tmp, project, store, engine, argsLog, promptLog;

const ENV_KEYS = ['FAKE_FAIL', 'FAKE_EASY', 'FAKE_ADJ_NONE', 'FAKE_STALE_VER', 'FAKE_FOLLOWUP', 'FAKE_FOLLOWUP_MUST', 'FAKE_FOLLOWUP_DUP', 'FAKE_FOLLOWUP_NODONE', 'FAKE_CONFLICT', 'FAKE_FIX', 'FAKE_ESCAPE'];
let claudeHook = null; // 測試要改某一步的回應時設這個（包住真的 runClaude）
export const setClaudeHook = (f) => { claudeHook = f; };
export const setEnv = (o = {}) => { for (const k of ENV_KEYS) delete process.env[k]; Object.assign(process.env, o); };

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-test-'));
  project = path.join(tmp, '目標專案');
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.writeFileSync(path.join(project, 'src', 'a.js'), 'export const a = 1;\n');
  const g = (...a) => execFileSync('git', ['-C', project, ...a], { stdio: 'ignore' });
  g('init', '-q'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  argsLog = path.join(tmp, 'args.log');
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
  process.env.FAKE_DELAY = '30';
  process.env.FAKE_ARGS_LOG = argsLog;
  promptLog = path.join(tmp, 'prompt.log');
  process.env.FAKE_PROMPT_LOG = promptLog;
  store = createStore(path.join(tmp, 'data'));
  engine = createEngine({ store, runClaude: (o) => (claudeHook ? claudeHook(o) : runClaude(o)) });
});
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

export async function until(id, pred, ms = 15000) {
  const t0 = Date.now();
  for (;;) {
    const r = store.loadRun(id);
    if (r && pred(r) && !engine.active.has(id)) return r;
    if (Date.now() - t0 > ms) throw new Error('等太久：' + JSON.stringify({ status: r?.status, waiting: r?.waiting, error: r?.error }));
    await new Promise((res) => setTimeout(res, 30));
  }
}
export const input = (mode, extra = {}) => ({ raw: '匯出報表很慢，有時候還會失敗。\n我們想一次匯出整年的資料。', source: { who: '企劃', when: '2026-11-06', channel: '聊天訊息' }, project, ticketId: 'T-101', mode, model: 'haiku', owner: '測試者', ...extra });

export const readLog = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c.name !== '邊界審查') : []); // CC-66：邊界審查和第 1 輪自我審查平行跑、先後不定，順序比對略過它
export const settle = (id) => until(id, (x) => x.status !== 'running');
// 跑到 done：每步確認模式一路按繼續，可以回頭的題照預設
export const finish = async (id) => {
  let r = await settle(id);
  for (let i = 0; i < 20 && r.status === 'waiting'; i++) {
    if (r.waiting.kind === 'continue') engine.cont(id, {}); else engine.answer(id, {});
    r = await settle(id);
  }
  return r;
};
export const doneRun = async (extra = {}, env = { FAKE_EASY: '1' }, mode = 'gate') => {
  setEnv(env);
  const r = await finish(engine.start(input(mode, extra)).id);
  assert.equal(r.status, 'done', r.error);
  return r;
};
export const changelog = (md) => md.split('## 變更紀錄\n')[1].split('\n\n')[0].split('\n').filter((l) => l.startsWith('- '));
export const TEXT = '把 AC2.1 的時間改成 60 秒';
// 送出調整、回答這次的 ADJ 必答題，跑到下一次停下或結束
export async function adjustDone(id, text = TEXT, answers = { 'ADJ-1': { choice: 'A' } }) {
  engine.adjust(id, { text });
  const r = await settle(id);
  if (r.status === 'waiting' && r.waiting.kind === 'questions') engine.answer(id, { answers });
  return finish(id);
}
export const rejects = (fn, status, re) => assert.throws(fn, (e) => e.status === status && re.test(e.message));

export { test, assert, fs, os, path, createStore, createEngine, suggestTicketId, ymd, runClaude, SCAN_ANGLES };
