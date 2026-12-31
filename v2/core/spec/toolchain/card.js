// v2/core/spec/toolchain/card.js — 全自動開發的派工卡（CC-95 ②）：從 spec md 切出一個切片要用的段落，子代理不再整份讀或 grep spec。
// 卡片內容：該片 AC 全文、相關需求與影響地圖列、引用到的 B／D 條目、全域約束（不做什麼全文＋所有「必須不變」標題）、
// 相關事實（結構事實／專案管線連帶／測試可行性／相關測試）、前面切片的交接（S<n>.json 的 handoff，C），
// 以及依影響地圖 file:line 在派工當下切出的相關函式摘錄（B，行號照 git diff 從基準 commit 位移）。
// 來源只有 spec md（使用者或缺口寫回改過也照最新的切），純函式 parseSpec／buildCard 不碰檔案，讀檔與 git 在 excerptsFor／writeCard。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadSlices } from '../report/report.js';

const str = (v) => (v === undefined || v === null ? '' : String(v));
const ID_RE = (p) => new RegExp(`(?<![A-Za-z0-9])(${p}\\d+)(?![\\d.])`, 'g');
const tokens = (text, p) => [...new Set([...str(text).matchAll(ID_RE(p))].map((m) => m[1]))];
const acsIn = (text) => [...new Set(str(text).match(/AC\d+\.\d+/g) || [])];
// 摘錄不切的檔：Unity 序列化資產、圖片、二進位（結構事實段已寫它們的層級）
const NO_EXCERPT = /\.(prefab|unity|asset|meta|mat|anim|controller|png|jpe?g|webp|gif|psd|fbx|wav|mp3|ogg|ttf|otf|dll|so|exe|zip)$/i;
export const LIMITS = { up: 60, block: 150, file: 220, total: 600, pad: 8 };

