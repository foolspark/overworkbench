// v2/core/spec/flow/render.js — 純函式：spec 檢查（lint）、Markdown 輸出、確認訊息。不碰檔案、不呼叫 AI。
import { execFile, execFileSync } from 'node:child_process';
import { CHECKLIST, AC_LIMIT, SLICE_AC_MAX } from './prompts.js';
import { mustAnswer } from '../../brief.js';

// 單行化：換行連同前後空白壓成一個空格。逐行 trim 再接起來，避免 /\s*\r?\n\s*/ 在大量空白上回溯成平方時間
const one = (s) => String(s ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join(' ');
// 假設的信心標籤：待查證＝第 5 步讀不到檔的推測，開工時讀檔確認（不問人、不擋定案）
const asmTag = (a) => (a.confidence === '待查證' ? '（開工時查證）' : `（信心：${a.confidence}）`);
// 表格格子：反斜線與 | 都跳脫（只跳脫 | 時，原文的 \| 會變成 \\| 而被當成分隔或吃掉反斜線）；預覽器 spec-md.js 對稱還原
const cell = (s) => one(s).replace(/[\\|]/g, (c) => '\\' + c) || '—';
// 多段文字：保留換行，每行 trim、行首 # 跳脫成 \#（預覽器還原），連續空行壓成一行、去頭尾空行
const paras = (s) => {
  const out = [];
  for (const l of String(s ?? '').split(/\r?\n/).map((x) => x.trim().replace(/^#/, '\\#'))) {
    if (l || (out.length && out[out.length - 1])) out.push(l);
  }
  while (out.length && !out[out.length - 1]) out.pop();
  return out;
};
const list = (a) => (Array.isArray(a) ? a : []);
const ids = (a) => list(a).map((x) => x && x.id).filter(Boolean);
const reqNo = (ac) => (String(ac).match(/^AC(\d+)\./) || [])[1];
// 基準線一條：主行照舊；CC-103 的機械欄位（守護檔與物件、比對基準、守護測試）寫成縮排子行，
// 舊 spec 沒有這些欄位就只有主行（輸出不變）。子行格式由 card.js 的 parseSpec 讀回，改格式要一起改
export function baselineLines(b) {
  const L = [`- **${b.id}** ${one(b.text)}${one(b.where) ? `（\`${one(b.where)}\`）` : ''}${one(b.verify) ? `｜驗證：${one(b.verify)}` : ''}`];
  const g = list(b.guards).filter((x) => one(x?.file));
  if (g.length) L.push(`  - 守護：${g.map((x) => `\`${one(x.file).replace(/`/g, '').replace(/\\/g, '/')}\`${one(x.object) ? `（${one(x.object)}）` : ''}`).join('、')}`);
  if (one(b.baseRef)) L.push(`  - 比對基準：${one(b.baseRef)}`);
  const t = list(b.guardTests).map((x) => one(x).replace(/`/g, '')).filter(Boolean);
  if (t.length) L.push(`  - 守護測試：${t.map((x) => `\`${x}\``).join('、')}`);
  return L;
}

export const MODE_LABEL = { gate: '關鍵題才停', auto: '全自動', step: '每步確認' };

export function quadrant(scan) {
  if (!scan) return '';
  const k = `${scan.clarity}/${scan.costOfError}`;
  const how = { '清楚/便宜': '直接改', '模糊/便宜': '原型先行', '清楚/貴': '先錄基準線、寫驗收測試再改', '模糊/貴': '切小段、每段都能回頭' }[k] || '';
  return `${scan.clarity}、改錯${scan.costOfError}${how ? ` → ${how}` : ''}`;
}

// 問題要不要等人回覆（不能回頭、或會擋住需求的）：定義搬到 core/brief.js 共用（T-007），這裡重新匯出
export { mustAnswer };

// ── 檢查：程式判定得了的結構問題（AI 審查之外的第二道）────────────────
export function lintSpec(spec, { size = 'M', decisions = [], scan, versions, heads, base, cwd, baseFiles: knownFiles } = {}) {
  const out = [];
  const add = (ok, item, note = '', warn = false) => out.push({ ok, warn, item, note });
  const R = list(spec.requirements), AC = list(spec.acceptance), B = list(spec.baseline), S = list(spec.slices);

  const bad = [], dup = [];
  const seen = new Set();
  for (const [re, items] of [[/^R\d+$/, R], [/^AC\d+\.\d+$/, AC], [/^B\d+$/, B], [/^S\d+$/, S]]) {
    for (const it of items) {
      const id = it && it.id;
      if (!id || !re.test(id)) bad.push(id || '（空）');
      else if (seen.has(id)) dup.push(id);
      seen.add(id);
    }
  }
  add(!bad.length && !dup.length, '編號格式正確、不重複', [bad.length && `格式不對：${bad.join('、')}`, dup.length && `重複：${dup.join('、')}`].filter(Boolean).join('；'));

  const rIds = new Set(ids(R)), acIds = new Set(ids(AC)), sIds = new Set(ids(S));
  const noAc = R.filter((r) => !AC.some((a) => a.req === r.id)).map((r) => r.id);
  add(R.length > 0 && !noAc.length, '每條需求都有驗收條件', R.length ? (noAc.length ? `沒有 AC：${noAc.join('、')}` : '') : '沒有任何需求');

  const orphan = AC.filter((a) => !rIds.has(a.req) || reqNo(a.id) !== String(a.req).slice(1)).map((a) => a.id);
  add(!orphan.length, '每條驗收條件都對得到需求', orphan.length ? `對不到或編號和需求不符：${orphan.join('、')}` : '');

  const covered = new Set(S.flatMap((s) => list(s.acs)));
  const uncovered = AC.filter((a) => !covered.has(a.id)).map((a) => a.id);
  add(!uncovered.length, '每條驗收條件都被切片涵蓋', uncovered.length ? `沒有切片涵蓋：${uncovered.join('、')}` : '');

  // 失敗情況（falsify）：舊 spec 的 AC 沒有這個欄位就不加這一項，lint 輸出和以前逐字相同（spec-rebase-detect B9）
  if (AC.some((a) => a && 'falsify' in a)) {
    const vague = AC.filter((a) => !one(a.falsify) || one(a.falsify) === one(a.then)).map((a) => a.id);
    add(!vague.length, '每條驗收條件都寫得出失敗情況', vague.length ? `沒寫或只重抄 Then：${vague.join('、')}` : '');
  }

  const badRef = S.flatMap((s) => [
    ...list(s.acs).filter((a) => !acIds.has(a)).map((a) => `${s.id}→${a}`),
    ...list(s.blockedBy).filter((b) => !sIds.has(b) || b === s.id).map((b) => `${s.id} 擋 ${b}`),
  ]);
  const cyc = findCycle(S);
  add(!badRef.length && !cyc, '切片引用的 AC 與擋住關係都存在、沒有循環', [badRef.length && `引用不存在：${badRef.join('、')}`, cyc && `循環：${cyc}`].filter(Boolean).join('；'));

  const proto = AC.length > 0 && AC.every((a) => a.kind === '原型確認');
  if (size === 'S' || proto) add(true, '正向＋邊界案例', size === 'S' ? 'S 規模只要求正向' : '原型先行：穩定後再補邊界案例');
  else {
    // 邊界／失敗寫成 AC 底下的檢查點（checks）；舊 spec 另開成 AC 的照樣算
    const thin = R.filter((r) => {
      const ks = AC.filter((a) => a.req === r.id).flatMap((a) => [a.kind, ...list(a.checks).filter((c) => one(c?.text)).map((c) => c.kind)]);
      return !ks.includes('正向') || !(ks.includes('邊界') || ks.includes('失敗'));
    }).map((r) => r.id);
    add(!thin.length, '每條需求都有正向和邊界（或失敗）案例', thin.length ? `缺：${thin.join('、')}` : '');
  }

  // AC 總數只提示（⚠）、不擋：當成閘門時修訂會為了壓條數硬併 AC，和上面的正向＋邊界檢查互相推翻（CC-143）。
  // 只在超過參考值時列出，沒超過的 lint 輸出和以前逐字相同（spec-rebase-detect B9、AC5.2 鎖住）
  const max = AC_LIMIT[size] || AC_LIMIT.M;
  if (AC.length > max) add(true, `AC 總數參考值（${size} ${max} 條）`, `${AC.length} 條，超過參考值 ${AC.length - max} 條（只提示，不擋）`, true);
  const fat = S.filter((s) => list(s.acs).length > SLICE_AC_MAX).map((s) => `${s.id}（${list(s.acs).length} 條）`);
  if (fat.length) add(false, `每個切片最多 ${SLICE_AC_MAX} 條 AC`, `超過：${fat.join('、')}`);

  const oos = list(spec.outOfScope), noWhy = oos.filter((o) => !one(o.why)).length;
  if (!oos.length) add(size === 'S', '「不做什麼」有寫', size === 'S' ? 'S 規模可以沒有' : '一條都沒有');
  else add(!noWhy, '「不做什麼」每條都有理由', noWhy ? `${noWhy} 條沒有理由` : '');

  const touches = list(spec.impactMap).some((m) => one(m.contact) && !/^(無|沒有|—|-)$/.test(one(m.contact)));
  add(!touches || B.length > 0, '有接觸舊行為的地方就有基準線', touches && !B.length ? '影響地圖有接觸面，但沒有任何基準線' : '');

  const assumed = list(decisions).filter((d) => d.assumed);
  if (assumed.length) add(true, '會擋住進度的問題都有答案', `${assumed.length} 題用 AI 建議帶過、還沒確認（${assumed.map((d) => d.id).join('、')}），列在「假設與待確認」`, true);
  else add(true, '會擋住進度的問題都有答案');
  // 低信心假設＝開工後可能整個切片做不下去，不能帶著進開發
  const low = list(spec.assumptions).filter((a) => a.confidence === '低');
  // 假設裡出現檔案路徑或程式識別字，多半是讀檔就能確認的事實（只提醒，不擋）
  const looksFact = list(spec.assumptions).filter((a) => /[\w-]+\.(cs|js|mjs|ts|prefab|unity|mat|shader|shadergraph|asset|json)\b|\b_[A-Z]\w+|\b[A-Z][a-z]+[A-Z]\w+\b/.test(one(a.text)));
  if (looksFact.length) add(true, '假設裡沒有查得到的事實', `${looksFact.length} 條假設提到檔案或程式名稱，可能讀檔就能確認：${looksFact.map((a) => one(a.text).slice(0, 30)).join('；')}`, true);
  add(!low.length, '沒有低信心的假設', low.length ? `${low.length} 條低信心假設還沒查證或確認：${low.map((a) => one(a.text).slice(0, 40)).join('；')}` : '');
  // T-007 R2：why 紀錄缺來源只給 ⚠（不觸發修訂）；舊紀錄沒有 whyRecord 就不加這一項
  if (scan && Array.isArray(scan.whyRecord)) {
    const noSrc = scan.whyRecord.filter((w) => !one(w?.source));
    add(true, 'why 紀錄每條都有來源', noSrc.length ? `${noSrc.length} 條沒有來源：${noSrc.map((w) => one(w?.claim).slice(0, 30)).join('；')}` : '', noSrc.length > 0);
  }
  // T-010 R2：寫死的版號對照基準 commit 的版號表（表是空的或沒傳就不加這一項，D13）
  if (list(versions).length) {
    const { fail, warn } = checkVersions(spec, versions);
    add(!fail.length, '寫死的版號符合基準 commit', [...fail, ...warn].join('；'), !fail.length && warn.length > 0);
  }
  if (list(versions).some((v) => v?.releaseOnly)) {
    const bumps = releaseBumps(spec, versions);
    add(!bumps.length, '沒有要功能 PR 升版號的 AC', bumps.length ? `${bumps.join('；')}；CI 的 version-guard 擋功能 PR 改版號，版號由 release PR 升，這類 AC 刪掉或改成驗「版號不變」` : '');
  }
  // 掃描後 HEAD 前進了（問答拖久、期間別的票 commit）：只提醒，不擋（D8）
  if (heads?.scan && heads?.write && heads.scan !== heads.write) add(true, '掃描和寫檔時的基準 commit 相同', `掃描時 HEAD 是 ${heads.scan}，寫檔時是 ${heads.write}；版號表和檔頭的基準 commit 以寫檔時為準`, true);
  // T-039 R5：AC 條文不寫死行號、引用的檔案要在基準 commit 裡；兩條都只是 warn（fail 會多跑一輪自我審查）
  const addWarn = (item) => out.push({ ok: true, warn: true, level: 'warn', item, note: '' });
  const acTexts = (a) => [a.given, a.when, a.then, a.falsify, ...list(a.checks).map((c) => c && c.text)].map((t) => String(t ?? ''));
  for (const a of AC) if (acTexts(a).some((t) => AC_LINE_RE.test(t))) addWarn(`AC 寫死行號：${a.id}`);
  // 基準檔案清單：呼叫端先用 baseFiles() 非同步取得最好（伺服器流程）；只給 base＋cwd 時退回一次同步 ls-tree；取不到就略過
  const have = knownFiles instanceof Set ? knownFiles : base && cwd ? baseFilesSync(cwd, base) : null;
  if (have) {
    // 影響地圖標「（新）」的完整路徑（分隔符號統一成 /）；比對完整路徑，不比子字串
    const newSet = new Set(list(spec.impactMap).flatMap((m) => [...String(m?.where ?? '').matchAll(NEW_FILE_RE)].map((x) => normSep(x[1]))));
    for (const a of AC) {
      const files = [...new Set(acTexts(a).flatMap((t) => t.match(AC_FILE_RE) || []).map(normSep))];
      for (const f of files) {
        // 中文敘述緊貼檔名（「修改a.js」）時，第一段前面的非 ASCII 字可能是敘述：完整路徑或去掉它的版本有一個對得上就算
        const alt = f.replace(/^[^\x00-\x7f]+/, '');
        const cands = alt && alt !== f ? [f, alt] : [f];
        if (cands.some((p) => newSet.has(p) || have.has(p))) continue;
        addWarn(`AC 引用的檔案不在基準 commit：${a.id} ${f}`);
      }
    }
  }
  return out;
}
// 基準 commit 的檔案清單（一次 git ls-tree，非同步、有逾時）：給 lintSpec 的 baseFiles，伺服器流程不用逐條 AC 同步開 git；
// cwd 不是 git repo、基準不存在或逾時回 null（略過查證）
export function baseFiles(cwd, base, { timeoutMs = 10000 } = {}) {
  return new Promise((resolve) => {
    if (!cwd || !base) return resolve(null);
    execFile('git', ['-C', cwd, '-c', 'core.quotePath=false', 'ls-tree', '-r', '-z', '--name-only', base], { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024, windowsHide: true }, (err, out) => {
      resolve(err ? null : new Set(String(out).split('\0').filter(Boolean)));
    });
  });
}
const baseFilesSync = (cwd, base) => {
  try {
    return new Set(execFileSync('git', ['-C', cwd, '-c', 'core.quotePath=false', 'ls-tree', '-r', '-z', '--name-only', base], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000, maxBuffer: 256 * 1024 * 1024, windowsHide: true }).split('\0').filter(Boolean));
  } catch { return null; }
};
const AC_LINE_RE = /[\w./-]+\.\w+:\d+/;
// 路徑一段：Unicode 字母數字、底線、點、連字號（中文目錄不截短）；分隔符號接受 / 與 \（查證前統一成 /）
const SEG = String.raw`[\p{L}\p{N}_.-]+`;
const FILE_SRC = String.raw`(?:${SEG}[\\/])*${SEG}\.(?:js|mjs|cjs|json|md|css|html)(?![\p{L}\p{N}_])`;
const AC_FILE_RE = new RegExp(FILE_SRC, 'gu');
const NEW_FILE_RE = new RegExp(String.raw`(${FILE_SRC})\s*[（(]新[）)]`, 'gu');
const normSep = (p) => p.replace(/\\/g, '/').replace(/^\.\//, '');

// ── 大綱檢查（T-016 R1）：規則沿用 lintSpec，但不要求 AC 與切片細節 ─────────
export function lintOutline(o, { size = 'M', decisions = [], scan, versions } = {}) {
  const out = [];
  const add = (ok, item, note = '', warn = false) => out.push({ ok, warn, item, note });
  const R = list(o.requirements), B = list(o.baseline), S = list(o.slices);

  const bad = [], dup = [];
  const seen = new Set();
  for (const [re, items] of [[/^R\d+$/, R], [/^B\d+$/, B], [/^S\d+$/, S]]) {
    for (const it of items) {
      const id = it && it.id;
      if (!id || !re.test(id)) bad.push(id || '（空）');
      else if (seen.has(id)) dup.push(id);
      seen.add(id);
    }
  }
  add(!bad.length && !dup.length, '編號格式正確、不重複', [bad.length && `格式不對：${bad.join('、')}`, dup.length && `重複：${dup.join('、')}`].filter(Boolean).join('；'));
  add(R.length > 0, '至少一條需求', R.length ? '' : '沒有任何需求');
  const noTitle = S.filter((s) => !one(s.title)).map((s) => s.id || '（空）');
  add(S.length > 0 && !noTitle.length, '每個切片都有標題', S.length ? (noTitle.length ? `沒有標題：${noTitle.join('、')}` : '') : '沒有任何切片');

  const oos = list(o.outOfScope), noWhy = oos.filter((x) => !one(x.why)).length;
  if (!oos.length) add(size === 'S', '「不做什麼」有寫', size === 'S' ? 'S 規模可以沒有' : '一條都沒有');
  else add(!noWhy, '「不做什麼」每條都有理由', noWhy ? `${noWhy} 條沒有理由` : '');

  const touches = list(o.impact).some((m) => one(m.contact) && !/^(無|沒有|—|-)$/.test(one(m.contact)));
  add(!touches || B.length > 0, '有接觸舊行為的地方就有基準線', touches && !B.length ? '影響範圍有接觸面，但沒有任何基準線' : '');

  const assumed = list(decisions).filter((d) => d.assumed);
  if (assumed.length) add(true, '會擋住進度的問題都有答案', `${assumed.length} 題用 AI 建議帶過、還沒確認（${assumed.map((d) => d.id).join('、')}），列在「假設與待確認」`, true);
  else add(true, '會擋住進度的問題都有答案');
  const low = list(o.assumptions).filter((a) => a.confidence === '低');
  add(!low.length, '沒有低信心的假設', low.length ? `${low.length} 條低信心假設還沒查證或確認：${low.map((a) => one(a.text).slice(0, 40)).join('；')}` : '');
  if (scan && Array.isArray(scan.whyRecord)) {
    const noSrc = scan.whyRecord.filter((w) => !one(w?.source));
    add(true, 'why 紀錄每條都有來源', noSrc.length ? `${noSrc.length} 條沒有來源：${noSrc.map((w) => one(w?.claim).slice(0, 30)).join('；')}` : '', noSrc.length > 0);
  }
  if (list(versions).length) {
    const { fail, warn } = checkVersions({ baseline: B, impactMap: list(o.impact) }, versions);
    add(!fail.length, '寫死的版號符合基準 commit', [...fail, ...warn].join('；'), !fail.length && warn.length > 0);
  }
  return out;
}

// 第 4 步給人看的企劃大綱（T-016 R1）：流程缺陷＋大綱，不帶 AC 與開發用的固定段落
export function renderOutline(run, o, { meta = {} } = {}) {
  const t = run.input.ticketId, c = run.steps.classify?.out || {};
  const L = [];
  const h2 = (x) => L.push('', `## ${x}`);
  const head = meta.head ? `\`${meta.head}\`${meta.dirty ? '（有未 commit 的修改）' : ''}` : '非 git 專案';
  L.push(`# 企劃大綱 ${t}：${one(o.title || c.title)}`);
  L.push('', `> 草案（尚未細分）｜負責人：${meta.owner || '—'}｜基準 commit：${head}｜模式：${MODE_LABEL[run.input.mode] || run.input.mode}`);
  const escapes = list(o.escapes);
  if (escapes.length || run.askEndedEarly) {
    h2('流程缺陷');
    if (run.askLimitHit) L.push(`- 追問到上限 ${run.askLimit || run.input.maxAskRounds || ''} 輪仍未問完，沒答的照建議寫。`);
    else if (run.askEndedEarly) L.push('- 一次問完提前結束：沒答的照建議寫。');
    if (escapes.length) {
      L.push(`- 第 1～3 步漏問了 ${escapes.length} 件，已退回第 3 步補問（auto 或補問用完時照建議寫）；不同意請帶補充重跑：`);
      for (const e of escapes) L.push(`  - ${one(e.missing)} → 照建議：${one(e.suggestion) || '—'}（應該在 ${one(e.shouldBeAsked) || '—'} 問到）`);
    }
  }
  h2('人讀重點');
  L.push(...digestLines(run, o, { outline: true }));
  h2('目標');
  L.push(one(run.goal?.text || c.goalRestated) || '—');
  const sum = paras(o.summary);
  if (sum.length) { h2('做法摘要'); L.push(...sum); }
  h2('需求');
  for (const r of list(o.requirements)) L.push(`- **${r.id}** ${one(r.text)}`);
  h2('不做什麼');
  if (!list(o.outOfScope).length) L.push('- （無）');
  for (const x of list(o.outOfScope)) L.push(`- ${one(x.text)} — 理由：${one(x.why) || '（未寫）'}`);
  h2('影響範圍');
  if (!list(o.impact).length) L.push('- （無）');
  for (const m of list(o.impact)) L.push(`- \`${one(m.where) || '—'}\`｜接觸：${one(m.contact) || '無'}｜風險：${one(m.risk) || '—'}`);
  h2('主要風險');
  if (!list(o.risks).length) L.push('- （無）');
  for (const x of list(o.risks)) L.push(`- ${one(x)}`);
  h2('舊行為基準線（必須不變）');
  if (!list(o.baseline).length) L.push('- （無：這次沒有接觸舊行為）');
  for (const b of list(o.baseline)) L.push(...baselineLines(b));
  h2('假設');
  if (!list(o.assumptions).length) L.push('- （無）');
  for (const a of list(o.assumptions)) L.push(`- ${a.confidence === '低' ? '⚠ ' : ''}${one(a.text)}${asmTag(a)}`);
  h2('切片清單（照開發順序）');
  list(o.slices).forEach((x, i) => L.push(`${i + 1}. **${x.id}** ${one(x.title)}`));
  return L.join('\n') + '\n';
}

