// remote.js — 遠端存取的設定精靈（設定 → 遠端存取，T-001 R7／AC7.2）：一個開關 → 依序的步驟（只展開第一個沒過的）→
// 配對新裝置（QR code＋連結＋剩餘時間）→ 已配對的裝置 → 其他電腦 → 注意事項。
// 步驟的判定與文案在 ../remotewizard.js（純邏輯）；這裡只負責畫與接 API。
import { h, toast, copyText, icon, withIcon, ago } from '../util.js';
import { api, bus } from '../api.js';
import { plug } from '../store.js';
import { confirmBox } from './layer.js';
import { loadPeers, peersData } from './peers.js';
import { PEER_TEXT } from '../peerlist.js';
import { wizardView, wizardMode, WIZ_TEXT as T, DOWNLOAD_URL } from '../remotewizard.js';

const mmss = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const offline = (e) => ({ ok: false, error: '連不上工作台：' + (e.message || e) });
const copyBtn = (text, label, title = null) => h('button', { title, on: { click: () => { const ok = copyText(text); toast(ok ? '已複製' : '複製失敗，請手動選取', { err: !ok }); } } }, withIcon('copy', label));
const extLink = (href, label, cls = '') => h('a.rw-link', { class: cls, href, target: '_blank', rel: 'noopener noreferrer' }, withIcon('link', label));

// 區塊還在畫面上時才收事件（every＞0 另外定時呼叫，m 為 null）；離開畫面就自動取消。
// 呼叫端建好區塊會在同一輪就掛上畫面，所以還沒掛上的那一瞬間不算離開；下一輪還沒掛上（使用者已經切走）就取消。
function whileShown(root, ev, fn, every = 0) {
  let fresh = true, timer = null;
  const tick = (m) => { if (root.isConnected) fn(m); else if (!fresh) { off(); clearInterval(timer); } };
  const off = bus.on(ev, tick);
  if (every) timer = setInterval(() => tick(null), every);
  setTimeout(() => { fresh = false; if (!root.isConnected) { off(); clearInterval(timer); } }, 0);
}

// 回一個區塊：按「配對新裝置」向伺服器要一組配對碼，顯示 QR code、短碼與倒數；過期或離開畫面就清掉。
// 長配對連結只放在「複製連結」（滑鼠停上去看得到）：手機掃 QR、電腦打短碼，連結是備用的，整串攤開只是雜訊。
function pairBox() {
  const out = h('div.pair-out');
  let timer = null;
  const stop = () => { clearInterval(timer); timer = null; };
  const btn = h('button.primary', { on: { click: async () => {
    btn.disabled = true;
    let r; try { r = await api.post('/api/remote/pair-code'); } catch (e) { r = offline(e); }
    btn.disabled = false;
    if (!r.ok) return toast(r.error || '產生配對碼失敗', { err: true });
    stop();
    const end = Date.now() + r.ttlMs;
    const left = h('b', mmss(r.ttlMs));
    // QR code 以 data: 圖片顯示（白底黑碼，不跟配色走）；SVG 不直接插進頁面
    const img = h('img.pair-qr', { src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(r.svg), alt: '配對用的 QR code', width: 220, height: 220 });
    out.replaceChildren(
      h('div.pair-row', img, h('div.pair-info',
        r.short && h('div.pair-short', h('span.dim', T.pairShort + '：'), h('code', r.short)),
        h('div.dim', T.pairLeft + ' ', left, '，' + T.pairOnce),
        h('div.rw-hint', withIcon('info', T.pairHint, 'warn')),
        h('div.dim', T.pairOther),
        h('div.rw-acts', copyBtn(r.url, T.copyLink, r.url), btn))));
    btn.replaceChildren(withIcon('refresh-cw', T.pairAgain));
    timer = setInterval(() => {
      const ms = end - Date.now();
      if (!out.isConnected) return stop();
      if (ms <= 0) { stop(); home.append(btn); out.replaceChildren(h('div.dim', T.pairExpired)); return; }
      left.textContent = mmss(ms);
    }, 1000);
  } } }, withIcon('plus', T.pairTitle));
  // start()：還沒顯示配對碼時自動產生一組（運作中又還沒有任何裝置時用，使用者不必再找按鈕）
  // 還沒產生時按鈕單獨一列；產生後移進右欄跟「複製連結」並排（同一顆按鈕，換位置不換物件）
  const home = h('div', btn);
  return { el: h('div.pair', home, out), start: () => { if (!timer && !btn.disabled) btn.click(); } };
}

