// 用量額度卡片的顯示文字（插件 quota，#57）。純邏輯：不碰 DOM，node 測試直接載入。
// 時間一律用這個瀏覽器的本機時區（伺服器只給 ISO）：從手機遠端連進來時看到的是手機所在地的時間。

const WD = '日一二三四五六';
const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

// 今天 15:30｜明天 00:05｜11/18（三）11:00
export function whenText(ms, now) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms), n = new Date(now), tm = new Date(now + 86400e3);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (dayKey(d) === dayKey(n)) return `今天 ${hm}`;
  if (dayKey(d) === dayKey(tm)) return `明天 ${hm}`;
  return `${d.getMonth() + 1}/${d.getDate()}（${WD[d.getDay()]}）${hm}`;
}
export const resetText = (iso, now) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? `${whenText(t, now)} 重置` : ''; };
export const etaText = (at, now) => { if (!Number.isFinite(at)) return ''; const w = whenText(at, now); return `照目前速度，約${/^\d/.test(w) ? ' ' : ''}${w} 用完`; };

export function agoText(ms, now) {
  if (!Number.isFinite(ms)) return '';
  const s = (now - ms) / 1000;
  if (s < 60) return '剛剛';
  if (s < 3600) return `${Math.floor(s / 60)} 分鐘前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小時前`;
  return `${Math.floor(s / 86400)} 天前`;
}

const cur = (c) => (c === 'USD' ? '$' : `${c} `);
export function moneyText(m) {
  const f = (v) => cur(m.currency) + v.toFixed(2);
  return m.limit == null ? `已用 ${f(m.used)}` : `${f(m.used)} / ${f(m.limit)}`;
}

// 伺服器給了 severity 就照它（normal／warning／critical），沒有才自己依百分比判
export function barClass(row) {
  const s = row?.severity;
  if (s) return s === 'critical' ? 'bad' : s === 'warning' ? 'warn' : '';
  const p = Number(row?.percent) || 0;
  return p >= 85 ? 'bad' : p >= 65 ? 'warn' : '';
}

const PLAN = { max: 'Max', pro: 'Pro', team: 'Team', enterprise: 'Enterprise', free: 'Free', ultra: 'Ultra' };
export const planLabel = (p) => (p ? PLAN[String(p).toLowerCase()] || String(p) : '');
