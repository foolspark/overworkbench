// v2/core/spec/flow/schemas.js — 每個 AI 步驟的結構化輸出（傳給 claude --json-schema，也附在提示詞裡當退路）
import { QUESTION } from '../../brief.js';
const str = (description) => ({ type: 'string', ...(description ? { description } : {}) });
const arr = (items, description) => ({ type: 'array', items, ...(description ? { description } : {}) });
const obj = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required });
const level = (description) => ({ type: 'string', enum: ['高', '中', '低'], ...(description ? { description } : {}) });

export const CLASSIFY = obj({
  title: str('20 字內的標題，會用在檔名'),
  restate: str('一句話重述需求，不加油添醋'),
  goalRestated: str('目標重述：一句話寫出做完之後要達成什麼，給人確認方向有沒有理解錯'),
  type: { type: 'string', enum: ['bug', '新功能', '變更', '詢問', '重複', '混合'] },
  sizeGuess: { type: 'string', enum: ['S', 'M', 'L'], description: '只看文字的初判' },
  requirements: { ...arr(obj({ id: str('R1、R2…'), text: str(), type: str('bug／新功能／變更／效能…') })), minItems: 1 },
  unclear: arr(str(), '需求裡不確定、之後要確認的地方'),
  scanHints: arr(str(), '給快速掃描的搜尋線索：關鍵字、可能的模組、畫面名'),
});

export const SCAN = obj({
  impacts: arr(obj({
    req: str('R 編號'),
    area: { type: 'string', enum: ['模組', '資料', 'UI', '外部契約', '設定', '其他'] },
    where: str('file:line；沒讀到程式就寫「推測」'),
    finding: str('會碰到什麼、要改什麼'),
    contact: str('與舊行為的接觸面（改了可能壞掉的舊東西）；沒有就空字串'),
    risk: level(),
    confidence: level('有讀到程式＝高'),
  })),
  tests: arr(obj({
    where: str(), covers: str('涵蓋什麼'),
    guards: str('它實際比對的東西：列數、文案、整份檔案 diff、物件路徑、數值…，附 file:line'),
    breaksWhen: str('哪條需求改了哪個東西它就會紅；不會紅寫「不會紅」'),
  }), '相關的既有測試（含讀取或比對要改的檔、場景、prefab、字串 key、列舉值的測試）；沒有就空陣列'),
  // CC-102：結構事實、專案管線連帶、測試可行性；專案沒有這類東西就空陣列
  structure: arr(obj({
    where: str('資產或組件檔：file:line'),
    fact: str('實際層級：目標元件掛在哪個物件、和誰共用、導覽模式；或組件引用方向（誰引用誰）'),
    limits: str('對做法的限制：不能直接停用、不能從這邊引用、改了會連帶誰'),
  }), '要改的場景／prefab／組件定義實際讀到的結構；沒有就空陣列'),
  projectSync: arr(obj({
    trigger: str('新增或改了什麼（字串、資源、設定 key…）'),
    files: str('要一起同步的清單檔，附 file:line'),
    tool: str('要跑的工具與它會順手改到什麼；不用跑就空字串'),
    evidence: str('從哪裡看出來：守它的測試、上一份 spec、工具原始碼'),
  }), '專案管線連帶；沒有就空陣列'),
  testability: arr(obj({
    req: str('R 編號'),
    layer: str('打算用的測試層（單元／EditMode／PlayMode／原始碼斷言／整合…）'),
    precedent: str('既有測試裡同樣做法的先例 file:line；沒有就寫「無先例」'),
    how: str('沒有先例或建不出前提時的測法：改測試層、用原始碼斷言、要什麼夾具；有先例就空字串'),
  }), '每條需求的測試層能不能建出前提；沒有測試就空陣列'),
  recentChanges: arr(obj({ commit: str(), when: str(), files: str(), note: str('和這次需求的關係') }), '近期 git log 裡碰過相同地方的改動'),
  facts: arr(obj({ q: str('事實題'), answer: str(), evidence: str('file:line') }), '你自己查完的事實題（不准拿去問人）'),
  docsMismatch: arr(obj({ doc: str(), mismatch: str() }), '文件和程式不一致的地方（以程式為準）'),
  questions: arr(QUESTION), // 題目形狀在 core/brief.js（三段需求流程共用）
  reversible: obj({ answer: { type: 'string', enum: ['能', '不能', '部分'] }, why: str() }),
  needsDecision: obj({ answer: { type: 'boolean' }, why: str() }),
  clarity: { type: 'string', enum: ['清楚', '模糊'] },
  costOfError: { type: 'string', enum: ['便宜', '貴'] },
  size: { type: 'string', enum: ['S', 'M', 'L'] },
  sizeWhy: str('定案規模的理由'),
  paths: arr(str(), '這次需求會碰到的檔案或資料夾（相對專案根目錄，不帶行號）；程式會依這份清單撈 git 歷史與舊 spec 給下一次呼叫寫 how／why'),
});

