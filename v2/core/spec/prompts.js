// v2/core/spec/prompts.js — 各步驟的提示詞。
// 每段開頭的「［步驟 N／…］」標記也給測試用的假 claude 辨識步驟，改名時 v2/test/spec-fake-claude.js 要一起改。
// rebase.js → render.js → 這個檔是循環引用：這裡只在函式裡用到常數，render.js 也只轉出 CHECKLIST，載入順序不影響
import { REBASE_TITLES_MAX, REBASE_FILES_MAX } from './rebase.js';
import { stripDigest } from './render.js';

const block = (tag, text) => `<<<${tag}\n${String(text || '').trim() || '（無）'}\n${tag}>>>`;
const json = (v) => JSON.stringify(v, null, 1);
const schemaTail = (schema) => `\n\n輸出：只回傳一個符合下列 JSON Schema 的物件。\n${JSON.stringify(schema)}`;

function ticketBlock(run) {
  const { raw, source = {} } = run.input;
  const src = [source.who, source.when, source.channel].filter(Boolean).join('｜') || '未填';
  return `${block('需求原文', raw)}\n來源：${src}`;
}
// 從 brief 起跑（T-007 R9）：上一段整理好的簡報（不含待確認，待確認另外列）；沒有 brief 回空字串＝提示詞和改動前相同
function briefBlock(run) {
  const b = run.input.brief;
  if (!b) return '';
  const { goal, background, do: todo, dont, ac, proof } = b;
  return `\n\n上一段（需求簡報／需求問答）整理好的 brief：\n${block('BRIEF', json({ goal, background, do: todo, dont, ac, proof }))}`;
}
function briefQuestions(run) {
  const open = (run.input.brief?.open || []);
  if (!open.length) return '';
  const done = open.filter((o) => o.decision), todo = open.filter((o) => !o.decision);
  const line = (o) => `- ${o.ref} ${o.question}`;
  return `\n\n上一段已經問過的題：${done.length ? `\n已決定，不准再問（照這些決定分析；程式已把它們排成 D1…D${done.length}）：\n${done.map((o) => `${line(o)} → ${o.decision.choice ? `${o.decision.choice} ` : ''}${o.decision.text}`).join('\n')}` : ''}${todo.length ? `\n還沒決定的候選題（讀程式就能回答的自己查完寫進 facts；還是要人決定的才列進 questions）：\n${todo.map((o) => `${line(o)}（${o.resolveBy === 'lookup' ? '讀檔或實驗能回答' : '要人決定'}）`).join('\n')}` : ''}`;
}
// 重跑這一步的補充逐次累積成 rerunNotes；舊存檔只有單一字串 rerunNote
export const rerunNotes = (st) => [...(st?.rerunNote ? [st.rerunNote] : []), ...(Array.isArray(st?.rerunNotes) ? st.rerunNotes : [])];
function notesBlock(run, stepId) {
  const re = rerunNotes(run.steps[stepId]);
  const notes = [...(run.notes || []), ...re.map((n, i) => `（重跑這一步的補充${re.length > 1 ? ` ${i + 1}` : ''}）${n}`)];
  return notes.length ? `\n\n使用者補充（優先於你的推論）：\n${notes.map((n) => `- ${n}`).join('\n')}` : '';
}

// 含新需求的調整（T-010 R9）：調整文字標成新增的需求，和收件原文一起分類；input.raw 不動
function adjustNewBlock(run) {
  const a = run.adjusting;
  return `\n\n第 ${a.n} 次調整新增的需求（使用者在 spec 定案後補的，和上面的原文一起拆成需求條目）：\n${block('新增需求', a.text)}`;
}
export function classifyPrompt(run, schema) {
  return `［步驟 1／分類］AI-native 流程的第 1 步「收件＋分類」：只看需求文字，不要讀程式碼。

${ticketBlock(run)}

要做的事：
1. 用一句話重述需求，不加油添醋。另外用一句話寫目標重述（goalRestated）：做完之後要達成什麼，會先給人看、確認方向有沒有理解錯。
2. 判斷類型：bug／新功能／變更／詢問／重複／混合。
3. 一張需求常混了好幾件事：拆成需求條目 R1…Rn，一條只放一件事，各自標類型。
4. 初判規模 S／M／L。這只是初判，真正的規模要等下一步讀過程式碼才定；不要看字面就判成小改動。
5. 列出需求裡不確定的地方。
6. 給下一步「詳細掃描」的搜尋線索：關鍵字、可能的模組名、畫面名。
7. 取一個 20 字內的標題。${run.adjusting?.full ? adjustNewBlock(run) : ''}${run.input.brief ? `${briefBlock(run)}

這次從 brief 起跑：goalRestated 要確認 brief.goal 的目標重述——和需求原文一致就照 brief.goal 寫，有出入就改寫並把出入寫進 unclear。規模一樣要初判（sizeGuess），brief 只是輸入、不代替分類。` : ''}${notesBlock(run, 'classify')}${schemaTail(schema)}`;
}

// 開發環境（T-015 R4）：分支與未 commit 的檔案，掃描與追問都要看；超過 50 行截斷並標總數
export function envBlock(run) {
  const g = run.git;
  if (!g?.isRepo) return '\n\n開發環境：不是 git 專案。';
  const ch = Array.isArray(g.changes) ? g.changes : [];
  // 每行前面加「- 」：狀態欄開頭的空白有意義（「 M」和「M 」不同），不能被 block() 的 trim 吃掉
  const shown = ch.slice(0, 50).map((l) => `- ${l}`).join('\n') +(ch.length > 50 ? `\n…（共 ${ch.length} 個，只列前 50 個）` : '');
  return `\n\n開發環境（程式已先查好）：分支 ${g.branch || '—'}，基準 ${g.head || '—'}，未 commit（含未追蹤）的檔案 ${ch.length} 個${ch.length ? `：\n${block('STATUS', shown)}` : '。'}`;
}

// 回流（T-019 R2、R3）：同專案前幾份回顧的流程優化建議、最近的漏問；沒有紀錄回空字串＝提示詞和改動前相同
function recallBlock(recall) {
  const advice = String(recall?.advice || '').trim(), esc = Array.isArray(recall?.escapes) ? recall.escapes : [];
  let out = '';
  if (advice) out += `\n\n前幾份 spec 的流程優化建議（同專案最近幾份回顧文件；照這些建議檢查這次有沒有重犯）：\n${block('RETRO', advice)}`;
  if (esc.length) out += `\n\n這個專案最近的漏問（前幾份 spec 第 1～3 步該問到卻沒問的事；這次要特別檢查同類的事有沒有問到）：\n${esc.map((e) => `- ${String(e.missing || '').trim()}（應該在 ${String(e.shouldBeAsked || '—').trim()} 問到）`).join('\n')}`;
  return out + overridesBlock(recall);
}
// CC-117：使用者沒照建議的作答，讓建議貼近使用者實際的取捨（範圍大小、要不要融合舊決策、拆不拆單…）；沒有紀錄回空字串
function overridesBlock(recall) {
  const ov = Array.isArray(recall?.overrides) ? recall.overrides : [];
  if (!ov.length) return '';
  const cut = (s, n = 120) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
  return `\n\n使用者過去的取捨傾向（這個專案最近沒照 AI 建議的作答；給建議時歸納其中的傾向，類似的題照這個傾向建議，但每題仍照當下的優劣判斷）：\n${ov.map((o) => `- ${cut(o.question)}｜AI 建議：${cut(o.recommended) || '（沒有建議）'}｜使用者選：${cut(o.chose)}`).join('\n')}`;
}

// 規模閘門：AC 數跟開發成本近乎成正比（T-027 92 條 AC 的教訓），上限和 MISSED「規模取捨」同一組數字
// 條數由 render.js lintSpec 用程式數（不交給 AI 審查判斷，否則和「正向＋邊界案例」檢查會一輪一輪互相推翻）
// 總數上限不寫進細分與修訂提示詞（CC-100：寫了模型會把上限當目標填滿，T-019 貼齊上限）；超過時修訂才由 hardLimits 帶入
export const AC_LIMIT = { S: 10, M: 25, L: 40 }, SLICE_AC_MAX = 8;
// CC-100：大綱（第 4 步，已含第 3 步拆版決策）估的 AC 條數；舊 run 沒有就回 0，照舊只靠上限
const acTarget = (run, opts = {}) => {
  const o = opts.outline && typeof opts.outline === 'object' ? opts.outline : run.steps?.plan?.out; // revisePrompt 的 opts.outline 是布林
  const n = Math.round(Number(o?.acEstimate));
  return n > 0 ? n : 0;
};
// AC 要寫得出失敗情況（falsify）：開工前就成立、靠別的切片才成立、只重述需求的 AC 驗不出東西（T-035 S11 先寫的測試沒有紅燈，因為 S2 已經實作了）
export const FALSIFY = '- 每條 AC 寫失敗情況（falsify）：看到什麼結果就代表沒做到，以及為什麼開工時（基準 commit 上）它會是紅的。下面三種驗不出東西，要改寫、合併或移到對的切片：開工前就已經成立；要靠別的切片的工作才成立（那條 AC 歸那個切片）；只把需求重講一遍、看不出要觀察什麼。';
const SCALE = '- AC 照需求實際要驗的事寫，不要為了周全拆細湊條數；同一件事不要拆成多條 AC 重複驗。決策紀錄選了拆成必要版＋加強版時，只寫必要版，加強版的需求列進「不做什麼」並註明另開 ticket。';
// 切片大小：子代理成本約跟回合數平方成正比（T-027 S5 25 條 AC 一片佔四分之一費用），一片只做一層也讓截圖只出現在 UI 片
const SLICE = '- 每個切片最多 8 條 AC，而且只做一層（純邏輯與測試／路由與 API／UI 與畫面）；超過就拆成多個切片，照依賴排順序。這條優先於「垂直切片」：一個功能跨多層時依層拆成依序的切片，每片仍要能用測試或畫面獨立驗證。';
// 第 3 步之前要問完的常漏的事（T-015 R4）：掃描出題與追問共用
const MISSED = `   - 開發環境前提：改動路徑和上面「未 commit 的檔案」重疊、或需求提到 repo 外的檔案時，要問以哪個分支為基準、要不要包含那些修改、repo 外的檔怎麼取得。
   - 範圍與清單：問「要涵蓋哪些」時，先自己列出 repo 裡找到的所有候選（每個資料夾、每類檔案、每個對象各一項，附 file:line），寫進背景或選項；決定擋法、格式、名單時，同一輪一起問初始內容。
   - 現有例外：需求會把新規則套到既有資料或程式時，先查出目前已經不符合的地方（附 file:line），問要怎麼處理。
   - 規模取捨：先估這份 spec 會有幾條 AC。超過規模上限（S 10 條、M 25 條、L 40 條）時，一定要問要不要拆成「必要版（這次做）＋加強版（另開 ticket）」，選項列出每條需求歸哪一版和各版估的 AC 數；決策紀錄已經定過的不要重問。
   - 只問需求層級的事：需求方拿到的結果、使用者／玩家看到的東西、不能回頭的做法、商業規則與範圍取捨。實作細節（命名、格式的欄位與值域、內部結構、工具怎麼寫、測試寫法、證據放哪）不准問人，之後寫草案時自己決定。`;