// 步驟的狀態 → [圖示, 語意色]
const STEP_ICON = { ok: ['circle-check', 'ok'], now: ['triangle-alert', 'warn'], busy: ['loader-circle', 'dim spin'], todo: ['circle', 'dim'], unknown: ['circle-dashed', 'dim'] };

// 回 { steps, pair }：steps＝四個步驟（只展開第一個沒過的，附「現在要做什麼」與按鈕；全部通過時收成一行狀態）；pair＝配對區塊，全部通過才顯示。
// 自己抓資料；伺服器在狀態改變時推 changed/remote，收到就重抓。重畫只換步驟的內容，不動配對區塊（顯示中的 QR code 不會被清掉）。
function stepList() {
  const box = pairBox();
  const urlRow = h('div.rw-url', { hidden: true });
  // 運作中而且一台裝置都還沒配對：直接把 QR code 產生出來（只做一次；之後要再配對由使用者自己按）
  const auto = { canPair: false, none: false, done: false };
  const tryAuto = () => { if (auto.canPair && auto.none && !auto.done) { auto.done = true; box.start(); } };
  const steps = h('div.rw-steps', h('div.dim', '讀取中…'));
  // 標題就叫「配對新裝置」：配對頁的步驟要使用者找這個名字（沒有裝置時配對碼自動產生，按鈕已經換成「重新產生」）
  const pair = h('div.rw-sect', { hidden: true }, h('h3', T.pairTitle), box.el, urlRow);
  let seq = 0, busy = false;
  const action = (a) => (a.kind === 'link' ? extLink(a.href, a.label, 'btn') : a.kind === 'copy' ? copyBtn(a.text, a.label)
    : h('button', { on: { click: recheck } }, withIcon('refresh-cw', T.recheck))); // 檢查中的畫面沒有按鈕，不必處理重複點
  const draw = (r) => {
    if (r && r.off) return; // 剛被關掉（設定頁馬上會重畫）：不畫錯誤
    const v = wizardView(r);
    pair.hidden = !v.canPair;
    // 網址放在配對之後：先配對、再用網址（放在步驟裡會讓人以為複製網址到手機就能用）
    urlRow.hidden = !(v.canPair && v.url);
    if (!urlRow.hidden) urlRow.replaceChildren(h('span.dim', T.urlLabel + '：'), h('code', v.url), copyBtn(v.url, T.copyUrl));
    auto.canPair = v.canPair; tryAuto();
    const detail = () => h('div.rw-now',
      v.title && h('div.rw-now-t', v.title),
      v.todo && h('div', h('b', T.nowLabel + '：'), v.todo),
      v.message && h('div.dim.remote-msg', `${T.detail}：${v.message}`),
      v.actions.length > 0 && h('div.rw-acts', v.actions.map(action)));
    // 全部通過：四個勾沒有要做的事，收成一行
    if (v.summary) return steps.replaceChildren(h('div.rw-step.ok', icon('circle-check', 'ok'), h('div.rw-step-main', h('div.rw-step-t', v.summary))));
    steps.replaceChildren(...[
      // 讀不到狀態：不知道卡在哪一步，錯誤與「重新檢查」放在步驟上面
      v.open < 0 && !v.canPair && v.title && h('div.rw-step.now', icon('triangle-alert', 'warn'), h('div.rw-step-main', detail())),
      ...v.steps.map((s, i) => {
        const [ic, cls] = STEP_ICON[s.status];
        return h('div.rw-step', { class: s.status }, icon(ic, cls), h('div.rw-step-main',
          h('div.rw-step-t', `${i + 1}. ${s.title}`, s.status === 'unknown' && h('span.dim', `（${T.unknown}）`)),
          i === v.open && detail(),
          ));
      })].filter(Boolean));
  };
  async function recheck() {
    if (busy) return;
    busy = true; const mine = ++seq;
    draw({ ok: true, serve: { state: 'checking' } });
    let r; try { r = await api.post('/api/remote/recheck'); } catch (e) { r = offline(e); }
    busy = false;
    if (mine === seq) draw(r);
  }
  async function load() {
    if (busy) return; // 重新檢查進行中：等它的結果
    const mine = ++seq;
    let r; try { r = await api.get('/api/remote/status'); } catch (e) { r = offline(e); }
    if (mine === seq) draw(r);
  }
  whileShown(steps, 'ws:changed', (m) => { if (m.what === 'remote') load(); });
  load();
  return { steps, pair, devices: (n) => { auto.none = n === 0; tryAuto(); } };
}

