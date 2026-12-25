// peers.js — 切換電腦（T-001 R12）：頂列顯示「目前是哪台電腦」，點開列出同一個 Tailscale 帳號底下的其他電腦。
// 只是連結清單（D9）：點在線的電腦就前往它的網址，對方已配對直接進工作台、沒配對看到對方的配對頁。
// 桌面的入口在頂列（#pc-btn）；手機版面頂列放不下，改放側欄抽屜最上方那一列（#pc-row），「更多」選單也有一項。
// 遠端存取插件關著時不抓資料、入口不顯示。
import { $, toast } from '../util.js';
import { api, bus } from '../api.js';
import { plug } from '../store.js';
import { menu, toggleMenu } from './layer.js';
import { peerMenuItems, peerTarget, peerUrl, keepPeers, PEER_TEXT } from '../peerlist.js';
import { canPeerWindow, requestPeerWindow } from '../winmode.js';

let data = null, pending = null, seq = 0;
export const peersData = () => data;
const peersReady = () => !!(plug.on('remote.peers') && data && data.ok && data.self);

// 重抓清單（伺服器快取 10 秒）。同時要兩次只發一個請求；插件關著就清掉、不發請求。
// 一次沒抓到（手機斷訊、Tailscale 暫時讀不到）不把入口藏起來：留著上次成功的那一份，下次再抓。
export function loadPeers() {
  if (!plug.on('remote.peers')) { seq++; pending = null; data = null; syncPeersUi(); return Promise.resolve(null); }
  if (pending) return pending;
  const mine = ++seq;
  const p = api.get('/api/remote/peers').catch((e) => ({ ok: false, error: String(e.message || e) })).then((r) => {
    if (mine !== seq) return data; // 等的時候插件被關掉（或關了又開）：這一份不用
    pending = null;
    if (keepPeers(data, r)) return data;
    data = r; syncPeersUi(); bus.emit('peers');
    return r;
  });
  pending = p;
  return p;
}

function syncPeersUi() {
  const on = peersReady();
  for (const id of ['#pc-btn', '#pc-row']) {
    const el = $(id); if (!el) continue;
    el.classList.toggle('hide', !on);
    if (!on) continue;
    el.querySelector('.pc-name').textContent = data.self.name;
    el.title = `${PEER_TEXT.title}（目前：${data.self.name}）`;
  }
}

function go(peer) {
  const url = peerUrl(data, peer);
  if (!url) return toast('這台電腦目前連不上', { err: true });
  if (peerTarget(data) === 'same') location.assign(url);
  else window.open(url, '_blank', 'noopener');
}

// 列尾的「在新視窗開啟」（只有 Electron 桌面 App）：另開一個 App 視窗，在裡面切到那台電腦，與在目前視窗切過去的畫面相同
async function goNewWindow(peer) {
  const url = peerUrl(data, peer);
  if (!url) return toast('這台電腦目前連不上', { err: true });
  if (!(await requestPeerWindow(url))) toast('開不了新視窗', { err: true });
}

// 在 anchor 下方打開選單。每次打開都重抓（伺服器快取 10 秒）：在線狀態不會主動推送。
export async function openPeerMenu(anchor) {
  if (toggleMenu(anchor)) return; // 選單開著時再點同一顆＝收起
  const r = anchor.getBoundingClientRect();
  await loadPeers();
  if (!peersReady()) return toast((data && data.error) || '讀不到電腦清單', { err: true });
  menu(r.left, r.bottom + 4, peerMenuItems(data, go, window.ccLocal?.dnsName, canPeerWindow() ? goNewWindow : null), { anchor }); // ccLocal：App 內遠端畫面的 preload 給的「本機」
}
// 「更多」選單用的那一項（手機版面）
export const peerMoreItem = (anchor) => peersReady() && { icon: 'monitor', label: `電腦：${data.self.name}`, fn: () => openPeerMenu(anchor) };

export function wirePeers() {
  for (const id of ['#pc-btn', '#pc-row']) $(id).addEventListener('click', (e) => openPeerMenu(e.currentTarget));
  // 插件開關（settings）、Tailscale 狀態改變（伺服器推 changed/remote）都重抓；關掉時 loadPeers 會把入口藏起來
  bus.on('settings', loadPeers);
  bus.on('ws:changed', (m) => { if (m.what === 'remote' || m.what === 'plugins') loadPeers(); });
  loadPeers();
}