// 否定的事實（「沒有」「沒被用到」「全專案都不…」）最容易錯：要搜遍才算數。掃描與追問共用
const ABSENCE = `   寫「沒有」「沒被用到」「全專案都不…」這種否定的事實時，要搜遍所有可能的寫法（直接呼叫、設定檔綁定、字串名稱、事件或反射）和所有檔案類型（程式、場景、prefab、設定、輸入設定檔），evidence／where 寫出搜了哪些關鍵字、哪些檔案類型、每個命中為什麼可以排除。沒搜完整的只能寫「在 X 裡沒找到」，信心不能標高。看到反例不准用一句話帶過，要讀到確定它影響不到這次的需求為止。`;

// 查得到卻常漏查的事實集中在這四類
const MUST_SCAN = `   - 既有測試連帶（tests）：對每個要改的檔、場景、prefab、字串 key、列舉值、設定列，用檔名、物件名、字串原文、key 去 grep 測試目錄，找出讀取它或比對它的測試。每支寫 guards（實際比對什麼：列數、文案、整份檔案 diff、物件路徑、數值；要讀到斷言那一行附 file:line，不准照測試名稱猜）與 breaksWhen（哪條需求改了哪個東西它就會紅；兩條需求合起來才會紅的也要寫出來）。比對整份場景或整份檔案的守護測試要在 guards 寫明：改到那份檔的任何地方都會紅。
   - 結構事實（structure）：要改的場景／prefab 打開讀實際層級：目標元件掛在哪個物件（停用那個物件會連帶誰）、和誰共用（不同模式或畫面是不是同一組物件）、導覽或排版模式（例如明確指定的導覽、自動排版元件）。要搬到新場景或畫面重用的 prefab，列出根物件與各層掛的、啟動時會讀寫設定或資料的元件（停用整個物件或只停用元件各會連帶什麼）。要跨組件寫入或呼叫時，讀組件定義（asmdef、package.json、模組設定）確認引用方向，寫出誰能引用誰。limits 寫這些結構對做法的限制。
   - 專案管線連帶（projectSync）：要新增或改字串、資源、設定 key、場景時，查這個專案要一起同步哪些清單檔、要跑哪個工具、工具會順手改到什麼（看守這些檔的測試、上一份 spec、工具原始碼）。
   - 測試可行性（testability）：每條需求打算用哪一層測試驗，查既有測試有沒有同樣做法的先例（例如在那一層起網路主機、呼叫生命週期、載入場景），附 file:line；沒有先例寫「無先例」，how 寫可行的測法（改測試層、原始碼斷言、需要的夾具）。`;
// 草案與細分怎麼用四類必查事實
const MUST_USE = '- 掃描結果的 tests 有寫 breaksWhen 的，每支要改的舊測試排進最早會讓它紅的那一片一起改，不要排到後面的片；structure 的 limits 要反映在做法、基準線與隔離手段；projectSync 列的同步檔與工具寫進對應切片；testability 寫「無先例」的，AC 照它的 how 寫測法。';
// 四類必查事實帶進後續步驟：只帶有內容的欄位（tests 原本就帶），舊紀錄與沒有這類東西的專案提示詞不變
const mustOf = (s) => Object.fromEntries(['structure', 'projectSync', 'testability'].filter((k) => Array.isArray(s[k]) && s[k].length).map((k) => [k, s[k]]));

// 第 2 步結束前的事實查核：題目、建議與決策都建立在掃描的事實上，問人之前先讀檔重驗一次
export function factCheckPrompt(run, schema) {
  const arr = (x) => (Array.isArray(x) ? x : []);
  const c = run.steps.classify.out, s = run.steps.scan.out || {};
  const qs = arr(s.questions).map((q, i) => ({ index: i, question: q.question, background: q.background, options: q.options }));
  const idx = (k) => arr(s[k]).map((x, i) => ({ index: i, ...x }));
  // T-033 R6：singleAngle 只用來決定行首標記，不進提示詞；沒有 true 的項目時輸出和舊版逐字相同
  const flagged = (k) => arr(s[k]).some((x) => x && x.singleAngle === true);
  const anySingle = flagged('facts') || flagged('impacts');
  const listOf = (k, pick) => {
    const items = arr(s[k]).map((x, i) => { const { singleAngle, ...rest } = x || {}; return { mark: singleAngle === true, v: { index: i, ...(pick ? pick(rest) : rest) } }; });
    return flagged(k) ? items.map((o) => (o.mark ? '［單一角度］' : '') + json(o.v)).join('\n') : json(items.map((o) => o.v));
  };
  const must = [['test', 'tests', '既有測試連帶'], ['structure', 'structure', '結構事實'], ['sync', 'projectSync', '專案管線連帶'], ['testability', 'testability', '測試可行性']]
    .filter(([, k]) => arr(s[k]).length).map(([t, k, name]) => `\n\n${name}（target＝${t}）：\n${json(idx(k))}`).join('');
  return `［步驟 2／事實查核］你是查核員：另一次呼叫剛掃描完這個專案，下面的事實、影響分析和題目背景，接下來會直接拿去問人、讓人照著做決定。說法錯了，人就會照錯的前提選答案。你在目標專案的根目錄，只能讀、不能改。

${ticketBlock(run)}

需求條目：
${json(c.requirements)}

事實（target＝fact，index 照陣列順序）：
${listOf('facts')}

影響分析（target＝impact）：
${listOf('impacts', (m) => ({ where: m.where, finding: m.finding, confidence: m.confidence }))}

題目（target＝question；背景與選項裡寫到的事實）：
${json(qs)}${must}

要做的事：
1. 挑出要查的說法，依序：否定的事實（「沒有」「沒被用到」「全專案都不…」）、題目背景與推薦選項依賴的事實、信心標高但只附一處證據就推到全部的說法。${must ? `
   上面列出的既有測試連帶、結構事實、專案管線連帶、測試可行性每一筆都要驗：test 打開測試讀到斷言那一行，確認 guards（比對什麼）和 breaksWhen（什麼改動會讓它紅）；structure 重新打開場景／prefab／組件定義讀層級與引用方向；sync 讀清單檔與工具確認要同步的檔和副作用；testability 打開先例那一行，確認真的是同一層、同樣做法。` : ''}
${anySingle ? `   單一角度的項目優先驗：行首有「［單一角度］」的事實或影響分析，只有一個掃描角度看到、沒有其他角度佐證，排在前面，要最先查。
` : ''}2. 每條都自己重新讀檔或搜尋驗證，不要相信原本附的 file:line 就是全部。
${ABSENCE}
3. 每條查過的說法回一筆 checks：verdict＝對／錯／不確定。錯或不確定時，correct 寫查證後的正確內容（整句重寫，可以直接取代原文），evidence 寫 file:line 與搜了哪些關鍵字。
4. target＝question 而且前提錯了，選項或推薦也要跟著改時，options 回完整的新選項（key、text、recommended）；不用改就回空陣列。
5. 只查不改需求、不出新題；沒有要查的就回空陣列。${schemaTail(schema)}`;
}

// T-033：影響分析的 4 個掃描角度（平行各跑一次，再由 mergeScanPrompt 合併）
export const SCAN_ANGLES = [
  { name: '入口與呼叫者', focus: '誰呼叫要改的程式、從哪些入口（UI、API、CLI、hook）進來' },
  { name: '狀態與資料來源', focus: '讀寫哪些狀態、檔案、設定、快取與資料流' },
  { name: '生命週期與例外路徑', focus: '初始化、取消、逾時、錯誤、重試與清理' },
  { name: '測試與既有約定', focus: '哪些既有測試、快照、文件與命名慣例守著這些地方' },
];

