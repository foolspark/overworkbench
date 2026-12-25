// 切換電腦在 App 內切到另一台電腦的畫面（D14；v1.7 起同一個視窗內切換）：連結該往哪裡去的純邏輯。不引用 electron，node 測試直接載入。
// 結果：peer＝切到那台電腦的遠端畫面（沒有就建）｜home＝切回這台電腦的本機畫面｜same＝留在這個遠端畫面｜
//       external＝交給系統瀏覽器｜allow＝照 Electron 預設｜deny＝擋掉

export const REMOTE_PARTITION = 'persist:cc-remote';
// 遠端畫面的 preload 只認這個旗標（additionalArguments）：只做標題列併進頂列，不提供 ccNative
export const REMOTE_VIEW_ARG = '--cc-remote-view';
const TAILSCALE_WEB = /^https:\/\/(login\.)?tailscale\.com\//i;
const parse = (u) => { try { return new URL(u); } catch { return null; } };
const web = (url) => url.protocol === 'https:' || url.protocol === 'http:';
const toPeer = (url) => ({ action: 'peer', url: url.href, origin: url.origin });

/** window.open 的去向。own＝遠端畫面所屬電腦的 origin；本機畫面傳 null。isSelf＝這台電腦自己的網址（在遠端畫面點回這台）。 */
export function routeOpen(u, { isPeer, isSelf = () => false, own = null }) {
  const url = typeof u === 'string' ? parse(u) : null;
  if (url && isPeer(u)) return toPeer(url);
  // 檔案檢視頁（#71）也交給系統瀏覽器：Electron 預設開的子視窗會帶本機畫面的 preload（ccNative），不能讓生成的頁面拿到
  if (!own) return url && (TAILSCALE_WEB.test(u) || (url.protocol === 'http:' && /^(127\.0\.0\.1|localhost)$/i.test(url.hostname) && url.pathname.startsWith('/view/'))) ? { action: 'external' } : { action: 'allow' };
  if (url && isSelf(u)) return { action: 'home' };
  // 同源也不另開 App 畫面（每台電腦一個）：交給系統瀏覽器，沒配對的瀏覽器只會看到配對頁（檢視頁的簽章網址例外，閘門憑簽章放行）
  return url && web(url) ? { action: 'external' } : { action: 'deny' };
}

/** 遠端畫面內導覽（含伺服器轉址）的去向：只有同一個 origin 留下；點回這台電腦＝切回本機畫面。 */
export function routeNav(u, { isPeer, isSelf = () => false, own }) {
  const url = typeof u === 'string' ? parse(u) : null;
  if (url && url.origin === own) return { action: 'same' };
  if (url && isSelf(u)) return { action: 'home' };
  if (url && isPeer(u)) return toPeer(url);
  return url && web(url) ? { action: 'external' } : { action: 'deny' };
}

/** 切換電腦選單的「在新視窗開啟」（cc:peer-window）要開什麼：peer＝新視窗切到那台電腦｜home＝新視窗留在這台的本機畫面（從遠端畫面點標「本機」那台）｜
 *  null＝不開。只認清單裡的電腦或這台自己，送來的網址不另外信任。 */
export function routePeerWindow(u, { isPeer, isSelf = () => false }) {
  const url = typeof u === 'string' && u ? parse(u) : null;
  if (!url) return null;
  if (isSelf(u)) return { action: 'home' };
  if (isPeer(u)) return toPeer(url);
  return null;
}

/** 切換電腦的去向（像瀏覽器切 profile：一個視窗對一台電腦）。wins＝每個視窗 { shown }（shown＝它顯示哪台電腦的 origin，null＝本機），
 *  from＝發起切換的那個視窗，target＝要去的電腦的 origin（null＝本機）。
 *  stay＝發起的視窗本來就在那台｜focus＝別的視窗已經開著那台，叫它到最前面（回 win）｜open＝沒有，開新視窗。 */
export function planSwitch(wins, from, target, isAlive = () => true) {
  if (from && from.shown === target) return { action: 'stay' };
  const hit = wins.find((w) => w !== from && isAlive(w) && w.shown === target);
  return hit ? { action: 'focus', win: hit } : { action: 'open' };
}

// 工作台的貼上要讀剪貼簿；其他權限（相機、位置、通知…）遠端頁面一律拿不到
const REMOTE_PERMS = new Set(['clipboard-read', 'clipboard-sanitized-write']);
export const remotePermission = (perm, requestingUrl, own) => REMOTE_PERMS.has(perm) && parse(requestingUrl || '')?.origin === own;