/** spec md → 各段落；bullet 段每項含縮排的子行 */
export function parseSpec(md) {
  const text = str(md).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const lines = text.split('\n');
  const head = lines[0] || '';
  const out = { title: head.replace(/^#\s*/, ''), base: (text.match(/基準 commit：`([0-9a-f]{4,40})`/) || [])[1] || '', sections: {} };
  let cur = null;
  for (const l of lines.slice(1)) {
    const m = l.match(/^## (.+?)\s*$/);
    if (m) { cur = m[1]; out.sections[cur] = []; continue; }
    if (cur) out.sections[cur].push(l);
  }
  const items = (name) => {
    const res = [];
    for (const l of out.sections[name] || []) {
      if (/^- /.test(l)) res.push(l);
      else if (/^\s+\S/.test(l) && res.length) res[res.length - 1] += `\n${l}`;
    }
    return res;
  };
  const byId = (name, p) => items(name).map((t) => ({ id: (t.match(new RegExp(`^- \\*\\*(${p})\\*\\*`)) || [])[1] || '', text: t })).filter((x) => x.id);
  out.requirements = byId('需求', 'R\\d+');
  out.acceptance = byId('驗收條件', 'AC\\d+\\.\\d+');
  out.baseline = byId('舊行為基準線（必須不變）', 'B\\d+').map((b) => ({ ...b, ...baselineFields(b.text) }));
  out.decisions = byId('決策紀錄', 'D\\d+');
  out.outOfScope = items('不做什麼').filter((t) => !/^- （無）/.test(t));
  out.slices = items('任務切片').map((t) => {
    const m = t.match(/^- \*\*(S\d+[a-z]?)\*\* (.*?) → (.*?)（擋：([^）]*)）/);
    return m ? { id: m[1], title: m[2], acs: m[3].split(/[,，、]\s*/).filter((a) => /^AC/.test(a)), blockedBy: m[4] === '無' ? [] : m[4].split(/[,，、]\s*/).filter(Boolean), text: t } : null;
  }).filter(Boolean);
  out.impact = (out.sections['影響地圖'] || []).filter((l) => /^\|/.test(l) && !/^\|\s*-/.test(l)).slice(1).map((l) => {
    const c = l.replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((x) => x.trim().replace(/\\\|/g, '|'));
    return { req: c[0] || '', where: c[1] || '', contact: c[2] || '', risk: c[3] || '', evidence: c[4] || '', text: l };
  });
  out.facts = ['結構事實', '專案管線連帶', '測試可行性', '相關測試'].map((name) => ({ name, items: items(name) })).filter((x) => x.items.length);
  return out;
}

// 基準線一條的機械欄位（CC-103）：讀 render.js baselineLines 寫的子行；舊 spec 沒有子行就是空的
const sub = (text, label) => (str(text).match(new RegExp(`^\\s+- ${label}：(.*)$`, 'm')) || [])[1] || '';
function baselineFields(text) {
  return {
    where: (str(text).split('\n')[0].match(/（`([^`]+)`）/) || [])[1] || '',
    guards: [...sub(text, '守護').matchAll(/`([^`]+)`(?:（(.*?)）)?(?=、`|$)/g)].map((m) => ({ file: m[1].replace(/\\/g, '/'), object: m[2] || '' })),
    baseRef: sub(text, '比對基準'),
    guardTests: [...sub(text, '守護測試').matchAll(/`([^`]+)`/g)].map((m) => m[1]),
  };
}

/** 機器可讀的基準線清單（CC-103；給切片工具組「改到 guards 的檔就跑 guardTests」與收尾驗收子代理） */
export function guardList(spec) {
  return spec.baseline.map((b) => ({ id: b.id, title: title(b.text).replace(/^\*\*B\d+\*\*\s*/, ''), where: b.where, guards: b.guards, baseRef: b.baseRef, guardTests: b.guardTests }));
}

/** 改到的檔 → 碰到的基準線與要跑的守護測試。路徑兩邊都可以是相對路徑，後段相符就算（guards 寫 a/ 結尾＝整個資料夾） */
export function guardHits(list, changed) {
  const norm = (p) => str(p).replace(/\\/g, '/').replace(/^\.\//, '');
  const same = (f, g) => f === g || f.endsWith(`/${g}`) || g.endsWith(`/${f}`) || (g.endsWith('/') && (f.startsWith(g) || f.includes(`/${g}`)));
  const files = changed.map(norm).filter(Boolean);
  const hits = [];
  for (const b of list) {
    const on = files.filter((f) => b.guards.some((g) => same(f, norm(g.file))));
    if (on.length) hits.push({ id: b.id, title: b.title, files: on, baseRef: b.baseRef, guardTests: b.guardTests });
  }
  return { hits, tests: [...new Set(hits.flatMap((h) => h.guardTests))], unguarded: hits.filter((h) => !h.guardTests.length).map((h) => h.id) };
}

/** 影響地圖 where 欄 → [{ file, ranges:[[a,b]] }]：認 path:12、path:12-30、path:12-30,45 */
export function parseWhere(where) {
  const res = [];
  for (const m of str(where).replace(/`/g, '').matchAll(/([\w./\\@-]+\.[A-Za-z0-9]+):(\d+(?:-\d+)?(?:,\s*\d+(?:-\d+)?)*)/g)) {
    const file = m[1].replace(/\\/g, '/');
    const ranges = m[2].split(/,\s*/).map((r) => { const [a, b] = r.split('-').map(Number); return [a, b || a]; });
    res.push({ file, ranges });
  }
  return res;
}

/** 切片的祖先（擋住關係遞移）與同一片先做的子切片（S4b 帶 S4a） */
export function ancestorsOf(slices, sid) {
  const parent = sid.replace(/[a-z]$/, '');
  const byId = new Map(slices.map((s) => [s.id, s]));
  const seen = new Set(), stack = [...(byId.get(parent)?.blockedBy || [])];
  while (stack.length) { const x = stack.pop(); if (seen.has(x)) continue; seen.add(x); stack.push(...(byId.get(x)?.blockedBy || [])); }
  return { parent, ancestors: seen };
}

// 建議模型（CC-115）：切片文字與 AC 全文都沒碰到 UI／畫面／場景／實機就是純邏輯，一律派 sonnet（CC-98：純邏輯 sonnet 每片 $0.4–0.7、opus $1.86）。
// 碰到的不下結論，交給主對話照派工規則判斷。否定句（不改／不碰…）、git diff 比對（驗不變）、講別的切片的子句不算這片的工作。
const UI_SIGNS = [
  ['UI 檔', /\.(unity|prefab|uxml|uss|css|html?)\b|(^|[\s/\\`（(])(ui|electron)[/\\]/i],
  ['畫面', /畫面|截圖|拍照|實機|真機|場景|Play ?模式|進 ?Play|肉眼|觸控|手把|動畫|版面|捲動|導覽|圖示|選單|面板|對話框|按鈕|焦點|字型|點擊/],
  ['UI 元件', /\b(Toggle|Button|Canvas|RectTransform|LayoutElement|ScrollRect|TMP_\w+|Navigation|HUD|DOM|querySelector|getBoundingClientRect)\b/],
];
const NOT_THIS = /^(不|沒有|未|也不|而不|排除)|不(改|碰|動|新增|進|用|開|打|跑)|git diff|基準|沒有 ?diff|不變|保持/;
const SID_RE = /(?<![A-Za-z0-9])S\d+[a-z]?(?![\d.])/g;

/** 切片 → { model: 'sonnet'|'', hits:[{ kind, text }] }；model 空字串＝不是純邏輯，主對話判斷 */
export function modelHint(spec, sid, acs = null) {
  const parent = sid.replace(/[a-z]$/, '');
  const slice = spec.slices.find((s) => s.id === parent);
  if (!slice) return { model: '', hits: [] };
  const want = acs?.length ? acs : slice.acs;
  const text = [slice.text, ...spec.acceptance.filter((a) => want.includes(a.id)).map((a) => a.text)].join('\n')
    .replace(/^- \*\*S\d+[a-z]?\*\*\s*/, '').replace(/^\s*- (測試|失敗情況)：.*$/gm, '');
  const hits = [];
  for (const c of text.split(/[，。；\n]|｜隔離：/)) {
    const other = (c.match(SID_RE) || []).some((s) => s !== parent && s !== sid);
    if (!c.trim() || other || NOT_THIS.test(c.trim())) continue;
    for (const [kind, re] of UI_SIGNS) { const m = c.match(re); if (m) { hits.push({ kind, text: m[0].trim() }); break; } }
  }
  return { model: hits.length ? '' : 'sonnet', hits };
}

/**
 * 組卡片 markdown。spec＝parseSpec 的結果；sid＝S3 或 S4b；acs＝只派其中幾條（拆給多個子代理時）；
 * handoffs＝前面切片 JSON（[{ slice, status, summary, handoff }]）；excerpts＝excerptsFor 的結果；meta＝{ id, specRel, head }
 */
export function buildCard(spec, sid, { acs = null, handoffs = [], excerpts = null, meta = {} } = {}) {
  const { parent, ancestors } = ancestorsOf(spec.slices, sid);
  const slice = spec.slices.find((s) => s.id === parent);
  if (!slice) return { error: `spec 的任務切片裡沒有 ${parent}（有：${spec.slices.map((s) => s.id).join('、') || '無'}）` };
  const want = acs?.length ? acs : slice.acs;
  const unknown = want.filter((a) => !spec.acceptance.some((x) => x.id === a));
  const acItems = spec.acceptance.filter((a) => want.includes(a.id));
  const reqs = new Set(want.map((a) => `R${a.match(/^AC(\d+)\./)?.[1]}`));
  const impact = spec.impact.filter((m) => tokens(m.req, 'R').some((r) => reqs.has(r)));
  const files = new Set(impact.flatMap((m) => parseWhere(m.where).map((w) => w.file.split('/').pop())));
  // 相關事實：提到這片的需求、AC，或影響地圖相關列的檔名
  const hits = (t) => tokens(t, 'R').some((r) => reqs.has(r)) || acsIn(t).some((a) => want.includes(a)) || [...files].some((f) => t.includes(f));
  const refText = [slice.text, ...acItems.map((a) => a.text), ...impact.map((m) => m.text), ...spec.requirements.filter((r) => reqs.has(r.id)).map((r) => r.text)].join('\n');
  const bRef = new Set(tokens(refText, 'B')), dRef = new Set(tokens(refText, 'D'));
  for (const b of spec.baseline) if (acsIn(b.text).some((a) => want.includes(a))) bRef.add(b.id);
  const L = [];
  const h2 = (t) => L.push('', `## ${t}`);
  L.push(`# 派工卡 ${meta.id || ''} ${sid}：${slice.title}`.replace(/\s+/g, ' '));
  L.push('', `> 由工作台從 \`${meta.specRel || 'spec'}\` 切出${meta.head ? `（HEAD \`${meta.head}\`` : '（'}${spec.base ? `；spec 基準 commit \`${spec.base}\`）` : '）'}。先讀這張卡，不整份讀 spec、不 grep 整份 spec；卡上沒有的才用 Grep 到 spec 找那一段（段落名照 spec 的「## 」標題）。這張卡是派工當下產生的，不 commit。`);
  if (acs?.length) L.push(`> 這次只派 ${want.join('、')}（${parent} 共 ${slice.acs.join('、')}）。`);
  if (unknown.length) L.push(`> 注意：${unknown.join('、')} 不在 spec 的驗收條件裡。`);
  h2('切片'); L.push(slice.text);
  const hint = modelHint(spec, sid, acs);
  h2('建議模型');
  L.push(hint.model ? `- ${hint.model}：純邏輯切片（切片與 AC 沒碰到 UI／畫面／場景／實機），一律派 sonnet` : `- 主對話判斷：碰到 ${[...new Set(hint.hits.map((x) => x.text))].slice(0, 5).join('、')}`);
  h2('需求'); L.push(...spec.requirements.filter((r) => reqs.has(r.id)).map((r) => r.text));
  h2('驗收條件（全文）'); L.push(...(acItems.length ? acItems.map((a) => a.text) : ['- （無）']));
  h2('影響地圖（相關列）');
  if (impact.length) L.push('| 需求 | 碰到的地方 | 與舊行為的接觸面 | 風險 | 證據／信心 |', '|---|---|---|---|---|', ...impact.map((m) => m.text));
  else L.push('- （影響地圖沒有這片需求的列）');
  const bs = spec.baseline.filter((b) => bRef.has(b.id)), ds = spec.decisions.filter((d) => dRef.has(d.id));
  h2('引用的基準線與決策'); L.push(...(bs.length || ds.length ? [...bs, ...ds].map((x) => x.text) : ['- （無）']));
  h2('全域約束（每片都要守）');
  L.push('不做什麼：', ...(spec.outOfScope.length ? spec.outOfScope : ['- （無）']));
  L.push('', '必須不變（標題；相關的全文在上一段，其他的要用再到 spec 找）：', ...(spec.baseline.length ? spec.baseline.map((b) => `- ${title(b.text)}`) : ['- （無）']));
  const facts = spec.facts.map((f) => ({ name: f.name, items: f.items.filter(hits) })).filter((f) => f.items.length);
  if (facts.length) { h2('相關事實'); for (const f of facts) L.push(`${f.name}：`, ...f.items, ''); L.pop(); }
  // 接手同一片（上一個子代理到上下文上限先交回）時帶它的 partial 交接
  const prev = handoffs.filter((h) => ancestors.has(h.parent) || (h.parent === parent && h.slice < sid) || (h.slice === sid && str(h.status) !== 'done'));
  h2('前面切片的交接');
  if (!prev.length) L.push('- （無）');
  for (const h of prev) {
    const ho = h.handoff || {};
    const fl = (Array.isArray(ho.files) ? ho.files : []).map((f) => `\`${str(f.path)}\`${Array.isArray(f.symbols) && f.symbols.length ? `（${f.symbols.join('、')}）` : ''}`).join('、');
    L.push(`- **${h.slice}**（${str(h.status) || 'done'}）${str(h.summary)}`);
    if (fl) L.push(`  - 改了：${fl}`);
    if (Array.isArray(ho.publicMembers) && ho.publicMembers.length) L.push(`  - 新增公開成員：${ho.publicMembers.map((p) => `\`${str(p)}\``).join('、')}`);
    for (const n of Array.isArray(ho.notes) ? ho.notes : []) L.push(`  - 注意：${str(n)}`);
  }
  if (excerpts) {
    h2('程式摘錄（摘錄，需要時讀原檔）');
    L.push('依影響地圖相關列的 file:line、在派工當下的工作目錄切出；行號已照 git diff 從 spec 基準位移到現在。改檔前照原檔為準，摘錄外的程式要用再讀。');
    for (const x of excerpts.blocks) {
      L.push('', `### ${x.file}:${x.from}-${x.to}${x.note ? `（${x.note}）` : ''}`, '```' + lang(x.file));
      x.lines.forEach((l, i) => L.push(`${String(x.from + i).padStart(5)}  ${l}`));
      L.push('```');
    }
    if (excerpts.skipped.length) L.push('', '沒切的（需要時讀原檔）：', ...excerpts.skipped.map((s) => `- ${s}`));
  }
  // T-029 R10：原有段落之後新增兩段
  const id = meta.id || '<編號>', sp = meta.specRel || 'spec';
  const T = toolPaths(meta.tools);
  const cmd = (k, rest) => `node "${T[k]}" ${rest}`.trim();
  h2('工具呼叫方式');
  L.push('在 repo 根執行；編號、spec 路徑、切片代號都已填好。', '');
  L.push(`- preflight（開工前檢查）：\`${cmd('preflightCli', `"${sp}"`)}\``);
  L.push(`- related（相關守護測試）：\`${cmd('relatedCli', `"${sp}" --diff`)}\`；uloop 專案的篩選字串：\`${cmd('relatedCli', `"${sp}" --diff --filter`)}\``);
  L.push(`- evidence（紅／綠燈證據）node 專案：\`${cmd('evidenceCli', `${id} ${sid} --red -- node --test <related 輸出的檔案…>`)}\`（綠燈把 --red 換成 --green；要多份證據加 --label x）`);
  L.push(`- evidence uloop 專案：\`${cmd('evidenceCli', `${id} ${sid} --red -- uloop run-tests --filter-type regex --filter-value "<related --filter 輸出>"`)}\`（related 沒找到測試時，不跑帶篩選的指令）`);
  L.push('- uloop 常用指令（Unity 專案，參數照 uloop --help；測試要包在上一行的 evidence-cli 裡）：`uloop run-tests --filter-type regex --filter-value "<related --filter 輸出>"`、`uloop compile`、`uloop execute-dynamic-code --code "<C# 陳述式>"`');
  L.push(`- Unity 拍照清單（一份清單一個指令拍完）：\`${cmd('shotUnityCli', `${id} <清單路徑>`)}\``);
  L.push(...shotUnityLines(id));
  if (meta.manifestTest) L.push(`- 每片 commit 前必跑的清單檢查：\`${cmd('evidenceCli', `${id} ${sid} --green --label manifest -- node --test v2/test/test-manifest.test.js`)}\``);
  L.push(`- ask（加待確認題、改狀態）：\`${cmd('askCli', `${id} add --text "ACx.y 題文" [--sub "- 前置：…"]`)}\`（缺口題寫 \`--text "GAP-n 題文"\`，題號不對工具會報下一個可用編號）、\`${cmd('askCli', `${id} status "?"`)}\`、\`${cmd('askCli', `${id} status " "`)}\`；狀態符號要加引號。`);
  L.push(`- commit（切片 commit，每片兩筆）：先程式＋測試 \`${cmd('commitCli', `${id} ${sid} --part code --title "<類型>(<範圍>): <短說明>" --why "<為什麼>"`)}\`，再證據、切片 JSON 與報告 \`${cmd('commitCli', `${id} ${sid} --part docs`)}\`；只有文件的切片用 \`--part all\`（也要 --title、--why）一筆。標題的短說明 30 字內、不寫 [S<n>] 和 AC（工具會補 [${sid}]；\`[${id} AC…]\` 程式那筆寫在內文結尾、證據那筆接在標題尾端），細節寫進 --why；要署名的 commit 尾行用 \`--trailer "Co-Authored-By: …"\`（可重複），不要事後 --amend`);
  L.push(`- report（寫完切片 JSON 組報告，有資料問題時結束碼 1，修到沒問題）：\`${cmd('reportCli', `docs/specs/${id}_報告.html`)}\``);
  L.push(`- finish（收尾機械檢查）：\`${cmd('finishCli', `"${sp}"`)}\``);
  L.push(`- pr（全部切片做完後產 PR 標題與描述草稿，push 與開 PR 由人執行）：\`${cmd('prCli', `"${sp}"`)}\``);
  L.push('', 'ISSUES.md 不經 commit-cli、不放進帶標記的 commit。');
  h2('切片 JSON 骨架');
  L.push(`開工第一步先把骨架寫到 docs/specs/${id}_evidence/slices/${sid}.json，改到檔時同步加進 handoff.files（每個元素寫成 { "path": "…", "what": "…" }）；不是本片改的未提交檔（使用者放的輸入檔等）列進 notMine。`);
  L.push(`red／green／evidence 填相對 docs/specs/${id}_evidence/ 的路徑（evidence-cli 第二行印的值）。`);
  const skeleton = { slice: sid, title: slice.title, status: 'done', acs: want.map((a) => ({ id: a, verdict: 'pass', mode: 'auto', plain: '', tests: [], evidence: '', red: '', green: '' })), handoff: { files: [], publicMembers: [], notes: [] }, decisions: [], tempFiles: [], notMine: [] };
  L.push('```json', JSON.stringify(skeleton, null, 2), '```');
  h2('子代理規則（和 spec「自行驗證」段落衝突時以這裡為準）');
  L.push(...sliceRules(id, sid));
  return { md: L.join('\n') + '\n', parent, acs: want, unknown, hint };
}

/**
 * 派工卡的子代理規則（CC-116）：原本由主對話每次派工轉寫進派工 prompt（T-020 每次約 2K 輸出 token、18 次），
 * 改由卡片帶，派工 prompt 只寫卡片路徑。內容和 autoDevPrompt 給子代理的那幾條同一套（rules.test.js 比對關鍵字）。
 */
export function sliceRules(id, sid) {
  const ev = `docs/specs/${id}_evidence/`;
  return [
    '- 範圍：只做這張卡的切片與 AC。開工前先跑 preflight，照結束碼處理：0 通過；2 重疊時，列出的檔全是本片切片 JSON 的 handoff.files 或證據路徑就當成上次中斷、直接接續，其他重疊不改任何檔就交回；任何情況都不准 stash、checkout、reset。',
    '- TDD：先寫會失敗的測試、跑出紅燈，再實作到綠燈；紅燈、綠燈都用 evidence 指令跑並存檔。AC 底下的檢查點（邊界／失敗）也各要有測試案例，算在那條 AC 裡。',
    '- 同片：同一行為的測試、守護型測試和它守的實作放在同一片，不拆到不同切片；守護型測試（本來就會過、用來鎖住不能破的行為）不必先紅，證據改用 evidence-cli 的 --guard <理由> 存。',
    '- 測試：只跑這個切片相關的測試檔（related 列出的：檔名或類別名命中的，含引用本片動過的場景／prefab 檔名的守護測試，並固定帶上公開閘門測試；列出的全部都要跑，不要自己刪減），完整 npm test 整輪只跑一次、交給收尾子代理。測試和長指令一律在前景跑，Bash 工具明寫 timeout: 600000，不用 run_in_background，也不用 until／sleep 輪詢；不用 python3；改程式檔一律用 Write／Edit，不用 heredoc／node -e 寫含反斜線的內容（Edit 對不上多半是 CRLF，縮小比對範圍再改）；暫存檔放 .git/cc-tmp/<切片編號>/，不用系統 Temp。子代理等不到背景通知，所以這幾條由 cc-slice 的守門 hook 機械強制：沒帶 timeout 自動補、背景執行與輪詢、git stash／checkout／reset／restore、拿掉測試 skip、heredoc／node -e 把反斜線寫進程式檔、碰系統 Temp 會被擋下；被擋就照它給的原因改做法，不要換寫法繞過。平台相依、在這台機器 skip 的測試不拿掉 skip 硬跑，標「待 CI 驗」寫進 watch。',
    '- 讀檔：大檔先用 Grep 找位置，再用 offset／limit 讀需要的段落，不整份讀。',
    `- 證據：存在 ${ev}；畫面類附實際結果截圖（單張＞連續截圖＞影片），非畫面類存測試或指令輸出；不是靠自動測試驗證的 AC 一律要擷取證據圖片；jpg／webp 低解析度，單檔 ≤ 2 MB。截圖前先照驗證題步驟確認預期，截圖後用 Read 看圖逐條對照；Unity 專案用上面的拍照清單一次拍完。子代理不能再開子代理。`,
    '- 不符合：在原上下文修、重拍，最多自己修 3 次，每次的假設、改法、結果寫進切片 JSON 的 selfRepairs；3 次還不符合就標「不符合」、附最後一張證據，交回。原因是 spec 缺口時不修，照下一條。',
    '- 規格缺口：spec 沒寫的事不自己補（守基準線的順手修正也一樣）。用 ask 指令加題，句尾寫「預設：代號｜理由：一句話｜已自動套用」（不要寫「→」），照推薦方案在原切片繼續做，並寫進切片 JSON 的 decisions，每筆帶 gap（缺口題號，例 "GAP-3"），沒有題號的 decisions commit 時會被擋；純實作細節不放 decisions，寫 handoff.notes。AI 自己驗證通過的實測題，在選項括號後面接「→ 符合（AI 自驗：證據檔相對路徑）」；AI 驗不了的留空等人回覆。',
    `- 報告：照上面的骨架寫切片 JSON（verdict：pass／fail／wait／na；mode：auto 自動測試／manual；plain 一句白話，重點用 {v:數值或輸出}、{e:畫面元素}、{k:關鍵條件} 標），再跑 report 指令；不要手寫或手改報告 html。`,
    `- commit：用 commit 指令，每片兩筆：先 --part code 程式＋測試，再 --part docs 證據、切片 JSON 與報告（只有文件的切片 --part all 一筆；docs/specs 被 .gitignore 忽略時 --part docs 自動略過、只有程式那一筆）；不自己跑 git commit；ISSUES.md 不進 commit。`,
    '- 命名：子代理的 description 命名約定（工作台依它把用量歸到切片）：派給某切片的所有子代理（開發、審查、修正、自驗重拍）都要寫 description，所有子代理的 description 以 S<n> 開頭（S4a、S4b 歸 S4）；收尾、驗收子代理的 description 以「收尾」或「驗收」開頭。',
    '- 上下文：估計到約 10 萬 tokens 時，先 commit 已完成且驗證過的部分並交回，附剩下的 AC 和接手要知道的重點（同時寫進切片 JSON 的 handoff，status 填 partial）。',
    `- 回報：只回這幾行，不貼過程：commit hash（程式、證據各一）；每條 AC 一行「AC｜符合／不符合／要人實測｜證據路徑」；新增的缺口題號（沒有寫「無」）；測試結果檔路徑。`,
  ];
}

/** 派工卡 Unity 拍照清單行底下的說明（T-030 R11）：清單骨架、結束碼、路徑規則、限制 */
function shotUnityLines(id) {
  const sample = {
    scene: 'Assets/Scenes/Main.unity',
    play: true,
    gameView: { width: 1080, height: 1920 },
    shots: [{
      name: 'main-menu',
      steps: [
        { script: { codeFile: 'Setup.cs', parameters: { level: '1' } } },
        { waitLog: { text: 'Ready', regex: false, timeoutSec: 30 } },
        { waitSec: 1 },
      ],
      captureMode: 'rendering',
      resolutionScale: 0.5,
    }],
  };
  const body = JSON.stringify(sample, null, 2).split('\n').map((l) => `  ${l}`);
  return [
    `  - 清單和 .cs 放在專案的 docs/specs/${id}_evidence/；清單骨架（JSON）：`,
    '    ```json', ...body.map((l) => `  ${l}`), '    ```',
    '  - 結束碼：0 全部成功、1 有失敗、2 清單或用法錯誤。',
    '  - 路徑規則：輸出以目前目錄為基準；codeFile 相對清單檔。',
    '  - 限制：清單字串不可含 %；專案根有 ProjectSettings/ProjectVersion.txt 才算 Unity 專案。',
    '  - waitLog 是等符合的 log 筆數比這張開始時多；Unity Console 開著 Collapse 時相同訊息只算一筆，所以每張的 waitLog 字串要不同（例如帶上張名），不要每張都等同一句。script 編譯失敗時報告會列出前 5 筆編譯錯誤（行:列 錯誤碼: 訊息），照它改 .cs 再重跑，不必另跑 uloop。',
    '  - 執行：前景執行，Bash 逾時設 600000 毫秒（這是 Bash 工具的上限，不能再拉長）；每份清單預估要在 10 分鐘內跑完，張數多就拆成多份清單分次跑；被中斷後下次執行會先自動退出 Play。',
  ];
}

const TOOL_KEYS =['preflightCli', 'evidenceCli', 'relatedCli', 'askCli', 'commitCli', 'finishCli', 'guardsCli', 'shotUnityCli', 'reportCli', 'prCli'];
const TOOL_FILES = { preflightCli: 'preflight-cli.js', evidenceCli: 'evidence-cli.js', relatedCli: 'related-cli.js', askCli: 'ask-cli.js', commitCli: 'commit-cli.js', finishCli: 'finish-cli.js', guardsCli: 'guards-cli.js', shotUnityCli: 'shot-unity-cli.js', reportCli: 'report-cli.js', prCli: 'pr-cli.js' };
/** 工具絕對路徑：meta.tools 有就用，沒有的用 v2/core/spec 根目錄（card.js 的上一層）組 */
export function toolPaths(tools) {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..').replace(/\\/g, '/');
  return Object.fromEntries(TOOL_KEYS.map((k) => [k, (tools && tools[k]) || `${dir}/${TOOL_FILES[k]}`]));
}

const title = (t) => { const s = t.replace(/^- /, '').replace(/\n[\s\S]*$/, ''); const cut = s.search(/（`|｜驗證：/); const x = cut > 0 ? s.slice(0, cut) : s; return x.length > 90 ? `${x.slice(0, 90)}…` : x; };
const lang = (f) => ({ cs: 'csharp', js: 'js', mjs: 'js', cjs: 'js', ts: 'ts', py: 'python', json: 'json', css: 'css', html: 'html', md: 'md', ps1: 'powershell' })[f.split('.').pop().toLowerCase()] || '';

// ── 程式摘錄 ───────────────────────────────────────────────────
/** git diff -U0 的 hunk：[{ a, b, c, d }]（舊起點、舊行數、新起點、新行數） */
export function parseHunks(diff) {
  return [...str(diff).matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].map((m) => ({ a: +m[1], b: m[2] === undefined ? 1 : +m[2], c: +m[3], d: m[4] === undefined ? 1 : +m[4] }));
}
/** 基準的第 n 行在現在是第幾行；落在改過的 hunk 裡就回 hunk 新起點並標 changed */
export function mapLine(hunks, n) {
  let delta = 0;
  for (const h of hunks) {
    if (h.b === 0 ? n <= h.a : n < h.a) break;
    if (h.b > 0 && n <= h.a + h.b - 1) return { line: Math.max(1, h.c), changed: true };
    delta += h.d - h.b;
  }
  return { line: n + delta, changed: false };
}
const indent = (l) => l.match(/^\s*/)[0].replace(/\t/g, '    ').length;
/** 包住 [s,e] 的函式（往上找縮排較淺的區塊開頭，再數大括號找結尾；Python 看縮排）；找不到或太長就前後各留 pad 行 */
export function blockRange(lines, s, e, lim = LIMITS) {
  const n = lines.length, ok = (i) => i >= 1 && i <= n;
  s = Math.min(Math.max(1, s), n); e = Math.min(Math.max(s, e), n);
  const body = lines.slice(s - 1, e).filter((l) => l.trim());
  const base = body.length ? Math.min(...body.map(indent)) : 0;
  const win = [Math.max(1, s - lim.pad), Math.min(n, e + lim.pad)];
  // 往上找縮排較淺的行；碰到 if／for／try 這類流程區塊就以它的縮排為準繼續往上，要的是包住的函式
  const CTRL = /^\s*(\}\s*)?(if|else|for|foreach|while|do|switch|case|default|try|catch|finally|using|lock|with|elif|except)\b/;
  let start = 0, lvl = base;
  for (let i = s - 1; ok(i) && i >= s - lim.up; i--) {
    const l = lines[i - 1];
    if (!l.trim() || indent(l) >= lvl) continue;
    let sig = i;
    if (/^\s*\{\s*$/.test(l) && ok(i - 1)) sig = i - 1; // Allman：{ 自己一行，簽名在上一行
    if (CTRL.test(lines[sig - 1])) { lvl = indent(lines[sig - 1]); i = sig; continue; }
    start = sig; break;
  }
  if (!start) return win;
  const py = /^\s*(async\s+def|def|class)\b.*:\s*(#.*)?$/.test(lines[start - 1]);
  let end = 0;
  if (py) {
    const bi = indent(lines[start - 1]);
    end = start;
    for (let i = start + 1; ok(i) && i - start <= lim.block; i++) { if (!lines[i - 1].trim()) continue; if (indent(lines[i - 1]) <= bi) break; end = i; }
  } else {
    let depth = 0, opened = false;
    for (let i = start; ok(i) && i - start <= lim.block; i++) {
      for (const ch of lines[i - 1].replace(/\/\/.*$/, '').replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '')) { if (ch === '{') { depth++; opened = true; } else if (ch === '}') depth--; }
      if (opened && depth <= 0) { end = i; break; }
    }
  }
  if (!end || end < e || end - start + 1 > lim.block) return win;
  return [start, end];
}

function gitOut(dir, args) {
  try { return execFileSync('git', ['-C', dir, '-c', 'core.quotepath=false', ...args], { encoding: 'utf8', windowsHide: true, timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 32 << 20 }); } catch { return null; }
}
/** 影響地圖的路徑 → repo 裡實際的檔（相對 root）；只寫檔名或少了前段時，用 git ls-files 找唯一的結尾相符 */
function resolveFile(root, f, tracked) {
  if (fs.existsSync(path.join(root, f))) return f;
  const hit = tracked().filter((t) => t === f || t.endsWith(`/${f}`));
  return hit.length === 1 ? hit[0] : null;
}

/** 切摘錄：rows＝影響地圖相關列；回 { blocks:[{ file, from, to, lines, note }], skipped:[字串] } */
export function excerptsFor(root, rows, { base = '', lim = LIMITS } = {}) {
  let ls = null;
  const tracked = () => (ls ??= (gitOut(root, ['ls-files']) || '').split('\n').filter(Boolean));
  const want = new Map(), skipped = [];
  for (const r of rows) for (const w of parseWhere(r.where)) {
    if (NO_EXCERPT.test(w.file)) continue;
    const f = resolveFile(root, w.file, tracked);
    if (!f) { skipped.push(`${w.file}：在專案裡找不到`); continue; }
    if (!want.has(f)) want.set(f, []);
    want.get(f).push(...w.ranges);
  }
  const blocks = [];
  let total = 0;
  for (const [f, ranges] of want) {
    let lines;
    try { lines = fs.readFileSync(path.join(root, f), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n'); } catch { skipped.push(`${f}：讀不到`); continue; }
    const hunks = base ? parseHunks(gitOut(root, ['diff', '-U0', base, '--', f]) || '') : [];
    let moved = false, changed = false;
    const spans = ranges.map(([a, b]) => {
      const x = mapLine(hunks, a), y = mapLine(hunks, b);
      moved ||= x.line !== a || y.line !== b; changed ||= x.changed || y.changed;
      return blockRange(lines, x.line, Math.max(x.line, y.line), lim);
    }).sort((p, q) => p[0] - q[0]);
    const merged = [];
    for (const sp of spans) { const last = merged[merged.length - 1]; if (last && sp[0] <= last[1] + 3) last[1] = Math.max(last[1], sp[1]); else merged.push([...sp]); }
    let used = 0;
    for (const [from, to0] of merged) {
      const room = Math.min(lim.file - used, lim.total - total);
      if (room <= 0) { skipped.push(`${f}:${from}-${to0}：超過摘錄上限`); continue; }
      const to = Math.min(to0, from + room - 1);
      const notes = [moved ? '行號已從基準位移' : '', changed ? '基準後這段有改動' : '', to < to0 ? `截到 ${to}，原到 ${to0}` : ''].filter(Boolean);
      blocks.push({ file: f, from, to, lines: lines.slice(from - 1, to), note: notes.join('；') });
      used += to - from + 1; total += to - from + 1;
    }
  }
  return { blocks, skipped };
}

// ── 讀寫（card-cli.js 用）──────────────────────────────────────
/** 卡片放 repo 的 .git 底下（git rev-parse --git-path，worktree 也對），不進 docs/specs、不會被 commit；非 git 專案放暫存資料夾 */
export function cardPath(specsDir, id, sid) {
  const p = (gitOut(specsDir, ['rev-parse', '--git-path', 'cc-cards']) || '').trim();
  const dir = p ? path.resolve(specsDir, p) : path.join(os.tmpdir(), 'cc-cards');
  return path.join(dir, `${id}_${sid}.md`);
}

/** 從 spec 檔組一張卡並寫檔：回 { file, md, lines, error } */
export function writeCard(specFile, sid, { acs = null, tools = null, manifestTest = false } = {}) {
  const abs = path.resolve(specFile), specsDir = path.dirname(abs);
  const id = path.basename(abs).replace(/_.*$/, '').replace(/\.md$/i, '');
  const spec = parseSpec(fs.readFileSync(abs, 'utf8'));
  const root = path.resolve((gitOut(specsDir, ['rev-parse', '--show-toplevel']) || '').trim() || path.resolve(specsDir, '..', '..'));
  const head = (gitOut(root, ['rev-parse', '--short', 'HEAD']) || '').trim();
  const { slices } = loadSlices(specsDir, id);
  const planIds = spec.slices.map((s) => s.id);
  const handoffs = slices.map(({ file, data }) => {
    const slice = str(data?.slice) || file.replace(/\.json$/i, '');
    return { slice, parent: planIds.includes(slice) ? slice : slice.replace(/[a-z]$/, ''), status: data?.status, summary: data?.summary, handoff: data?.handoff };
  });
  const pre = buildCard(spec, sid, { acs, meta: { id } });
  if (pre.error) return { error: pre.error };
  const reqs = new Set(pre.acs.map((a) => `R${a.match(/^AC(\d+)\./)?.[1]}`));
  const rows = spec.impact.filter((m) => tokens(m.req, 'R').some((r) => reqs.has(r)));
  const excerpts = excerptsFor(root, rows, { base: spec.base });
  const rel = path.relative(root, abs).replace(/\\/g, '/');
  const card = buildCard(spec, sid, { acs, handoffs, excerpts, meta: { id, specRel: rel, head, tools, manifestTest } });
  const file = cardPath(specsDir, id, sid);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, card.md);
  return { file, md: card.md, lines: card.md.split('\n').length, unknown: card.unknown, excerpts: excerpts.blocks.length, skipped: excerpts.skipped, hint: card.hint };
}