// ── 版號檢查（T-010 R2、D3、D12、D25）────────────────────────────
// 一筆 AC／基準線／影響地圖列的所有文字欄位併成一行；路徑（或 Claude 端的 name）前後要有邊界字元才算提到那個檔。
// 只對到一個檔：版號比它舊＝失敗，相等或較新（升版目標）＝通過。對到多個檔：每個版號等於其中一檔或比全部都新算相符，其餘只 warn。
const VER_RE = /(?<![\d.])\d+\.\d+\.\d+(?![\d.])/g;
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const cmpVer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };
const rowText = (o) => Object.values(o || {}).filter((v) => typeof v === 'string').join(' ').replace(/\\/g, '/');
// 結構化結果（T-027 R5，重審偵測用 HEAD 的版號表重比）：[{ id: AC／B 編號或影響地圖的 M<n>, file, wrote, head, level: 'fail'|'warn', where, files }]。
// 對到多個檔（warn）時 file／head 是各檔用「、」串起來；where 是 lint 訊息用的出處文字，files 是對到的 { file, version }
export function versionDiffs(spec, versions) {
  const out = [];
  const table = list(versions).filter((v) => v && v.file && /^\d+\.\d+\.\d+$/.test(String(v.version)));
  const hits = (t) => table.filter((v) => new RegExp(`(?<![\\w./-])${esc(v.file)}(?![\\w/-]|\\.\\w)`).test(t) || (v.name && new RegExp(`(?<![\\w./-])${esc(v.name)}(?![\\w-])`).test(t)));
  const rows = [
    ...list(spec.acceptance).map((a) => [a.id, a.id, a]),
    ...list(spec.baseline).map((b) => [b.id, b.id, b]),
    ...list(spec.impactMap).map((m, i) => [`M${i + 1}`, `影響地圖第 ${i + 1} 列（${one(m.req) || '—'}）`, m]),
  ];
  for (const [id, where, o] of rows) {
    const t = rowText(o), files = hits(t);
    if (!files.length) continue;
    const matched = files.map((f) => ({ file: f.file, version: f.version }));
    for (const v of t.match(VER_RE) || []) {
      if (files.length === 1) { if (cmpVer(v, files[0].version) < 0) out.push({ id, file: files[0].file, wrote: v, head: files[0].version, level: 'fail', where, files: matched }); }
      else if (!files.some((f) => cmpVer(v, f.version) === 0) && !files.every((f) => cmpVer(v, f.version) > 0)) out.push({ id, file: files.map((f) => f.file).join('、'), wrote: v, head: files.map((f) => f.version).join('、'), level: 'warn', where, files: matched });
    }
  }
  return out;
}
// CC-141：標 releaseOnly 的檔（CI 有 version-guard 時的根目錄 package.json）版號只由 release PR 升；AC 寫了比基準新的版號＝要功能 PR 升版。
// 同一筆 AC 也提到其他版號檔時，等於或高於那些檔的版號當作它們的升版目標，不算
export function releaseBumps(spec, versions) {
  const table = list(versions).filter((v) => v && v.file && /^\d+\.\d+\.\d+$/.test(String(v.version)));
  const at = (v, t) => new RegExp(`(?<![\\w./-])${esc(v.file)}(?![\\w/-]|\\.\\w)`).test(t) || (v.name && new RegExp(`(?<![\\w./-])${esc(v.name)}(?![\\w-])`).test(t));
  const out = [];
  for (const v of table.filter((x) => x.releaseOnly)) {
    for (const a of list(spec.acceptance)) {
      const t = rowText(a);
      if (!at(v, t)) continue;
      const others = table.filter((o) => o !== v && at(o, t));
      const up = [...new Set(t.match(VER_RE) || [])].filter((x) => cmpVer(x, v.version) > 0 && !others.some((o) => cmpVer(x, o.version) >= 0));
      if (up.length) out.push(`${a.id}：${v.file} 寫到 ${up.join('、')}（基準 commit 是 ${v.version}）`);
    }
  }
  return out;
}

