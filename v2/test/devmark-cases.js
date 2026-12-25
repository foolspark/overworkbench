// T-009：devmark（core）與 spec-report-guard.cjs（hook）共用的 prefill 案例（AC1.4、AC1.5、AC1.14）。
// prefill 用 web/js/ui/spec.js 的 devPrompt／autoDevPrompt 真的產生（照 rules.test.js 的抽函式作法，只注入 rel）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function loadPrompt(name, relOf) {
  const src = fs.readFileSync(path.join(REPO, 'v2/web/js/ui/spec.js'), 'utf8');
  const fn = src.match(new RegExp(`function ${name}\\(r(?:, \\w+)?\\) \\{[\\s\\S]*?\\r?\\n\\}\\r?\\n`))?.[0];
  if (!fn) throw new Error(`找不到 web/js/ui/spec.js 的 ${name}`);
  return new Function('rel', `${fn}; return ${name};`)(relOf);
}

export const IDS = ['T-9', 'T_001', 'ABC-XYZ'];
// 第 4 個：標題帶全形冒號的 spec 檔（相關筆記曾因此找不到報告）
export const RELS = ['docs/specs/T-9_開發.md', 'docs/specs/T-008_Spec 列表收合.md', 'C:\\Users\\x\\other proj\\docs\\specs\\T-9_開發.md', 'docs/specs/T-003_T-001 v3：UI 支援 16-10.md'];

// 每個案例：{ name, text, want }，want 是 { mode, id } 或 null
export function positiveCases() {
  const out = [];
  for (const [fn, mode] of [['devPrompt', 'dev'], ['autoDevPrompt', 'auto']]) {
    for (const rel of RELS) {
      const make = loadPrompt(fn, () => rel);
      for (const id of IDS) for (const row of [false, true]) {
        const r = { input: { ticketId: id, project: 'C:/p' }, result: { file: 'C:/p/x.md', ...(row ? { issue: { id } } : {}) } };
        out.push({ name: `${fn}｜${rel}｜${id}｜${row ? '有' : '無'} ISSUES 行`, text: make(r), want: { mode, id } });
      }
    }
  }
  return out;
}

export function negativeCases() {
  const auto = loadPrompt('autoDevPrompt', () => RELS[0])({ input: { ticketId: 'T-9', project: 'C:/p' }, result: { file: 'C:/p/x.md' } });
  return [
    { name: '一般對話', text: '幫我看一下 README 寫了什麼', want: null },
    { name: '一般對話提到開發', text: '請照這個想法開發 T-9：先做登入', want: null },
    { name: '前面多了一句話', text: '先等一下。' + auto, want: null },
    { name: '前面多了空白', text: ' ' + auto, want: null },
    { name: '空字串', text: '', want: null },
    { name: '不是字串', text: undefined, want: null },
    { name: '編號含空白', text: '請照 docs/specs/x.md 開發 T 9：一次做一個切片', want: null },
    { name: '編號開頭是符號', text: '請照 docs/specs/x.md 開發 -T9：一次做一個切片', want: null },
    { name: '編號太長', text: `請照 docs/specs/x.md 開發 ${'A'.repeat(32)}：一次做一個切片`, want: null },
    { name: '編號含中文', text: '請照 docs/specs/x.md 全自動開發 T-九：不要停下等我', want: null },
    { name: '沒有全形冒號', text: '請照 docs/specs/x.md 開發 T-9', want: null },
    { name: '沒有檔名', text: '請照 開發 T-9：一次做一個切片', want: null },
  ];
}
