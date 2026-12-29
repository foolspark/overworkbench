// 掃描根常數（T-038 R3）：不含邏輯，packs.js、plugins.js、工具與測試共用，避免互相 import。
// FEATURES＝plugin.json／module.json／CHANGELOG 所在；MARKETPLACE＝Claude marketplace 根（claude/、.claude-plugin/、manifest-lock.json）。
// 以本檔位置推出 repo 根，不依 cwd。DIR 是相對 repo 根的路徑，ROOT 是絕對路徑。
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const FEATURES_DIR = 'v2/plugins';
export const MARKETPLACE_DIR = 'v2/plugins';
export const FEATURES_ROOT = path.join(REPO_ROOT, FEATURES_DIR);
export const MARKETPLACE_ROOT = path.join(REPO_ROOT, MARKETPLACE_DIR);
