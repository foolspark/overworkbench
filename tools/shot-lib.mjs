// 拍證據截圖工具（CC-85）的純邏輯：拍照清單驗證與正規化、{{變數}} 代換、預期的量測程式與判定、純文字報告。
// 不碰 Electron 與檔案系統，v2/test/shot-tool.test.js 直接載入。清單格式見 docs/AI/selftest.md「拍照工具」。
import path from 'node:path';

export const STEP_KINDS = ['click', 'mouse', 'wheel', 'type', 'key', 'js', 'jsFile', 'waitFor', 'wait'];
const NAME_RE = /^[\w.\-一-鿿]+$/;
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);

// 清單 → { plan, errors }。路徑一律相對於清單所在的資料夾解析成絕對路徑；有錯時 plan 為 null
export function normalizeManifest(m, baseDir) {
  const errors = [];
  if (!isObj(m)) return { plan: null, errors: ['清單要是 JSON 物件'] };
  if (typeof m.out !== 'string' || !m.out) errors.push('缺 out（輸出資料夾，相對於清單）');
  const size = /^(\d+)x(\d+)$/.exec(m.size || '1400x900');
  if (!size) errors.push(`size 格式要是 <寬>x<高>：${m.size}`);
  const data = m.data ?? { fixtures: true };
  if (!isObj(data)) errors.push('data 要是物件');
  else {
    for (const k of Object.keys(data)) if (!['fixtures', 'codex', 'settings', 'prep'].includes(k)) errors.push(`data 不認得的鍵：${k}`);
    if (data.settings !== undefined && !isObj(data.settings)) errors.push('data.settings 要是物件');
    if (data.prep !== undefined && typeof data.prep !== 'string') errors.push('data.prep 要是腳本路徑');
  }
  if (m.env !== undefined && !isObj(m.env)) errors.push('env 要是物件');
  for (const k of Object.keys(m.env || {})) if (/^(CC_HOME|CC_NO_FIRST_RUN|CC_NO_UPDATE_CHECK)$/.test(k)) errors.push(`env 不能改 ${k}（工具固定給拋棄式資料）`);
  if (!Array.isArray(m.shots) || !m.shots.length) errors.push('缺 shots（至少一張）');
  const names = new Set();
  (Array.isArray(m.shots) ? m.shots : []).forEach((s, i) => {
    const at = `shots[${i}]`;
    if (!isObj(s)) { errors.push(`${at} 要是物件`); return; }
    if (typeof s.name !== 'string' || !NAME_RE.test(s.name)) errors.push(`${at}.name 只能用英數、中文、底線、點、減號：${s.name}`);
    else if (names.has(s.name)) errors.push(`${at}.name 重複：${s.name}`);
    else names.add(s.name);
    if (s.quality !== undefined && !(Number.isInteger(s.quality) && s.quality >= 1 && s.quality <= 100)) errors.push(`${at}.quality 要是 1～100 的整數`);
    (s.steps || []).forEach((st, j) => {
      const kinds = isObj(st) ? STEP_KINDS.filter((k) => k in st && k !== 'wait' && k !== 'waitFor') : [];
      if (!isObj(st)) errors.push(`${at}.steps[${j}] 要是物件`);
      else if (kinds.length > 1) errors.push(`${at}.steps[${j}] 一步只能做一件事：${kinds.join('、')}`);
      else if (!kinds.length && !('wait' in st) && !('waitFor' in st)) errors.push(`${at}.steps[${j}] 不認得的步驟：${Object.keys(st).join('、')}（可用 ${STEP_KINDS.join('、')}）`);
      else if ('type' in st && typeof st.text !== 'string') errors.push(`${at}.steps[${j}] type 要帶 text`);
    });
    (s.expect || []).forEach((e, j) => {
      if (!isObj(e) || (!e.sel && !e.js)) errors.push(`${at}.expect[${j}] 要有 sel（選擇器）或 js（回傳實際值的程式）`);
      else if (e.js && !('equals' in e) && !('includes' in e)) errors.push(`${at}.expect[${j}] js 預期要寫 equals 或 includes`); // 只寫 sel＝要存在
    });
  });
  if (errors.length) return { plan: null, errors };
  const abs = (p) => (p ? path.resolve(baseDir, p) : null);
  return {
    errors,
    plan: {
      out: abs(m.out),
      width: +size[1], height: +size[2],
      maxWidth: Number.isInteger(m.maxWidth) ? m.maxWidth : 1600,
      data: { fixtures: data.fixtures !== false, codex: !!data.codex, settings: data.settings || null, prep: abs(data.prep) },
      env: m.env || {},
      url: m.url ? (/^[a-z]+:/i.test(m.url) ? m.url : abs(m.url)) : null,
      firstWait: Number.isFinite(m.firstWait) ? m.firstWait : 2500,
      baseDir,
      shots: m.shots.map((s) => ({ name: s.name, ac: s.ac || '', keep: !!s.keep, shot: s.shot !== false, clip: s.clip || '', quality: s.quality || 80, steps: s.steps || [], expect: s.expect || [] })),
    },
  };
}

