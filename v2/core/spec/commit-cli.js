// v2/core/spec/commit-cli.js — T-029 R7：切片 commit。
// 用法：node commit-cli.js <編號> <S> --part code|docs|all [--title "<類型>(<範圍>): 短說明"] [--why "…"] [--trailer "Co-Authored-By: …"]…
// 每片兩筆（render.js 的 commit 粒度）：--part code 先提交程式＋測試（handoff.files 裡證據資料夾、報告以外的檔），
// --part docs 再提交本片證據、切片 JSON 與報告；只有文件的切片用 --part all 一筆。
// 訊息：標題「<類型>(<範圍>): [S<n>] 短說明」（工具補 [S<n>]、短說明 30 字內）、內文寫為什麼、內文結尾帶 [<編號> AC…]，trailer 接在最後一段。
// docs 的 [<編號> AC…] 改接在標題尾端；省略 --title 時沿用 HEAD（剛提交的 code 那筆）的範圍，寫成「docs(<範圍>): [S<n>] 證據與報告 [<編號> AC…]」。
// 讀 docs/specs/<編號>_evidence/slices/<S>.json，先檢查暫存區、再比對漏掉／多出，通過才 git add（literal pathspec）＋commit。
// 失敗（漏掉／多出／暫存區有他檔／add 或 commit 失敗）一律不留暫存區殘留，結束碼 1。
// 也擋：handoff.files 元素不是 { path } 物件；docs／all 時 decisions 有沒帶 gap／q 的自選做法。漏掉不算：別片未提交的 handoff.files／tempFiles、本片 notMine。
// 證據只留本機（CC-141）：docs/specs 被 .gitignore 忽略時每片只有程式那一筆——--part docs 直接略過、回成功；--part all 只收證據以外的檔，
// 沒有就略過；decisions 的缺口題檢查改在程式那筆做。--why 裡自己寫的 [<編號> AC…] 先拿掉，由工具補一次。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { impactPaths, inScope, normPath, gitPaths, matchGitPath } from './toolchain/scope.js';

const list = (x) => (Array.isArray(x) ? x : x == null || x === '' ? [] : [x]);
const str = (x) => (x == null ? '' : String(x));

function fail(msg) { console.error(msg); process.exit(1); }

function git(top, args) {
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd: top, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

// 路徑被 .gitignore 忽略（已追蹤的檔不算忽略）；git 失敗當作沒忽略，照原本每片兩筆
export function isIgnored(top, rel) {
  try { execFileSync('git', ['check-ignore', '-q', '--', rel], { cwd: top, stdio: 'ignore' }); return true; } catch { return false; }
}
const SKIP = '略過：docs/specs 被 .gitignore 忽略，證據、切片 JSON 和報告只留本機，';
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const PARTS = ['code', 'docs', 'all'];
const TITLE_RE = /^([a-z]+)(?:\(([^)]+)\))?(!?): (.+)$/;
const TITLE_MAX = 30;

// 標題正規化：驗「<類型>(<範圍>): 短說明」、拿掉 AI 自己寫的 [S..]／[T-.. S..]、補上 [S<n>]；不合格回 { err }
export function sliceTitle(raw, slice) {
  const m = TITLE_RE.exec(str(raw).trim());
  if (!m) return { err: `標題要寫成「<類型>(<範圍>): 短說明」，例如「feat(mp): 語音加隊伍頻道」：${str(raw).trim()}` };
  const desc = m[4].replace(/^\[[^\]]*\bS\d+[a-z]?\]\s*/i, '').trim();
  if (/\[[^\]]*\bAC\d/.test(desc)) return { err: '標題不要自己帶 [<編號> AC…]，工具會補上' };
  if (!desc) return { err: '標題的短說明是空的' };
  if ([...desc].length > TITLE_MAX) return { err: `標題的短說明超過 ${TITLE_MAX} 字（${[...desc].length} 字），細節寫進 --why：${desc}` };
  return { title: `${m[1]}${m[2] ? `(${m[2]})` : ''}${m[3]}: [${slice}] ${desc}`, scope: m[2] || '' };
}

