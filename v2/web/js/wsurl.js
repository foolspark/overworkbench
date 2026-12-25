// 頁面協定 → WebSocket 網址。https 的頁面（遠端經 tailscale serve）只能連 wss，http（本機）用 ws。
// 獨立成純函式：不碰 document，node 測試可以直接載入。
export const wsScheme = (protocol) => (protocol === 'https:' ? 'wss' : 'ws');
export const wsUrl = (loc, token) => `${wsScheme(loc.protocol)}://${loc.host}/ws?token=${token}`;
