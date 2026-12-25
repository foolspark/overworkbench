// 讀別家 agent 存檔的共用小工具（codex、gemini 的 SessionStore 共用；#87 從 agents/codex 抽出，行為不變）。一律唯讀。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export const safeParse = (line) => { try { return JSON.parse(line); } catch { return null; } };

// 檔頭（fromTail=false）或檔尾（true）的一段；檔尾丟掉被截斷的第一行。清單只讀頭尾，不整檔讀大檔
export async function readChunk(file, bytes, fromTail) {
  const fd = await fsp.open(file, 'r');
  try {
    const { size } = await fd.stat();
    if (!size) return '';
    const len = Math.min(bytes, size);
    const pos = fromTail ? size - len : 0;
    const buf = Buffer.alloc(len);
    await fd.read(buf, 0, len, pos);
    let s = buf.toString('utf8');
    if (fromTail && pos > 0) { const i = s.indexOf('\n'); if (i >= 0) s = s.slice(i + 1); }
    return s;
  } finally { await fd.close(); }
}

// cwd 相等：先比 resolve 後的字串，不相等再比 realpath（macOS 的 /tmp → /private/tmp：agent 記的可能是任一種）
const normDir = (p) => { const r = path.resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
const real = (p) => { try { return normDir(fs.realpathSync.native(p)); } catch { return null; } };
export function sameDir(a, b) {
  if (!a || !b) return false;
  if (normDir(a) === normDir(b)) return true;
  const ra = real(a), rb = real(b);
  return !!ra && ra === rb;
}