export function scanPrompt(run, { gitLog, head, recall }, schema, angle) {
  const c = run.steps.classify.out;
  const deep = c.sizeGuess === 'S'
    ? '初判是 S：一樣要讀過每個呼叫點和相關測試，確認是不是真的只動一處。'
    : '初判是 M／L：畫完整的影響地圖。';
  return `［步驟 2／影響分析${angle ? `・${angle.name}` : ''}］詳細掃描的第 1 次呼叫。你在目標專案的根目錄，只能讀、不能改。${deep}「現在怎麼運作、為什麼長這樣」由下一次呼叫依程式撈好的歷史寫，這一次不用寫。

${ticketBlock(run)}

分類結果：
${json({ restate: c.restate, type: c.type, requirements: c.requirements, unclear: c.unclear, scanHints: c.scanHints })}

近 30 天的 git log（程式已先跑好，基準 ${head || '非 git 專案'}）：
${block('GITLOG', gitLog)}${envBlock(run)}${briefBlock(run)}${briefQuestions(run)}

要做的事：
1. 先讀 CLAUDE.md、docs/AI/INDEX.md（有的話）這類架構文件，建立對整個 codebase 的全局觀；再讀「現在的」程式碼，列出每條需求會碰到的地方（模組／資料／UI／外部契約／設定），附 file:line。沒讀到程式就把 where 寫「推測」、信心標低。專案文件（README、CLAUDE.md、名詞表）只當背景；文件和程式不一致時以程式為準，寫進 docsMismatch。
   套用到多個對象（多個場景、賽制、章節、平台、prefab）的需求，每個對象各自查證、各列一行，不准查一個就推到全部（例如只量了 5v5 就把尺寸套到 3v3、只看了第 1 章就說第 2 章也有）。
${ABSENCE}
2. 對照上面的 git log，標出影響路徑最近有沒有被改過、為什麼改；你這一步只能讀檔、不能跑 git，commit 由程式查。非 git 專案就跳過，照實寫在 recentChanges。
   paths 列出這次需求會碰到的每個檔案或資料夾（相對路徑、不帶行號）：程式會依它撈完整的 git 歷史與舊 spec，交給下一次呼叫寫 how／why。
3. 四類必查事實（專案有這類東西才查，沒有就回空陣列，不要硬湊）：
${MUST_SCAN}
4. 列出與舊行為的接觸面：改了可能會壞掉的舊東西，之後會變成舊行為基準線。
5. 問題分三類，這是最重要的一步：
   - 事實題（程式碼、設定、git 查得到的）：你自己查完寫進 facts，不准拿去問人。專案裡的資產檔也算（場景、prefab、材質、shader、設定檔等文字格式的檔案）：做法要寫某個屬性、改某個物件、隱藏某個東西時，先打開那個資產確認它真的存在、真的有那個屬性，附 file:line；不要只看程式碼就推定。
   - 判斷題（商業規則、範圍取捨、要不要順便做）：寫進 questions，kind＝判斷，附選項、你的建議（照效果、成本、風險選最好的，理由寫進 recommendWhy；使用者過去的取捨傾向列在下面時一併參考）、選錯的代價。
   - 推測題（程式碼看不到的：正式環境資料量、執行期設定、對方說的「很快」是多快）：寫進 questions，kind＝確認，背景寫你的推測與信心，選項寫成「對／不對，實際是…」這種讓人好回答的形式，不要開放式提問。
   - 需求有畫面（UI、外觀、特效、場景物件）時，這些都要有著落：外觀（形狀、尺寸或比例、顏色）、放在哪裡（先打開場景／prefab 確認版面放得下）、標籤文字、誰看得到／誰能操作。程式查得到的（現有版面、尺寸）自己查；要人決定的（外觀、文字、擺哪）列成判斷題，附選項和建議，不要留給開發。
   每題都要標：問誰、會擋住哪條需求、選錯能不能輕易回頭。只有「可以回頭而且不擋」的題才填 default。
   這幾類最常漏，一定要檢查：
${MISSED}
   要人決定的事在這一步和下一步（一次問完）就要全部問完：寫草案之後不會再問人，漏問的會被當成流程缺陷。前一題的答案會讓後一題的選項整個不一樣時，這一輪只問前一題，後一題留給下一輪追問。沒有要問的就回空陣列，不要為了問而問。
6. 回答兩題：改錯能不能輕易回頭？有沒有要別人拍板的事？
7. 定案規模 S／M／L，並判斷兩件事：需求清不清楚、改錯貴不貴（金流、權限、資料遷移、對外 API、刪資料都算貴）。
8. 專案裡找不到相關程式、或根本不是程式專案時，照實說，影響項標推測。${recallBlock(recall)}${notesBlock(run, 'scan')}${angle ? `\n\n本次聚焦角度：${angle.name}\n${angle.focus}` : ''}${schemaTail(schema)}`;
}

// T-033：把各角度的掃描結果合併成一份（不給工具）；results = [{angle, out}]，依 SCAN_ANGLES 順序、只含成功的角度
export function mergeScanPrompt(run, results, schema) {
  return `［步驟 2／影響分析・合併］詳細掃描的第 1 次呼叫已由 ${results.length} 個角度各掃一次。這一次不用讀檔、不能用工具，只把下面各角度的掃描結果合併成一份，格式和單一角度的掃描結果相同。

${ticketBlock(run)}

各角度的掃描結果：
${results.map((r) => `角度：${r.angle}\n${JSON.stringify(r.out)}`).join('\n\n')}

合併規則：
1. 去重：同一件事合成一條並保留最具體的 file:line；impacts、facts、tests、structure、projectSync、testability、recentChanges、docsMismatch、paths 都一樣，不要漏掉只有某個角度看到的項目。
2. questions：question 文字不重複、每題最多一個 recommended；question id 不可重複（合併後每題的 id 都不一樣）。
3. impacts、facts 每個項目都要填 singleAngle：只有一個角度看到時 singleAngle 為 true，兩個以上角度都看到為 false。
4. 各角度對規模、可否回頭、要不要人拍板、清不清楚、改錯貴不貴的判斷不一致時，照最保守的（風險較高、較需要人決定）合併，寫進 sizeWhy。
5. 不新增各角度都沒提過的內容，不自己補查。${schemaTail(schema)}`;
}

// 詳細掃描的第 2 次呼叫（T-015 R1b）：how／why 只從程式撈好的紀錄回答；和舊決策衝突的地方交給第 3 步一定要問
export function howWhyPrompt(run, history, schema, { recall } = {}) {
  const c = run.steps.classify.out, s = run.steps.scan.out || {};
  return `［步驟 2／how／why］詳細掃描的第 2 次呼叫。你在目標專案的根目錄，只能讀、不能改。這一步寫「現在怎麼運作」與「為什麼長這樣」，並找出這次需求和過去決策相衝突的地方。

${ticketBlock(run)}

需求條目：
${json(c.requirements)}

影響分析（上一次呼叫的結果）：
${json({ impacts: s.impacts, paths: s.paths, facts: s.facts })}

程式撈好的路徑歷史（每個路徑：引入它的 commit、最近 20 筆改動的訊息全文、提到它的舊 spec 的決策紀錄、CLAUDE.md 與 docs/adr 裡提到它的行）：
${block('HISTORY', history)}

要做的事：
1. how：每個受影響的區塊寫一段，照「從哪裡進來 → 怎麼跑 → 讀寫哪些資料或狀態 → 不明顯的地方」寫。每個說法都讀過程式並附 file:line；讀不到程式的寫「推測」。
2. why：只從上面的紀錄與程式裡的註解回答，不靠記憶或常識推想。每條一個理由，source 寫出處（commit SHA、file:line、舊 spec 的檔名與 D 編號，多個用「；」分隔）；kind 分 quote（作者原話：註解、commit 訊息、文件、舊 spec 寫的）和 inference（你的推論），推論不要假裝成原話。紀錄回答不了的寫進 whyUnknown，「沒人寫下為什麼」本身就是答案。
3. conflicts：這次的需求和紀錄裡的舊決策或舊設計理由相衝突的地方，逐條列出（舊決策照原文、出處、這次哪條需求推翻它、會推翻哪個部分）。after 寫改完後的新設計：照 decision 的句子改，沒變的字照抄，使用者會上下對照兩段看差在哪；merge 寫兼顧兩邊的融合做法，想不出合理的就空字串。recommend 照效果、成本、風險選你建議的那一版（after／keep／merge，分不出高下填 none），不要預設偏向這次的需求：舊決策的理由還成立、融合又不貴時就該建議 merge；recommendWhy 寫一句理由。這些會直接變成一定要問的題，不要漏；沒有衝突就回空陣列。${overridesBlock(recall)}${notesBlock(run, 'scan')}${schemaTail(schema)}`;
}

// CC-94：第 3、4 步不給工具，事實只來自第 2 步的掃描；缺的事實列 factGaps，程式退回第 2 步補掃（「［步驟 2／補掃］」）再接回
export const MAX_GAP_SCANS = 3;
const NO_READ34 = '你讀不到檔案、也不能執行指令：只根據下面的掃描結果與決策紀錄判斷，掃描結果就是事實。';
const FACT_GAP_RULE = '事實題（程式碼、設定、git 查得到的）不准問人：掃描結果有答案的照用；沒有答案、又非知道不可的，寫進 factGaps（q 寫一句讀程式就能回答的問題，why 寫卡住哪條需求或哪一題），程式會退回第 2 步只補掃這幾題再讓你重來。不要把讀程式就能回答的事寫成推測或拿去問人；factGaps 只列會改變題目或寫法的事實，沒有就空陣列。';
// 掃描結果的精簡版（給原本沒帶掃描的第 3、4 步提示詞）
function scanFacts(run) {
  const s = run.steps?.scan?.out || {};
  return `\n\n第 2 步的掃描結果（事實依據）：\n${json({ impacts: s.impacts || [], facts: s.facts || [], how: s.how || [], conflicts: s.conflicts || [], ...mustOf(s) })}`;
}
// 補掃過的缺口不准再列；用完次數時改標「待查證」
function gapsBlock(run) {
  const done = run.gapScanned || [];
  const out = (run.gapScans || 0) >= MAX_GAP_SCANS;
  if (!done.length && !out) return '';
  const lines = [];
  if (done.length) lines.push(`已經補掃過的事實題（答案已併進掃描結果，不准再列進 factGaps）：\n${done.map((q) => `- ${q}`).join('\n')}`);
  if (out) lines.push('補掃次數已用完：factGaps 回空陣列，缺的事實照你的推測寫，信心標「待查證」並寫怎麼查證。');
  return `\n\n${lines.join('\n')}`;
}

// 補掃（CC-94）：第 3、4 步列出的 factGaps，只讀檔回答這幾題，結果併回掃描結果
export function gapScanPrompt(run, gaps, schema) {
  const c = run.steps.classify.out || {};
  return `［步驟 2／補掃］後面的步驟讀不到檔，發現掃描結果缺了下面幾個事實。你在目標專案的根目錄，只能讀、不能改。只回答這幾題，不要重做整份掃描。

${ticketBlock(run)}

需求條目：
${json(c.requirements || [])}

要補的事實題（why＝卡住哪裡）：
${json(gaps)}

要做的事：
1. 每題讀程式查清楚，寫進 facts（q 照抄題目，answer 寫答案，evidence 寫 file:line 與搜了哪些關鍵字）；查不到就照實寫「在 X 裡沒找到」。
${ABSENCE}
2. 查的過程中發現新的影響（會碰到、要改的地方）寫進 impacts；沒有就空陣列。
${schemaTail(schema)}`;
}