// T-033：4 角度掃描的合併輸出：和 SCAN 同鍵，facts／impacts 項目多一個必填 singleAngle（只有一個角度看到＝true）；SCAN、GAPSCAN 不動
const withSingle = (a) => ({ ...a, items: { ...a.items, properties: { ...a.items.properties, singleAngle: { type: 'boolean', description: '只有一個角度看到＝true；兩個以上角度都看到＝false' } }, required: [...a.items.required, 'singleAngle'] } });
export const SCAN_MERGE = { ...SCAN, properties: { ...SCAN.properties, impacts: withSingle(SCAN.properties.impacts), facts: withSingle(SCAN.properties.facts) } };

// 詳細掃描的第 2 次呼叫（T-015 R1b）：how／why，只從程式撈好的紀錄回答
// 第 2 步結束前的事實查核：重驗掃描的說法，錯的由程式取代原文（題目的前提錯了連選項一起換）
export const FACTCHECK = obj({
  checks: arr(obj({
    target: { type: 'string', enum: ['fact', 'impact', 'question', 'test', 'structure', 'sync', 'testability'] },
    index: { type: 'integer', description: '在該陣列裡的 index' },
    claim: str('查的是哪個說法（照原文摘一句）'),
    verdict: { type: 'string', enum: ['對', '錯', '不確定'] },
    correct: str('錯或不確定時：查證後的正確內容，整句重寫、可以直接取代原文（fact 取代 answer、impact 取代 finding、question 取代 background、test 取代 guards、structure 取代 fact、sync 取代 files、testability 取代 precedent）；對就空字串'),
    evidence: str('file:line 與搜了哪些關鍵字、哪些檔案類型'),
    options: arr(obj({ key: str(), text: str(), recommended: { type: 'boolean' } }), 'target＝question、前提錯了、選項或推薦要跟著改時的完整新選項；不用改就空陣列'),
  })),
});

const WHY_RECORD = arr(obj({
  claim: str('一句話：為什麼長這樣'),
  source: str('出處：file:line（可寫範圍 file:10-20）、commit SHA 或 PR 號，多個用「；」分隔；commit 由程式用 git 查，不用自己找'),
  kind: { type: 'string', enum: ['quote', 'inference'], description: 'quote＝作者原話（註解、commit 訊息、文件寫的）；inference＝你的推論' },
}), '為什麼長這樣：每條一個理由，附出處；沒有就空陣列');
export const HOWWHY = obj({
  how: arr(obj({
    area: str('區塊名稱（模組、畫面或資料）'),
    text: str('從哪裡進來 → 怎麼跑 → 讀寫哪些資料或狀態 → 不明顯的地方；每個說法附 file:line，讀不到程式的標「推測」'),
  }), '每個受影響的區塊一段'),
  whyRecord: WHY_RECORD,
  whyUnknown: arr(str(), '紀錄答不了的事（找不到出處、要問當初的人）；沒有就空陣列'),
  conflicts: arr(obj({
    decision: str('紀錄裡的舊決策或舊設計理由（照原文）'),
    source: str('出處：舊 spec 檔名與 D 編號、commit、file:line'),
    req: str('這次推翻它的需求 R 編號'),
    change: str('這次要怎麼改、會推翻舊決策的哪個部分'),
    after: str('照這次需求改完後的新設計，用和 decision 相同的寫法與句型寫（沒變的字照抄），畫面會逐字比對兩者標出差異'),
    merge: str('兼顧舊決策與這次需求的融合做法，一句話；想不出合理的融合就空字串'),
    recommend: { type: 'string', enum: ['after', 'keep', 'merge', 'none'], description: '你建議哪一版：after＝照這次需求改、舊決策作廢；keep＝保留舊決策、需求配合調整；merge＝融合（merge 空字串時不能選）；none＝分不出高下' },
    recommendWhy: str('為什麼建議那一版：一句話，比較效果、成本、風險，並說舊決策當初的理由還成不成立'),
  }),'這次需求和紀錄裡的舊決策相衝突的地方；沒有就空陣列'),
});

