// spec-metrics-map.js — 需求規格的流程指標（T-019 R4，純函式：不碰 DOM，node 測試與伺服器的 runs 摘要直接載入）。
// 照建議比例＝第 3 步與之後的題（Q、ADJ-、GAP-）裡，決定依據是照建議、沒回就照預設、AI 建議的比例；GOAL 與 brief 帶進來的不算。
const list = (a) => (Array.isArray(a) ? a : []);
const COUNTED = /^(Q\d+|ADJ-\d+|GAP-\d+)$/;
const FOLLOW = new Set(['照建議', '沒回就照預設', 'AI 建議']);
const pct = (x) => (x == null ? '—' : `${Math.round(x * 100)}%`);
const num = (x) => (x == null ? '—' : String(Math.round(x * 10) / 10));
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** 一筆 run → { follow, assumed, escapes, rounds, passed }；舊紀錄沒有的欄位回 null */
export function runMetrics(run) {
  const ds = list(run?.decisions).filter((d) => COUNTED.test(String(d?.q || '')));
  const st = run?.steps?.spec || {};
  return {
    follow: ds.length ? ds.filter((d) => FOLLOW.has(d.basis)).length / ds.length : null,
    assumed: ds.filter((d) => d.assumed).length,
    escapes: list(run?.steps?.plan?.out?.escapes).length,
    rounds: Array.isArray(st.rounds) ? st.rounds.length : null,
    passed: typeof st.passed === 'boolean' ? st.passed : null,
  };
}

export const metricsText = (m) => `照建議 ${pct(m.follow)}｜未確認 ${m.assumed} 題｜漏問 ${m.escapes} 件｜第 5 步審查 ${m.rounds == null ? '—' : `${m.rounds} 輪（${m.passed ? '通過' : '未通過'}）`}`;

/** runs 摘要（帶 metrics、status、createdAt）→ 最新 n 筆已完成的彙總 { n, follow, escapes, rounds, passRate } */
export function summarizeMetrics(runs, n = 10) {
  const done = list(runs).filter((r) => r?.status === 'done' && r.metrics).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, n);
  const ms = done.map((r) => r.metrics), vals = (k) => ms.map((m) => m[k]).filter((x) => x != null);
  const passed = ms.map((m) => m.passed).filter((x) => x != null);
  return { n: done.length, follow: avg(vals('follow')), escapes: avg(vals('escapes')), rounds: avg(vals('rounds')), passRate: passed.length ? passed.filter(Boolean).length / passed.length : null };
}

export const summaryText = (s) => (s.n ? `最近 ${s.n} 筆：照建議 ${pct(s.follow)}｜平均漏問 ${num(s.escapes)} 件｜平均審查 ${num(s.rounds)} 輪｜通過 ${pct(s.passRate)}` : '');

/** 第 5 步一輪的摘要（T-020 R1）：修正分「會做錯」與「小建議」兩級；沒有 severity 的舊紀錄算會做錯 */
export function roundText(x) {
  const fixes = list(x?.review?.fixes), minor = fixes.filter((f) => f?.severity === 'minor').length, blocker = fixes.length - minor;
  if (x?.pass) return `第 ${x.n} 輪：通過${minor ? `（${minor} 條小建議）` : ''}`;
  const again = fixes.filter((f) => String(f?.again ?? '').trim()).length; // T-022 R6：前幾輪列過又重報的
  return `第 ${x?.n} 輪：沒過（${blocker} 條會做錯、${minor} 條小建議、${list(x?.review?.checklist).filter((c) => !c.pass).length} 項清單沒過、${list(x?.lint).filter((l) => !l.ok).length} 項程式檢查沒過${again ? `、重報 ${again} 條` : ''}）${revisionText(x?.revision)}`;
}

