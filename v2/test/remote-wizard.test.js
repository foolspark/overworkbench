// 遠端存取設定精靈（spec T-001 切片 S7、AC7.2）的純邏輯：伺服器的狀態 → 四個步驟各自的狀態、展開哪一步、能不能配對。
// 畫面（ui/remote.js）只照這份結果畫。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { wizardView, wizardMode, SERVE_VIEW, WIZ_TEXT, DOWNLOAD_URL } from '../web/js/remotewizard.js';
import { SERVE_STATES } from '../core/remote.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const id = { login: 'owner@example.com', dnsName: 'demo-mac.tail0000.ts.net', name: 'Demo Mac' };
const res = (serve, extra = {}) => ({ ok: true, enabled: true, running: true, port: 5000, publicPort: 8443, identity: id, url: 'https://demo-mac.tail0000.ts.net:8443/', serve, ...extra });
const st = (v) => v.steps.map((s) => s.status);
const kinds = (v) => v.actions.map((a) => a.kind);

test('AC7.2 四個步驟的順序固定：安裝 → 登入連線 → 啟用 Serve → 運作中', () => {
  const v = wizardView(res({ state: 'running', url: 'https://demo-mac.tail0000.ts.net:8443/' }));
  assert.equal(v.steps.length, 4);
  assert.match(v.steps[0].title, /安裝.*Tailscale/); assert.match(v.steps[1].title, /登入.*連線/);
  assert.match(v.steps[2].title, /Serve/); assert.match(v.steps[3].title, /遠端存取運作中/);
  // 還沒通過的步驟用「要做的事」當標題，不可以寫成已經完成的樣子
  const t = wizardView(res({ state: 'port-taken' }));
  assert.doesNotMatch(t.steps[3].title, /運作中/); assert.match(t.steps[1].title, /owner@example\.com/);
});

test('AC7.2 運作中：四步都通過、沒有展開的步驟、可以配對，第四步帶對外網址（可複製）', () => {
  const v = wizardView(res({ state: 'running', url: 'https://demo-mac.tail0000.ts.net:8443/' }));
  assert.deepEqual(st(v), ['ok', 'ok', 'ok', 'ok']);
  assert.equal(v.open, -1); assert.equal(v.canPair, true);
  assert.equal(v.url, 'https://demo-mac.tail0000.ts.net:8443/');
  assert.match(v.steps[1].title, /owner@example\.com/, '看得到是哪個帳號');
  // 全部通過時畫面收成一行：summary 要說運作中、帶帳號；沒全過時沒有 summary（照常展開步驟）
  assert.match(v.summary, /遠端存取運作中.*owner@example\.com/);
  assert.equal(wizardView(res({ state: 'port-taken' })).summary, '');
  assert.equal(wizardView(null).summary, '');
  // 伺服器說 running，但遠端入口其實沒開（不該發生）：不讓配對、不可以四步全綠卻沒有下一步
  const odd = wizardView(res({ state: 'running', url: 'x' }, { running: false }));
  assert.equal(odd.canPair, false); assert.equal(odd.open, 3); assert.deepEqual(kinds(odd), ['recheck']);
  assert.equal(odd.summary, '', '沒有真的運作時不可以收成「運作中」');
});

test('AC7.2 沒裝 Tailscale：卡在第一步，給官方下載網址與重新檢查；後面的步驟待處理', () => {
  const v = wizardView(res({ state: 'not-installed' }));
  assert.deepEqual(st(v), ['now', 'todo', 'todo', 'todo']);
  assert.equal(v.open, 0); assert.equal(v.canPair, false);
  assert.equal(DOWNLOAD_URL, 'https://tailscale.com/download');
  assert.deepEqual(v.actions.map((a) => [a.kind, a.href || '']), [['link', 'https://tailscale.com/download'], ['recheck', '']]);
  assert.ok(v.todo, '有「現在要做什麼」');
});