// {{名稱}} 換成 vars 的值（prep 腳本最後一行印出的 JSON＋內建的 home／proj／repo）；字串、陣列、物件遞迴換，找不到的變數照原樣留下並回報
export function substitute(x, vars, missing = new Set()) {
  if (typeof x === 'string') return x.replace(/\{\{(\w+)\}\}/g, (all, k) => (k in vars ? String(vars[k]) : (missing.add(k), all)));
  if (Array.isArray(x)) return x.map((v) => substitute(v, vars, missing));
  if (isObj(x)) return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, substitute(v, vars, missing)]));
  return x;
}

// 一條 sel 預期在畫面裡量什麼（量測結果交回 node 判定，畫面裡不做判斷）
export function measureJs(e) {
  return `(() => { const els = [...document.querySelectorAll(${JSON.stringify(e.sel)})]; const el = els[0];
  if (!el) return { count: 0 };
  const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
  return { count: els.length, text: (el.innerText ?? el.textContent ?? '').trim().slice(0, 300), visible: !!(r.width && r.height) && cs.visibility !== 'hidden' && cs.display !== 'none',
    disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true', value: 'value' in el ? el.value : null,
    attr: ${JSON.stringify(Object.keys(e.attr || {}))}.reduce((o, k) => (o[k] = el.getAttribute(k), o), {}),
    css: ${JSON.stringify(Object.keys(e.css || {}))}.reduce((o, k) => (o[k] = cs.getPropertyValue(k).trim(), o), {}),
    rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) } }; })()`;
}