const fullTime = (ms) => (ms ? new Date(ms).toLocaleString() : '');
// 回一個區塊：已配對的裝置（名稱、配對時間、最後使用時間、是否連線中），每台可撤銷。
// 自己抓資料；伺服器在配對、撤銷、遠端裝置連線或斷線時推 changed/remote，收到就重抓；另外每 30 秒重抓一次，讓「最後使用」跟著走。
function deviceList(onCount) {
  const body = h('div.dev-rows', h('div.dim', '讀取中…'));
  const root = h('div.rw-sect', h('h3', T.devicesTitle), body);
  let seq = 0;
  const revoke = async (d) => {
    const yes = await confirmBox(`撤銷後，「${d.name}」會立刻被登出，要再用得重新配對。\n\n如果是手機掉了，記得也到 Tailscale 的網站把那支手機移除。`, { title: `撤銷「${d.name}」`, icon: 'trash-2', ok: '撤銷', danger: true });
    if (!yes) return;
    let r; try { r = await api.post('/api/remote/devices/revoke', { id: d.id }); } catch (e) { r = offline(e); }
    toast(r.ok ? (r.removed ? `已撤銷「${d.name}」` : '這台裝置已經不在清單上') : (r.error || '撤銷失敗'), { err: !r.ok });
    load();
  };
  const row = (d) => h('div.dev',
    h('div.dev-info',
      h('div', h('b', d.name || '未知裝置'), d.connected && h('span.dev-live', withIcon('circle-check', '連線中', 'ok'))),
      h('div.dim', h('span', { title: fullTime(d.createdAt) }, `配對於 ${ago(d.createdAt) || '不明'}`), '　',
        h('span', { title: fullTime(d.lastUsedAt) }, `最後使用 ${ago(d.lastUsedAt) || '還沒用過'}`))),
    h('button.danger', { on: { click: () => revoke(d) } }, withIcon('trash-2', '撤銷')));
  async function load() {
    const mine = ++seq;
    let r; try { r = await api.get('/api/remote/devices'); } catch (e) { r = { ok: false, error: String(e.message || e) }; }
    if (mine !== seq) return; // 只畫最後一次的結果
    if (r.off) return;        // 剛被關掉（設定頁馬上會重畫）
    if (!r.ok) return body.replaceChildren(h('div.dim', '讀不到裝置清單' + (r.error ? '：' + r.error : '')));
    if (onCount) onCount(r.devices.length);
    if (!r.devices.length) return body.replaceChildren(h('div.dim', T.devicesNone));
    // 最近用過的排前面
    body.replaceChildren(...[...r.devices].sort((a, b) => b.lastUsedAt - a.lastUsedAt).map(row));
  }
  whileShown(root, 'ws:changed', (m) => { if (!m || m.what === 'remote') load(); }, 30000);
  load();
  return root;
}

// 回一個區塊：同一個 Tailscale 帳號底下的其他電腦（唯讀：名稱、在線與否）。資料與頂列的切換器共用同一份（ui/peers.js）。
// 伺服器在 Tailscale 狀態改變時推 changed/remote，切換器重抓後發 'peers'，這裡跟著重畫。
function peerList() {
  const body = h('div.dev-rows', h('div.dim', '讀取中…'));
  const each = h('div.dim', { hidden: true }, PEER_TEXT.each); // 有其他電腦時才需要提醒「各自配對」
  const root = h('div.rw-sect', { hidden: true }, h('h3', T.peersTitle), each, body);
  const row = (p) => h('div.peer', { class: p.online ? '' : 'off' },
    h('div.peer-info', h('div', withIcon('monitor', p.name)), h('div.dim', p.dnsName)),
    h('span.peer-state', p.online ? withIcon('circle-check', '在線', 'ok') : h('span.dim', PEER_TEXT.offline)));
  const draw = () => {
    const r = peersData();
    if (!r) return;
    root.hidden = !r.ok; // 讀不到（Tailscale 還沒連上）：整塊不顯示，該做什麼由上面的步驟說
    if (!r.ok) return;
    each.hidden = !r.peers.length;
    if (!r.peers.length) return body.replaceChildren(h('div.dim', PEER_TEXT.none + '。'));
    body.replaceChildren(...r.peers.map(row));
  };
  whileShown(root, 'peers', draw);
  loadPeers().then(draw);
  return root;
}

