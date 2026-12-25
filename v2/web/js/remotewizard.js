// remotewizard.js — 遠端存取設定精靈（T-001 R7、AC7.2）的純邏輯與文案：伺服器的狀態 → 四個步驟各自的狀態、展開哪一步、
// 現在要做什麼、有哪些按鈕。不碰 DOM，node 測試直接載入；畫面在 ui/remote.js。
// 資料來自 GET /api/remote/status：{ ok, running, publicPort, identity: { login, name, dnsName }, url, serve: { state, url?, enableUrl?, message? } }。

export const DOWNLOAD_URL = 'https://tailscale.com/download';

export const WIZ_TEXT = {
  name: '遠端存取',
  lead: '在外面用手機或另一台電腦的瀏覽器，操作這台電腦上的工作台。透過 Tailscale 連線，只有你自己的裝置連得到。',
  switchOn: '已開啟', switchOff: '已關閉',
  prepTitle: '需要先準備',
  prep: ['這台電腦和手機都安裝 Tailscale（免費）。', '兩邊登入同一個 Tailscale 帳號。'],
  prepNext: '準備好之後打開上面的開關，工作台會帶你一步一步完成。',
  download: '下載 Tailscale',
  recheck: '重新檢查',
  nowLabel: '現在要做什麼',
  unknown: '還沒檢查',
  detail: '詳細訊息',
  urlLabel: '配對過的裝置之後直接開',
  copyUrl: '複製網址',
  pairTitle: '配對新裝置',
  running: '遠端存取運作中',
  pairHint: '手機要先裝 Tailscale、登入同一個帳號，否則只會一直轉圈。',
  pairOther: '另一台電腦：在它頂列的電腦選單選這台，輸入配對碼。',
  pairLeft: '剩餘',
  pairOnce: '只能用一次',
  copyLink: '複製連結',
  pairShort: '配對碼',
  pairAgain: '重新產生',
  pairExpired: '配對碼已過期，要配對請重新產生。',
  devicesTitle: '已配對的裝置',
  devicesNone: '還沒有配對任何裝置。',
  peersTitle: '其他電腦',
  notesTitle: '注意事項',
  notes: [
    '電腦要開著、不能睡眠：電腦睡著了，手機就連不上。',
    '不要邀請別人加入你的 Tailscale 帳號：在同一個帳號裡的裝置都連得到這台電腦。',
    '手機掉了：到 Tailscale 的網站把那支手機移除，再到電腦上的工作台，在「設定」裡的「遠端存取」把它撤銷。兩邊都要做。',
  ],
  remoteNow: '你現在連到的電腦',
  remoteOnly: '配對與裝置管理要在那台電腦上操作。',
  openPage: '設定遠端存取',
  unknownMode: '連不上工作台，暫時讀不到遠端存取的狀態。',
  retry: '再試一次',
  remoteToggle: '只能在那台電腦上開關',
};

const STEPS = [
  { ok: '這台電腦已安裝 Tailscale', todo: '在這台電腦安裝 Tailscale' },
  { ok: 'Tailscale 已登入並連線', todo: '登入 Tailscale 並連線' },
  { ok: 'Tailscale 的 Serve 功能已啟用', todo: '啟用 Tailscale 的 Serve 功能' },
  { ok: '遠端存取運作中', todo: '啟動遠端存取' },
];

// 各狀態（伺服器的 serve.state，見 core/remote.js 的 SERVE_STATES；running 不在這裡）→ 卡在第幾步（1～4）、一行白話、現在要做什麼。
// checked：卡在第 4 步時，前三步是不是真的檢查過（另一個視窗負責、還沒開始、其他錯誤時沒有，不可以畫成通過）。
export const SERVE_VIEW = {
  checking: { step: 1, busy: true, title: '正在檢查 Tailscale…', todo: '' },
  'not-installed': { step: 1, title: '這台電腦找不到 Tailscale', todo: '下載並安裝 Tailscale，用你的帳號登入，再回來按「重新檢查」。' },
  'not-logged-in': { step: 2, title: 'Tailscale 還沒登入', todo: '打開這台電腦上的 Tailscale，登入你的帳號，再按「重新檢查」。' },
  'not-connected': { step: 2, title: 'Tailscale 沒有連線', todo: '打開這台電腦上的 Tailscale 並按連線，再按「重新檢查」。' },
  'serve-disabled': { step: 3, title: '你的 Tailscale 帳號還沒啟用 Serve', todo: 'Serve 是 Tailscale 的功能，讓你自己的其他裝置能連到這台電腦上的工作台。到 Tailscale 的網頁按一下啟用（只要做一次），再回來按「重新檢查」。' },
  'port-taken': { step: 4, checked: true, title: '這台電腦的 Tailscale 已經在分享另一個服務', todo: '它佔用了工作台要用的位置，工作台不會動它。把那個服務停掉或換到別的位置之後，按「重新檢查」。' },
  'other-instance': { step: 4, title: '遠端存取由另一個工作台視窗負責', todo: '同時只有一個工作台視窗負責遠端存取，配對請到那個視窗操作。要改由這個視窗負責：關掉那個視窗，再按「重新檢查」。' },
  idle: { step: 4, title: '遠端存取還沒開始運作', todo: '通常幾秒內就會接上；沒有的話按「重新檢查」。' },
  error: { step: 4, title: '遠端存取沒有接上', todo: '確認這台電腦上的 Tailscale 開著，再按「重新檢查」。還是不行的話，下面是 Tailscale 回的訊息。' },
};
const NO_ENABLE_URL = '沒抓到啟用頁面的網址：請到 Tailscale 的管理後台啟用 Serve，再回來按「重新檢查」。';

