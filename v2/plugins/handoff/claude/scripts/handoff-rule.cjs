#!/usr/bin/env node
// SessionStart hook：注入「📌 接續」回覆規則（../rule.md）。
// CLAUDE.md（全域或專案）已有這套規則時不注入；resume 也照注入（舊對話裡的規則是舊版，要補新版）；錯誤一律放行（fail-open）。
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');

const has = (f) => { try { return fs.readFileSync(f, 'utf8').includes('📌 接續'); } catch { return false; } };

try {
  let input = {};
  try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { /* */ }
  const home = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME || process.env.USERPROFILE || os.homedir(), '.claude');
  const proj = process.env.CLAUDE_PROJECT_DIR || input.cwd;
  if (has(path.join(home, 'CLAUDE.md')) || (proj && (has(path.join(proj, 'CLAUDE.md')) || has(path.join(proj, '.claude', 'CLAUDE.md'))))) process.exit(0);
  process.stdout.write(fs.readFileSync(path.join(__dirname, '..', 'rule.md'), 'utf8'));
} catch { /* fail-open */ }
process.exit(0);