// 第 3 步追問（T-015 R2）：依目前所有的答案，找出寫 spec 還需要人決定的事；直到 done
export function followupPrompt(run, schema, { recall } = {}) {
  const c = run.steps.classify.out, s = run.steps.scan.out || {};
  const asked = (run.questions || []).map((q) => `- ${q.id} ${String(q.question || '').trim()}`);
  const a = run.adjusting && !run.adjusting.full ? run.adjusting : null;
  return `［步驟 3／追問］一次問完的追問：要人決定的事都要在這一步問到完，寫草案之後不會再問人。${NO_READ34}

${ticketBlock(run)}

需求條目：
${json(c.requirements)}

掃描結果：
${json({ impacts: s.impacts, facts: s.facts, how: s.how, conflicts: s.conflicts, reversible: s.reversible })}${envBlock(run)}${a ? `\n\n這是第 ${a.n} 次調整已完成的 spec，調整內容（使用者原文）：\n${block('調整', a.text)}` : ''}

目前的決策紀錄（含每題的答案文字；已經定案，不要重問）：
${json((run.decisions || []).map((d) => ({ id: d.id, q: d.q, question: d.question, answer: d.text, by: d.by, basis: d.basis })))}

已經問過的題（不准重問，也不准換個說法再問）：
${asked.join('\n') || '（無）'}

要做的事：
1. 先在心裡把 spec 草案寫一遍：需求、驗收條件、不做什麼、舊行為基準線、切片、畫面。凡是寫到一半發現要人決定、而決策紀錄沒有答案的事，列成題。
2. 依剛才的答案帶出的後續問題：答案決定了做法、範圍或清單時，一起問它連帶的細節（例如定了擋法就問初始清單，定了排除哪些就問被排除的放哪）。
3. 這幾類最常漏，一定要檢查：
${MISSED}
4. ${FACT_GAP_RULE}判斷題 kind＝判斷，附選項、你的建議（照效果、成本、風險選最好的，理由寫進 recommendWhy；使用者過去的取捨傾向列在下面時一併參考）、選錯的代價；推測題 kind＝確認，選項寫成「對／不對，實際是…」。每題都要標問誰、會擋住哪條需求、選錯能不能輕易回頭；只有「可以回頭而且不擋」的題才填 default。
5. 寫 spec 不需要再問人任何事時（factGaps 也是空的），done＝true、questions 回空陣列；why 寫你檢查過哪些面向、為什麼問完了。還有題時 done＝false。${gapsBlock(run)}${recallBlock(recall)}${notesBlock(run, 'ask')}${schemaTail(schema)}`;
}

// 交叉審查的第二家補題（T-014 R6）：讀和主 AI 同樣的資料，只補這一輪漏掉、又要人決定的題
export function extraAskPrompt(run, roundQs, schema) {
  const c = run.steps.classify.out, s = run.steps.scan.out || {};
  const asked = (run.questions || []).map((q) => `- ${q.id} ${String(q.question || '').trim()}`);
  const a = run.adjusting && !run.adjusting.full ? run.adjusting : null;
  return `［步驟 3／補題］你是交叉審查的第二家 AI。另一家 AI 剛出完這一輪要問人的題，你讀同樣的資料，只補它漏掉、而且一定要人決定的題；它已經問到的、換個說法的，都不要再出。${NO_READ34}

${ticketBlock(run)}

需求條目：
${json(c.requirements)}

掃描結果：
${json({ impacts: s.impacts, facts: s.facts, how: s.how, conflicts: s.conflicts, reversible: s.reversible })}${envBlock(run)}${a ? `\n\n這是第 ${a.n} 次調整已完成的 spec，調整內容（使用者原文）：\n${block('調整', a.text)}` : ''}

目前的決策紀錄（已經定案，不要重問）：
${json((run.decisions || []).map((d) => ({ id: d.id, q: d.q, question: d.question, answer: d.text })))}

已經問過的題（不准重問，也不准換個說法再問）：
${asked.join('\n') || '（無）'}

另一家 AI 這一輪出的題（不准重問，也不准換個說法再問）：
${(roundQs || []).map((q) => `- ${String(q.question || '').trim()}`).join('\n') || '（這一輪沒有出題）'}

要做的事：
1. 先在心裡把 spec 寫一遍，找出寫到一半會卡住、決策紀錄沒有答案、上面也沒問到的事。
2. 這幾類最常漏，一定要檢查：
${MISSED}
3. ${FACT_GAP_RULE}判斷題 kind＝判斷，附選項、你的建議（照效果、成本、風險選最好的，理由寫進 recommendWhy；使用者過去的取捨傾向列在下面時一併參考）、選錯的代價；推測題 kind＝確認。每題都要標問誰、會擋住哪條需求、選錯能不能輕易回頭；只有「可以回頭而且不擋」的題才填 default。
4. 沒有漏掉的就回空陣列，不要為了問而問。${gapsBlock(run)}${schemaTail(schema)}`;
}

// 重審（T-027 R15、D2）：照判讀修訂時把 run.rebase.judge 的判讀結果附在調整內容後面，交給出題與修訂；
// 只在 run.adjusting.kind==='重審' 時輸出，一般調整回空字串＝提示詞和改動前逐字相同（AC15.2 快照）
function rebaseBlock(run) {
  const a = run.adjusting;
  if (a?.kind !== '重審') return '';
  const j = run.rebase?.judge || {}, r = a.rebase || {};
  const span = `${String(r.from || '').slice(0, 7)}..${String(r.to || '').slice(0, 7)}`;
  return `\n\n重審判讀（spec 凍結之後的 commit ${span} 逐條判讀的結果；判「需改」「已被取代」的條目、被推翻的決策與新衝突是這次要修的地方，判讀已經寫清楚、照著改就好的不要出題，只有要人決定的事才出題）：\n${block('重審判讀', json({ items: j.items || [], overturned: j.overturned || [], conflicts: j.conflicts || [] }))}`;
}

export function adjustAskPrompt(run, schema) {
  const a = run.adjusting;
  return `［步驟 3／依調整出題］這份 spec 已經定案寫出，使用者要調整它。${NO_READ34}這一步只判斷「照這次的調整修訂 spec 時，有哪些事要人決定」，列成題目；不要重寫 spec。

${ticketBlock(run)}

目前的 spec（第 ${a.n} 次調整前的版本）：
${block('SPEC', stripDigest(a.base.steps.spec?.markdown))}

這次的調整內容（使用者原文）：
${block('調整', a.text)}${rebaseBlock(run)}${scanFacts(run)}

已有的決策紀錄（已經定案，不要重問）：
${json(run.decisions || [])}

規則：
- 只問照這次調整修訂時，必須由人決定、而且 spec 和程式都查不到的事。${FACT_GAP_RULE}
- 判斷題 kind＝判斷，附選項、你的建議（照效果、成本、風險選最好的，理由寫進 recommendWhy；使用者過去的取捨傾向列在下面時一併參考）、選錯的代價；推測題 kind＝確認，背景寫你的推測與信心，選項寫成「對／不對，實際是…」的形式。
- 每題都要標：問誰、會擋住哪條需求（R 編號）、選錯能不能輕易回頭。只有「可以回頭而且不擋」的題才填 default。
- 只問需求層級的事；實作細節之後寫草案時自己決定。調整內容已經寫清楚、照著改就好的，回空陣列，不要為了問而問。之後還會依答案追問，這一輪先問出已經看得到的題。${gapsBlock(run)}${notesBlock(run, 'ask')}${schemaTail(schema)}`;
}

const DEPTH = {
  '清楚/便宜': '清楚＋改錯便宜：1–3 條 AC、1 個切片就好，其他區段可以只有一行；基準線只列真的會碰到的。程式碼照樣先寫會失敗的測試再實作。',
  '模糊/便宜': '模糊＋改錯便宜：原型先行。AC 用 kind＝原型確認，寫「做出最小、看得到的版本給對方看時要確認的事」；假設裡註明「原型確認類 AC 穩定後再補人工驗收的自動化（穩定＝同一功能被改到第 2、3 次，或上線一週沒被推翻）」。原型確認只管人要看的效果，程式碼照樣先寫會失敗的測試再實作。只判讀文字產出看不看得懂的（報告、文件、提示詞、log）不算人要看的效果，驗收寫成 AI 讀產出自驗、人可推翻，不寫「待人工確認」。',
  '清楚/貴': '清楚＋改錯很貴：先錄舊行為基準線、先寫會失敗的測試（驗收測試）再改；基準線要完整，每條附驗證方式。',
  '模糊/貴': '模糊又貴：切成小段，每段都能回頭（feature flag、新行為走新路徑）；不能回頭的部分只能照已確認的決策寫。程式碼一律先寫會失敗的測試再實作。',
};