test('AC7.2 未登入／沒連線：第一步通過、卡在第二步', () => {
  for (const state of ['not-logged-in', 'not-connected']) {
    const v = wizardView(res({ state }, { identity: null, url: null }));
    assert.deepEqual(st(v), ['ok', 'now', 'todo', 'todo'], state);
    assert.equal(v.open, 1); assert.deepEqual(kinds(v), ['recheck']);
  }
});

test('AC7.2 Serve 未啟用：卡在第三步，給啟用頁面的連結、複製網址、重新檢查；沒抓到網址時改用文字說明', () => {
  const u = 'https://login.tailscale.com/f/serve?node=n1';
  const v = wizardView(res({ state: 'serve-disabled', enableUrl: u }));
  assert.deepEqual(st(v), ['ok', 'ok', 'now', 'todo']);
  assert.equal(v.open, 2);
  assert.deepEqual(v.actions.map((a) => [a.kind, a.href || a.text || '']), [['link', u], ['copy', u], ['recheck', '']]);
  const none = wizardView(res({ state: 'serve-disabled' }));
  assert.deepEqual(kinds(none), ['recheck']);
  assert.match(none.todo, /Tailscale.*管理後台/);
  // 只把 Tailscale 自己的 https 網址做成連結（那段文字來自指令輸出）
  for (const bad of ['http://evil.example/', 'https://x.tailscale.com.evil.example/', 'https://other.tailscale.com/x', 'http://login.tailscale.com/f/serve']) assert.deepEqual(kinds(wizardView(res({ state: 'serve-disabled', enableUrl: bad }))), ['recheck'], bad);
});

test('AC7.2 例外狀態放在第四步：位置被佔用、另一個視窗負責、其他錯誤、還沒開始', () => {
  const taken = wizardView(res({ state: 'port-taken' }));
  assert.deepEqual(st(taken), ['ok', 'ok', 'ok', 'now']);
  assert.match(taken.title, /8443/);
  // 這幾種狀態下前三步沒有真的檢查過（另一個視窗負責時根本不執行 tailscale）：不可以畫成通過
  for (const state of ['other-instance', 'error', 'idle']) {
    const v = wizardView(res({ state, message: 'boom' }));
    assert.deepEqual(st(v), ['unknown', 'unknown', 'unknown', 'now'], state);
    assert.equal(v.open, 3); assert.equal(v.canPair, false);
    assert.deepEqual(kinds(v), ['recheck'], state);
  }
  assert.equal(wizardView(res({ state: 'error', message: 'boom' })).message, 'boom', '原始錯誤訊息附在下面');
});

test('AC7.2 檢查中：第一步轉圈、沒有按鈕；讀不到狀態：四步都未知、給錯誤訊息與重新檢查', () => {
  const c = wizardView(res({ state: 'checking' }));
  assert.deepEqual(st(c), ['busy', 'todo', 'todo', 'todo']);
  assert.deepEqual(c.actions, []); assert.equal(c.canPair, false);
  assert.match(c.steps[0].title, /正在檢查/, '檢查中那一列不可以寫成「要你去安裝」'); assert.equal(c.title, '');
  const bad = wizardView({ ok: false, error: '連不上工作台' });
  assert.deepEqual(st(bad), ['unknown', 'unknown', 'unknown', 'unknown']);
  assert.match(bad.title, /讀不到/); assert.equal(bad.message, '連不上工作台'); assert.deepEqual(kinds(bad), ['recheck']);
  assert.deepEqual(st(wizardView(null)), ['unknown', 'unknown', 'unknown', 'unknown']);
  // 伺服器多了一個這裡不認得的狀態：當成其他錯誤，不會畫成通過
  assert.deepEqual(st(wizardView(res({ state: 'brand-new' }))), ['unknown', 'unknown', 'unknown', 'now']);
});

