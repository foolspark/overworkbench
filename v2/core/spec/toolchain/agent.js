// v2/core/spec/toolchain/agent.js — 全自動開發的切片子代理定義（CC-95 ⑥），裝在 <CLAUDE_HOME>/agents/cc-slice.md，所有專案共用。
// 實測（12-16，同一句問題）：一般子代理啟動約 29.7K tokens；tools 白名單（不含 Skill、Agent、Web*）降到約 19.8K，skill 清單一起消失；
// 再加 omitClaudeMd 降到約 9K，但全域、專案 CLAUDE.md 和 MEMORY.md 會一起拿掉，切片要專案規則，所以不加。
// routes/spec.js 在 /api/spec/meta 呼叫：內容不同才寫；同名檔不是工作台裝的就不覆寫；失敗回 null，派工指示照舊用預設類型。
// frontmatter 的 hooks 只在這個子代理執行時生效：PreToolUse 跑 slice-guard.js，把派工卡的指令規則變成機械強制（T-033 回顧）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as agents from '../../agents/index.js';

export const SLICE_AGENT = 'cc-slice';
export const SLICE_TOOLS = ['Read', 'Grep', 'Glob', 'Bash', 'PowerShell', 'Edit', 'Write'];
const MARK = '<!-- 由 cc 工作台安裝，內容會被工作台覆寫 -->';
const GUARD = fileURLToPath(new URL('../slice-guard.js', import.meta.url)).replace(/\\/g, '/');

export function agentMd(guard = GUARD) {
  return `---
name: ${SLICE_AGENT}
description: 全自動開發的切片與收尾子代理（工作台派工用），照派工 prompt 與派工卡開發一個切片
tools: ${SLICE_TOOLS.join(', ')}
hooks:
  PreToolUse:
    - matcher: "Bash|PowerShell"
      hooks:
        - type: command
          command: 'node "${guard}"'
          timeout: 10
---
${MARK}
你是全自動開發的切片子代理。照派工 prompt 與派工卡做事，回報照派工 prompt 規定的格式，不貼完整過程。
`;
}

export function ensureSliceAgent(home = agents.get('claude').home.root) { // claude 的家只經 claude adapter（#89）
  try {
    const f = path.join(home, 'agents', `${SLICE_AGENT}.md`), want = agentMd();
    let cur = null;
    try { cur = fs.readFileSync(f, 'utf8'); } catch { /* 還沒裝 */ }
    if (cur === want) return SLICE_AGENT;
    if (cur !== null && !cur.includes(MARK)) return null; // 使用者自己的同名子代理，不動
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, want);
    return SLICE_AGENT;
  } catch { return null; }
}
