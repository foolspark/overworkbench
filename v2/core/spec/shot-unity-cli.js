// v2/core/spec/shot-unity-cli.js — Unity 拍照清單執行器（T-030）。
// 用法：node shot-unity-cli.js <編號，例 T-30> <清單路徑>
// R1：清單格式與開跑前驗證（normalizeManifest／loadManifest）。清單有錯或用法有錯：
// 所有錯誤一次收齊、逐行印 stderr、結束碼 2、不呼叫任何 uloop。
// R3／R4：驗證通過後解析 uloop（ULOOP_BIN 或 PATH），依序 開頭 Stop → focus-window → set-game-view-size →
// 開場景（內建 OpenScene.cs）→ Play，再逐張 steps（script／waitLog／waitSec）＋ screenshot，finally Stop，印報告。
// 每次 uloop 呼叫有逾時（callTimeoutSec），逾時殺整棵行程樹（win32 taskkill /T /F）、不等 pipe 關閉。
// launch／resolveWin／quote 自帶一份，不 import evidence-cli（T-030 B5）。
// 只在直接執行這支檔案時才跑 CLI（可被測試 import）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MODES = ['window', 'rendering', 'auto', 'GameView'];
const RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isPosInt = (v) => Number.isInteger(v) && v > 0;
const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';

function nameProblem(name) {
  if (!nonEmpty(name)) return '必須是非空字串';
  // eslint-disable-next-line no-control-regex
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(name)) return '含有不允許的字元（\\ / : * ? " < > | 或控制字元）';
  if (name === '.' || name === '..') return '不可是 . 或 ..';
  if (/[. ]$/.test(name)) return '不可以 . 或空白結尾';
  if (RESERVED.test(name.split('.')[0])) return '是 Windows 保留名';
  return null;
}

