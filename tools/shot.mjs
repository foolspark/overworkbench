// 拍證據截圖工具（CC-85）：node tools/shot.mjs <拍照清單.json> [--keep]
// 照清單準備拋棄式假資料 → 起 Electron 離屏視窗跑 v2 server（假 PTY）→ 逐張點擊、量 DOM 預期、裁切、存壓縮 jpg →
// 在輸出資料夾寫 <清單檔名>-report.txt 並印到 stdout。全部符合結束碼 0；有不符合、出錯或圖超過 2 MB 為 1；清單有錯為 2。
// 清單格式與範例見 docs/AI/selftest.md「拍照工具」；純邏輯在 shot-lib.mjs，畫面那端在 shot-electron.mjs。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { normalizeManifest, substitute, formatReport } from './shot-lib.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
const keep = args.includes('--keep'); // 留下拋棄式資料夾（除錯用），路徑印在最後
if (!file) { console.error('用法：node tools/shot.mjs <拍照清單.json> [--keep]'); process.exit(2); }
const mpath = path.resolve(file);
const quit = (msg) => { console.error(msg); process.exit(2); };

let manifest;
try { manifest = JSON.parse(fs.readFileSync(mpath, 'utf8')); } catch (e) { quit(`拍照清單讀取失敗：${e.message}`); }
const { plan, errors } = normalizeManifest(manifest, path.dirname(mpath));
if (!plan) quit(`拍照清單有錯：\n${errors.map((x) => '  - ' + x).join('\n')}`);

// 拋棄式資料：一律在暫存資料夾，絕不碰真的 ~/.claude（CLAUDE.md 安全底線 6）
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-shot-'));
const home = path.join(work, 'home');
const env = { ...process.env, ...plan.env, CC_HOME: home, CC_NO_FIRST_RUN: '1', CC_NO_UPDATE_CHECK: '1' };
delete env.ELECTRON_RUN_AS_NODE; // 從 Electron 內呼叫時帶著它，electron.exe 會變成 node
const vars = { home, work, repo: REPO };
const node = (script, a) => execFileSync(process.execPath, [script, ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const lastJson = (out) => { const l = out.trim().split(/\r?\n/).pop() || ''; try { const v = JSON.parse(l); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
try {
  if (plan.data.fixtures) Object.assign(vars, lastJson(node(path.join(REPO, 'v2', 'test', 'fixtures.js'), [home, ...(plan.data.codex ? ['--codex'] : [])])));
  fs.mkdirSync(path.join(home, 'cc-client'), { recursive: true });
  if (plan.data.settings) {
    const sf = path.join(home, 'cc-client', 'v2-settings.json');
    let cur = {}; try { cur = JSON.parse(fs.readFileSync(sf, 'utf8')); } catch {}
    fs.writeFileSync(sf, JSON.stringify({ ...cur, ...plan.data.settings }, null, 1));
  }
  // prep：node <prep> <repo> <拋棄式工作資料夾> <CC_HOME>；最後一行印 JSON 的話，鍵值可在清單裡用 {{鍵}} 引用
  if (plan.data.prep) Object.assign(vars, lastJson(node(plan.data.prep, [REPO, work, home])));
} catch (e) { quit(`準備假資料失敗：${e.message}`); }

const missing = new Set();
const ready = { ...plan, shots: substitute(plan.shots, vars, missing), url: substitute(plan.url, vars, missing), work, repo: REPO };
if (missing.size) quit(`清單引用了沒定義的變數：${[...missing].map((k) => `{{${k}}}`).join('、')}（可用：${Object.keys(vars).join('、')}）`);
fs.mkdirSync(plan.out, { recursive: true });
const planFile = path.join(work, 'plan.json'), rawFile = path.join(work, 'raw.json');
fs.writeFileSync(planFile, JSON.stringify(ready));

const electron = createRequire(import.meta.url)('electron'); // 在 node 底下是 electron 執行檔的路徑
const child = spawn(electron, [path.join(REPO, 'tools', 'shot-electron.mjs'), planFile, rawFile], { env, stdio: ['ignore', 'ignore', 'pipe'] });
let stderr = '';
child.stderr.on('data', (d) => { stderr += d; });
const limit = setTimeout(() => child.kill(), Number(process.env.CC_SHOT_TIMEOUT) || 300000);
const code = await new Promise((r) => child.on('close', r));
clearTimeout(limit);

let raw;
try { raw = JSON.parse(fs.readFileSync(rawFile, 'utf8')); } catch { raw = { shots: {}, fatal: `Electron 沒寫出結果（結束碼 ${code}）${stderr.trim() ? '：' + stderr.trim().split(/\r?\n/).slice(-5).join(' / ') : ''}` }; }
const rel = (p) => { const r = path.relative(REPO, p); return (r.startsWith('..') || path.isAbsolute(r) ? p : r).split(path.sep).join('/'); }; // repo 外的照原樣給絕對路徑
const mask = (s) => [os.homedir(), os.homedir().split(path.sep).join('/')].reduce((t, h) => t.split(h).join('<HOME>'), s); // 報告會 commit：家目錄換成 <HOME>（secret-guard 擋使用者名稱）
const { text, fail } = formatReport(ready, raw, { manifest: rel(mpath), rel });
const report = path.join(plan.out, path.basename(mpath, '.json') + '-report.txt');
fs.writeFileSync(report, mask(text));
process.stdout.write(mask(text + `\n報告：${rel(report)}\n`));
if (keep) console.log(`拋棄式資料夾留在：${work}`);
else fs.rmSync(work, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
