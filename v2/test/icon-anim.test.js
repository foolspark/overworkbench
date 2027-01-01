// 點擊圖示動態（#107，spec #95）：對應表的純邏輯、對應表與素材（icons.svg／style.css／授權檔）不脫節、接線守門、
// 以及用假 DOM 驗 playIcon 的外部行為（掛 class、結束移除、連點重播、disabled／減少動態／轉圈不播）。
import * as WS from './web-src.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ICON_ANIMS, iconAnim, iconNameFromHref } from '../web/js/icon-anim-map.js';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const read = (...p) => fs.readFileSync(path.join(WEB, ...p), 'utf8');

test('已登記的圖示回動畫；未登記、未知、空值回 null 且不拋錯', () => {
  assert.equal(iconAnim('refresh-cw'), 'ic-anim-refresh');
  assert.equal(iconAnim('trash-2'), null); // lucide-animated 沒有 trash-2／pin／star，不硬湊
  for (const v of [undefined, null, '', 42, {}, 'constructor', '__proto__', 'toString']) assert.equal(iconAnim(v), null);
});

test('第一批（#108）：每個新增圖示都有對應、各自不同的動畫，且 icons.svg 有該圖示', () => {
  const expect = { copy: 'ic-anim-copy', check: 'ic-anim-check', settings: 'ic-anim-settings', download: 'ic-anim-download',
    'rotate-ccw': 'ic-anim-rotate-ccw', sparkles: 'ic-anim-sparkles', search: 'ic-anim-search', 'scan-search': 'ic-anim-scan' };
  const svg = read('icons.svg');
  for (const [n, a] of Object.entries(expect)) {
    assert.equal(iconAnim(n), a, n);
    assert.equal(iconAnim(n, { reduced: true }), null, `${n} 減少動態`);
    assert.equal(iconAnim(n, { disabled: true }), null, `${n} disabled`);
    assert.ok(svg.includes(`<symbol id="i-${n}"`));
  }
  const all = Object.values(ICON_ANIMS);
  assert.equal(new Set(all).size, all.length, '動畫名稱不可重複');
  assert.equal(all.length, 9);
});

test('結束時畫面要回到靜態：每個 keyframes 不可停在非原樣（沒有 forwards、沒有 100%／to 的位移）', () => {
  const css = WS.css();
  for (const anim of Object.values(ICON_ANIMS)) {
    const rule = new RegExp(`\\.${anim}\\s*\\{([^}]*)\\}`).exec(css)[1];
    assert.ok(!/forwards|both|infinite/.test(rule), `${anim} 不可 forwards／infinite`);
    const kf = new RegExp(`@keyframes\\s+${anim}\\s*\\{([\\s\\S]*?\\}\\s*)\\}`).exec(css)[1];
    if (anim === 'ic-anim-settings') continue; // 齒輪轉 180deg：圖形點對稱，結尾與原樣重合，class 拿掉不會跳
    assert.ok(!/(^|[\s}])(100%|to)\s*\{/.test(kf), `${anim} 結尾要靠隱含的原樣，不寫 100%／to`);
  }
});

test('減少動態、disabled、轉圈中都回 null', () => {
  assert.equal(iconAnim('refresh-cw', { reduced: true }), null);
  assert.equal(iconAnim('refresh-cw', { disabled: true }), null);
  assert.equal(iconAnim('refresh-cw', { spinning: true }), null);
  assert.equal(iconAnim('refresh-cw', { reduced: false, disabled: false }), 'ic-anim-refresh');
});

test('iconNameFromHref', () => {
  assert.equal(iconNameFromHref('#i-refresh-cw'), 'refresh-cw');
  assert.equal(iconNameFromHref('#x'), null);
  assert.equal(iconNameFromHref(null), null);
});

