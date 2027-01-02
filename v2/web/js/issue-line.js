// 共用待辦解析器（T-037）：待辦行、待確認、驗證題的正規式與小工具，純 ESM，不碰 DOM 也不碰 node API。
// 字面照 533c7cb 的 v2/core/issues.js 與 handoff-guard.cjs，行為不得改（v2/test/issue-line.test.js 守）。

// 狀態字元類別的 source；非錨定使用方自行包成 RegExp
export const STATUS_CLASS = '[ xX~?-]';
export const STATUS_OF = { ' ': 'todo', '~': 'doing', '?': 'wait', x: 'done', X: 'done', '-': 'cancel' };
export const SYMBOL_OF = { todo: ' ', doing: '~', wait: '?', done: 'x', cancel: '-' };

// 編號片段的 source，不含前後界，給非錨定使用方自行加原本的前後界
export const ID_BODY = '[A-Za-z][A-Za-z0-9]{0,11}-\\d+';
export const ID_RE = /^[A-Za-z][A-Za-z0-9]{0,11}-\d{1,4}$/;

// 整行純判定（hook 用，沒有尾端擷取）
export const LINE_RE = /^\s*(?:[-*+]\s*)?\[([ xX~?-])\]\s*([A-Za-z][A-Za-z0-9]{0,11}-\d{1,4})(?![\w-])/;
// 整行取尾端文字（core 用）：m[1] 狀態、m[2] 編號、m[3] 其餘
export const LINE_TAIL_RE = /^\s*(?:[-*+]\s*)?\[([ xX~?-])\]\s*([A-Za-z][A-Za-z0-9]{0,11}-\d{1,4})(?![\w-])\s*(.*)$/;

// 待確認區塊：標頭、題目、驗證題子行
export const ASK_HEAD_RE = /^\s*(?:[-*+]\s*)?待確認\s*[：:]?\s*$/;
export const ASK_ITEM_RE = /^\s*(?:[-*+]\s*)?(?:\d{1,2}[.、)]\s*)(.+)$/;
export const SUB_RE = /^\s*[-*+]\s*(前置|步驟\s*\d{1,2}|預期(?:\s*\d{1,2})?)\s*[：:]\s*(.*)$/;
export const VERIFY_REF_RE = /[（(]\s*驗證預期\s*([\d\s、,，]+?)\s*[）)]\s*$/;

// 前導空白數，tab 算 4
export const indentOf = (line) => line.match(/^\s*/)[0].replace(/\t/g, '    ').length;