const show = (v) => (typeof v === 'string' ? `「${v}」` : JSON.stringify(v));
const lab = (v) => (typeof v === 'string' ? `「${v}」` : ` ${JSON.stringify(v)}`); // 接在「等於／含」後面
const cut = (s = 'undefined', n = 120) => (s.length > n ? s.slice(0, n) + '…' : s);
const deepEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// 一條預期＋量到的值 → [{ ok, what, got }]（一條預期可以同時比好幾件事，各算一列）
export function judge(e, m) {
  const who = e.label || e.sel || 'js';
  if (m && m.error) return [{ ok: false, what: `${who} 量測`, got: `出錯：${m.error}` }];
  const rows = [];
  const add = (ok, what, got) => rows.push({ ok, what: `${who} ${what}`, got });
  if (e.js) {
    const v = m?.value;
    if ('equals' in e) add(deepEq(v, e.equals), `等於${lab(e.equals)}`, cut(JSON.stringify(v)));
    if ('includes' in e) add((typeof v === 'string' ? v : JSON.stringify(v) ?? '').includes(String(e.includes)), `含${lab(e.includes)}`, cut(JSON.stringify(v)));
    return rows;
  }
  const n = m?.count || 0;
  if ('exists' in e) add(e.exists ? n > 0 : n === 0, e.exists ? '存在' : '不存在', `${n} 個`);
  if ('count' in e) add(n === e.count, `數量 = ${e.count}`, `${n} 個`);
  else if (!('exists' in e)) add(n > 0, '存在', `${n} 個`); // 沒寫 exists／count 時先確認元素在
  if (!n || e.exists === false) return rows; // 元素不在：其餘比對沒有意義
  if ('text' in e) add(m.text.includes(e.text), `文字含${lab(e.text)}`, show(cut(m.text)));
  if ('textNot' in e) add(!m.text.includes(e.textNot), `文字不含${lab(e.textNot)}`, show(cut(m.text)));
  if ('visible' in e) add(m.visible === e.visible, e.visible ? '看得見' : '看不見', `${m.visible ? '看得見' : '看不見'}（${m.rect.w}x${m.rect.h}）`);
  if ('disabled' in e) add(m.disabled === e.disabled, e.disabled ? '停用' : '可按', m.disabled ? '停用' : '可按');
  if ('value' in e) add(m.value === e.value, `值 = ${show(e.value)}`, show(m.value));
  for (const [k, v] of Object.entries(e.attr || {})) add(m.attr[k] === v, `屬性 ${k} = ${show(v)}`, show(m.attr[k]));
  for (const [k, v] of Object.entries(e.css || {})) add(m.css[k] === v, `樣式 ${k} = ${show(v)}`, show(m.css[k]));
  return rows;
}

const kb = (n) => (n >= 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + ' MB' : Math.round(n / 1024) + ' KB');

// raw：Electron 執行端寫出的結果；回傳 { text, fail }。fail＝有不符合、出錯或圖超過 2 MB
export function formatReport(plan, raw, { manifest = '', rel = (p) => p } = {}) {
  const lines = [], body = [];
  let pass = 0, failN = 0, imgs = 0, big = 0;
  for (const s of plan.shots) {
    const r = raw.shots?.[s.name] || { error: '沒有執行到（Electron 提早結束？）' };
    body.push('', `[${s.name}]${s.ac ? `（${s.ac}）` : ''}`);
    if (r.image) {
      imgs++;
      const over = r.image.bytes > 2 * 1024 * 1024;
      if (over) big++;
      body.push(`  圖：${rel(r.image.file)}（${r.image.width}x${r.image.height}，${kb(r.image.bytes)}${over ? '，超過 2 MB' : ''}）`);
    } else if (s.shot) body.push('  圖：沒有產出');
    if (r.error) { failN++; body.push(`  出錯：${r.error}`); }
    s.expect.forEach((e, i) => {
      for (const row of judge(e, r.measures?.[i])) {
        row.ok ? pass++ : failN++;
        body.push(`  ${row.ok ? '符合' : '不符合'}｜${row.what}｜實際：${row.got}`);
      }
    });
    (r.values || []).forEach((v, i) => body.push(`  量測 ${i + 1}：${cut(JSON.stringify(v) ?? 'undefined', 600)}`));
  }
  const errs = raw.consoleErrors || [];
  lines.push(`拍照清單：${manifest}`, `輸出資料夾：${rel(plan.out)}`,
    `結果：${failN || big || raw.fatal ? '有問題' : '全部符合'}｜預期 ${pass + failN} 項（符合 ${pass}、不符合 ${failN}）｜圖 ${imgs} 張${big ? `（${big} 張超過 2 MB）` : ''}｜console 錯誤 ${errs.length} 則`);
  if (raw.fatal) lines.push(`致命錯誤：${raw.fatal}`);
  lines.push(...body);
  if (errs.length) lines.push('', 'console 錯誤：', ...errs.map((x) => '  ! ' + cut(x, 300)));
  return { text: lines.join('\n') + '\n', fail: !!(failN || big || raw.fatal) };
}