test('對應表與素材一致：圖示在 icons.svg、動畫有 @keyframes 與 class、授權檔存在', () => {
  const svg = read('icons.svg'), css = WS.css();
  for (const [name, anim] of Object.entries(ICON_ANIMS)) {
    assert.ok(svg.includes(`<symbol id="i-${name}"`), `icons.svg 沒有 ${name}`);
    assert.ok(new RegExp(`@keyframes\\s+${anim}\\b`).test(css), `style.css 沒有 @keyframes ${anim}`);
    assert.ok(new RegExp(`\\.${anim}\\s*\\{[^}]*animation:[^}]*${anim}`).test(css), `style.css 沒有 .${anim} 的 animation`);
  }
  const lic = read('icons.anim.LICENSE');
  assert.match(lic, /MIT License/);
  assert.match(lic, /pqoqubbw/);
  assert.match(lic, /github\.com\/pqoqubbw\/icons/);
  assert.match(lic, /ppcvote\/ultralab-anim-icons/);
  assert.match(lic, /Copyright \(c\) 2026 Ultra Lab/);
  assert.equal((lic.match(/MIT License/g) || []).length, 2, '兩份 MIT 授權全文');
});

test('動畫只動 transform、時長走 token（不寫死毫秒）', () => {
  const css = WS.css();
  for (const anim of Object.values(ICON_ANIMS)) {
    const kf = new RegExp(`@keyframes\\s+${anim}\\s*\\{([\\s\\S]*?\\}\\s*)\\}`).exec(css)[1];
    assert.ok(!/(width|height|margin|padding|top|left|inset)\s*:/.test(kf));
    const rule = new RegExp(`\\.${anim}\\s*\\{([^}]*)\\}`).exec(css)[1];
    assert.match(rule, /var\(--motion-(fast|base|slow)\)/);
    assert.ok(!/\d(ms|s)\b/.test(rule.replace(/var\([^)]*\)/g, '')));
  }
});

test('接線守門：委派在 document capture、不 preventDefault／stopPropagation、app.js 有掛、不載入外部資源', () => {
  const src = read('js', 'icon-anim.js');
  assert.ok(!/preventDefault|stopPropagation|stopImmediatePropagation/.test(src.replace(/\/\/.*$/gm, '')));
  assert.match(src, /addEventListener\('click'/);
  assert.match(read('js', 'app.js'), /wireIconAnim\(\)/);
  assert.ok(!/https?:\/\/|import\(|fetch\(/.test(src.replace(/\/\/.*$/gm, '')));
});

// ── 假 DOM：playIcon 的外部行為 ──
function fakeSvg({ href = '#i-refresh-cw', disabled = false, spin = false } = {}) {
  const cls = new Set(spin ? ['ic', 'spin'] : ['ic']);
  const listeners = {};
  const btn = { disabled, getAttribute: () => null };
  return {
    cls, listeners, btn,
    classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c) },
    querySelector: () => ({ getAttribute: () => href }),
    closest: () => btn,
    getBoundingClientRect() { this.reflows = (this.reflows || 0) + 1; return {}; },
    addEventListener(t, f) { listeners[t] = f; }, removeEventListener(t) { delete listeners[t]; },
  };
}

test('playIcon：掛 class、animationend 後移除；連點先移除再重掛（有 reflow）；disabled／減少動態／轉圈不播', async () => {
  const { playIcon } = await import('../web/js/icon-anim.js');
  const a = fakeSvg();
  assert.equal(playIcon(a, { reduced: false }), true);
  assert.ok(a.cls.has('ic-anim-refresh'));
  const r1 = a.reflows;
  assert.equal(playIcon(a, { reduced: false }), true); // 連點
  assert.ok(a.reflows > r1, '重播前要強制 reflow');
  assert.ok(a.cls.has('ic-anim-refresh'));
  a.listeners.animationend({ target: a, animationName: 'other' }); // 名稱不符不算
  assert.ok(a.cls.has('ic-anim-refresh'));
  a.listeners.animationend({ target: a, animationName: 'ic-anim-refresh' });
  assert.ok(!a.cls.has('ic-anim-refresh'));
  assert.equal(a.listeners.animationend, undefined);

  assert.equal(playIcon(fakeSvg({ disabled: true }), { reduced: false }), false);
  const b = fakeSvg(); assert.equal(playIcon(b, { reduced: true }), false); assert.ok(!b.cls.has('ic-anim-refresh'));
  assert.equal(playIcon(fakeSvg({ spin: true }), { reduced: false }), false);
  assert.equal(playIcon(fakeSvg({ href: '#i-trash-2' }), { reduced: false }), false);
});