// lintSpec／lintOutline 用的訊息（輸出和拆函式之前逐字相同，B9）
function checkVersions(spec, versions) {
  const fail = [], warn = [];
  for (const d of versionDiffs(spec, versions)) {
    const desc = d.files.map((f) => `${f.file} 是 ${f.version}`).join('、');
    if (d.level === 'fail') fail.push(`${d.where}：寫 ${d.wrote}，基準 commit 的 ${desc}`);
    else warn.push(`${d.where}：寫 ${d.wrote}，同一行提到多個檔（${desc}），對不上哪一個`);
  }
  return { fail, warn };
}

function findCycle(S) {
  const g = new Map(list(S).map((s) => [s.id, list(s.blockedBy)]));
  const state = new Map();
  const visit = (id, path) => {
    if (state.get(id) === 1) return [...path, id].join('→');
    if (state.get(id) === 2 || !g.has(id)) return null;
    state.set(id, 1);
    for (const n of g.get(id)) { const c = visit(n, [...path, id]); if (c) return c; }
    state.set(id, 2); return null;
  };
  for (const id of g.keys()) { const c = visit(id, []); if (c) return c; }
  return null;
}

// 追溯鏈：每條 AC 一列
export function traceRows(spec, ticketId) {
  return list(spec.acceptance).map((a) => ({
    req: a.req, ac: a.id,
    slices: list(spec.slices).filter((s) => list(s.acs).includes(a.id)).map((s) => s.id),
    tag: `[${ticketId} ${a.id}]`, test: one(a.test), status: '未開始',
  }));
}