// 這一輪之後的修訂做了什麼（T-022）：數量是 0 的項目不寫；舊紀錄沒有 revision 回空字串
function revisionText(rv) {
  if (!rv) return '';
  const parts = [[list(rv.changed).length, '修訂改', '條'], [list(rv.removed).length, '刪', '條'], [list(rv.restored).length, '補回', '條'], [rv.fixids || 0, '編號修補', '次']];
  const s = parts.filter(([k]) => k > 0).map(([k, a, b]) => `${a} ${k} ${b}`).join('、');
  return s ? `；${s}` : '';
}

// T-024 R6：照樣寫檔、審查沒通過的完成紀錄（passed 是 false；舊紀錄沒有 passed 不算）
export const unpassed = (run) => run?.status === 'done' && run?.steps?.spec?.passed === false;
export const doneToastText = (name, run) => (unpassed(run) ? `${name} 的 spec 寫出了，但審查沒通過` : `${name} 的 spec 產出了，按頂列的「需求規格」按鈕查看`);

/** 第 5 步到上限沒過停下時的等待卡（T-024 R5）：列最後一輪的 blocker 與沒過的程式檢查；esc 由呼叫端給 */
export function reviewWaitHtml(r, esc) {
  const rounds = list(r?.steps?.spec?.hold?.rounds), last = rounds[rounds.length - 1] || {};
  const fixes = list(last.review?.fixes).filter((f) => f?.severity !== 'minor'), lint = list(last.lint).filter((l) => !l.ok);
  const li = (a, b, c) => `<li><b>${esc(a)}</b> ${esc(b)}${c ? `<br><span class="hint">建議：${esc(c)}</span>` : ''}</li>`;
  return `<div class="card wait"><h2>審查跑了 ${last.n || rounds.length} 輪還沒通過</h2>
    <p class="hint">spec 還沒寫檔。「再修訂並審查一輪」會照下面的問題修訂一次、再審一次（只審改到的地方），還沒過會再停下來；「照樣寫檔」會寫出 spec 並標成審查未通過，待辦也會提醒先用「調整」修。</p>
    ${fixes.length ? `<h3>會做錯的問題（${fixes.length}）</h3><ul>${fixes.map((f) => li(f.target, f.problem, f.suggestion)).join('')}</ul>` : ''}
    ${lint.length ? `<h3>沒過的程式檢查（${lint.length}）</h3><ul>${lint.map((l) => li(l.item, l.note || '')).join('')}</ul>` : ''}
    <textarea id="w-note" rows="3" placeholder="補充（選填，會帶進修訂）"></textarea>
    <div class="go"><button id="w-review-write">照樣寫檔</button><button class="primary" id="w-review-again">再修訂並審查一輪</button></div></div>`;
}

// 審查深度三檔（CC-69，表單上叫「規格檢查次數」）：邊界審查用 haiku 同時跑幾次；預估效果來自 docs/specs/T-024_evidence/CC-68c-haiku-15runs.md
// （5 份草稿實測：倍數用 T-023 算：整份流程不含邊界審查約 63 萬 token、每次邊界審查約 7.4 萬（5 份草稿平均約 5 萬，haiku 每次約 US$0.015，所以 token 倍數高於費用倍數）；常見問題 5 次內大多出現，之後多的是少見情境）。效果只用定性說法，不寫百分比，避免被當成保證
// 次數改了要一起改 core/spec/flow/pipeline.js 的 EDGE_RUNS
export const reviewDepthOptions = () => [
  { value: 'simple', name: '簡易', desc: '檢查 1 次，token 約 1 倍，可能漏掉部分常見問題' },
  { value: 'standard', name: '標準', desc: '檢查 5 次，token 約 1.6 倍，常見問題大多能抓到' },
  { value: 'detail', name: '詳盡', desc: '檢查 10 次，token 約 2.2 倍，再多補一些少見情境' },
];
// 選項只寫名稱，預估效果顯示在下拉選單旁邊
export const depthDesc = (v) => (reviewDepthOptions().find((o) => o.value === v) || reviewDepthOptions()[1]).desc;