// CC-94：第 3、4 步讀不到檔，只用掃描結果與決策紀錄；缺的事實列在 factGaps，程式退回第 2 步只補掃這幾題再接回
const FACT_GAPS = arr(obj({
  q: str('缺的事實：一句可以讀程式回答的問題'),
  why: str('為什麼需要它：卡住哪條需求、哪一題或哪一段'),
}), '掃描結果裡沒有、又非知道不可的事實；沒有就空陣列');

// 補掃（CC-94）：只回答 factGaps 那幾題，結果併回掃描結果
export const GAPSCAN = obj({ facts: SCAN.properties.facts, impacts: SCAN.properties.impacts });

// 第 3 步追問（T-015 R2）：依目前的答案再找要人決定的事
export const FOLLOWUP = obj({
  questions: arr(QUESTION),
  factGaps: FACT_GAPS,
  done: { type: 'boolean', description: 'true＝寫 spec 不需要再問人任何事（questions 必須是空的）' },
  why: str('檢查過哪些面向（需求、AC、不做什麼、基準線、切片、畫面、開發環境、範圍清單、現有例外），為什麼還要問或為什麼問完了'),
});

// 調整已完成的 spec 時，第 3 步依調整內容出題（題目格式同掃描）
export const ADJUST = obj({ questions: SCAN.properties.questions, factGaps: FACT_GAPS });

// 交叉審查的第二家補題（T-014 R6）：只回漏掉的題（題目格式同掃描）；沒有就空陣列
export const EXTRA_ASK = obj({ questions: SCAN.properties.questions, factGaps: FACT_GAPS });

