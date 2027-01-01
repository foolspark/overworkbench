// action-registry-map.js — 動作 registry 的純邏輯（T-038 R11）：不 import 任何模組、不碰 DOM，node 測試直接 import（v2/test/action-registry.test.js）。
// 目前只提供讀取介面：Ctrl+K 的插件指令（app.js setCommands）、手機鍵列會送序列的鍵（softkeys-map.js）、頂列／空白頁／「更多」選單的入口順序。
// 動作 id、鍵 id、track id 都沿用現有值；頂列、空白頁、更多選單的需求入口由 req-map.js 產生（T-042），這裡只記錄它們的入口順序。

// 插件指令：name＝命令面板顯示名；run＝'包.入口' 字面值（和 plug.on／plug.bg 的 key 同一個）；track＝使用計數 id（沒有就是 null）；when＝控制是否列出的插件 key
export const PLUGIN_COMMANDS = [
  { name: '知識庫', run: 'knowledge.kb', track: 'kb.open', when: 'knowledge.kb' },
  { name: '待辦清單（各目錄的 ISSUES.md）', run: 'handoff.issues', track: 'handoff.open', when: 'handoff.issues' },
  { name: '需求簡報（白話需求 → 給 Claude 的需求簡報）', run: 'vibe.vibe', track: 'vibe.open', when: 'vibe.vibe' },
  { name: '需求規格（原始需求自動跑成規格）', run: 'spec.spec', track: 'spec.open', when: 'spec.spec' },
  { name: '需求問答（輸入主題，逐輪出題、在面板逐題作答）', run: 'grill.grill', track: 'grill.open', when: 'grill.grill' },
  { name: '回報問題／提供意見', run: 'feedback.feedback', track: 'feedback.open', when: 'feedback.feedback' },
  { name: '重建知識索引（tech-kb INDEX）', run: 'knowledge.kb-reindex', track: null, when: 'knowledge.kb-reindex' },
];

// 手機鍵列會送序列的鍵（kbd、actions、paste、upload、select、settings 是純 UI 鍵，不收）
export const SEQ_KEYS = ['esc', 'tab', 'up', 'down', 'left', 'right', 'home', 'end', 'newline', 'enter'].map((id) => ({ id, kind: 'key' }));

// 序列鍵送進 PTY 的位元組（softkeys-map.js 的 softKeySeq 讀這兩張表）：
// KEY_SEQ＝固定序列（newline 是桌面 Shift+Enter 送的 ESC+CR，claude 當成換行不送出）；CURSOR_FINAL＝方向鍵與 Home／End 的結尾字元，前綴看 application cursor keys
export const KEY_SEQ = { esc: '\x1b', tab: '\t', newline: '\x1b\r', enter: '\r' };
export const CURSOR_FINAL = { up: 'A', down: 'B', right: 'C', left: 'D', home: 'H', end: 'F' };

// 各入口的順序，照 app.js 原始碼由上到下：經 run() 分派的用 cmd 字串（CMD_USAGE 的鍵）；
// 不經 run() 的有 DOM id 用 id（去掉 #）；沒有 DOM id 的（空白頁、更多選單的項目）用它的 track id
const ENTRIES = {
  topbar: ['issues', 'kb-btn', 'req-btn'], // applyPlugins；依據 T-042：三顆需求鈕（vibe-btn、spec-btn、grill-btn）收成一顆 req-btn
  empty: ['tab.new', 'palette.open', 'kb.open', 'req.menu', 'conv.resume'], // renderEmpty；依據 T-042：需求簡報、需求規格兩顆收成一個需求入口（'req.menu' 是選單入口標記，不是 usage id）
  more: ['tab.new', 'kb.open', 'issues', 'req.menu', 'feedback.open'], // moreMenu；依據 T-042：more-vibe、more-spec 兩項收成一項需求（開第二層）
};

// 未知的 surface 回空陣列；回的是複本，呼叫端改動不影響表
export const entriesFor = (surface) => (Object.hasOwn(ENTRIES, surface) ? [...ENTRIES[surface]] : []);