// 基準 commit 的版號表（T-010 R2）：由 pipeline 用 git 讀好以參數傳進來（這個檔不呼叫 git）；表是空的就不輸出，提示詞和改動前相同
function versionsBlock(opts = {}) {
  const v = opts.versions || [];
  if (!v.length) return '';
  return `\n\n基準 commit 版號表（${opts.head || 'HEAD'}；程式讀 package.json／plugin.json 的 version。AC、基準線、影響地圖寫死的版號要和它一致，程式會檢查）：\n${v.map((x) => `- ${x.file}：${x.version}${x.name ? `（${x.name}）` : ''}${x.releaseOnly ? '（只由 release PR 升版：CI 的 version-guard 擋功能 PR 改它，不要寫升它版號的 AC）' : ''}`).join('\n')}`;
}
export function planPrompt(run, schema, opts = {}) {
  const c = run.steps.classify.out, s = run.steps.scan.out;
  const depth = DEPTH[`${s.clarity}/${s.costOfError}`] || '';
  return `［步驟 4／草案］把分析和決策組成一份可以審的計畫，之後會直接寫成 spec。${NO_READ34}不要重做整份分析。

${ticketBlock(run)}

分類：
${json({ restate: c.restate, requirements: c.requirements })}

掃描結果（規模 ${s.size}，${s.clarity}、改錯${s.costOfError}）：
${json({ impacts: s.impacts, tests: s.tests, ...mustOf(s), recentChanges: s.recentChanges, facts: s.facts, docsMismatch: s.docsMismatch, how: s.how, conflicts: s.conflicts })}

決策紀錄（程式已整理好，你只能引用 D 編號，不要改寫；「未確認」的要列進 assumptions）：
${json(run.decisions || [])}${versionsBlock(opts)}

規則：
- 驗收條件（AC）每條都要能用是／否判定，用 Given／When／Then。每條需求至少一條正向；M／L 規模再加邊界或失敗案例。編號 AC<需求號>.<序號>，例 R2 → AC2.1。
- 「不做什麼」一定要寫，每條附一句理由；決策裡決定不做的都要列進來。
- 舊行為基準線 B1…：影響地圖裡有接觸舊行為的地方，都要有對應的基準線，附 file:line 和驗證方式；每條另寫 guards（守護的檔案，Unity 場景／prefab 加物件路徑或元件）、baseRef（可量的比對基準，量不到寫基準 commit）、guardTests（會比對這些檔的既有測試；還沒有就空陣列），開發時改到 guards 的檔就重跑 guardTests。
- 全局觀與歷史：做法要對照整體架構文件（CLAUDE.md、docs/AI/INDEX.md 等），和既有架構一致；寫基準線前先對影響路徑跑 git log，弄清楚最近誰、為什麼改過這裡（掃描結果沒有的列進 factGaps）。
- 切片 S1…：垂直切片，一個可以獨立完成、獨立驗證的單位；列出涵蓋的 AC 和擋住關係。每條 AC 都要被某個切片涵蓋。高風險的地方寫隔離手段。
${MUST_USE}
${SLICE}
- 依情況調深淺：${depth}
- 每條 AC 建議一個測試名稱，開頭帶 AC 編號。
${FALSIFY}
${SCALE}
- spec 要能獨立成立：一個全新的開發對話只讀這份 spec（加上能讀程式碼）就能開工，不能依賴這次分析的對話內容。寫意圖和決策，不要把整段程式碼抄進來。
- 決策優先於掃描結果：某條決策（尤其是追問輪次的回答）推翻了掃描的前提（例如根因、要改的檔案、執行平台、用到的系統），被推翻的那部分分析一律作廢，重新查的事實列進 factGaps，補掃回來後重寫影響地圖、基準線和做法，不准沿用舊的結論再小修。
- assumptions 只能放 repo 裡查不到的事（企劃意圖、正式環境狀況、要人看過才知道的效果）。讀程式或資產檔就能確認的事（屬性在不在、尺寸多少、物件掛在哪、覆寫有沒有），不准寫成假設，不管信心標多少：掃描結果有答案的寫成事實並附 file:line，沒有的列進 factGaps。
- 套用到多個對象（多個場景、賽制、章節、平台、prefab）的需求，每個對象各自查證、各列一行，不准查一個就推到全部（例如只量了 5v5 就把尺寸套到 3v3、只看了第 1 章就說第 2 章也有）。
- 需求有畫面（UI、外觀、特效、場景物件）時，這些都要有著落：外觀（形狀、尺寸或比例、顏色）、放在哪裡（先打開場景／prefab 確認版面放得下）、標籤文字、誰看得到／誰能操作。程式查得到的（現有版面、尺寸）照掃描結果寫、掃描沒有的列進 factGaps；外觀、文字、擺哪照決策紀錄寫。
- 做法裡寫到的每個具體東西（屬性名、物件名、shader 參數、API、檔案）都要在掃描結果裡有證據，證據寫進影響地圖；掃描沒有的列進 factGaps。掃描查過、發現不成立，不准寫成低信心假設帶過：能改做法就改，不能就寫進 assumptions 標信心「低」，讓審查擋下來。
- 要真 claude、真外部服務、要登入的 AC，要寫前置條件和做不了時的退路（暫代證據＋轉人工實測）：例如「前置：本機 claude 已登入；做不了時先用假 claude 的測試輸出當暫代證據，再轉人工實測」。
- 升版類的 AC 寫版號檔的完整路徑，寫成「比基準 commit 的 x.y.z 新」或明確的目標版號；現在的版號以基準 commit 版號表為準，不要憑記憶寫。
- commitExample 用這個格式：「feat: <做了什麼> [${run.input.ticketId} AC1.1]」。
${NO_QUESTIONS}${gapsBlock(run)}${notesBlock(run, 'plan')}${schemaTail(schema)}`;
}

// 第 4 步企劃大綱（T-016 R1）：只寫給人看一眼抓重大失誤的東西；AC、切片的涵蓋與擋住關係留給第 5 步細分
export function outlinePrompt(run, schema, opts = {}) {
  const c = run.steps.classify.out, s = run.steps.scan.out;
  return `［步驟 4／大綱］把分析和決策組成一份企劃大綱，給人看一眼有沒有重大失誤；之後第 5 步會依這份大綱細分出每條 AC 與每個切片。${NO_READ34}不要重做整份分析。

${ticketBlock(run)}

分類：
${json({ restate: c.restate, goalRestated: c.goalRestated, requirements: c.requirements })}${run.goal?.text ? `\n\n更正過的目標（以這個為準）：${run.goal.text}` : ''}

掃描結果（規模 ${s.size}，${s.clarity}、改錯${s.costOfError}）：
${json({ impacts: s.impacts, tests: s.tests, ...mustOf(s), facts: s.facts, docsMismatch: s.docsMismatch, how: s.how, conflicts: s.conflicts })}

決策紀錄（程式已整理好，你只能引用 D 編號，不要改寫；「未確認」的要列進 assumptions）：
${json(run.decisions || [])}${versionsBlock(opts)}

規則：
- 只寫大綱：做法摘要、需求條目、不做什麼、影響範圍、主要風險、舊行為基準線、假設、切片清單。不要寫驗收條件（Given／When／Then、測試名稱），也不要寫切片涵蓋哪些 AC、擋住關係和隔離手段。
- 需求條目 R1…：一條只放一件事，涵蓋目標與需求原文，不多做也不漏做。
- 「不做什麼」一定要寫，每條附一句理由；決策裡決定不做的都要列進來。
- 影響範圍寫位置（file:line）、與舊行為的接觸面、風險；有接觸舊行為的地方都要有對應的基準線 B1…，附 file:line 和驗證方式；每條另寫 guards（守護的檔案，Unity 場景／prefab 加物件路徑或元件）、baseRef（可量的比對基準，量不到寫基準 commit）、guardTests（會比對這些檔的既有測試；還沒有就空陣列），開發時改到 guards 的檔就重跑 guardTests。
- 主要風險一條一句，寫會讓結果出錯或做不下去的事。
- 切片 S1…：只寫標題，陣列順序就是開發順序；垂直切片，一個可以獨立完成、獨立驗證的單位。一片只做一層（純邏輯與測試／路由與 API／UI 與畫面），預估超過 8 條 AC 的先拆開（這條優先於「垂直切片」，每片仍要能獨立驗證）。
- 決策紀錄選了拆成必要版＋加強版時，需求條目和切片只放必要版，加強版的需求列進「不做什麼」並註明另開 ticket。
- acEstimate：估第 5 步要寫幾條 AC。每條需求一條正向，M／L 規模再加一條邊界或失敗，真的要分開驗的才多算；拆版時只算必要版。照需求實際要驗的事估，不要湊數。
- 決策優先於掃描結果：某條決策推翻了掃描的前提，被推翻的那部分分析一律作廢，要重新查的事實列進 factGaps。
- assumptions 只能放 repo 裡查不到的事；讀程式或資產檔就能確認的事，掃描結果有答案的寫成事實，沒有的列進 factGaps。
${NO_QUESTIONS}${gapsBlock(run)}${notesBlock(run, 'plan')}${schemaTail(schema)}`;
}

// 大綱的自我審查清單（T-016 R1）：判準在需求層級——照這份大綱細分下去，需求方拿到的結果會不會走偏
export const OUTLINE_CHECKLIST = [
  '目標與需求：需求條目涵蓋目標重述與需求原文，沒有多做或漏做嗎？',
  '決策落實：每條決策都反映在做法、需求條目或不做什麼裡嗎？照大綱做出來的結果會不會和某條決策不符？',
  '不做什麼：決策裡決定不做的、以及容易被順手做的事，都列了並附理由嗎？',
  '舊行為基準線：影響範圍碰到舊行為的地方，都有基準線和驗證方式嗎？',
  '主要風險：會讓結果出錯或做不下去的風險都寫出來了嗎？',
  '切片：切片順序照依賴排，每條需求都有切片會做到嗎？',
  '推測：低信心的推測有標出來、沒有被當成事實照做嗎？讀檔就能確認的事有沒有被寫成假設？',
];

export function outlineReviewPrompt(run, outlineMd, schema, opts = {}) {
  return `［步驟 4／自我審查］你是負責細分規格的「全新對話」，手上只有下面這份企劃大綱、決策紀錄和第 2 步的掃描結果，讀不到檔。要人決定的事已經在前面問完了，這一步不問人。大綱不寫驗收條件與切片細節，不要把「沒有 AC」當成問題。

${block('OUTLINE', outlineMd)}

決策紀錄：
${json(run.decisions || [])}${scanFacts(run)}${versionsBlock(opts)}

要做的事：
1. 照審查清單逐項判定（item 照抄清單文字），判準在需求層級：照這份大綱細分下去，需求方拿到的結果會不會走偏。沒過的 note 寫出問題在哪：
${OUTLINE_CHECKLIST.map((t, i) => `   ${i + 1}. ${t}`).join('\n')}
2. fixes：會讓細分或開發做錯、卡住的問題，連同你決定的做法一起寫（suggestion 寫做法，修訂步驟會直接寫進大綱）。讀程式碼就能確認、掃描結果又沒有答案的事，列進 factGaps（程式會退回第 2 步補掃，補完照新事實修訂大綱再審）。
3. escapes（漏問）：只有同時符合三件事才算——不能回頭、會改變需求方拿到的結果、決策紀錄沒有答案。每件寫你的建議，以及它應該在哪一步、哪一類被問到。理想上是空陣列；不符合三件事的都寫進 fixes。${ESCAPE_ONLY}
不要挑文字風格；只報會讓結果做錯或卡住的事。沒有就回空陣列。${gapsBlock(run)}${schemaTail(schema)}`;
}