// where 欄切段（T-027 R4：touchedPaths 與重審的基準線檢查共用）：去掉反引號、括號裡的註解，依逗號／全形逗號／頓號／分號／空白切段，
// 每段反斜線換成 /。legacy:true＝touchedPaths 原本的切法（不去括號註解、全形分號不切），檔頭 git log 指令與開工前檢查的輸出逐字不變（B7）
export function splitWhere(text, { legacy = false } = {}) {
  let t = String(text ?? '').replace(/`/g, '');
  if (!legacy) for (let prev = null; prev !== t;) { prev = t; t = t.replace(/[（(][^（）()]*[）)]/g, ' '); }
  return t.split(legacy ? /[,，、;\s]+/ : /[,，、;；\s]+/).map((p) => p.replace(/\\/g, '/')).filter(Boolean);
}

// 影響地圖裡出現的檔案路徑（給「下次先跑 git log」用）
export function touchedPaths(spec, max = 8) {
  const set = new Set();
  for (const m of list(spec.impactMap)) {
    for (const p of splitWhere(m.where, { legacy: true })) {
      const f = p.replace(/[`'"]/g, '').replace(/:\d+(-\d+)?$/, '');
      if (/[\\/.]/.test(f) && !/推測/.test(f) && !/^https?:/.test(f)) set.add(f);
    }
  }
  return [...set].slice(0, max);
}

// ── 確認訊息（第 3 步：初步確認、附預設）────────────────────
export function confirmMessage({ ticketId, title, questions }) {
  const qs = list(questions).filter((q) => q.askWho !== '自己');
  if (!qs.length) return '';
  const lines = qs.map((q, i) => {
    const rec = list(q.options).find((o) => o.recommended);
    if (mustAnswer(q)) {
      const opts = list(q.options).map((o) => `${o.key} ${one(o.text)}${o.recommended ? '（建議）' : ''}`).join('／');
      return `${i + 1}.（要你決定，回覆後才動工）${one(q.question)}（${opts}）`;
    }
    return `${i + 1}.（沒回就照這樣）${one(q.question)} → ${one(q.default) || (rec ? one(rec.text) : '照建議')}`;
  });
  return `〔${ticketId} ${title}〕我打算這樣做，麻煩看一下：\n${lines.join('\n')}`;
}

// why 來源的查證結果（trace＝git.js 的 traceSource）：查到顯示 commit 前 7 碼＋主旨＋日期
export function verifyText(t) {
  if (t?.verified === true) return `${String(t.commit).slice(0, 7)} ${one(t.subject)}（${t.date}）`;
  if (t?.verified === false) return `來源查不到${t.note ? `（${one(t.note)}）` : ''}`;
  return `未查證${t?.note ? `（${one(t.note)}）` : ''}`;
}

// 決策紀錄一行：D1 Q2 整年要即時還是背景？ → B 背景處理｜企劃｜11-06｜照建議（題目要寫進去，spec 才能獨立成立）
// 交叉審查的題目來源（T-014 R7）：〔Claude〕〔Gemini〕…；沒有 askedBy＝空字串（輸出和改動前相同）
const AGENT_LABEL = { claude: 'Claude', gemini: 'Gemini', codex: 'Codex' };
export const askedLabel = (d) => (d?.askedBy ? `〔${AGENT_LABEL[d.askedBy] || d.askedBy}〕` : '');
export function decisionLine(d) {
  return `**${d.id}** ${d.q}${askedLabel(d)}${one(d.question) ? ` ${one(d.question)}` : ''} → ${d.choice ? `${d.choice} ` : ''}${one(d.text)}｜${d.by}｜${d.date}｜${d.basis}${d.assumed ? '｜⚠ 未確認' : ''}`;
}

