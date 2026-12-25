// T-002 #89：claude 的家（CLAUDE_HOME 與底下的 projects／handoff／tech-kb／notes／skills）只有 claude adapter 用。
// 其他模組要知道「claude 的家在哪」一律經 adapter 的 home；歸檔／還原的路徑規則在 claude store 的專屬成員。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-home-'));
const CCH = path.join(ROOT, 'cc');
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CCH;
delete process.env.CLAUDE_CONFIG_DIR;

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const P = await import('../core/paths.js');
const agents = await import('../core/agents/index.js');
const CLAUDE_NAMES = ['CLAUDE_HOME', 'CLAUDE_DIR', 'PROJECTS_DIR', 'HANDOFF_DIR', 'TECH_KB_DIR', 'NOTES_DIR', 'SKILLS_DIR'];

function walk(dir, out = []) {
  let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else if (/\.(c|m)?js$/.test(e.name)) out.push(p);
  }
  return out;
}

test('adapter 以外不從 paths.js import claude 的家，也沒有人 import core/jsonl.js（shim 已刪）', () => {
  const claudeDir = path.join(REPO, 'v2', 'core', 'agents', 'claude') + path.sep;
  const pathsFile = path.join(REPO, 'v2', 'core', 'paths.js');
  const files = ['v2/core', 'v2/server', 'electron', 'bin', 'tools'].flatMap((d) => walk(path.join(REPO, d)))
    .filter((f) => !f.startsWith(claudeDir) && f !== pathsFile);
  assert.ok(files.length > 50, `走訪到的檔太少：${files.length}`);
  const bad = [];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    const rel = path.relative(REPO, f);
    // import／export { … } from（單雙引號都算）
    for (const m of src.matchAll(/(?:import|export)\s*\{([^}]*)\}\s*from\s*['"]([^'"]*\/paths\.js)['"]/g)) {
      const names = m[1].split(',').map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean);
      for (const n of names) if (CLAUDE_NAMES.includes(n)) bad.push(`${rel}: ${n}`);
    }
    // 整包或動態載入 paths.js：看不出取哪些名稱，檔內只要出現 claude 家的常數名就算
    const whole = /(?:import\s*\*\s*as\s+\w+\s+from|export\s*\*\s*from|import\s*\()\s*['"][^'"]*\/paths\.js['"]/.test(src);
    if (whole) for (const n of CLAUDE_NAMES) if (new RegExp(`\\b${n}\\b`).test(src)) bad.push(`${rel}: ${n}（整包／動態載入 paths.js）`);
    if (/(?:from\s*|import\s*\()['"](\.\/|\.\.\/)+(core\/)?jsonl\.js['"]/.test(src) && !f.includes(`${path.sep}agents${path.sep}`)) bad.push(`${rel}: core/jsonl.js`);
  }
  assert.deepEqual(bad, []);
  assert.ok(!fs.existsSync(path.join(REPO, 'v2', 'core', 'jsonl.js')), 'core/jsonl.js shim 應已刪除');
});

test('claude adapter 的 home：值＝paths.js 的常數（位置不變）、凍結；其他 agent 沒有 home', () => {
  const h = agents.get('claude').home;
  assert.deepEqual({ ...h }, {
    root: P.CLAUDE_HOME, projects: P.PROJECTS_DIR, handoff: P.HANDOFF_DIR, techKb: P.TECH_KB_DIR,
    notes: P.NOTES_DIR, skills: P.SKILLS_DIR, settings: path.join(P.CLAUDE_HOME, 'settings.json'),
    sessions: path.join(P.CLAUDE_HOME, 'sessions'),
  });
  assert.equal(h.root, CCH);
  assert.ok(Object.isFrozen(h));
  for (const a of agents.list()) if (a.id !== 'claude') assert.equal(a.home, undefined, a.id);
  // 工作台資料根不屬於 claude 的家
  assert.ok(!Object.values(h).includes(P.DATA_DIR));
});

test('home 不送前端：GET /api/agents 的資料不含任何路徑', async () => {
  const { agentInfo } = await import('../server/routes/agents.js');
  const s = JSON.stringify(agentInfo());
  assert.ok(!s.includes(CCH), s);
  assert.ok(!/"home"/.test(s), s);
});

test('claude store 的歸檔路徑規則：sidecarOf、restoreTarget（與搬進 adapter 前相同）', () => {
  const st = agents.get('claude').store;
  const recent = path.join(P.PROJECTS_DIR, 'f-1', 'aaaa.jsonl');
  assert.equal(st.sidecarOf(recent), path.join(P.PROJECTS_DIR, 'f-1', 'aaaa'));
  const arch = path.join(P.ARCHIVE_CONV_DIR, 'aaaa.jsonl');
  assert.equal(st.sidecarOf(arch), path.join(P.ARCHIVE_CONV_DIR, 'aaaa.files'));
  assert.equal(st.sidecarOf(path.join(P.ARCHIVE_CONV_DIR, 'b.JSONL')), path.join(P.ARCHIVE_CONV_DIR, 'b.files'));
  // 大小寫不分（Windows 路徑）
  assert.equal(st.sidecarOf(path.join(P.PROJECTS_DIR.toUpperCase(), 'x', 'c.jsonl')), path.join(P.PROJECTS_DIR.toUpperCase(), 'x', 'c'));
  // projects 本身旁邊（不在裡面）的檔不算
  assert.equal(st.sidecarOf(P.PROJECTS_DIR + '-other' + path.sep + 'd.jsonl'), P.PROJECTS_DIR + '-other' + path.sep + 'd.files');

  assert.equal(st.restoreTarget({ id: 'i1', cwd: '/tmp/cc-t002-fixture/專案 A', folder: 'ignored' }), path.join(P.PROJECTS_DIR, P.folderOf('/tmp/cc-t002-fixture/專案 A'), 'i1.jsonl'));
  assert.equal(st.restoreTarget({ id: 'i2', cwd: null, folder: 'legacy-folder' }), path.join(P.PROJECTS_DIR, 'legacy-folder', 'i2.jsonl'));
  assert.equal(st.restoreTarget({ id: 'i3', cwd: null, folder: null }), null);
});

test('c 類功能經 home 取路徑：知識庫的根、Skills 動作、hook 設定檔', async () => {
  const kb = await import('../core/knowledge.js');
  const h = agents.get('claude').home;
  assert.equal(kb.KINDS.tech.root, h.techKb);
  assert.equal(kb.KINDS.note.root, h.notes);
  assert.equal(kb.KINDS.memory.root, h.projects);
  assert.equal(kb.KINDS.skill.root, h.skills);
  assert.equal(kb.KINDS.legacy.root, P.ARCHIVE_DIR);

  fs.mkdirSync(path.join(h.skills, 'home-demo'), { recursive: true });
  fs.writeFileSync(path.join(h.skills, 'home-demo', 'SKILL.md'), '---\nname: home-demo\ndescription: d\n---\n');
  const { listSkills } = await import('../core/actions.js');
  const sk = (await listSkills()).find((s) => s.name === 'home-demo');
  assert.equal(sk?.file, path.join(h.skills, 'home-demo', 'SKILL.md'));

  fs.mkdirSync(h.root, { recursive: true });
  fs.writeFileSync(h.settings, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node home-demo-hook.cjs' }] }] } }));
  const { hookCommands } = await import('../core/plugins.js');
  assert.deepEqual(await hookCommands(), ['node home-demo-hook.cjs']);
});

test('帳號頁的登出偵測仍掃 claude 的 projects', async () => {
  const h = agents.get('claude').home;
  const dir = path.join(h.projects, 'acct-f');
  fs.mkdirSync(dir, { recursive: true });
  const ts = new Date().toISOString();
  fs.writeFileSync(path.join(dir, 'acct.jsonl'), JSON.stringify({ type: 'assistant', error: 'authentication_failed', isApiErrorMessage: true, timestamp: ts, message: { content: [{ type: 'text', text: '登出了' }] } }) + '\n');
  const { scanAuthErrors } = await import('../core/account.js');
  const hits = await scanAuthErrors();
  assert.equal(hits.length, 1);
});