const PLAN_FIELDS = {
  title: str('20 字內'),
  summary: str('打算怎麼做、為什麼：分 2～4 段，段與段之間空一行；或用「- 」條列'),
  requirements: arr(obj({ id: str('R1…'), text: str() })),
  acceptance: arr(obj({
    id: str('AC<需求號>.<序號>，例 AC2.1'),
    req: str('R 編號'),
    kind: { type: 'string', enum: ['正向', '原型確認'] },
    given: str(), when: str(), then: str('要能用是／否判定'),
    // 邊界與失敗情境寫成同一條 AC 底下的檢查點，不另開 AC（AC 條數只算要分開驗的事）
    checks: arr(obj({ kind: { type: 'string', enum: ['邊界', '失敗'] }, text: str('情境 → 預期結果，要能用是／否判定') }), '這條 AC 的邊界與失敗情境；S 規模、原型確認可以空陣列'),
    falsify: str('失敗情況：看到什麼結果就代表這條沒做到，以及為什麼開工時（基準 commit 上）它會是紅的；原型確認類寫人看了判定「不符」的樣子'),
    test: str('建議的測試名稱，開頭帶 AC 編號'),
  })),
  outOfScope: arr(obj({ text: str(), why: str() })),
  // CC-103：guards／baseRef／guardTests 是給機器用的欄位（改到 guards 的檔就跑 guardTests、驗收時比對 baseRef），舊 spec 沒有照常渲染
  baseline: arr(obj({
    id: str('B1…'), text: str('必須維持不變的舊行為'), where: str('file:line'), verify: str('怎麼驗證：既有測試／新增特性測試'),
    guards: arr(obj({ file: str('守護的檔案路徑（相對 repo 根目錄，不帶行號）'), object: str('Unity 場景／prefab 裡的物件路徑或元件（例 Canvas/LanPanel/Buttons 的 RectTransform）；一般程式檔寫函式或匯出名；都沒有就空字串') }), '這條基準線落在哪些檔與物件：改到這些檔就要重跑 guardTests'),
    baseRef: str('比對基準：可量的值（例「區網三鈕 342×124、y=90／-50／-190」、筆數、輸出字串），量不到就寫基準 commit'),
    guardTests: arr(str(), '會比對這些檔的既有測試名稱（測試檔路徑或測試名）；還沒有就空陣列，verify 寫要新增的特性測試'),
  })),
  impactMap: arr(obj({ req: str(), where: str(), contact: str(), risk: level(), evidence: str('file:line，或「推測（信心）」') })),
  slices: arr(obj({
    id: str('S1…'), title: str(),
    acs: arr(str(), '涵蓋的 AC 編號'),
    blockedBy: arr(str(), '要先完成的 S 編號'),
    isolation: str('高風險時的隔離手段（新路徑、開關、可回退）；不需要就空字串'),
  })),
  assumptions: arr(obj({ text: str(), confidence: { type: 'string', enum: ['高', '中', '低', '待查證'], description: '待查證＝讀程式就能確認、這一步讀不到檔的推測（開工時查證，不問人）；低＝repo 查不到、要人決定或確認的事' } })),
  commitExample: str('一筆示範 commit 訊息，結尾帶 [<編號> AC…]'),
};
// T-015：草案不再出題（PLAN 沒有 questions）；實作細節由草案自己決定
export const PLAN = obj(PLAN_FIELDS);

// 第 5 步修訂與編號修補只回改動（T-022 R1）：每段只放要新增或要改的條目，程式合併回原 spec，沒提到的原樣保留。
// 不做什麼、影響地圖、假設沒有編號，送審時程式加暫時編號 X／M／H（core/spec/flow/patch.js）
const withId = (o, p) => ({ ...o, items: { ...o.items, properties: { id: str(`照草案的 ${p} 編號；新增的寫空字串`), ...o.items.properties }, required: ['id', ...o.items.required] } });
const keep = (d) => str(`${d}；不改就空字串`);
export const PATCH = obj({
  title: keep('新標題'), summary: keep('新的做法摘要'), commitExample: keep('新的示範 commit 訊息'),
  requirements: PLAN_FIELDS.requirements, acceptance: PLAN_FIELDS.acceptance, baseline: PLAN_FIELDS.baseline, slices: PLAN_FIELDS.slices,
  outOfScope: withId(PLAN_FIELDS.outOfScope, 'X'), impactMap: withId(PLAN_FIELDS.impactMap, 'M'), assumptions: withId(PLAN_FIELDS.assumptions, 'H'),
  removed: arr(obj({ id: str('要刪的條目編號'), reason: str('為什麼刪；沒寫理由的不會刪') }), '要刪的條目；沒有就空陣列'),
});

// 第 4 步的企劃大綱（T-016 R1）：給人看一眼抓重大失誤；AC 與切片的涵蓋、擋住關係、隔離手段留給第 5 步細分
export const OUTLINE = obj({
  title: PLAN_FIELDS.title,
  summary: PLAN_FIELDS.summary,
  requirements: PLAN_FIELDS.requirements,
  outOfScope: PLAN_FIELDS.outOfScope,
  impact: arr(obj({ where: str('file:line'), contact: str('與舊行為的接觸面；沒有就空字串'), risk: level() }), '影響範圍'),
  risks: arr(str(), '主要風險：一條一句'),
  baseline: PLAN_FIELDS.baseline,
  slices: arr(obj({ id: str('S1…'), title: str() }), '切片清單：只有標題，順序就是開發順序'),
  assumptions: PLAN_FIELDS.assumptions,
  // CC-100：第 5 步細分與超標修訂的 AC 目標條數（取代規模上限當目標）
  acEstimate: { type: 'integer', description: '估第 5 步要寫幾條 AC（照需求實際要驗的事估；拆版時只算必要版）' },
});