// 回傳 {ok:true, manifest} 或 {ok:false, errors:string[]}；任何輸入都不拋例外。
export function normalizeManifest(raw, manifestDir) {
  const errors = [];
  try {
    if (!isObj(raw)) return { ok: false, errors: ['清單：頂層必須是 JSON 物件'] };
    const dir = manifestDir || process.cwd();
    const top = (f, why) => errors.push(`清單：${f} ${why}`);
    const pct = (where, f, s) => { if (typeof s === 'string' && s.includes('%')) errors.push(`${where}：${f} 不可含 %（cmd.exe 會展開）`); };
    const m = { projectPath: undefined, scene: undefined, play: undefined, gameView: undefined, shots: [] };

    if (raw.projectPath !== undefined) {
      if (typeof raw.projectPath !== 'string') top('projectPath', '必須是字串');
      else { m.projectPath = raw.projectPath; pct('清單', 'projectPath', raw.projectPath); }
    }
    if (!nonEmpty(raw.scene)) top('scene', raw.scene === undefined ? '缺少' : '必須是非空字串');
    else { m.scene = raw.scene; pct('清單', 'scene', raw.scene); }
    if (typeof raw.play !== 'boolean') top('play', raw.play === undefined ? '缺少' : '必須是布林');
    else m.play = raw.play;
    if (raw.gameView !== undefined) {
      if (!isObj(raw.gameView) || !isPosInt(raw.gameView.width) || !isPosInt(raw.gameView.height)) top('gameView', '必須是 {width,height}，兩者都是正整數');
      else m.gameView = { width: raw.gameView.width, height: raw.gameView.height };
    }

    if (!Array.isArray(raw.shots)) {
      errors.push('清單：shots 必須是陣列');
    } else if (raw.shots.length === 0) {
      top('shots', '至少要有一張');
    } else {
      const seen = new Set();
      raw.shots.forEach((s, i) => {
        const n = i + 1;
        if (!isObj(s)) { errors.push(`第 ${n} 張：必須是物件`); return; }
        const label = typeof s.name === 'string' && s.name !== '' ? `第 ${n} 張（${s.name}）` : `第 ${n} 張`;
        const bad = (f, why) => errors.push(`${label}：${f} ${why}`);
        const shot = { name: s.name, steps: [], captureMode: 'auto', resolutionScale: 0.5 };
        if (s.name === undefined || s.name === null) errors.push(`第 ${n} 張：name 缺少`);
        else {
          const p = nameProblem(s.name);
          if (p) bad('name', p);
          else {
            const key = s.name.toLowerCase();
            if (seen.has(key)) errors.push(`第 ${n} 張：name「${s.name}」重複`);
            seen.add(key);
          }
        }
        if (s.captureMode !== undefined) {
          if (!MODES.includes(s.captureMode)) bad('captureMode', `必須是 ${MODES.join('／')} 之一`);
          else shot.captureMode = s.captureMode;
        }
        if ((shot.captureMode === 'rendering' || shot.captureMode === 'GameView') && m.play !== true) {
          errors.push(`${label}：captureMode ${shot.captureMode} 需要 play 為 true`);
        }
        if (s.resolutionScale !== undefined) {
          if (!isNum(s.resolutionScale) || s.resolutionScale < 0.1 || s.resolutionScale > 1.0) bad('resolutionScale', '必須是 0.1–1.0 的數字');
          else shot.resolutionScale = s.resolutionScale;
        }
        if (s.steps !== undefined && !Array.isArray(s.steps)) bad('steps', '必須是陣列');
        else (s.steps || []).forEach((st, j) => {
          const sl = `${label}第 ${j + 1} 步`;
          const sbad = (f, why) => errors.push(`${sl}：${f} ${why}`);
          if (!isObj(st)) { errors.push(`${sl}：必須是物件`); return; }
          const keys = Object.keys(st);
          if (keys.length !== 1 || !['script', 'waitLog', 'waitSec'].includes(keys[0])) { errors.push(`${sl}：必須剛好有 script／waitLog／waitSec 其中一個 key`); return; }
          const k = keys[0]; const v = st[k];
          if (k === 'waitSec') {
            if (!isNum(v) || v <= 0) sbad('waitSec', '必須是大於 0 的數字');
            else shot.steps.push({ waitSec: v });
          } else if (k === 'waitLog') {
            if (!isObj(v)) { sbad('waitLog', '必須是物件'); return; }
            let okStep = true;
            if (!nonEmpty(v.text)) { sbad('waitLog.text', '必須是非空字串'); okStep = false; }
            else pct(sl, 'waitLog.text', v.text);
            if (v.regex !== undefined && typeof v.regex !== 'boolean') { sbad('waitLog.regex', '必須是布林'); okStep = false; }
            if (!isNum(v.timeoutSec) || v.timeoutSec <= 0) { sbad('waitLog.timeoutSec', '必須是大於 0 的數字'); okStep = false; }
            if (okStep && v.regex === true) {
              try { new RegExp(v.text); } catch { sbad('waitLog.text', '不是合法的正規表示式'); okStep = false; }
            }
            if (okStep) shot.steps.push({ waitLog: { text: v.text, regex: v.regex === true, timeoutSec: v.timeoutSec } });
          } else {
            if (!isObj(v)) { sbad('script', '必須是物件'); return; }
            if (!nonEmpty(v.codeFile)) { sbad('script.codeFile', '必須是非空字串'); return; }
            pct(sl, 'script.codeFile', v.codeFile);
            const out = { codeFile: path.resolve(dir, v.codeFile) };
            if (v.parameters !== undefined) {
              if (!isObj(v.parameters)) { sbad('script.parameters', '必須是物件'); return; }
              out.parameters = v.parameters;
              pct(sl, 'script.parameters', JSON.stringify(v.parameters));
            }
            shot.steps.push({ script: out });
          }
        });
        m.shots.push(shot);
      });
    }
    return errors.length ? { ok: false, errors } : { ok: true, manifest: m };
  } catch (e) {
    return { ok: false, errors: [`清單：驗證時發生未預期錯誤：${e && e.message}`] };
  }
}

export function loadManifest(manifestPath) {
  const abs = path.resolve(String(manifestPath));
  let text;
  try { text = fs.readFileSync(abs, 'utf8'); } catch { return { ok: false, errors: [`清單檔不存在：${abs}`] }; }
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  let raw;
  try { raw = JSON.parse(text); } catch (e) { return { ok: false, errors: [`清單 JSON 解析失敗：${e.message}`] }; }
  return normalizeManifest(raw, path.dirname(abs));
}