// 人讀重點：人審 spec 時只讀這段就好。內容全由程式從既有欄位組出（不多一次 AI 呼叫、不會和正文不同步）；
// 段名不和 card.js parseSpec 讀的段落重複，切片寫成子行、不用「- **S1**」開頭，派工卡與模型建議照舊。
// 人拍板的地方是第 4 步大綱，所以大綱也帶（outline：大綱的切片只有標題、AC 只有估計數，目標緊接在下一段就不重複）；
// 不做什麼只列項目、理由留在正文（T-028 實測 18 條帶理由時這段長到讀不完）；送 AI 審查前用 stripDigest 拿掉
function digestLines(run, spec, { outline = false } = {}) {
  const c = run.steps?.classify?.out || {};
  const AC = list(spec.acceptance), S = list(spec.slices), oos = list(spec.outOfScope);
  const L = ['> 人審先讀這段：不做什麼、切片的粒度與順序最值得挑，錯在這裡改起來最便宜；細節在後面各段。'];
  const goal = one(c.goalRestated) || one(c.restate);
  if (goal && !outline) L.push(`- 目標：${goal}`);
  const est = Math.round(Number(spec.acEstimate)) || 0;
  const acs = outline ? (est ? `驗收條件約 ${est} 條（估計）` : '') : `驗收條件 ${AC.length} 條`;
  L.push(`- 規模：${[`需求 ${list(spec.requirements).length} 條`, acs, `不做 ${oos.length} 項`, `切片 ${S.length} 片`].filter(Boolean).join('、')}`);
  L.push(oos.length ? '- 不做什麼（理由見「不做什麼」段）：' : '- 不做什麼：（無）');
  for (const o of oos) L.push(`  - ${one(o.text)}`);
  L.push(S.length ? '- 切片（照開發順序）：' : '- 切片：（無）');
  for (const x of S) L.push(outline ? `  - ${x.id} ${one(x.title)}` : `  - ${x.id} ${one(x.title)}（AC ${list(x.acs).length} 條；擋：${list(x.blockedBy).join(', ') || '無'}）`);
  const assumed = list(run.decisions).filter((d) => d.assumed).length;
  const unsure = list(spec.assumptions).filter((a) => a.confidence === '低' || a.confidence === '待查證').length;
  if (assumed || unsure) L.push(`- 還沒確認：${[assumed && `${assumed} 題照 AI 建議帶過`, unsure && `${unsure} 條假設信心低或待查證`].filter(Boolean).join('、')}，見「${outline ? '假設' : '假設與待確認'}」`);
  return L;
}
// 送 AI 審查的文件拿掉「人讀重點」：內容和正文重複，審查讀正文就好（省 token，也不讓審查去挑這段）
export const stripDigest = (md) => (typeof md === 'string' ? md.replace(/\n## 人讀重點\n[\s\S]*?(?=\n## |$)/, '') : md);

// ── 6 Specs & Trace（Markdown）──────────────────────────────────
// meta：{ version, date, owner, head, dirty, mode, model, draft, history }
// forReview（T-020 R4）：第 5 步送審用，拿掉追溯鏈～證據規則與變更紀錄這些開發用固定段落；不帶時輸出不變
export function renderSpec(run, spec, { lint = [], review = null, meta = {}, forReview = false } = {}) {
  const t = run.input.ticketId, c = run.steps.classify?.out || {}, s = run.steps.scan?.out || {};
  const src = run.input.source || {};
  const L = [];
  const h2 = (x) => L.push('', `## ${x}`);
  const head = meta.head ? `\`${meta.head}\`${meta.dirty ? '（有未 commit 的修改）' : ''}` : '非 git 專案';
  const paths = touchedPaths(spec);

  L.push(`# SPEC ${t} ${meta.version || 'v1'}：${one(spec.title || c.title)}`);
  L.push('', `> ${meta.draft ? '草案（尚未凍結）' : `凍結：${meta.date}`}｜負責人：${meta.owner || '—'}｜基準 commit：${head}｜模式：${MODE_LABEL[run.input.mode] || run.input.mode}`);
  L.push('> 程式碼才是現況，這份只記「要做什麼、為什麼、誰決定的」。' + (meta.head ? `下次分析同一塊時先跑 \`git log ${meta.head}..HEAD${paths.length ? ' -- ' + paths.join(' ') : ''}\`，撈出中間沒走流程的改動。` : ''));
  const escapes = list(spec.escapes);
  if (meta.draft && (escapes.length || run.askEndedEarly)) {
    h2('流程缺陷');
    if (run.askLimitHit) L.push(`- 追問到上限 ${run.askLimit || run.input.maxAskRounds || ''} 輪仍未問完，沒答的照建議寫。`);
    else if (run.askEndedEarly) L.push('- 一次問完提前結束：沒答的照建議寫。');
    if (escapes.length) {
      L.push(`- 第 1～3 步漏問了 ${escapes.length} 件，已退回第 3 步補問（auto 或補問用完時照建議寫）；不同意請帶補充重跑：`);
      for (const e of escapes) L.push(`  - ${one(e.missing)} → 照建議：${one(e.suggestion) || '—'}（應該在 ${one(e.shouldBeAsked) || '—'} 問到）`);
    }
  }
  const sum = paras(spec.summary);
  if (sum.length) L.push('', ...sum);
  if (!forReview) { h2('人讀重點'); L.push(...digestLines(run, spec)); }

  h2('收件');
  L.push(`- 來源：${[src.who, src.when, src.channel].filter(Boolean).join('｜') || '未填'}`);
  if (c.restate) L.push(`- 一句話重述：${one(c.restate)}`);
  if (c.goalRestated) L.push(`- 目標重述：${one(c.goalRestated)}`);
  L.push(`- 類型：${c.type || '—'}｜規模：${s.size || '—'}${c.sizeGuess && s.size && c.sizeGuess !== s.size ? `（初判 ${c.sizeGuess}）` : ''}｜情況：${quadrant(s) || '—'}`);
  if (s.sizeWhy) L.push(`- 規模理由：${one(s.sizeWhy)}`);
  if (s.reversible) L.push(`- 改錯能不能輕易回頭：${s.reversible.answer}（${one(s.reversible.why)}）`);
  if (s.needsDecision) L.push(`- 有沒有要別人拍板的事：${s.needsDecision.answer ? '有' : '沒有'}（${one(s.needsDecision.why)}）`);
  L.push('- 原文（逐字）：', ...String(run.input.raw || '').split(/\r?\n/).map((x) => `  > ${x}`));

  h2('需求');
  for (const r of list(spec.requirements)) L.push(`- **${r.id}** ${one(r.text)}`);

  h2('驗收條件');
  for (const a of list(spec.acceptance)) {
    L.push(`- **${a.id}**（${a.kind}）Given ${one(a.given)}　When ${one(a.when)}　Then ${one(a.then)}`);
    for (const c of list(a.checks)) if (one(c?.text)) L.push(`  - 檢查點（${one(c.kind) || '邊界'}）：${one(c.text)}`);
    if (one(a.falsify)) L.push(`  - 失敗情況：${one(a.falsify)}`);
    if (one(a.test)) L.push(`  - 測試：\`${one(a.test)}\``);
  }

  h2('不做什麼');
  if (!list(spec.outOfScope).length) L.push('- （無）');
  for (const o of list(spec.outOfScope)) L.push(`- ${one(o.text)} — 理由：${one(o.why) || '（未寫）'}`);

  h2('舊行為基準線（必須不變）');
  if (!list(spec.baseline).length) L.push('- （無：這次沒有接觸舊行為）');
  for (const b of list(spec.baseline)) L.push(...baselineLines(b));

  // T-007 R1：現在怎麼運作、為什麼長這樣（舊紀錄沒有這些欄位就整段略過）
  const blocks = list(s.how).filter((h) => one(h.text));
  const how = paras(s.howItWorks);
  if (blocks.length) { h2('現在怎麼運作'); for (const b of blocks) L.push(`- **${one(b.area) || '—'}**：${one(b.text)}`); }
  else if (how.length) { h2('現在怎麼運作'); L.push(...how); }
  const why = list(s.whyRecord), unknown = list(s.whyUnknown);
  if (why.length || unknown.length) {
    h2('為什麼長這樣');
    if (why.length) {
      L.push(`推論 ${why.filter((w) => w.kind !== 'quote').length} 條／共 ${why.length} 條（原話＝註解、commit 訊息、文件裡作者寫的；推論＝AI 讀程式推的；commit 由程式用 git 查）`, '');
      L.push('| 為什麼 | 來源 | 原話或推論 | 查證 |', '|---|---|---|---|');
      for (const w of why) L.push(`| ${cell(w.claim)} | ${cell(w.source)} | ${w.kind === 'quote' ? '原話' : '推論'} | ${cell(verifyText(w.trace))} |`);
    }
    if (unknown.length) L.push('', '紀錄答不了的事：', ...unknown.map((x) => `- ${one(x)}`));
  }
  const conflicts = list(s.conflicts);
  if (conflicts.length) {
    h2('和舊決策的衝突');
    for (const c of conflicts) L.push(`- 「${one(c.decision)}」（${one(c.source) || '出處不明'}）← ${one(c.req) || '—'}：${one(c.change)}`);
  }

  h2('影響地圖');
  L.push('| 需求 | 碰到的地方 | 與舊行為的接觸面 | 風險 | 證據／信心 |', '|---|---|---|---|---|');
  for (const m of list(spec.impactMap)) L.push(`| ${cell(m.req)} | ${cell(m.where)} | ${cell(m.contact)} | ${cell(m.risk)} | ${cell(m.evidence)} |`);

  h2('任務切片');
  for (const x of list(spec.slices)) {
    L.push(`- **${x.id}** ${one(x.title)} → ${list(x.acs).join(', ') || '—'}（擋：${list(x.blockedBy).join(', ') || '無'}）${one(x.isolation) ? `｜隔離：${one(x.isolation)}` : ''}`);
  }

  h2('決策紀錄');
  const ds = list(run.decisions);
  if (!ds.length) L.push('- （沒有需要別人決定的事）');
  for (const d of ds) L.push(`- ${decisionLine(d)}`);
  if (one(run.reply)) L.push('- 對方回覆原文：', ...String(run.reply).split(/\r?\n/).map((x) => `  > ${x}`));

  const asm = list(spec.assumptions);
  h2('假設與待確認');
  if (!asm.length) L.push('- （無）');
  for (const a of asm) L.push(`- ${a.confidence === '低' ? '⚠ ' : ''}${one(a.text)}${asmTag(a)}`);

  const devAt = L.length;
  h2('追溯鏈（Trace）');
  L.push(`${t} → R → AC → 切片 → commit → 測試。開發時每筆 commit 標題寫「<類型>(<範圍>): [S<n>] 短說明」（30 字內），「為什麼」寫在內文、內文結尾帶 \`[${t} AC…]\`。`);
  // commit 粒度與 web/js/ui/spec.js 的 devPrompt／autoDevPrompt 同一套（rules.test.js 鎖關鍵字串）
  L.push('', `commit 以切片為單位、每個切片兩筆：先一筆程式＋測試（feat／fix／test），再一筆該切片的證據、切片 JSON 和報告更新（docs，標題寫「[S<n>] 證據與報告 [${t} AC…]」，AC 標記接在標題尾端）；只有文件的切片一筆就好；切片太大要拆時照「同一個動作」拆（同一種改法改了多個檔是一筆），不照檔案拆；報告和證據的補修不單獨 commit，併進它所屬的那一筆；回顧文件和最終報告是收尾的一筆；驗收後同一輪回饋的修正併成一筆。`);
  L.push('', `docs/specs 被 .gitignore 忽略的專案證據只留本機：每片只有程式那一筆（commit-cli 的 --part docs 會自動略過），證據、報告和回顧文件都不 commit。不在 main（遠端預設分支）上 commit：開工前檢查在 main 上會自動切到 feat/${t} 分支；全部切片做完後用 pr-cli 產 PR 標題與描述草稿（docs/specs/${t}_PR.md），回報時附上草稿路徑，push 與開 PR 由人執行。`);
  if (one(spec.commitExample)) L.push('', `例：\`${one(spec.commitExample)}\``);
  L.push('', '| 需求 | 驗收條件 | 切片 | commit 標記 | 測試 | 狀態 |', '|---|---|---|---|---|---|');
  for (const r of traceRows(spec, t)) L.push(`| ${r.req} | ${r.ac} | ${r.slices.join(', ') || '—'} | \`${r.tag}\` | ${cell(r.test)} | ${r.status} |`);
  L.push('', '驗收時兩個方向都要查：往前查，每條 AC 都有 commit 和測試；往回查，每段 diff 都對得到切片，對不到的就是範圍蔓延。');
  L.push('', `跟人回報進度或請人驗證時，提到的每個 AC 編號都要附一句它在驗什麼（把上面的 Given／When／Then 濃縮成白話），不能只列編號。要人自己實測的 AC 寫成驗證題：專案根目錄 \`ISSUES.md\` 有 ${t} 那一行時寫成那一行底下的「待確認」，沒有就直接列在回覆裡。驗證題的格式是硬性規定：`);
  L.push('',
    '- 一題只放一個 AC；相關的舊行為基準線寫進該題的預期（例如「B2 的排序照舊」），不另開一題、不寫進題目行。',
    '- 題目行寫 `ACx.y 一句白話（在驗什麼）`，不放步驟。',
    '- 題目底下縮排一層寫子行，依序是 `- 前置：`（可以省略）、`- 步驟 1：`…`- 步驟 n：`（至少一步，一行一個動作）、`- 預期 1：`…`- 預期 n：`（至少一行，從 1 連續編號，只有一行也寫「預期 1」）。',
    '- 做完就能看到某個預期的那一步，句尾加「（驗證預期 1）」，一步驗多個寫「（驗證預期 1、2）」；準備動作不標。每個預期都要有至少一步驗證它，步驟不能指到不存在的預期。',
    '- 每一子行的內文不超過 80 字：只算標籤後面的內文，不含句尾的選項括號、「（驗證預期 n）」和「→ 答案」，用字元數計算。太長就拆成兩個步驟或兩行預期。',
    '- （符合／不符合／沒測到）放在最後一行預期的句尾。',
    '- AI 自己驗證通過的題，在選項括號後面直接接「→ 符合（AI 自驗：證據檔相對路徑）」，待辦清單會收成已回覆、不算在要人回覆的題數裡，人要推翻時按改答案；AI 驗不了的才留空等人回覆。',
    '- 只判讀文字產出看不看得懂的題（報告、文件、派工卡、提示詞、log 寫得清不清楚），包含原型確認類，一律由 AI 讀產出自驗、截下那段輸出當證據圖，照上一條接「→ 符合（AI 自驗：…）」；只有實機、手感、畫面觀感、要真帳號或真外部服務的才留給人。');
  L.push('', '```', `- [?] ${t} 〔Claude〕〔執行〕…`, '  - 待確認：', '    1. AC1.2 匯出按鈕在最窄側欄不溢出', '      - 前置：把側欄拉到最窄', '      - 步驟 1：打開設定頁', '      - 步驟 2：按「匯出」（驗證預期 1）', '      - 預期 1：按鈕完整顯示、沒有被截斷，B2 的排序照舊（符合／不符合／沒測到）', '```');

  h2('規格缺口回報（開發時用）');
  L.push('開發中發現 spec 沒寫的事，不要自己補（就算是為了守住基準線的順手修正也一樣）：停下那個切片、照下面的格式回報，先做不受影響的切片。回到問答由人決定後，把 spec 升成 v1.1，寫進變更紀錄。');
  L.push('', '```', 'GAP-<編號>〔切片 S?〕spec 沒寫：…', '影響：AC? 無法判定', '處理：我沒有自己決定；S? 暫停，先做 …', '```');
  L.push('', `專案根目錄 \`ISSUES.md\` 有 ${t} 那一行時，回報的同時把缺口寫進那一行底下的「待確認」區塊（一個缺口一題，寫清楚背景；每個方案都寫成句尾括號裡的選項、以代號開頭「（A …／B …／C …）」，有推薦就在括號後接「預設：代號｜理由：一句話」，要人自己指定就寫成一個選項而不是空的「其他」），並把那一行的狀態改成 \`[?]\`、下一步改成「回覆下方 N 個待確認」；人回覆後在每一題各自的句尾接「→ 選了什麼」（不要把多題的答案合併寫在某一題；被新題取代的接「→ 作廢：改由第 N 題」），再把狀態改回 \`[ ]\`。`);
  // 結案規則與 web/js/ui/spec.js 的 devPrompt／autoDevPrompt 同一套（rules.test.js 鎖關鍵字串）
  L.push('', `全部切片做完、以及之後每次人回覆實測題後，都要檢查能不能結案：每條 AC 都符合、要人實測的題也都回覆「符合」時，把 \`ISSUES.md\` 裡 ${t} 那一行改成 [x]，行尾補「｜結論：一句話」（寫 AC 符合數和每個缺口怎麼定案，例如「4 個缺口都照預設 A」）。缺口題不擋結案：人回覆過的照答案，沒回覆的（含已自動套用的）照預設定案，沒有預設的才要等人回覆；人事後要推翻時再把那一行改回 [?]。還有要人實測或不符合的題時維持 [?]，下一步只寫要回覆的那幾題，照預設定案的缺口不算在要回覆的題數裡。改成 [x] 的那一輪結束時，Stop hook 會檢查證據鏈（每條 AC 都有帶標記的 commit、報告每條 AC 都有卡片、報告引用的證據檔都在而且已 commit、回顧文件已寫、spec 相關檔沒有未 commit 的修改），不完整會擋下並列出缺什麼，補齊再結案。`);

  // T-006：規則與 web/js/ui/spec.js 的 devPrompt／autoDevPrompt 同一套（rules.test.js 鎖關鍵字串）
  h2('開工前檢查（開發時用）');
  if (meta.head) {
    const p = paths.length ? ' -- ' + paths.join(' ') : '';
    L.push('每個切片開工前跑一次，確認影響範圍和寫 spec 時一致，也沒有其他人（或其他 AI）正在改：', '', '```',
      `git log ${meta.head}..HEAD${p}`, 'git status --porcelain', ...(p ? [`git status --porcelain${p}`] : []), 'git worktree list',
      'git -C <worktree> status --porcelain', `git log ${meta.head}..<該分支> --name-only${p}`, '```', '',
      '- `git status` 要看未追蹤檔；後兩行對 `git worktree list` 列出的其他每個 worktree 各跑一次。',
      '- 上面的路徑是從影響地圖自動擷取的，以影響地圖為準：指令跑失敗或路徑看起來不對時，以影響地圖的「碰到的地方」為準重新組路徑再跑，不能當成檢查通過。',
      '- 影響路徑底下有未 commit 的修改或未追蹤檔，或其他 worktree 碰到影響路徑，就是有重疊：照開發指示處理（一般模式停下回報，由人決定；全自動模式改到 worktree 做）。',
      '- 來源輸入和被改目標分開看：只有影響地圖「碰到的地方」路徑底下的未 commit／未追蹤檔才算重疊；其他未追蹤檔（例如要匯入的來源素材）只列出來、不擋。',
      '- 開 worktree 前先跑 git status --porcelain --ignored，估要複製的未追蹤或被忽略資料夾（例如 Unity 的 Library）和要不要開第二個 Editor；一般模式把成本和三個建議一起回報，全自動模式需要複製未追蹤或被忽略的資料夾時不開 worktree，改在主工作目錄先做不重疊的切片。');
  } else {
    L.push('開工前先向人確認沒有其他人在改影響範圍；全自動模式跳過，最終報告標『沒有做重疊檢查』。');
  }

  h2('證據、TDD 與回顧（開發時用）');
  L.push('每個切片做完回報時，每個 AC 都要附證據路徑，不能只說做完了。', '',
    '- 所有程式碼一律 TDD：先寫會失敗的測試、跑出紅燈，再實作到綠燈；紅燈的測試輸出存進證據。AC 底下的檢查點（邊界／失敗）也各要有測試案例，算在那條 AC 裡。',
    '- 同一行為的測試、守護型測試和它守的實作放在同一片，不拆到不同切片；守護型測試（本來就會過、用來鎖住不能破的行為）不必先紅，證據改用 evidence-cli 的 --guard <理由> 存。',
    `- 證據存在目標專案的 \`docs/specs/${t}_evidence/\` 並 commit（docs/specs 被 .gitignore 忽略的專案只留本機、不 commit）。畫面類附實際結果的截圖或影片，優先順序是單張截圖＞連續截圖＞影片（需要連續動作時才用連續截圖）；非畫面類（API、核心、CLI）把測試輸出或指令輸出存成文字檔。`,
    '- 不是靠自動測試驗證的 AC（實機、人工、AI 自驗、線上實測），不論是不是畫面類，一律要擷取證據圖片：畫面類截實際結果，非畫面類截操作當下的畫面、log 或工具輸出，只有文字紀錄不算有證據；人實測的題，AI 能自己重現（例如 adb、雙 Editor）就自己擷取，不能的請人回覆時附圖，圖存進證據資料夾才算符合。',
    '- 所有證據一律用低解析度、可以破壞性壓縮的格式（jpg／webp），能看清即可；工具只能產出 png 時也接受 png，單檔一律 ≤ 2 MB。',
    '- 拿證據的方法，以及壓縮和清理空間的方式，照專案 CLAUDE.md 的宣告。',
    `- 截圖先存進 \`docs/specs/${t}_evidence/\`（或從暫存資料夾搬進去）再用 Read 看圖核對；證據資料夾不會列進資訊欄的相關筆記，報告 html 會自動列出。`,
    '- 自行驗證：截圖前先照驗證題的步驟自己驗證預期（非畫面類先跑驗證題的指令或測試確認輸出），截圖後用 Read 看圖，逐條對照預期。不符合就自己回頭找問題修，最多自己修 3 次，每次的假設、改法和結果都寫進回顧文件的自行修復紀錄（全自動模式也寫進最終報告）；3 次還不符合時，一般模式停下回報，全自動模式標「不符合」、附最後一張證據後繼續。不符合的原因是 spec 缺口時，spec 缺口不修，照缺口規則處理。',
    `- 最後一個切片做完時，寫回顧文件 \`docs/specs/${t}_回顧.md\` 並 commit（docs/specs 被 .gitignore 忽略的專案只留本機、不 commit），分五段：困難與解法、重試過的方法、踩過的坑、自行修復紀錄、流程優化建議（寫成可以拿來改規則或流程的具體建議）。`,
    '- 最後一個切片做完時，列出開發過程留下的暫時檔（臨時腳本、暫存資料、未 commit 的實驗檔），提示使用者移除，不要自己刪；AC 測試和 _evidence 保留。');

  const devEnd = L.length;
  h2('定案審查');
  const gaps = list(review?.gaps), failed = list(review?.checklist).filter((x) => !x.pass);
  // T-020 R1：minor（小建議）列成 💡、不算未處理；沒有 severity 的舊紀錄當 blocker
  const fixes = list(review?.fixes).filter((f) => f?.severity !== 'minor'), minors = list(review?.fixes).filter((f) => f?.severity === 'minor');
  // T-016 R3、D8：結論只看最後一次審查與程式檢查（meta.passed、meta.rounds 由第 5 步的審查迴圈給）；只修訂過、沒複審的不算通過
  const notStart = review?.canStart === false ? 1 : 0;
  const open = review ? failed.length + gaps.length + fixes.length + notStart : 0;
  const lintBad = lint.filter((x) => !x.ok).length;
  const passed = meta.passed ?? (!open && !lintBad);
  if (review) {
    if (!passed || open || lintBad) L.push(`**結論：還不能只靠這份 spec 開工**（${meta.rounds ? `自我審查跑了 ${meta.rounds} 輪仍未通過，` : ''}未處理 ${open + lintBad} 項，見下方 ❌）`);
    else L.push(`**結論：可以只靠這份 spec 開工。** 審查全部通過${meta.rounds ? `（第 ${meta.rounds} 輪）` : ''}。`);
    L.push('');
    for (const g of gaps) L.push(`- ❌ 〔${g.slice || '—'}／${g.ac || '—'}〕${one(g.missing)}｜未處理`);
    for (const x of failed) L.push(`- ❌ ${one(x.item)}｜未通過${one(x.note) ? `：${one(x.note)}` : ''}`);
    for (const f of fixes) L.push(`- ❌ 〔${one(f.target) || '—'}〕${one(f.problem)}${one(f.suggestion) ? `｜建議：${one(f.suggestion)}` : ''}`);
    if (notStart) L.push('- ❌ 審查判定只讀這份 spec 還不能開工');
    for (const f of minors) L.push(`- 💡${f.scanSection ? '（指向掃描段落，自動降成小建議）' : ' '}〔${one(f.target) || '—'}〕${one(f.problem)}${one(f.suggestion) ? `｜建議：${one(f.suggestion)}` : ''}`);
    for (const r of list(meta.removed)) L.push(`- 🗑 修訂時刪掉 ${one(r.id)}：${one(r.reason)}`); // T-022 R1
    // 漏問＝流程缺陷（T-015 R8）：gate／step 退回第 3 步補問，auto 或補問用完時照建議寫進本文並列進假設
    L.push(`- ${escapes.length ? '⚠' : '✅'} 流程缺陷：漏問 ${escapes.length} 件${escapes.length ? '（第 1～3 步該問到的事，已退回第 3 步補問；沒答到的照建議寫進本文、列進假設與待確認）' : ''}`);
    for (const e of escapes) L.push(`  - ${one(e.missing)} → ${one(e.suggestion) || '—'}（應該在 ${one(e.shouldBeAsked) || '—'} 問到）`);
  }
  for (const x of lint) L.push(`- ${x.ok ? (x.warn ? '⚠' : '✅') : '❌'} （程式檢查）${x.item}${x.note ? `：${x.note}` : ''}`);
  const lowAsm = asm.filter((a) => a.confidence === '低');
  if (lowAsm.length) L.push('', `開工後要先確認的低信心假設（⚠）：${lowAsm.length} 條，見「假設與待確認」。`);
  const toVerify = asm.filter((a) => a.confidence === '待查證');
  if (toVerify.length) L.push('', `開工時先讀檔查證的推測：${toVerify.length} 條，見「假設與待確認」。`);

  // T-016 R6、D13：掃描摘要只把相關測試、文件和程式不一致放進正文；事實與近期改動留在執行紀錄的掃描卡片
  const tests = list(s.tests), mis = list(s.docsMismatch);
  // CC-102：結構事實、專案管線連帶、測試可行性給開發直接用（派工卡也從這三段與相關測試切）
  const st = list(s.structure), sync = list(s.projectSync), tb = list(s.testability);
  if (st.length) { h2('結構事實'); for (const x of st) L.push(`- \`${one(x.where)}\`：${one(x.fact)}${one(x.limits) ? `｜限制：${one(x.limits)}` : ''}`); }
  if (sync.length) { h2('專案管線連帶'); for (const x of sync) L.push(`- ${one(x.trigger)} → 同步 ${one(x.files)}${one(x.tool) ? `｜工具：${one(x.tool)}` : ''}${one(x.evidence) ? `（依據：${one(x.evidence)}）` : ''}`); }
  if (tb.length) { h2('測試可行性'); for (const x of tb) L.push(`- ${one(x.req)} ${one(x.layer)}：${one(x.precedent)}${one(x.how) ? `｜測法：${one(x.how)}` : ''}`); }
  if (tests.length) { h2('相關測試'); for (const x of tests) L.push(`- \`${one(x.where)}\`：${one(x.covers)}${one(x.guards) ? `｜守：${one(x.guards)}` : ''}${one(x.breaksWhen) ? `｜會紅：${one(x.breaksWhen)}` : ''}`); }
  if (mis.length) { h2('文件和程式不一致'); L.push('以程式為準，文件待更新。'); for (const x of mis) L.push(`- ${one(x.doc)}：${one(x.mismatch)}`); }

  const histAt = L.length;
  h2(CHANGELOG_TITLE);
  L.push(...changelogLines(run, meta));

  if (forReview) { L.length = histAt; L.splice(devAt, devEnd - devAt); }
  // T-016 D7：不再輸出「附錄：定案審查原文」，各輪審查原文留在執行紀錄 steps.spec.rounds
  return L.join('\n') + '\n';
}

// ── 變更紀錄段（T-027 R16：renderSpec 與只換基準共用）────────────────
export const CHANGELOG_TITLE = '變更紀錄';
// renderSpec 輸出順序中排在變更紀錄前面的段（後面的先找）：只換基準在沒有變更紀錄段的檔案裡插入新段時，插在找到的那一段結尾（R10）
export const CHANGELOG_PREV = ['文件和程式不一致', '相關測試', '測試可行性', '專案管線連帶', '結構事實', '定案審查'];
// meta：{ version, date, history }；history＝{ versions:[{version:'v1', date}], adjustments:[…] }（調整過或只換基準過才有）。
// history.versions 不存在時初版行用 { v1, run.result.date } 暫代。adjustments 依 kind 分流：
// 沒有 kind／'調整'／'寫回' 照舊「調整：<前 80 字>（新決策…）」；'重審' 的 rebaseOnly「重審：自 a..b，無漂移」（照判讀換基準的 judged 寫「判讀無需改條目」），其他「重審：自 a..b（新決策…）」，full 寫「重審（整份重跑）：」
export function changelogLines(run, meta = {}) {
  const hist = meta.history, v1 = hist ? list(hist.versions)[0] || { version: 'v1', date: run.result?.date } : null;
  const out = [`- ${hist ? v1.version || 'v1' : meta.version || 'v1'} ${(hist ? v1.date : meta.date) || ''} 初版（需求規格；模式：${MODE_LABEL[run.input.mode] || run.input.mode}；模型：${run.input.model || '預設'}）`];
  for (const a of list(hist?.adjustments)) {
    const ds = list(a.decisions);
    const range = !ds.length ? '無新決策' : `新決策 ${ds[0]}${ds.length > 1 ? `–${ds[ds.length - 1]}` : ''}`;
    if (a.kind === '重審') {
      const span = `自 ${String(a.from || '').slice(0, 7)}..${String(a.to || '').slice(0, 7)}`;
      out.push(a.rebaseOnly ? `- ${a.version} ${a.date} 重審：${span}，${a.judged ? '判讀無需改條目' : '無漂移'}` : `- ${a.version} ${a.date} 重審${a.full ? '（整份重跑）' : ''}：${span}（${range}）`);
      continue;
    }
    const text = one(a.text);
    out.push(`- ${a.version} ${a.date} 調整：${text.length > 80 ? text.slice(0, 80) + '…' : text}（${range}）`);
  }
  return out;
}

export { CHECKLIST };