// 第 4 步的自我審查（T-015 R5）：實作層級的問題寫 fixes（附決定好的做法）；
// escapes＝漏問：不能回頭、會改變需求方拿到的結果、決策紀錄沒有答案的事——出現就代表第 1～3 步有漏；程式退回第 3 步補問，auto 或補問用完時照建議寫進 spec
export const REVIEW = obj({
  checklist: arr(obj({ item: str(), pass: { type: 'boolean' }, note: str() })),
  // severity（T-020 R1）：第 5 步只有 blocker 算這一輪沒過、交給修訂；minor 只列在定案審查
  fixes: arr(obj({
    target: str('ID 或區段名'), problem: str(), suggestion: str('建議的做法（退回第 3 步補問時當推薦選項；auto 時直接寫進 spec）'),
    severity: { type: 'string', enum: ['blocker', 'minor'], description: 'blocker＝照 spec 做會做錯或卡住；minor＝措辭、補充說明、可有可無的細節' },
  })),
  escapes: arr(obj({
    missing: str('沒問過、又不能由開發自己決定的事'),
    suggestion: str('你的建議（會照這個寫進 spec，標未確認）'),
    shouldBeAsked: str('應該在哪一步、哪一類被問到（例：步驟 2 掃描／範圍清單、步驟 3 追問／開發環境前提）'),
    slice: str('S 編號'), ac: str('受影響的 AC 編號'),
  }), '漏問；理想上是空陣列'),
  canStart: { type: 'boolean', description: '只讀這份 spec 能不能開工' },
});

// 第 4 步出大綱與審查（CC-94）：多 factGaps；修訂後不複審，照舊用 OUTLINE（缺的事實標「待查證」）
export const OUTLINE4 = obj({ ...OUTLINE.properties, factGaps: FACT_GAPS });
export const REVIEW4 = obj({ ...REVIEW.properties, factGaps: FACT_GAPS });

// 重審判讀（T-027 R12）：逐條判讀、被推翻的決策、新衝突。verdict 與結構由 core/spec/flow/rebase.js 的 judgeOutcome 再嚴格驗一次，
// commits 由程式正規化（小寫、前 7 碼、只留清單內的）
const HASHES = arr(str('commit 的 7 碼 hash，只能從提示詞的 commit 清單挑'), '證據 commit；沒有就空陣列');
export const REBASE_JUDGE = obj({
  items: arr(obj({
    id: str('R／AC／B 編號（例 AC2.1、R3、B1）'),
    verdict: { type: 'string', enum: ['不受影響', '需改', '已被取代'] },
    commits: HASHES,
    reason: str('為什麼這樣判；需改要寫哪裡要改'),
  }), '逐條判讀：spec 的每一條 AC 都要有一筆，受影響的 R、B 另外列'),
  overturned: arr(obj({ decision: str('D 編號'), commits: HASHES, reason: str() }), '被漂移 commit 推翻的已定決策；沒有就空陣列'),
  conflicts: arr(obj({ text: str('新衝突，一句話'), commits: HASHES }), 'spec 沒寫到、但漂移 commit 帶來的新衝突；沒有就空陣列'),
});

// 第 5 步的自我審查（T-022 R6）：fix 多 again——前幾輪列過的同一件事要再報或改判等級時寫理由；第 4 步照舊用 REVIEW
const FIX = REVIEW.properties.fixes.items;
export const REVIEW5 = obj({
  ...REVIEW.properties,
  fixes: arr(obj({ ...FIX.properties, again: str('前幾輪列過的同一件事（要再報或改判等級）寫「第 N 輪：理由」；新的事寫空字串') })),
});
