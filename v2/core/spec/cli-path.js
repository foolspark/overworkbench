// v2/core/spec/cli-path.js — 全自動開發切片工具（<名>-cli.js）的絕對路徑，給 /api/spec/meta 用。
// 執行期組出（開發版與安裝版位置不同），斜線統一成 /。工具檔和這支同在 core/spec，所以不論路由搬到哪都不變。
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// name：不含 -cli.js，例如 'usage'、'shot-unity'
export const cliPath = (name) => path.join(HERE, `${name}-cli.js`).replace(/\\/g, '/');
