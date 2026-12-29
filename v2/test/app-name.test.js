// node --test v2/test/app-name.test.js — T-034 S11（R13）：App 名稱統一成 Overworkbench。
// 標題格式以 CC-140 的「Overworkbench — 電腦名稱」為準；只改使用者看得到的外殼（視窗標題、安裝橫幅、意見回報頁尾），
// 送給 AI 的提示詞、凍結快照、Claude 端 plugin.json 不動（D2、D6）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { appTitle, computerName } from '../core/computer-name.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

const OLD_AGENTS = 'Agents 工作台';
const OLD_CLAUDE = 'Claude 工作台';

// 歷史紀錄（CHANGELOG 舊版段落、docs 歷史文字）才登錄；描述現行行為的文件要改新名，不進這裡。目前沒有。
const EXCLUDE = new Set([]);

// 允許殘留「Claude 工作台」的地方（D2、D6）：提示詞、凍結快照（在 v2/test/，本來就排除）、四包 Claude 端插件描述
const CLAUDE_ALLOWED = new Set([
  'v2/core/feedback.js',
  'features/grill/lib/grill-run.js',
  'v2/plugins/devflow/claude/.claude-plugin/plugin.json',
  'v2/plugins/grill/claude/.claude-plugin/plugin.json',
  'v2/plugins/handoff/claude/.claude-plugin/plugin.json',
  'v2/plugins/knowledge/claude/.claude-plugin/plugin.json',
]);

function scanTracked() {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
  const hits = { [OLD_AGENTS]: [], [OLD_CLAUDE]: [] };
  for (const f of files) {
    if (f.startsWith('v2/test/') || EXCLUDE.has(f)) continue;
    let text;
    try { text = fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch { continue; }
    text.replace(/\r\n/g, '\n').split('\n').forEach((line, i) => {
      for (const k of [OLD_AGENTS, OLD_CLAUDE]) if (line.includes(k)) hits[k].push({ f, n: i + 1, line });
    });
  }
  return hits;
}

// syncChrome 裡判斷「遠端頁標題已帶 App 名稱」的正規式（CC-140 寫在 main.js，不另外匯出）
function syncChromeTitleRe() {
  const body = /function syncChrome\(ctx\) \{([\s\S]*?)\n\}/.exec(read('electron/main.js'));
  assert.ok(body, '找得到 syncChrome');
  const m = /\(\/(.+?)\/([a-z]*)\.test\(peerTitle\)/.exec(body[1]);
  assert.ok(m, 'syncChrome 用正規式判斷 peerTitle');
  return { re: new RegExp(m[1], m[2]), body: body[1] };
}

test('AC13.1 App 名稱統一成 Overworkbench，殘留只在排除範圍與歷史紀錄', () => {
  const name = computerName();
  assert.equal(appTitle(), name ? `Overworkbench — ${name}` : 'Overworkbench');

  assert.match(read('v2/web/index.html'), /<title>Overworkbench<\/title>/);

  const raw = fs.readFileSync(path.join(ROOT, 'tools/install.ps1'));
  assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'install.ps1 仍含 BOM');
  const ps = raw.toString('utf8');
  assert.ok(!ps.includes(OLD_CLAUDE), 'install.ps1 不含舊名');
  assert.match(ps, /Write-Host '\s*Overworkbench 安裝檢查'/, '橫幅用新名');

  const footer = read('v2/core/feedback.js').split('\n').find((l) => l.includes('「意見回報」產生'));
  assert.ok(footer && footer.includes('Overworkbench') && !footer.includes(OLD_CLAUDE), '意見回報頁尾用新名');

  const hits = scanTracked();
  // 「Agents 工作台」只為了認得舊版遠端頁的標題而留在 syncChrome（判斷式與說明它的註解）
  const agentsBad = hits[OLD_AGENTS].filter((h) => h.f !== 'electron/main.js');
  assert.deepEqual(agentsBad, [], '「Agents 工作台」只留在 main.js 的 syncChrome');
  const { body } = syncChromeTitleRe();
  const inMain = hits[OLD_AGENTS].filter((h) => h.f === 'electron/main.js');
  assert.ok(inMain.every((h) => body.includes(h.line)), 'main.js 的舊名都在 syncChrome 裡');

  const claudeBad = hits[OLD_CLAUDE].filter((h) => !CLAUDE_ALLOWED.has(h.f));
  assert.deepEqual(claudeBad, [], '「Claude 工作台」只剩提示詞與 Claude 端插件描述');
  const fbHits = hits[OLD_CLAUDE].filter((h) => h.f === 'v2/core/feedback.js');
  assert.ok(fbHits.every((h) => h.line.includes('你是軟體問題整理員')), 'feedback.js 只剩提示詞');

  for (const k of [OLD_AGENTS, OLD_CLAUDE]) {
    assert.deepEqual(hits[k].filter((h) => h.f.startsWith('docs/')), [], `docs 不含 ${k}`);
  }
});

test('AC13.2 syncChrome 新舊版遠端標題都認得，其他標題才補 label', () => {
  const { re } = syncChromeTitleRe();
  assert.equal(re.test('Overworkbench — PC2'), true, '新版遠端');
  assert.equal(re.test('PC2 Agents 工作台'), true, '舊版遠端');
  assert.equal(re.test('Overworkbench'), false, '沒帶電腦名稱的新版標題要補 label');
  assert.equal(re.test('某頁標題'), false);
  assert.equal(re.test(''), false);
});