// 第 3 步之後不再自己出題（T-015 D3、D12）：草案、依調整修訂、修訂共用；要人決定的事由程式退回第 3 步補問
const NO_QUESTIONS = `- 要人決定的事已經在一次問完問完了，這一步不出題。實作細節（命名、格式的欄位與值域、內部結構、工具怎麼寫、測試寫法、證據放哪）由你照專案慣例決定並寫清楚，不要寫成待確認；決策紀錄真的沒有答案、又不能回頭的事，照你的建議寫並列進 assumptions，標信心「低」（程式會退回第 3 步問人，答案會出現在決策紀錄）。`;
// 審查：要人決定的事只能走 escapes（程式退回第 3 步補問），fixes 只放審查自己能決定的做法
const ESCAPE_ONLY = '要人決定、決策紀錄又沒有答案的事一律寫進 escapes（程式會退回第 3 步問人），不准寫進 fixes 再標「未確認」「我的決定」。';
// 第 5 步讀不到檔：讀程式就能確認的推測標「待查證」（開工時查證，不問人）；「低」只留給要人決定或確認的事
const TO_VERIFY = '- 讀程式就能確認、但這一步讀不到檔的推測（函式名、欄位、行號、物件掛在哪）寫進 assumptions，信心標「待查證」，text 寫推測內容、怎麼查證（開工時讀哪個檔、找什麼）、不成立時怎麼做；不要標「低」。「低」只給 repo 查不到、要人決定或確認的事（企劃意圖、正式環境狀況、要人看過才知道的效果）。';
// 修訂：漏問與低信心假設先看決策紀錄有沒有答案（第 3 步補問過）
const ESCAPE_REVISE = '- escapes（漏問）與信心「低」的假設：決策紀錄裡有答案的（第 3 步補問過），照答案寫進 spec 並引用 D 編號，對應的低信心假設改寫成照決策的內容（信心不再是低）或刪掉；決策紀錄沒有答案的，照建議寫進 spec，同時在 assumptions 列一條「漏問：…（照建議寫，未確認）」，信心標「低」。';

// 調整（T-016 R8、D15）：以原定稿 spec＋調整內容產出新的企劃大綱；AC 與切片細節由第 5 步以原 spec＋新大綱細分
export function adjustPlanPrompt(run, schema, opts = {}) {
  const a = run.adjusting;
  return `［步驟 4／依調整修訂］這份 spec 已經定案寫出，使用者提出調整。以原本的 spec 為底，依調整內容與決策紀錄寫出調整後的企劃大綱（做法摘要、需求條目、不做什麼、影響範圍、主要風險、舊行為基準線、假設、切片清單）。之後第 5 步會以原 spec＋這份大綱細分出 AC 與切片。${NO_READ34}不要重做整份分析。

${ticketBlock(run)}

原本的 spec：
${json(a.base.steps.spec?.out)}

這次的調整內容（使用者原文，優先於原 spec）：
${block('調整', a.text)}${rebaseBlock(run)}${scanFacts(run)}

決策紀錄（包含這次調整剛回答的題；只能引用 D 編號，不要改寫；「未確認」的要列進 assumptions）：
${json(run.decisions || [])}${versionsBlock(opts)}

規則：
- 只寫大綱：不要寫驗收條件（Given／When／Then、測試名稱），也不要寫切片涵蓋哪些 AC、擋住關係和隔離手段。
- 只改調整內容與新決策碰到的地方，其他照原 spec 保留，不要順手改寫。
- 編號盡量沿用（需求、基準線、切片）；新增的接在後面，不要重新編號。切片陣列順序就是開發順序。新增或改動的切片一片只做一層（純邏輯與測試／路由與 API／UI 與畫面），預估超過 8 條 AC 的先拆開。
- 調整推翻了原 spec 的前提（例如做法、要改的檔案）時，被推翻的那部分要重新查的事實列進 factGaps，補掃回來後重寫影響範圍、基準線和做法。
- assumptions 只能放 repo 裡查不到的事；讀程式或資產檔就能確認的事，掃描結果有答案的寫成事實並附 file:line，沒有的列進 factGaps。
- 全局觀與歷史：做法要對照整體架構文件（CLAUDE.md、docs/AI/INDEX.md 等），和既有架構一致；寫基準線前先對影響路徑跑 git log，弄清楚最近誰、為什麼改過這裡（掃描結果沒有的列進 factGaps）。
- 其他規則和大綱相同：「不做什麼」附理由、接觸舊行為的地方有基準線。
${NO_QUESTIONS}${gapsBlock(run)}${notesBlock(run, 'plan')}${schemaTail(schema)}`;
}

// 自我審查清單（T-015 R5）：判準在需求層級——照 spec 做出來，需求方拿到的結果對不對、判不判定得了；
// 實作層級的漏洞與矛盾由審查直接決定做法寫進 fixes，不問人
export const CHECKLIST = [
  '驗收條件：每條 AC 照 Given／When／Then，判定得出需求方拿到的結果對不對嗎？判定不了（沒有可觀察的結果、條件互相矛盾）就是問題（S 規模或原型先行可以只有正向）',
  '失敗情況：每條 AC 寫得出看到什麼就代表沒做到，而且開工時（基準 commit 上）會是紅的嗎？開工前就已經成立、要靠別的切片的工作才成立、只把需求重講一遍的 AC，都是問題',
  '決策落實：每條決策都反映在 AC、做法或不做什麼裡嗎？照 spec 做出來的結果會不會和某條決策不符？',
  '不做什麼：決策裡決定不做的、以及容易被順手做的事，都列了並附理由嗎？',
  '舊行為基準線：影響地圖碰到舊行為的地方，都有基準線和抓得到改壞的驗證方式嗎？',
  '高風險隔離：不能回頭的改動有隔離手段（新路徑、開關、可以回退）嗎？',
  '推測：低信心的推測有標出來、沒有被當成事實照做嗎？讀程式就能確認、這一步又讀不到檔的推測，有標「待查證」並寫查證方式與不成立時的做法，而不是標「低」嗎？',
  '畫面：有畫面的需求，外觀、位置、文字、誰看得到／能操作都對得到決策或現有版面嗎？',
  '實測前置與退路：要真 claude、真外部服務或要登入的 AC，有寫前置條件和做不了時的退路（暫代證據＋轉人工實測）嗎？',
  '規模：每個切片只做一層（純邏輯與測試／路由與 API／UI 與畫面）嗎？（AC 總數與每片條數由程式檢查，這裡不判）',
];

// opts.title 換開頭（第 5 步用「［步驟 5／自我審查］」）；opts.notes 帶哪一步的補充（T-016 R5：第 5 步帶 spec 的補充，不符時列成 fix）
// T-020：第 5 步（opts.notes==='spec'）多兩條規則——fix 分 blocker／minor（只有 blocker 讓這一輪沒過）、不准針對掃描產物段落；第 4 步逐字不變
// T-022 D5：整輪沒過時 minor 和 blocker 一起交給修訂
// T-024 R2：第 5 步審查只列 blocker（小地方已在補細節修過）；仍回 minor 時只列成 💡、不交修訂
const SEVERITY_RULE = '\n   - 每條標 severity。只列會讓開發做錯或卡住的問題（blocker），盡量一次列完；措辭、補充說明這類小地方已經在補細節修過，不要再列。拿不定時問自己：開發照現在的寫法做，結果會錯嗎？不會就不要列。\n   - 清單有項目沒過時，必須在 fixes 列對應的 blocker。';
// T-022 R6：第 2 輪起附前幾輪列過的修正（opts.prior），同一件事不重報
// T-024 R4（取代 T-022 R6 的整份重審＋不准重報）：第 2 輪起只審上一輪的 blocker 修好沒、這次改到的條目
const PRIOR_RULE = '\n   - 只准報上一輪 blocker 沒修好的，和改到的條目本身有錯或和其他條目矛盾的；沒改到的條目不准再列。again：上一輪的 blocker 沒修好時寫「第 N 輪：理由」，其他寫空字串。';
// touched 是陣列＝第 2 輪起（第 1 輪傳 null，整份審）
const priorBlock = (prior, touched) => (Array.isArray(touched) ? `\n\n上一輪的 blocker（已交給修訂處理過）：\n${Array.isArray(prior) && prior.length ? json(prior) : '（無，上一輪只有程式檢查沒過）'}\n\n這次改到的條目：${(touched.length ? touched : ['（無）']).join('、')}` : '');
// T-020 R3：第 5 步的審查與修訂不給工具，提示詞不要求讀檔
const NO_READ = '你讀不到程式碼：spec 裡的 file:line 與掃描段落已在前面查證過，當成事實；只有它們彼此矛盾時才列 fix';
const SCAN_RULE = '\n4. 「收件、現在怎麼運作、為什麼長這樣、和舊決策的衝突、結構事實、專案管線連帶、測試可行性、相關測試、文件和程式不一致」是前面步驟的掃描產物，只當現況參考，不准列 fix（修訂改不到它們）。';
// CC-66：第 1 輪另跑一次換角度的邊界審查（opts.edge），補主審查照清單走時容易漏的實際輸入
const EDGE_RULE = '\n\n這次換角度審：不必照清單逐項走（checklist 全部填 pass），專找照 spec 做出來、碰到真實輸入會做錯的地方——格式變體、系統或工具自動插入的資料（例：斜線指令、meta、工具結果寫進紀錄的訊息）、空值與極端值、舊版留下的資料、中斷後重來、跨平台差異。每條只列 blocker。';
export function reviewPrompt(run, draftMd, schema, opts = {}) {
  const notes = opts.notes ? notesBlock(run, opts.notes) : '';
  const s5 = opts.notes === 'spec';
  return `${opts.title || '［步驟 4／自我審查］'}你是負責開發的「全新對話」，手上只有下面這份 spec 草案（含決策紀錄）${s5 ? '' : '和第 2 步的掃描結果（讀不到檔）'}。要人決定的事已經在前面問完了，這一步不問人。

${block('SPEC', draftMd)}${s5 ? '' : scanFacts(run)}${versionsBlock(opts)}${notes}${s5 ? priorBlock(opts.prior, opts.touched) : ''}${opts.edge ? EDGE_RULE : ''}

要做的事：
1. 照審查清單逐項判定（item 照抄清單文字），判準在需求層級：照 spec 做出來，需求方拿到的結果對不對、判不判定得了。沒過的 note 寫出問題在哪：
${CHECKLIST.map((t, i) => `   ${i + 1}. ${t}`).join('\n')}
2. fixes：會讓開發做錯或卡住的問題，連同你決定的做法一起寫（suggestion 寫做法，修訂步驟會直接寫進 spec）。包括：
   - 實作層級沒寫清楚或互相矛盾的地方（命名、格式、內部結構、測試寫法、工具行為）：照專案慣例自己決定，不要拿來問人。
   - ${s5 ? `${NO_READ}。` : '讀程式碼就能確認、掃描結果又沒有答案的事（含寫到的屬性名、物件、API 對不上），列進 factGaps，不要猜。'}
   - 套用到多個對象的需求，抽查每個對象（不只第一個）是不是真的符合 spec 寫的條件。
   - 照 spec 的做法會破壞某條舊行為基準線的，寫出要怎麼避免。${notes ? '\n   - spec 和上面的使用者補充不符的地方，一律列成 fix（補充優先）。' : ''}${s5 ? SEVERITY_RULE : ''}${s5 && Array.isArray(opts.touched) ? PRIOR_RULE : ''}
3. escapes（漏問）：只有同時符合三件事才算——不能回頭、會改變需求方拿到的結果、決策紀錄沒有答案。每件寫你的建議，以及它應該在哪一步、哪一類被問到（步驟 2 掃描或步驟 3 追問；開發環境前提、範圍清單、現有例外、畫面、商業規則…）。這代表前面的步驟有漏，理想上是空陣列；不符合三件事的都寫進 fixes。${ESCAPE_ONLY}${s5 ? SCAN_RULE : ''}
${s5 ? '不要挑文字風格；只列會讓開發做錯或卡住的問題（blocker），盡量一次列完。' : '不要挑文字風格；只報會讓開發做錯或卡住的事。'}沒有就回空陣列。${schemaTail(schema)}`;
}