test('狀態對照沿用伺服器的 SERVE_STATES：每個狀態都有對照，沒有多的', () => {
  assert.deepEqual(Object.keys(SERVE_VIEW).sort(), SERVE_STATES.filter((s) => s !== 'running').sort());
  for (const s of SERVE_STATES) {
    const v = wizardView(res({ state: s, url: 'https://x.ts.net:8443/' }));
    if (s === 'running' || s === 'checking') continue;
    assert.ok(v.title && v.todo, `${s} 要有一行白話與「現在要做什麼」`);
    assert.ok(v.open >= 0, s);
  }
});

test('AC7.2 畫面模式：關著只有說明；遠端裝置只看唯讀狀態（不碰只限本機的 API）；本機開著才是步驟清單', () => {
  assert.equal(wizardMode({ on: false, peers: null }), 'off');
  assert.equal(wizardMode({ on: true, peers: { ok: true, remote: false } }), 'wizard');
  assert.equal(wizardMode({ on: true, peers: { ok: true, remote: true } }), 'remote');
  assert.equal(wizardMode({ on: true, peers: { ok: false, remote: true, error: 'x' } }), 'remote', '清單讀不到時仍認得出是遠端');
  // 還不知道是不是遠端（請求根本沒到伺服器）：不可以當成本機、畫出開關與只限本機的按鈕
  assert.equal(wizardMode({ on: true, peers: { ok: false, error: 'x' } }), 'unknown');
  assert.equal(wizardMode({ on: true, peers: null }), 'unknown');
  assert.equal(wizardMode({ on: true, peers: { ok: false, remote: false, error: 'x' } }), 'wizard', '本機、Tailscale 還沒連上：照常走步驟');
  assert.equal(wizardMode({ on: false, peers: { ok: true, remote: true } }), 'off');
});

test('精靈的文案是白話：主流程不出現要查文件才懂的術語，也沒有箭頭符號（emoji 由 no-emoji.test.js 掃）', () => {
  const texts = [];
  const walk = (o) => { if (typeof o === 'string') texts.push(o); else if (o && typeof o === 'object') Object.values(o).forEach(walk); };
  walk(WIZ_TEXT); walk(SERVE_VIEW);
  for (const s of SERVE_STATES) { const v = wizardView(res({ state: s, url: 'https://x.ts.net:8443/', enableUrl: 'https://login.tailscale.com/f/serve' })); walk([v.title, v.todo, v.steps.map((x) => x.title), v.actions.map((a) => a.label)]); }
  assert.ok(texts.length > 30);
  for (const t of texts) {
    assert.doesNotMatch(t, /listener|127\.0\.0\.1|localhost|tailnet|proxy|遠端入口|本機入口|對外埠|\bPID\b|cookie|token/i, t);
    assert.doesNotMatch(t, /[→←↑↓⇒➜▶✓✕]/u, t);
  }
  // 「Serve」是 Tailscale 網頁上的按鈕名稱，非出現不可：第一次提到的地方要有一句白話
  assert.match(SERVE_VIEW['serve-disabled'].todo, /Serve.*(讓|才能)/);
  assert.match(WIZ_TEXT.pairHint, /手機.*Tailscale.*同一個帳號/); assert.match(WIZ_TEXT.pairHint, /轉圈/);
  assert.equal(WIZ_TEXT.notes.length, 3);
});

test('畫面接線（讀原始碼守門）：設定頁有「遠端存取」分類；插件關著與遠端裝置不呼叫只限本機的 API', () => {
  const settings = fs.readFileSync(path.join(ROOT, 'web/js/agentpage-map.js'), 'utf8'); // 分類列（#120 起定義在 agentpage-map.js，settings.js import）
  assert.match(settings, /export const PAGES = \[[^\]]*'插件', '遠端存取'/);
  const ui = fs.readFileSync(path.join(ROOT, 'web/js/ui/remote.js'), 'utf8');
  assert.match(ui, /wizardMode\(/);
  assert.doesNotMatch(ui, /const SERVE_VIEW/, '狀態對照只有 remotewizard.js 那一份');
});