// ── uloop 呼叫：逾時、解析、引號、啟動 ──

export const CALL_TIMEOUT_SEC = 120;
export const PLAY_TIMEOUT_OPT = 60; // control-play-mode 帶的 --timeout-seconds（help 樣本有這個選項）
export const MAX_PNG_BYTES = 2097152;

// 一次 uloop 呼叫的逾時秒數。SHOT_UNITY_CALL_TIMEOUT_SEC（正數）一律覆寫；control-play-mode 自己會等狀態到位，
// 有帶 --timeout-seconds n 取 max(120, n+30)，沒帶取 210（大型專案進 Play 的 domain reload 不被誤殺）。
export function callTimeoutSec(subcommand, timeoutSecondsOpt, env = process.env) {
  const raw = env ? env.SHOT_UNITY_CALL_TIMEOUT_SEC : undefined;
  const o = Number(raw);
  if (raw !== undefined && raw !== '' && Number.isFinite(o) && o > 0) return o;
  if (subcommand === 'control-play-mode') {
    const n = Number(timeoutSecondsOpt);
    return Math.max(CALL_TIMEOUT_SEC, timeoutSecondsOpt !== undefined && timeoutSecondsOpt !== null && Number.isFinite(n) ? n + 30 : 210);
  }
  return CALL_TIMEOUT_SEC;
}