// 第 5 步細分（T-016 R2）：依企劃大綱、決策紀錄、掃描結果與補充細分出每條 AC 與每個切片（完整 PLAN）；調整時另帶原定稿 spec
export function detailPrompt(run, schema, opts = {}) {
  const c = run.steps.classify.out, s = run.steps.scan.out || {};
  const depth = DEPTH[`${s.clarity}/${s.costOfError}`] || '';
  const a = run.adjusting;
  return `［步驟 5／細分］依下面這份已經給人看過的企劃大綱，細分出完整的 spec：每條驗收條件（Given／When／Then、測試名稱）和每個切片（涵蓋的 AC、擋住關係、隔離手段）。你不能讀檔：只用下面的大綱、掃描結果與決策紀錄；掃描沒寫到的細節（行號、函式名、欄位）標「推測」，不要自己編。不要重做整份分析，也不要推翻大綱的方向。

${ticketBlock(run)}

分類：
${json({ restate: c.restate, requirements: c.requirements })}

企劃大綱（第 4 步，已給人看過；下方有補充時，補充優先於大綱）：
${json(opts.outline || run.steps.plan.out)}

掃描結果（規模 ${s.size}，${s.clarity}、改錯${s.costOfError}）：
${json({ impacts: s.impacts, tests: s.tests, ...mustOf(s), facts: s.facts, docsMismatch: s.docsMismatch, how: s.how, conflicts: s.conflicts })}

決策紀錄（程式已整理好，你只能引用 D 編號，不要改寫；「未確認」的要列進 assumptions）：
${json(run.decisions || [])}${a ? `\n\n原本的定稿 spec（第 ${a.n} 次調整前；編號盡量沿用，只改調整碰到的地方）：\n${json(a.base.steps.spec?.out)}` : ''}${versionsBlock(opts)}

規則：
- 需求、不做什麼、基準線、切片的標題與順序照大綱；大綱的 assumptions 一起帶進來。影響地圖照大綱的影響範圍寫，每列補上需求編號與證據（file:line）。
- 驗收條件（AC）每條都要能用是／否判定，用 Given／When／Then。每條需求至少一條正向；M／L 規模再加邊界或失敗案例。編號 AC<需求號>.<序號>，例 R2 → AC2.1。
- 每條 AC 建議一個測試名稱，開頭帶 AC 編號。
${FALSIFY}
${SCALE}${acTarget(run, opts) ? `\n- 大綱估這份約 ${acTarget(run, opts)} 條 AC，照這個量寫；明顯多出來時，先合併重複驗同一件事的 AC。` : ''}
- 切片列出涵蓋的 AC 和擋住關係；每條 AC 都要被某個切片涵蓋。高風險的地方寫隔離手段。
${MUST_USE}
${SLICE}大綱的切片超過這個大小時，照同樣的標題加上「（1）」「（2）」拆開。
- 依情況調深淺：${depth}
- spec 要能獨立成立：一個全新的開發對話只讀這份 spec（加上能讀程式碼）就能開工。
${TO_VERIFY}
- 要真 claude、真外部服務、要登入的 AC，要寫前置條件和做不了時的退路（暫代證據＋轉人工實測）。
- 升版類的 AC 寫版號檔的完整路徑，現在的版號以基準 commit 版號表為準，不要憑記憶寫。
- commitExample 用這個格式：「feat: <做了什麼> [${run.input.ticketId} AC1.1]」。
${NO_QUESTIONS}${notesBlock(run, 'spec')}${schemaTail(schema)}`;
}

// 依自我審查修訂（第 4 步）。opts.title 換開頭；opts.notes 帶哪一步的補充（預設 plan）。第 5 步的修訂改用 patchPrompt（T-022）
export function revisePrompt(run, draft, review, lint, schema, opts = {}) {
  const rv = review || {};
  const arr = (a) => (Array.isArray(a) ? a : []);
  // opts.outline（T-016）：修訂的是第 4 步的企劃大綱，不寫 AC 與切片細節
  const what = opts.outline ? '企劃大綱' : 'spec 草案';
  return `${opts.title || '［步驟 4／修訂］'}依自我審查的結果修訂${what}，回傳修訂後的完整版本（同一個結構）。

原本的草案：
${json(draft)}

審查結果：
${json({ fixes: arr(rv.fixes), escapes: arr(rv.escapes), ...(arr(rv.gaps).length ? { gaps: rv.gaps } : {}), checklist: arr(rv.checklist).filter((c) => !c.pass) })}

程式檢查沒過的項目：
${json(arr(lint).filter((l) => !l.ok))}

決策紀錄（只能引用 D 編號，「未確認」的列進 assumptions）：
${json(run.decisions || [])}${scanFacts(run)}${versionsBlock(opts)}

規則：
- fixes：照 suggestion 寫進對應的 AC、做法、基準線或影響地圖。
${ESCAPE_REVISE}
- 只改審查結果、程式檢查和決策碰到的地方，其他照草案保留，不要順手改寫或加新內容；編號盡量沿用，新增的接在後面。
- assumptions 只能放 repo 裡查不到的事（企劃意圖、正式環境狀況、要人看過才知道的效果）。讀程式或資產檔就能確認的事（屬性在不在、尺寸多少、物件掛在哪、覆寫有沒有），不准寫成假設，不管信心標多少：掃描結果有答案的寫成事實並附 file:line；沒有的寫進 assumptions，信心標「待查證」並寫怎麼查證、不成立時怎麼做。
- ${NO_READ34}
${opts.outline ? '- 其他規則和大綱相同：不寫驗收條件與切片細節、「不做什麼」附理由、接觸舊行為的地方有基準線、切片順序就是開發順序。' : '- 其他規則和草案相同：AC 能用是／否判定、每條 AC 都被切片涵蓋、「不做什麼」附理由、接觸舊行為的地方有基準線。'}
${NO_QUESTIONS}${notesBlock(run, opts.notes || 'plan')}${schemaTail(schema)}`;
}

// 改動清單的回法（T-022 R1）：修訂與編號修補共用
const PATCH_RULES = `- 只回要改的條目，不要重抄整份：程式會把你回的條目合併回草案，沒提到的條目原樣保留。
- 要改的條目整條重寫（同一個編號整條取代）；新增的條目用新編號接在後面（不做什麼、影響地圖、假設新增時 id 寫空字串）。沒有要改的段落回空陣列；title、summary、commitExample 不改就回空字串。
- 要刪的條目列在 removed，reason 寫為什麼刪；沒寫理由的不會刪。刪掉或新增 AC 時，涵蓋它的切片要一起改，AC 編號要對得上需求。`;
const tempIdsNote = '（不做什麼、影響地圖、假設的 X／M／H 編號是程式加的暫時編號，只用來指定要改哪一條）';

