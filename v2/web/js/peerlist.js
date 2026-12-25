// peerlist.js — 切換電腦（T-001 R12）的純邏輯：電腦清單 → 選單項目、點了之後怎麼前往。不碰 DOM，node 測試直接載入。
// 資料來自 GET /api/remote/peers：{ ok, self: { name, dnsName }, peers: [{ name, dnsName, os, online, url }], remote }。

export const PEER_TEXT = {
  // 標「人坐在前面的那台」，不標「畫面正在操作哪台」（那台已經打勾）：從 Mac 切到 MSI 時，MSI 打勾、Mac 標本機，一眼看得出改的是不是本機
  local: '本機',
  offline: '離線',
  none: '同一個 Tailscale 帳號底下沒有其他電腦',
  title: '切換電腦',
  newWin: '在新視窗開啟',
  each: '每台電腦各自配對一次：到那台電腦上打開遠端存取，再用手機掃它的 QR code。',
};

export const NEW_WIN_ICON = 'house-arrow-right';

// 「本機」是哪台（DNS 名稱）：本機入口（remote 不是 true）＝畫面這台自己；App 內的遠端畫面由 preload 告訴頁面（window.ccLocal.dnsName，
// main.js 的 showPeer 帶 --cc-local-host）；手機、別台電腦的瀏覽器不知道人在哪台前面 → null，不標
export function localHost(data, localDns = null) {
  if (!data || !data.self) return null;
  if (data.remote !== true) return data.self.dnsName || null;
  return typeof localDns === 'string' && localDns ? localDns : null;
}

// 選單項目（ui/layer.js 的 menu() 格式）：最上面是畫面正在操作的這台（打勾），接著其他電腦——在線的可點、離線的不可點並標「離線」。
// 人坐在前面的那台標「本機」（localHost）。go(peer)：點了在線的電腦時呼叫。
// openWin(peer)：給了（Electron 桌面 App）才在每台在線的其他電腦那列尾端加一顆「在新視窗開啟」（menu() 的 side）；
// 打勾那列（畫面正在操作的這台）不加——它就是目前這個視窗。
export function peerMenuItems(data, go, localDns = null, openWin = null) {
  if (!data || !data.ok || !data.self) return [];
  const peers = Array.isArray(data.peers) ? data.peers : [];
  const local = localHost(data, localDns);
  const tag = (dns) => (local && dns === local ? PEER_TEXT.local : undefined);
  return [
    { icon: 'check', label: data.self.name, hint: tag(data.self.dnsName), cur: true, fn: () => {} },
    'sep',
    ...(peers.length
      ? peers.map((p) => (p.online ? { icon: 'monitor', label: p.name, hint: tag(p.dnsName), fn: () => go(p), side: openWin ? { icon: NEW_WIN_ICON, title: PEER_TEXT.newWin, fn: () => openWin(p) } : undefined } : { icon: 'monitor', label: p.name, hint: PEER_TEXT.offline, disabled: true, fn: () => {} }))
      : [{ label: PEER_TEXT.none, note: true, disabled: true, fn: () => {} }]),
  ];
}

// 新抓到的結果要不要丟掉、沿用手上那一份：手上是成功的，新的只是一時沒抓到（不是「插件已關閉」）
export const keepPeers = (prev, next) => !!(prev && prev.ok && next && !next.ok && !next.off);

// 點了在線的電腦之後怎麼前往它的網址：
//   same 遠端（手機、另一台電腦的瀏覽器）：同一個分頁導覽過去
//   new  本機入口：另開。瀏覽器版是新分頁；Electron 版由主行程接手，在同一個 App 視窗內切到那台電腦的畫面
export const peerTarget = (data) => (data && data.remote === true ? 'same' : 'new');

// 只前往清單裡的網址，而且一定是 https（清單由伺服器組，這裡再擋一次）
export function peerUrl(data, peer) {
  const hit = data && Array.isArray(data.peers) ? data.peers.find((p) => p === peer || (peer && p.url === peer.url)) : null;
  if (!hit || !hit.online || typeof hit.url !== 'string') return null;
  let u; try { u = new URL(hit.url); } catch { return null; }
  return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
}