// 啟用頁面的網址來自 tailscale 指令的輸出：只把 Tailscale 自己的 https 網址做成連結
const tailscaleUrl = (u) => { try { const x = new URL(u); return x.protocol === 'https:' && /^(login\.)?tailscale\.com$/i.test(x.hostname) ? x.href : null; } catch { return null; } };

// 畫面要畫哪一種：off 插件關著（只有說明）｜remote 這個瀏覽器是從遠端連進來的（唯讀）｜wizard 步驟清單｜
// unknown 還不知道是不是遠端（連不上工作台）：不畫開關與任何只限本機的操作，只給重試
// peers：GET /api/remote/peers 的回應（remote 欄位由伺服器依入口判定，成功失敗都帶）
export const wizardMode = ({ on, peers }) => (!on ? 'off' : !peers || typeof peers.remote !== 'boolean' ? 'unknown' : peers.remote ? 'remote' : 'wizard');

// 第二步通過時附上是哪個帳號
const who = (steps, r) => { if (steps[1].status === 'ok' && r.identity && r.identity.login) steps[1].title += `（${r.identity.login}）`; };

// 回 { steps: [{ status, title }], open, title, todo, message, actions, canPair, url, summary }
//   summary：全部通過時收成一行的狀態（含帳號）；沒全過時是空字串
//   status：ok 通過｜now 卡在這一步｜busy 檢查中｜todo 還沒輪到｜unknown 沒檢查過
//   open：展開的步驟（0～3），-1＝都通過
//   actions：[{ kind: 'link', href, label } | { kind: 'copy', text, label } | { kind: 'recheck' }]
export function wizardView(r) {
  const sv = r && r.ok && r.serve && typeof r.serve.state === 'string' ? r.serve : null;
  const mk = (status, i) => ({ status, title: status === 'ok' ? STEPS[i].ok : STEPS[i].todo });
  if (!sv) {
    return { steps: STEPS.map((_, i) => mk('unknown', i)), open: -1, title: '讀不到遠端存取的狀態', todo: '', message: (r && r.error) || '',
      actions: [{ kind: 'recheck' }], canPair: false, url: '', summary: '' };
  }
  // 伺服器說運作中，遠端入口卻沒開（不該發生）：當成還沒開始，給「重新檢查」，不要四步全綠卻沒有下一步
  if (sv.state === 'running' && r.running) {
    const steps = STEPS.map((_, i) => mk('ok', i));
    who(steps, r);
    const login = r.identity && r.identity.login;
    return { steps, open: -1, title: '', todo: '', message: '', actions: [], canPair: true, url: sv.url || r.url || '',
      summary: WIZ_TEXT.running + (login ? `（${login}）` : '') };
  }
  const view = sv.state === 'running' ? SERVE_VIEW.idle : SERVE_VIEW[sv.state] || SERVE_VIEW.error;
  const at = view.step - 1;
  const before = view.step < 4 || view.checked ? 'ok' : 'unknown';
  const steps = STEPS.map((_, i) => mk(i < at ? before : i === at ? (view.busy ? 'busy' : 'now') : 'todo', i));
  if (view.busy) steps[at].title = view.title; // 檢查中：還不知道缺哪一步，這一列只寫「正在檢查」
  who(steps, r);
  const actions = [];
  let todo = view.todo;
  if (sv.state === 'not-installed') actions.push({ kind: 'link', href: DOWNLOAD_URL, label: WIZ_TEXT.download });
  if (sv.state === 'serve-disabled') {
    const u = tailscaleUrl(sv.enableUrl);
    if (u) actions.push({ kind: 'link', href: u, label: '開啟啟用頁面' }, { kind: 'copy', text: u, label: WIZ_TEXT.copyUrl });
    else todo = NO_ENABLE_URL;
  }
  if (!view.busy) actions.push({ kind: 'recheck' });
  const title = sv.state === 'port-taken' ? `${view.title}（${r.publicPort || 8443}）` : view.title;
  return { steps, open: at, title: view.busy ? '' : title, todo, message: view.busy ? '' : (sv.message || ''), actions, canPair: false, url: '', summary: '' };
}
