// PTY 主機協定（T-035 R4）：訊息建構、單行 JSON 編解碼、角色與版本相容的允許表。
// 凍結格式：handshake、handshake-reply、shutdown 三則只能加選用欄位，不能改名或刪欄位。
export const PROTOCOL_VERSION = 1;

export const isCompatible = (v) => v === PROTOCOL_VERSION;

// 編碼＝單行 JSON（不含換行；線上分隔由傳輸層處理）。鍵序由建構函式固定。
export const encode = (msg) => JSON.stringify(msg);

export function decode(line) {
  try {
    const m = JSON.parse(String(line));
    return m && typeof m === 'object' && typeof m.t === 'string' ? m : null;
  } catch { return null; }
}

// ── 凍結三則 ──
export const handshake = ({ secret, role = 'server', kind, pid }) => {
  const m = { t: 'handshake', protocol: PROTOCOL_VERSION, secret, role };
  if (kind !== undefined) m.kind = kind;
  if (pid !== undefined) m.pid = pid;
  return m;
};
export const handshakeReply = ({ ok, reason }) => {
  const m = { t: 'handshake-reply', ok: !!ok };
  if (reason !== undefined) m.reason = reason;
  m.protocol = PROTOCOL_VERSION;
  return m;
};
export const shutdown = () => ({ t: 'shutdown' });

// ── 其餘訊息 ──
// spawn 帶啟動參數；attach 只帶 id（不含 bin／args／env）
export const spawn = (id, { bin, args = [], env = {}, cwd, cols, rows, meta } = {}) => ({ t: 'spawn', id, bin, args, env, cwd, cols, rows, ...(meta && typeof meta === 'object' ? { meta } : {}) }); // meta：領養還原用（GAP-1）
export const attach = (id) => ({ t: 'attach', id });
export const meta = (id, info = {}) => ({ t: 'meta', id, ...info });
export const metaUpdate = (id, patch = {}) => ({ t: 'meta-update', id, ...patch });
export const out = (id, seq, data) => ({ t: 'out', id, seq, data });
export const snapshot = (id, seq, data) => ({ t: 'snapshot', id, seq, data });
export const exit = (id, { exitCode = null, error = null } = {}) => ({ t: 'exit', id, exitCode, error });

export const encodeHandshake = (o) => encode(handshake(o));
export const encodeHandshakeReply = (o) => encode(handshakeReply(o));
export const encodeShutdown = () => encode(shutdown());
export const encodeSpawn = (id, o) => encode(spawn(id, o));
export const encodeAttach = (id) => encode(attach(id));
export const encodeMeta = (id, o) => encode(meta(id, o));
export const encodeMetaUpdate = (id, o) => encode(metaUpdate(id, o));
export const encodeOut = (id, seq, d) => encode(out(id, seq, d));
export const encodeSnapshot = (id, seq, d) => encode(snapshot(id, seq, d));
export const encodeExit = (id, o) => encode(exit(id, o));

// ── 允許表 ──
const SERVER_TYPES = new Set(['handshake', 'spawn', 'attach', 'write', 'resize', 'kill', 'remove', 'meta-update', 'snapshot', 'list', 'kill-all-and-exit', 'kill-all-and-wait', 'shutdown']);
const CONTROL_TYPES = new Set(['handshake', 'list', 'release-request', 'shutdown']);

// 版本不相容時雙方只允許送 shutdown（handshake 本身是進場前的訊息，不在此限）
export function canSend(type, { role, compatible } = {}) {
  if (!compatible) return type === 'shutdown';
  if (role === 'server') return SERVER_TYPES.has(type);
  if (role === 'control') return CONTROL_TYPES.has(type);
  return false;
}