const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
// 照 evidence-cli 的 resolveWin 寫法：先 cwd、再 PATH，各資料夾依 names 順序找
function resolveWin(cmd, cwd, env, names) {
  const hasSep = /[\\/]/.test(cmd);
  const dirs = hasSep ? [''] : [cwd, ...(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean)];
  for (const d of dirs) {
    for (const n of names) {
      const p = path.resolve(d ? d : cwd, n);
      if (isFile(p)) return p;
    }
  }
  return null;
}
function resolvePosix(cmd, env) {
  for (const d of (env.PATH || '').split(path.delimiter).filter(Boolean)) {
    const p = path.join(d, cmd);
    if (isFile(p)) return p;
  }
  return null;
}
const winNames = (cmd, env) => {
  if (path.extname(cmd)) return [cmd];
  if (cmd === 'uloop') return ['uloop.cmd', 'uloop.exe', 'uloop'];
  return [...(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map((e) => cmd + e), cmd];
};

// 回傳 {file} 或 {error}
export function resolveUloop(env = process.env, cwd = process.cwd(), platform = process.platform) {
  const find = (cmd) => (platform === 'win32' ? resolveWin(cmd, cwd, env, winNames(cmd, env)) : resolvePosix(cmd, env));
  const bin = env.ULOOP_BIN;
  if (bin) {
    if (path.isAbsolute(bin) || /[\\/]/.test(bin)) {
      const file = path.resolve(cwd, bin);
      return isFile(file) ? { file } : { error: `ULOOP_BIN 指到的檔案不存在：${file}` };
    }
    const file = find(bin);
    return file ? { file } : { error: `ULOOP_BIN「${bin}」在 PATH 上找不到` };
  }
  const file = find('uloop');
  return file ? { file } : { error: 'PATH 上找不到 uloop（可用 ULOOP_BIN 指定）' };
}

// MSVCRT 規則：包雙引號、內嵌 " 跳脫成 \"、緊接在 " 前與參數結尾的反斜線加倍
export const quote = (a) => `"${String(a).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
// 經 cmd.exe 執行 .cmd／.bat：npm 的 uloop.cmd 這類 shim 會用 %* 再被 cmd 解析一次，所以 cmd 的特殊字元（含引號）
// 用 ^ 跳脫兩層，cmd 全程不進引號狀態，& | < > ^ 與內嵌引號都原樣傳到最後的程式。
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
const cmdArg = (a) => quote(a).replace(CMD_META, '^$1').replace(CMD_META, '^$1');

function launchSpec(file, args, env) {
  const opts = { shell: false, windowsHide: true, env };
  if (/\.(c|m)?js$/i.test(file)) return { cmd: process.execPath, args: [file, ...args], opts };
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(file)) {
    const line = `""${file}" ${args.map(cmdArg).join(' ')}"`;
    return { cmd: env.ComSpec || process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', line], opts: { ...opts, windowsVerbatimArguments: true } };
  }
  return { cmd: file, args, opts };
}

// 殺整棵子行程樹：win32 taskkill /T /F（.cmd 底下 cmd.exe 的 node 孫行程一起結束），其他平台 SIGKILL
export function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else child.kill('SIGKILL');
  } catch { /* 已經結束 */ }
}

const firstLine = (s) => String(s || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
function parseJson(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  try { return JSON.parse(t); } catch { /* 往下找 */ }
  const a = t.indexOf('{'); const b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch { /* 不是 JSON */ } }
  return null;
}

// 一次 uloop 呼叫；回 {code, stdout, stderr, timedOut, reason?}。不拋例外。
function callUloop(ctx, sub, opts = [], timeoutOpt) {
  const args = [sub, ...opts];
  if (ctx.projectPath) args.push('--project-path', ctx.projectPath);
  const sec = callTimeoutSec(sub, timeoutOpt, ctx.env);
  return new Promise((resolve) => {
    const out = []; const err = [];
    let settled = false; let timer = null; let grace = null; let child;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer); clearTimeout(grace);
      if (ctx.current === child) ctx.current = null;
      resolve({ code: null, timedOut: false, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), ...r });
    };
    const destroyPipes = () => { for (const s of [child.stdout, child.stderr]) { try { s && s.destroy(); } catch { /* 已關 */ } } };
    try {
      const L = launchSpec(ctx.uloop, args, ctx.env);
      child = spawn(L.cmd, L.args, { ...L.opts, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { resolve({ code: null, timedOut: false, stdout: '', stderr: '', reason: `${sub} 無法啟動：${e.message}` }); return; }
    ctx.current = child;
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    timer = setTimeout(() => {
      // 以殺行程這一刻判定失敗，不等 'close'
      killTree(child);
      destroyPipes();
      finish({ timedOut: true, reason: `${sub} 逾時（${sec} 秒）` });
    }, sec * 1000);
    child.on('error', (e) => { destroyPipes(); finish({ reason: `${sub} 無法啟動：${e.message}` }); });
    child.on('exit', (code, sig) => {
      const c = code === null ? 1 : code;
      void sig;
      // 正常結束：等 stdio 讀完（'close'），但孫行程佔住 pipe 時最多等 500ms 就 destroy
      child.on('close', () => finish({ code: c }));
      grace = setTimeout(() => { destroyPipes(); finish({ code: c }); }, 500);
    });
  });
}
const failSummary = (r) => {
  if (r.reason) return r.reason;
  const s = firstLine(r.stderr);
  return `結束碼 ${r.code}${s ? `（${s}）` : ''}`;
};
// 編譯錯誤細節（CC-109）：CompilationErrors 前 5 筆轉成「L行:列 錯誤碼: 訊息」，訊息沒帶錯誤碼時補上
const MAX_COMPILE_ERRORS = 5;
function compileDetail(j) {
  const list = j && Array.isArray(j.CompilationErrors) ? j.CompilationErrors.filter(isObj) : [];
  if (!list.length) return '';
  const one = (e) => {
    const msg = firstLine(e.Message || '');
    const code = typeof e.ErrorCode === 'string' && e.ErrorCode && !msg.startsWith(e.ErrorCode) ? `${e.ErrorCode}: ` : '';
    return `${isNum(e.Line) ? `L${e.Line}${isNum(e.Column) ? `:${e.Column}` : ''} ` : ''}${code}${msg}`;
  };
  const shown = list.slice(0, MAX_COMPILE_ERRORS).map(one).join('；');
  return list.length > MAX_COMPILE_ERRORS ? `${shown}；另 ${list.length - MAX_COMPILE_ERRORS} 筆` : shown;
}
const withDetail = (msg, j) => { const d = compileDetail(j); return d ? `${msg || '編譯失敗'}：${d}` : msg; };
// execute-dynamic-code 的失敗判定（H2）：結束碼非 0，或回應 JSON 的 Success 為 false
function dynFail(r) {
  if (r.reason) return r.reason;
  const j = parseJson(r.stdout);
  if (r.code !== 0) {
    // 結束碼非 0 時，回應裡有錯誤訊息就用它（例如開場景的「場景有未儲存的修改」），否則照結束碼／stderr
    const m = j ? firstLine(j.ErrorMessage || j.Error || j.Message || j.Result || '') : firstLine(r.stdout);
    return withDetail(m, j) || failSummary(r);
  }
  if (j && j.Success === false) {
    const msg = firstLine(j.ErrorMessage || j.Error || j.Message || j.Result || '') || firstLine(r.stderr) || 'Success 為 false';
    return withDetail(msg, j);
  }
  return null;
}

// ── 內建開場景 ──
export const OPEN_SCENE_CS = [
  'using UnityEditor.SceneManagement;',
  'using UnityEngine.SceneManagement;',
  '',
  '// 工作台拍照執行器內建：有未儲存修改的場景就不開（不存檔、不丟棄），否則以 Single 模式開 param0',
  'for (int i = 0; i < SceneManager.sceneCount; i++)',
  '{',
  '    var s = SceneManager.GetSceneAt(i);',
  '    if (s.isDirty) throw new System.Exception("場景有未儲存的修改：" + s.name);',
  '}',
  'EditorSceneManager.OpenScene((string)parameters["param0"], OpenSceneMode.Single);',
  'return "OpenScene ok";',
  '',
].join('\n');

async function openScene(ctx, scene) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shot-unity-scene-'));
  ctx.tmpDirs.add(dir);
  try {
    const cs = path.join(dir, 'OpenScene.cs');
    fs.writeFileSync(cs, OPEN_SCENE_CS);
    const r = await callUloop(ctx, 'execute-dynamic-code', ['--code-file', cs, '--parameters', JSON.stringify({ param0: scene })]);
    return dynFail(r);
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清不掉就算 */ }
    ctx.tmpDirs.delete(dir);
  }
}

// ── 等待條件（R5）──
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const logKey = (w) => `${w.regex ? 1 : 0}\u0000${w.text}`;
async function getLogs(ctx, w) {
  const opts = ['--log-type', 'All', '--search-text', w.text, '--max-count', '1000'];
  if (w.regex) opts.push('--use-regex');
  const r = await callUloop(ctx, 'get-logs', opts);
  if (r.reason) return { ok: false, reason: r.reason };
  if (r.code !== 0) return { ok: false, reason: `get-logs 結束碼 ${r.code}` };
  const j = parseJson(r.stdout);
  if (!j || !Array.isArray(j.Logs)) return { ok: false, reason: 'get-logs 輸出格式不符' };
  return { ok: true, count: j.Logs.length };
}
async function waitLog(ctx, w, base) {
  let b = base.get(logKey(w));
  if (b >= 1000) return `log「${w.text}」筆數已達 get-logs 上限 1000，無法判定`;
  const start = Date.now();
  let fails = 0;
  for (;;) {
    const r = await getLogs(ctx, w);
    if (r.ok) {
      fails = 0;
      if (r.count < b) b = r.count;
      else if (r.count > b) { base.set(logKey(w), r.count); return null; }
    } else if (++fails >= 3) return r.reason;
    if (Date.now() - start > w.timeoutSec * 1000) {
      // get-logs 照 Console 目前的 Collapse 設定計數：開著時相同訊息合併成一列，已有舊列就永遠等不到筆數增加（CC-109）
      const hint = b > 0 ? `；開始等之前已有 ${b} 筆相符的 log，Unity Console 開著 Collapse 時相同訊息只算一筆、筆數不會增加，每張改用不同字串（例如帶上張名）或關掉 Collapse` : '';
      return `等待 log「${w.text}」逾時（${w.timeoutSec} 秒）${hint}`;
    }
    await sleep(1000);
  }
}

// ── 截圖（R6）──
export function movePng(src, dest, fsImpl = fs) {
  try {
    const overwritten = fsImpl.existsSync(dest);
    fsImpl.mkdirSync(path.dirname(dest), { recursive: true });
    fsImpl.copyFileSync(src, dest);
    try { fsImpl.rmSync(src, { force: true }); } catch { /* 暫存資料夾最後整個刪 */ }
    return { ok: true, overwritten };
  } catch (e) {
    return { ok: false, reason: `無法寫入 ${path.basename(dest)}：${(e && e.code) || (e && e.message) || e}` };
  }
}
async function capture(ctx, shot) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shot-unity-png-'));
  ctx.tmpDirs.add(dir);
  try {
    const r = await callUloop(ctx, 'screenshot', ['--output-directory', dir, '--resolution-scale', String(shot.resolutionScale), '--capture-mode', shot.captureMode]);
    if (r.reason) return { ok: false, retry: true, reason: r.reason };
    if (r.code !== 0) return { ok: false, retry: true, reason: `screenshot 結束碼 ${r.code}` };
    // 掃描拋例外就讓它往外走：由 run() 記成「執行中例外」（R8）
    const pngs = fs.readdirSync(dir).filter((f) => /\.png$/i.test(f)).map((f) => { const p = path.join(dir, f); return { p, st: fs.statSync(p) }; }).filter((x) => x.st.isFile());
    if (!pngs.length) return { ok: false, retry: true, reason: '沒有產出 png' };
    pngs.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
    const { p, st } = pngs[0];
    if (st.size > MAX_PNG_BYTES) return { ok: false, retry: true, reason: `超過 2 MB（${st.size} 位元組）` };
    const m = movePng(p, path.join(ctx.evidenceDir, `${shot.name}.png`));
    return m.ok ? { ok: true, overwritten: m.overwritten } : { ok: false, retry: false, reason: m.reason };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清不掉就算 */ }
    ctx.tmpDirs.delete(dir);
  }
}

async function runShot(ctx, shot) {
  // 基準：每組不同的 (text, regex) 各 get-logs 一次
  const base = new Map();
  for (const st of shot.steps) {
    if (!st.waitLog || base.has(logKey(st.waitLog))) continue;
    const r = await getLogs(ctx, st.waitLog);
    if (!r.ok) return { status: '失敗', reason: r.reason };
    base.set(logKey(st.waitLog), r.count);
  }
  for (const st of shot.steps) {
    if (st.waitSec) { await sleep(st.waitSec * 1000); continue; }
    if (st.waitLog) {
      const why = await waitLog(ctx, st.waitLog, base);
      if (why) return { status: '失敗', reason: why };
      continue;
    }
    const opts = ['--code-file', st.script.codeFile];
    if (st.script.parameters !== undefined) opts.push('--parameters', JSON.stringify(st.script.parameters));
    const r = await callUloop(ctx, 'execute-dynamic-code', opts);
    const why = dynFail(r);
    if (why) return { status: '失敗', reason: `script ${path.basename(st.script.codeFile)} 失敗：${why}` };
  }
  let c = await capture(ctx, shot);
  if (!c.ok && c.retry) {
    const f = await callUloop(ctx, 'focus-window');
    if (f.reason || f.code !== 0) return { status: '失敗', reason: f.reason || `focus-window 結束碼 ${f.code}` };
    c = await capture(ctx, shot);
  }
  return c.ok ? { status: '成功', overwritten: c.overwritten } : { status: '失敗', reason: c.reason };
}

function report(ctx, manifest, results, global, stopLine) {
  const lines = [];
  if (global) lines.push(`全域失敗：${global.kind}：${global.reason}`);
  manifest.shots.forEach((s, i) => {
    const r = results[i] || { status: '未拍', reason: global ? '因全域失敗未執行' : '未執行' };
    if (r.status === '成功') lines.push(`[成功] ${s.name} → docs/specs/${ctx.id}_evidence/${s.name}.png${r.overwritten ? '（覆寫）' : ''}`);
    else lines.push(`[${r.status}] ${s.name}：${r.reason}`);
  });
  if (stopLine) lines.push(stopLine);
  const n = (k) => manifest.shots.filter((_, i) => (results[i] ? results[i].status : '未拍') === k).length;
  lines.push(`總計：成功 ${n('成功')}、失敗 ${n('失敗')}、未拍 ${n('未拍')}`);
  return lines;
}

// 同步版 Stop（中斷處理用，照 R3 的逾時）
function stopSync(ctx) {
  const args = ['control-play-mode', '--action', 'Stop', '--timeout-seconds', String(PLAY_TIMEOUT_OPT)];
  if (ctx.projectPath) args.push('--project-path', ctx.projectPath);
  const L = launchSpec(ctx.uloop, args, ctx.env);
  try { spawnSync(L.cmd, L.args, { ...L.opts, stdio: 'ignore', timeout: callTimeoutSec('control-play-mode', PLAY_TIMEOUT_OPT, ctx.env) * 1000 }); } catch { /* 盡力而為 */ }
}

async function run(id, manifest, uloop, env) {
  const ctx = { id, env, uloop, projectPath: manifest.projectPath, current: null, tmpDirs: new Set(), evidenceDir: path.join(process.cwd(), 'docs', 'specs', `${id}_evidence`) };
  const onSignal = () => {
    killTree(ctx.current);
    stopSync(ctx);
    for (const d of ctx.tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 清不掉就算 */ } }
    try { fs.writeSync(2, '已中斷：已嘗試退出 Play\n'); } catch { /* stderr 關了 */ }
    process.exit(1);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  const play = (action) => callUloop(ctx, 'control-play-mode', ['--action', action, '--timeout-seconds', String(PLAY_TIMEOUT_OPT)], PLAY_TIMEOUT_OPT);
  const results = [];
  let global = null; let playCalled = false; let stopLine = null;
  try {
    const s0 = await play('Stop');
    if (s0.reason || s0.code !== 0) process.stderr.write(`開頭退出 Play 失敗（已略過）：${failSummary(s0)}\n`);
    const pre = async (sub, opts) => {
      const r = await callUloop(ctx, sub, opts);
      if (r.reason || r.code !== 0) global = { kind: '前置失敗', reason: `${sub} 失敗：${failSummary(r)}` };
    };
    await pre('focus-window', []);
    if (!global && manifest.gameView) await pre('set-game-view-size', ['--width', String(manifest.gameView.width), '--height', String(manifest.gameView.height)]);
    if (!global) {
      const why = await openScene(ctx, manifest.scene);
      if (why) global = { kind: '開場景失敗', reason: why };
    }
    if (!global && manifest.play) {
      playCalled = true;
      const r = await play('Play');
      if (r.reason || r.code !== 0) global = { kind: '進 Play 失敗', reason: failSummary(r) };
    }
    if (!global) {
      for (const shot of manifest.shots) results.push(await runShot(ctx, shot));
    }
  } catch (e) {
    global = { kind: '執行中例外', reason: (e && e.message) || String(e) };
  } finally {
    try {
      const r = await play('Stop');
      if (r.reason || r.code !== 0) {
        const why = failSummary(r);
        if (playCalled) stopLine = `退出 Play 失敗：${why}`;
        else process.stderr.write(`結束時退出 Play 失敗：${why}\n`);
      }
    } catch (e) { process.stderr.write(`結束時退出 Play 失敗：${e && e.message}\n`); }
  }
  process.off('SIGINT', onSignal);
  process.off('SIGTERM', onSignal);
  const lines = report(ctx, manifest, results, global, stopLine);
  const allOk = !global && !stopLine && results.length === manifest.shots.length && results.every((r) => r.status === '成功');
  return { lines, code: allOk ? 0 : 1 };
}

async function main(args) {
  const [id, file] = args;
  if (!id || !file || !/^T-\d+$/.test(id)) {
    console.error('用法：node shot-unity-cli.js <編號> <清單路徑>');
    return 2;
  }
  const r = loadManifest(file);
  if (!r.ok) { for (const e of r.errors) console.error(e); return 2; }
  // uloop 解析在整個 try／finally 之外：找不到就不建 evidence、不呼叫任何 uloop（Stop 也不呼叫）
  const u = resolveUloop(process.env, process.cwd());
  if (u.error) { console.error(`找不到 uloop：${u.error}`); return 1; }
  const out = await run(id, r.manifest, u.file, process.env);
  fs.writeSync(1, out.lines.join('\n') + '\n');
  return out.code;
}

const isMain = (() => { try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(`執行中例外：${e && e.message}`); process.exit(1); });