// 純邏輯：回 { code, out: string[], err: string, hash? }；有動作（add／commit）時才碰 git
// opts＝{ part: 'code'|'docs'|'all', title, why, trailers }
export function commitSlice(top, id, slice, opts = {}) {
  const out = [];
  const part = opts.part;
  const trailers = list(opts.trailers);
  if (!PARTS.includes(part)) return { code: 1, out, err: `--part 要是 ${PARTS.join('／')}` };
  const specs = `docs/specs`;
  const evDir = `${specs}/${id}_evidence`;
  const sliceFile = `${evDir}/slices/${slice}.json`;
  const report = `${specs}/${id}_報告.html`;
  const jsonAbs = path.join(top, sliceFile);
  let data;
  try { data = JSON.parse(fs.readFileSync(jsonAbs, 'utf8')); } catch (e) { return { code: 1, out, err: `讀不到切片 JSON ${sliceFile}：${e.message}` }; }
  // handoff.files 寫成字串陣列時 f.path 是空的，檔案會被靜默漏收（CC-132）
  const badFiles = list(data.handoff?.files).map((f, i) => (typeof f === 'string' ? `handoff.files 第 ${i + 1} 個是字串：${f}` : !str(f?.path).trim() ? `handoff.files 第 ${i + 1} 個沒有 path` : '')).filter(Boolean);
  if (badFiles.length) return { code: 1, out: badFiles, err: 'handoff.files 每個元素要寫成 { "path": "…", "what": "…" } 物件，改好切片 JSON 再跑' };

  const acIds = [...new Set(list(data.acs).map((a) => str(a?.id)).filter(Boolean))];
  const marker = `[${id} ${acIds.join(' ')}]`;

  let headSubject = '', headBody = '';
  try { [headSubject, headBody] = [git(top, ['log', '-1', '--format=%s']).trim(), git(top, ['log', '-1', '--format=%B'])]; } catch { /* 沒有 HEAD */ }
  let rawTitle = str(opts.title).trim();
  if (!rawTitle && part === 'docs') {
    const scope = TITLE_RE.exec(headSubject)?.[2];
    rawTitle = `docs${scope ? `(${scope})` : ''}: 證據與報告`;
  }
  if (!rawTitle) return { code: 1, out, err: `--part ${part} 要帶 --title "<類型>(<範圍>): 短說明"` };
  const t = sliceTitle(rawTitle, slice);
  if (t.err) return { code: 1, out, err: t.err };
  const evIgnored = isIgnored(top, sliceFile);
  if (evIgnored && part === 'docs') return { code: 0, out: [`${SKIP}這一片只有程式那一筆`], err: '' };
  const why = str(opts.why).replace(new RegExp(`\\s*\\[${esc(id)} [^\\]]*\\]`, 'g'), '').trim() || (part === 'docs' ? `${slice} 的證據、切片 JSON 與報告更新。` : '');
  if (!why) return { code: 1, out, err: `--part ${part} 要帶 --why "<為什麼>"（寫在內文）` };
  // 證據與報告那筆的 AC 標記接在標題尾端（git log --oneline 看得到），其他的寫在內文結尾
  const subject = part === 'docs' ? `${t.title} ${marker}` : t.title;
  const message = `${subject}\n\n${why}${part === 'docs' ? '' : `\n\n${marker}`}${trailers.length ? `\n\n${trailers.join('\n')}` : ''}`;

  const evRel = (p) => {
    const s = str(p).trim().replace(/\\/g, '/').replace(/^(\.\/)?(docs\/specs\/)?/, '');
    return `${specs}/${s.startsWith(`${id}_evidence/`) ? s : `${id}_evidence/${s}`}`;
  };

  const changed = gitPaths(top, ['status']); // 含未追蹤、刪除、改名新舊兩端
  const changedSet = new Set(changed);
  const lc = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const changedLc = new Set(changed.map(lc));
  const isChanged = (p) => changedLc.has(lc(p));
  const fromGit = (p) => matchGitPath(normPath(p), changed);

  const isDocs = (p) => p.startsWith(`${evDir}/`) || lc(p) === lc(report);
  const mustAll = [...new Set(list(data.handoff?.files).map((f) => normPath(str(f?.path))).filter(Boolean))];
  const mustCode = mustAll.filter((p) => !isDocs(p));
  const must = part === 'code' || evIgnored ? mustCode : part === 'docs' ? mustAll.filter(isDocs) : mustAll;
  const temps = new Set(list(data.tempFiles).map((p) => lc(normPath(str(p)))).filter(Boolean));
  const withEvidence = part !== 'code' && !evIgnored;
  // 不算本片漏掉的改動（T-020 S5～S7 被擋）：切片 JSON 還沒提交的別片列的 handoff.files／tempFiles，和本片 notMine 宣告的檔（使用者放的輸入檔等）
  const others = new Set(list(data.notMine).map((p) => lc(normPath(str(p)))).filter(Boolean));
  try {
    for (const f of fs.readdirSync(path.join(top, evDir, 'slices'))) {
      const rel = `${evDir}/slices/${f}`;
      if (!f.endsWith('.json') || f === `${slice}.json` || !isChanged(rel)) continue;
      let o; try { o = JSON.parse(fs.readFileSync(path.join(top, rel), 'utf8')); } catch { continue; }
      for (const p of [...list(o.handoff?.files).map((x) => (typeof x === 'string' ? x : x?.path)), ...list(o.tempFiles)]) if (str(p)) others.add(lc(normPath(str(p))));
    }
  } catch { /* 沒有 slices 資料夾 */ }

  // (0) 重跑判定：HEAD 標題相同、內文帶同一組標記、這一筆該收的檔都沒有改動
  if (headSubject === subject && headBody.includes(marker) && must.every((p) => !isChanged(p)) && (!withEvidence || !isChanged(sliceFile))) {
    try { return { code: 0, out: [`已 commit：${git(top, ['rev-parse', '--short', 'HEAD']).trim()}`], err: '' }; } catch { /* 讀不到 HEAD：照一般流程 */ }
  }

  // 切片完成（切片 JSON 跟著這筆提交）：自選做法沒寫成缺口題，使用者看不到要不要改；只提醒時 4 份 spec 照樣漏（CC-132）
  if (withEvidence || evIgnored) {
    const blank = (x) => x === undefined || x === null || x === '';
    const loose = list(data.decisions).map((d, i) => (blank(d?.q) && blank(d?.gap) ? `decisions 第 ${i + 1} 筆沒有缺口題號：${str(d?.text).slice(0, 40)}` : '')).filter(Boolean);
    if (loose.length) return { code: 1, out: loose, err: 'spec 沒寫、使用者可能想改的做法先用 ask-cli 加 GAP 題，把題號寫進該筆的 gap（例 "GAP-3"）；純實作細節不要放 decisions，改寫進 handoff.notes' };
  }

  if (evIgnored && part === 'all' && !mustCode.length) return { code: 0, out: [`${SKIP}這一片沒有要 commit 的檔`], err: '' };
  if (part === 'code' && !mustCode.length) return { code: 1, out, err: 'handoff.files 沒有證據資料夾以外的檔；只有文件的切片用 --part all' };
  if (part === 'docs') {
    const pending = mustCode.filter((p) => !temps.has(lc(p)) && isChanged(p));
    if (pending.length) return { code: 1, out: pending.map((p) => `程式還沒提交：${p}`), err: '先跑 --part code 提交程式＋測試，再跑 --part docs' };
  }

  // (1) 暫存區檢查
  const staged = gitPaths(top, ['diff', '--cached', '--name-only']);
  if (staged.length) return { code: 1, out: staged.map((p) => `暫存區已有：${p}`), err: '' };

  // (2) 收集
  const collected = new Set();
  const extra = []; // 多出
  const add = (p) => { if (!temps.has(lc(p))) collected.add(fromGit(p)); };

  for (const p of must) {
    if (temps.has(lc(p))) continue;
    if (isChanged(p)) add(p); else extra.push(p);
  }
  const evidence = [];
  if (withEvidence) {
    for (const a of list(data.acs)) {
      for (const e of [...list(a?.evidence), a?.red, a?.green]) if (e) evidence.push(evRel(e));
    }
    evidence.push(sliceFile);
  }
  for (const p of [...new Set(evidence)]) {
    if (isChanged(p)) { add(p); continue; }
    if (!fs.existsSync(path.join(top, p))) extra.push(p);
  }
  // 自動補檔：只在有改動或未追蹤時補
  const auto = [];
  for (const p of [...collected]) {
    if (p.startsWith(`${evDir}/`)) auto.push(`${p}.meta.json`);
    auto.push(`${p}.meta`);
  }
  if (withEvidence) {
    auto.push(report);
    for (const p of changed) {
      if (p.startsWith(`${evDir}/`) && !p.slice(evDir.length + 1).includes('/') && p.slice(evDir.length + 1).startsWith(`${slice}_`)) auto.push(p);
    }
  }
  for (const p of auto) if (isChanged(p)) add(p);

  // (3) 漏掉判定
  let impact = [];
  try {
    const name = fs.readdirSync(path.join(top, specs)).find((f) => f.startsWith(`${id}_`) && f.endsWith('.md'));
    if (name) impact = impactPaths(fs.readFileSync(path.join(top, specs, name), 'utf8'));
  } catch { /* 沒有 spec md：沒有影響地圖可比 */ }
  const collectedLc = new Set([...collected].map(lc));
  const missed = [];
  for (const p of changed) {
    if (collectedLc.has(lc(p)) || temps.has(lc(p)) || others.has(lc(p))) continue;
    if (/^ISSUES(-archive)?\.md$/.test(p)) continue;
    if (p.startsWith(`${specs}/${id}_`) && p.endsWith('.md') && !p.slice(specs.length + 1).includes('/')) continue; // spec md
    if (part === 'code' && isDocs(p)) continue; // 證據、切片 JSON、報告留給 --part docs
    if (part === 'docs' && !isDocs(p)) continue; // 程式那筆已檢查過漏掉
    if (p.startsWith(`${evDir}/`)) {
      const rest = p.slice(evDir.length + 1);
      const mine = rest === `slices/${slice}.json` || (!rest.includes('/') && rest.startsWith(`${slice}_`));
      if (!mine) continue; // 別片證據、uloop-sample
    } else if (p === `${specs}/${id}_報告.html`) { /* 報告：自動收集，正常不會漏 */ } else if (!(inScope(p, impact) || inScope(p.replace(/\.meta$/, ''), impact))) continue;
    missed.push(p);
  }
  if (extra.length || missed.length) {
    return { code: 1, out: [...extra.map((p) => `多出：${p}`), ...missed.map((p) => `漏掉：${p}`)], err: missed.length ? '漏掉的檔是本片改的就加進 handoff.files；不是本片改的（使用者放的輸入檔、別片的草稿）列進切片 JSON 的 notMine' : '' };
  }

  // 比對通過才碰暫存區
  const files = [...collected];
  if (!files.length) return { code: 1, out, err: '沒有可 commit 的檔' };
  const gitArgs = ['--literal-pathspecs', '-c', 'core.quotePath=false'];
  try {
    execFileSync('git', [...gitArgs, 'add', '-A', '--', ...files], { cwd: top, stdio: ['ignore', 'pipe', 'pipe'] });
    execFileSync('git', [...gitArgs, 'commit', '-q', '-m', message], { cwd: top, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    try { execFileSync('git', [...gitArgs, 'reset', '-q', '--', ...files], { cwd: top, stdio: ['ignore', 'pipe', 'pipe'] }); } catch { /* 盡力還原 */ }
    const why2 = `${e.stderr ? e.stderr.toString() : ''}${e.stdout ? e.stdout.toString() : ''}` || e.message;
    return { code: 1, out, err: `add 或 commit 失敗，已還原暫存區：${why2.trim()}` };
  }
  return { code: 0, out: [git(top, ['rev-parse', '--short', 'HEAD']).trim()], err: '' };
}

function main() {
  const argv = process.argv.slice(2);
  const pos = [];
  const o = { trailers: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--why') o.why = argv[++i] ?? '';
    else if (argv[i] === '--title') o.title = argv[++i] ?? '';
    else if (argv[i] === '--part') o.part = argv[++i] ?? '';
    else if (argv[i] === '--trailer') { const t = (argv[++i] ?? '').trim(); if (t) o.trailers.push(t); }
    else pos.push(argv[i]);
  }
  if (pos.length !== 2 || !PARTS.includes(o.part)) fail('用法：node commit-cli.js <編號> <S> --part code|docs|all [--title "<類型>(<範圍>): 短說明"] [--why "…"] [--trailer "…"]…');
  let top;
  try { top = git(process.cwd(), ['rev-parse', '--show-toplevel']).trim(); } catch { fail('不在 git repo 裡'); }
  const r = commitSlice(top, pos[0], pos[1], o);
  for (const l of r.out) console.log(l);
  if (r.err) console.error(r.err);
  process.exit(r.code);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
