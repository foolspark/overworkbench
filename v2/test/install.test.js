// 安裝檔 tools/install.ps1：編碼、只檢查模式的判定（不安裝任何東西）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'tools', 'install.ps1');

test('install.ps1 存成 UTF-8 含 BOM（Windows PowerShell 5.1 才不會把中文讀壞）', () => {
  assert.deepEqual([...fs.readFileSync(SCRIPT).subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.ok(fs.existsSync(path.join(ROOT, '安裝.cmd')), '根目錄有雙擊入口');
});

test('-Check：沒有 node_modules 的資料夾回報缺相依套件、不建捷徑、結束碼 1', { skip: process.platform !== 'win32' }, () => {
  const app = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-inst-')), 'app');
  fs.mkdirSync(path.join(app, 'tools'), { recursive: true });
  fs.mkdirSync(path.join(app, 'v2', 'server'), { recursive: true });
  fs.copyFileSync(SCRIPT, path.join(app, 'tools', 'install.ps1'));
  fs.writeFileSync(path.join(app, 'v2', 'server', 'index.js'), '');
  const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(app, 'tools', 'install.ps1'), '-Check'], { encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /只檢查模式/);
  assert.match(r.stdout, /\[XX\] 相依套件\s+沒有 node_modules/);
  assert.equal(fs.readdirSync(app).some((f) => f.endsWith('.lnk')), false, '只檢查模式不建捷徑');
  fs.rmSync(path.dirname(app), { recursive: true, force: true });
});

// T-002 R13／AC9.10（#117）：「Claude Code 命令列（必要）」改成「AI agent 命令列（至少一個）」。PowerShell 只在 Windows 跑得動、
// 而且腳本一開頭的 Refresh-Path 會從登錄檔重讀 PATH（測試隔離不了本機裝的 agent）——動態行為是實機項目，這裡守腳本內容
test('install.ps1：AI agent 至少一個（claude／codex／gemini 任一），找不到時的訊息含「至少要裝一個」與三家的安裝指令；Claude 登入只在有 claude 時檢查', () => {
  const s = fs.readFileSync(SCRIPT, 'utf8');
  assert.match(s, /Section 'AI agent 命令列（至少一個）'/);
  assert.doesNotMatch(s, /Claude Code 命令列（必要）/, '舊的「必要」標題拿掉');
  assert.doesNotMatch(s, /Section 'Claude 登入（必要）'/);
  for (const cmd of ['claude', 'codex', 'gemini']) assert.match(s, new RegExp(`Cmd = '${cmd}'`), `偵測 ${cmd}`);
  assert.match(s, /至少要裝一個/);
  assert.match(s, /Claude Code／Codex CLI／Gemini CLI/);
  for (const c of ['irm https://claude.ai/install.ps1 | iex', 'npm install -g @openai/codex', 'npm install -g @google/gemini-cli']) assert.ok(s.includes(c), `安裝指令：${c}`);
  assert.match(s, /Record 'AI agent（至少一個）' 'bad' \$true/, '一個都沒有才算缺（required）');
  assert.match(s, /Record \$a\.Label 'warn' \$false '沒有'/, '個別 agent 沒有＝選用、不算缺');
  assert.match(s, /沒有（選用）/);
  // Claude 登入的 Record 只出現在 if ($claude) 區塊裡；沒有 claude 時只印「略過」
  const login = s.slice(s.indexOf("Section 'Claude 登入'"), s.indexOf("Section 'Git for Windows（選用）'"));
  assert.match(login, /^Section 'Claude 登入'\r?\nif \(\$claude\) \{/);
  assert.match(login, /\} else \{ Say info '略過' '沒有 claude（不影響其他 agent）' \}/);
  assert.equal((s.match(/Record 'Claude 登入'/g) || []).length, 2, '已登入／未登入兩筆，都在 if ($claude) 裡');
  assert.doesNotMatch(s, /Record '登入'/, '舊的無條件 Record 拿掉');
});