// 第 5 步編號修補（T-022 R3）：修訂合併後編號對不上時呼叫一次，只修 problems 列的編號，回改動清單；不給工具
export function fixIdsPrompt(run, draft, problems, schema, opts = {}) {
  return `［步驟 5／編號修補］下面這份 spec 草案剛修訂完，程式對照編號時發現對不上。只修這些編號問題，只回要改的條目。

原本的草案${tempIdsNote}：
${json(draft)}

對不上的編號：
${(Array.isArray(problems) ? problems : []).map((p) => `- ${p}`).join('\n')}

決策紀錄（只能引用 D 編號）：
${json(run.decisions || [])}${versionsBlock(opts)}

規則：
${PATCH_RULES}
- 只修上面列的問題：補上缺的 AC、改正 AC 的需求編號、讓切片涵蓋每條 AC、拿掉或改正切片與影響地圖引用的不存在編號。其他內容照原樣，不要順手改寫。
- ${NO_READ}。
${NO_QUESTIONS}${schemaTail(schema)}`;
}

// 第 5 步補細節（T-024 R1）：細分後、第 1 輪審查前跑一次，只回改動清單；不准刪、不准改方向，不給工具
export function polishPrompt(run, draft, schema, opts = {}) {
  return `［步驟 5／補細節］下面這份 spec 草案剛細分完，接著會做會不會做錯的審查。審查前先把小地方補好，只回要改的條目。

原本的草案${tempIdsNote}：
${json(draft)}

決策紀錄（只能引用 D 編號）：
${json(run.decisions || [])}${versionsBlock(opts)}

要補的小地方：
- 函式、檔案、欄位的名稱與放哪裡沒寫清楚的，照專案慣例定下來。
- 回傳值、資料的形狀（欄位、型別、格式）沒寫的，寫清楚。
- 同一個東西前後用字、格式、時間格式不一致的，統一。
- Given／When／Then 讀起來有兩種解讀的，改成只有一種。
- 失敗情況（falsify）寫得含糊、看不出要觀察什麼的，改成具體的觀察結果。

規則：
${PATCH_RULES}
- 不准刪條目（removed 一律回空陣列），不准改方向：需求、決策、範圍、做法都照草案，只補細節。
- 沒有要補的就全部回空陣列、空字串。
- ${NO_READ}。
${NO_QUESTIONS}${notesBlock(run, 'spec')}${schemaTail(schema)}`;
}

// 第 5 步修訂（T-022 R1）：只回改動清單（schema PATCH），draft 是帶暫時編號的 spec（patch.js 的 withTempIds）；不給工具（T-020 R3）
// 第 5 步修訂每一輪都帶的硬限制（不論這輪沒過的是哪一條）：只看到單一條沒過時，修訂會在「拆出邊界 AC → 超過上限 → 併回去 → 缺邊界」之間來回
// 總數只在程式檢查已判超過時才帶（CC-100），沒超過時只提醒新增 AC 先合併重複的；
// 有大綱估的條數就拿它當目標、不寫上限數字（T-020 告訴修訂「超過 37 條」，結果停在 39／40，貼齊上限）；程式檢查的規模列也不送（note 帶上限）
const isScaleItem = (l) => String(l?.item || '').startsWith('AC 總數在規模上限內');
function hardLimits(draft, lint, size = 'M', target = 0) {
  const n = Array.isArray(draft?.acceptance) ? draft.acceptance.length : 0, max = AC_LIMIT[size] || AC_LIMIT.M;
  const over = (Array.isArray(lint) ? lint : []).some((l) => !l.ok && isScaleItem(l));
  const merge = '這次修訂要合併重複驗同一件事的 AC，或把次要需求移到「不做什麼」（註明另開 ticket）';
  const total = !over ? '' : target
    ? `AC 草案現在 ${n} 條，程式檢查判定太多；大綱估這份約 ${target} 條，${merge}，往約 ${target} 條收；`
    : `AC 草案現在 ${n} 條，超過 ${size} 規模上限 ${max} 條，${merge}，降到 ${max} 條以內；`;
  return `- 硬限制（程式每一輪都會檢查，改完要同時守住）：${total}每條需求至少一條「正向」AC 和一條「邊界」或「失敗」AC（S 規模、全部原型確認除外），邊界情境不要併進正向 AC；每個切片最多 ${SLICE_AC_MAX} 條 AC。要新增 AC 時，同一次修訂裡先合併其他需求內重複驗同一件事的 AC，不要只顧眼前這條。`;
}

export function patchPrompt(run, draft, review, lint, schema, opts = {}) {
  const rv = review || {};
  const arr = (a) => (Array.isArray(a) ? a : []);
  // CC-107：lintOnly＝第 1 輪審查前只修程式檢查（不帶審查結果）
  const headLine = opts.lintOnly ? '［步驟 5／檢查修補］第 1 輪審查前，先修掉程式檢查沒過的項目。只回要改的條目。' : '［步驟 5／修訂］依自我審查的結果修訂 spec 草案。只回要改的條目。';
  const rvBlock = opts.lintOnly ? '' : `審查結果：
${json({ fixes: arr(rv.fixes), escapes: arr(rv.escapes), checklist: arr(rv.checklist).filter((c) => !c.pass) })}

`;
  return `${headLine}

原本的草案${tempIdsNote}：
${json(draft)}

${rvBlock}程式檢查沒過的項目：
${json(arr(lint).filter((l) => !l.ok && !(acTarget(run, opts) && isScaleItem(l))))}

決策紀錄（只能引用 D 編號，「未確認」的列進 assumptions）：
${json(run.decisions || [])}${versionsBlock(opts)}

規則：
${PATCH_RULES}
- fixes：照 suggestion 寫進對應的 AC、做法、基準線或影響地圖。
${ESCAPE_REVISE}
- 只改審查結果、程式檢查和決策碰到的地方，不要順手改寫或加新內容。
- ${NO_READ}（審查照這條判定）。修訂時不要新增要讀檔才能確認的內容，草案裡已寫成事實的照原樣保留。
${TO_VERIFY}
- 其他規則和草案相同：AC 能用是／否判定、每條 AC 都被切片涵蓋、「不做什麼」附理由、接觸舊行為的地方有基準線。
${hardLimits(draft, lint, opts.size, acTarget(run, opts))}
${NO_QUESTIONS}${notesBlock(run, 'spec')}${schemaTail(schema)}`;
}

// 重審判讀（T-027 R12）：spec 凍結之後的漂移 commit 標題與改到的檔（不帶 diff）、全部 commit 標題、spec 的需求／AC／基準線／影響地圖／決策、
// 程式偵測結果 → 逐條判讀。上限常數在 core/spec/rebase.js；影響地圖沒有編號，這裡依順序標 M1…（只給 AI 對照用）。不給工具
export function rebaseJudgePrompt(run, detect, schema) {
  const sp = run.steps?.spec?.out || {};
  const arr = (a) => (Array.isArray(a) ? a : []);
  const d = detect || {};
  const drift = arr(d.paths?.commits).map((c) => {
    const files = arr(c.files);
    return `- ${c.hash} ${c.title}\n  改到的檔：${files.slice(0, REBASE_FILES_MAX).join('、') || '（無）'}${files.length > REBASE_FILES_MAX ? `\n  …另有 ${files.length - REBASE_FILES_MAX} 個檔` : ''}`;
  }).join('\n');
  const titles = arr(d.all?.titles), hashes = arr(d.all?.hashes);
  const all = titles.slice(0, REBASE_TITLES_MAX).map((t, i) => `- ${hashes[i] || '???????'} ${t}`).join('\n');
  const rest = titles.length - REBASE_TITLES_MAX;
  const acIds = arr(sp.acceptance).map((a) => a.id).filter(Boolean);
  const specJson = {
    requirements: arr(sp.requirements).map(({ id, text }) => ({ id, text })),
    acceptance: arr(sp.acceptance).map(({ id, req, kind, given, when, then }) => ({ id, req, kind, given, when, then })),
    baseline: arr(sp.baseline).map(({ id, text, where }) => ({ id, text, where })),
    impactMap: arr(sp.impactMap).map(({ req, where, contact }, i) => ({ id: `M${i + 1}`, req, where, contact })),
  };
  const decisions = arr(run.decisions).map(({ id, question, choice, text }) => ({ id, question, choice, text }));
  const baseline = arr(d.baseline).map((b) => `- ${b.id}（${b.where}）：${b.status}`).join('\n');
  const versions = arr(d.versions).map((v) => `- ${v.id}：${v.file} spec 寫 ${v.wrote}、HEAD 是 ${v.head}（${v.level}）`).join('\n');
  return `［步驟 6／重審判讀］這份 spec 凍結之後專案又有 commit。你只判斷這些 commit 讓 spec 的哪些條目過期，不修訂 spec、不出題。你拿到的只有 commit 標題和改到的檔名，沒有內容差異：看不出影響的條目判「不受影響」，不要猜。

${ticketBlock(run)}

spec（基準 ${String(d.base || '').slice(0, 7) || '—'} → 目前 HEAD ${String(d.head || '').slice(0, 7) || '—'}）：
${json(specJson)}

決策紀錄：
${json(decisions)}

影響路徑底下的漂移 commit（${d.paths?.count ?? 0} 筆）：
${drift || '（無）'}

基準之後全部 commit 的標題（${d.all?.count ?? 0} 筆，新到舊；用來抓影響路徑以外的間接衝突）：
${all || '（無）'}${rest > 0 ? `\n…另有 ${rest} 筆` : ''}

程式偵測結果：
基準線（same＝內容沒變、changed＝內容變了、out-of-range＝行號超過檔尾、missing＝檔案不在了、skip＝沒有 file:line）：
${baseline || '（無）'}
版號和 HEAD 對不上的條目：
${versions || '（無）'}

AC 清單（items 一定要每條都有）：${acIds.join('、') || '（無）'}

規則：
- items：上面 AC 清單的每一條都要有一筆；受影響的 R、B 另外各列一筆。verdict 只能是「不受影響」「需改」「已被取代」：需改＝照現在的寫法開發會做錯；已被取代＝這件事已經被別的 commit 做掉或改成別的做法。
- commits：只能填上面清單裡的 7 碼 hash；判「需改」「已被取代」要附證據 commit。
- overturned：漂移 commit 推翻了哪個已定決策（D 編號）；沒有就空陣列。
- conflicts：spec 沒寫到、但這些 commit 帶來的新衝突；沒有就空陣列。
- reason 用一兩句白話寫為什麼。${schema ? schemaTail(schema) : ''}`;
}