const notes = () => h('details.rw-notes', h('summary', icon('chevron-right', 'rw-caret'), T.notesTitle), h('ul', T.notes.map((t) => h('li', t))));

// 設定 → 遠端存取 的整頁內容。開關就是插件的啟用開關（D8）：存檔後伺服器推 changed/plugins，設定頁整頁重畫。
// 遠端裝置（手機）開這一頁只看得到唯讀的狀態：配對、裝置管理、開關都只限那台電腦自己操作（伺服器也會擋）。
export function remoteWizard() {
  const on = plug.switch('remote.remote'); // 設定頁顯示插件本身的開關，不看目前分頁的 agent（#80）
  const sw = h('input', { type: 'checkbox', checked: on });
  const swText = h('span', on ? T.switchOn : T.switchOff);
  sw.onchange = async () => {
    const want = sw.checked;
    sw.disabled = true;
    let r; try { r = await api.post('/api/plugins/toggle', { id: 'remote', on: want }); } catch (e) { r = offline(e); }
    sw.disabled = false;
    if (!r.ok) { sw.checked = !want; return toast(r.error || '切換失敗', { err: true }); }
    swText.textContent = want ? T.switchOn : T.switchOff;
    toast(`${T.name}：${want ? T.switchOn : T.switchOff}`);
  };
  const toggle = h('label.rw-switch', sw, swText);
  const head = h('div.rw-head', h('div.rw-title', withIcon('globe', T.name)));
  const body = h('div.rw-body');
  // 一句介紹只在關著時給（決定要不要開的時候才需要）；開著之後畫面本身就說明了
  const root = h('div.rw', head, !on && h('div.rw-lead', T.lead), body);
  const prep = () => [h('div.rw-sect', h('h3', T.prepTitle), h('ul', T.prep.map((t) => h('li', t))), h('div.rw-acts', extLink(DOWNLOAD_URL, T.download, 'btn')), h('div.dim', T.prepNext)), notes()];
  // 開關等知道是本機才畫：遠端裝置（或還不知道是不是遠端）看不到任何只限本機的操作
  const show = (peers) => {
    const mode = wizardMode({ on, peers });
    if (mode === 'unknown') {
      const again = h('button', { on: { click: () => { again.disabled = true; loadPeers().then((p) => show(p || peersData())); } } }, withIcon('refresh-cw', T.retry));
      const box = h('div.rw-sect', h('div.rw-hint', withIcon('triangle-alert', T.unknownMode, 'warn')), h('div.rw-acts', again));
      body.replaceChildren(box);
      return whileShown(box, 'peers', () => { if (wizardMode({ on, peers: peersData() }) !== 'unknown') show(peersData()); }); // 之後自動抓到了就換掉
    }
    if (mode === 'remote') {
      const name = peers.self && peers.self.name;
      return body.replaceChildren(
        h('div.rw-sect', name && h('div', h('span.dim', T.remoteNow + '：'), withIcon('monitor', name)), h('div.rw-hint', withIcon('info', T.remoteOnly, 'dim'))),
        peerList(), notes());
    }
    head.append(toggle);
    const { steps, pair, devices } = stepList();
    body.replaceChildren(steps, pair, deviceList(devices), peerList(), notes());
  };
  if (!on) { head.append(toggle); body.append(...prep()); }
  // 開著：先知道這個瀏覽器是不是從遠端連進來的，再決定畫哪一種（遠端不可以去呼叫只限本機的 API）
  else if (peersData() && typeof peersData().remote === 'boolean') show(peersData());
  else { body.append(h('div.dim', '讀取中…')); loadPeers().then((p) => show(p || peersData())); }
  return root;
}
