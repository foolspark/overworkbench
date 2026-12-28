// actionbar.js — 終端下方的釘選動作列
import { $, h } from '../util.js';
import { S, togglePin, savePins } from '../store.js';
import { menu } from './layer.js';
import { runAction, openPalette, actionLabel, visibleActions, tuiOf } from './palette.js';
import { activeTab } from '../tabs.js';
import { lazyCall } from '../lazy.js';
const editAction = (...a) => lazyCall('settings', 'editAction', ...a); // 設定頁用到才載（T-013）
import { holdToSort, flashDrop } from './dragsort.js';
import { isMobile } from '../mobile.js';
import { track } from '../track.js';

let drawnFor = null; // 畫動作列時依的 TuiProfile（JSON）：切分頁時 agent 不同才重畫
export function renderActionbar() {
  drawnFor = JSON.stringify(tuiOf(activeTab()) || null);
  const byId = new Map(visibleActions().map((a) => [a.id, a])); // 目前分頁的 agent 不支援的動作不畫（pins 不動）
  const pins = S.actions.pins.map((id) => byId.get(id)).filter(Boolean);
  $('#actionbar').replaceChildren(
    ...pins.map((a) => {
      const b = h('button', { title: (a.desc ? a.desc + '\n' : '') + (a.text || '').slice(0, 300) + (a.submit === false ? '\n（只填入、不送出）' : '') + '\n（桌面版面：長按可左右拖曳調整順序；手機版面到「更多」裡排）', on: { click: () => { track('action'); runAction(a); } } }, actionLabel(a)); // 使用計數只記「動作」類別，不記動作名稱（D7）
      b.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        menu(e.clientX, e.clientY, [
          { icon: 'pin-off', label: '取消釘選', fn: () => togglePin(a.id) },
          a.user && { icon: 'pencil', label: '編輯', fn: () => editAction(a) },
        ]);
      });
      b.dataset.aid = a.id;
      b.addEventListener('pointerdown', (e) => sortBar(e, b));
      return b;
    }),
    h('button.more', { title: '全部動作；點釘選圖示選擇要顯示在動作列的項目', on: { click: () => openPalette('action', '', { lock: true }) } }, '更多'));
}

// 切分頁：換了 agent（TuiProfile 不同）才重畫，同一種 agent 之間切換不動 DOM
export function syncActionbarAgent() { if (JSON.stringify(tuiOf(activeTab()) || null) !== drawnFor) renderActionbar(); }

// 長按動作按鈕後左右拖曳換位，放開時寫回 pins。
function sortBar(e, b) {
  // 手機版面（#55 定案）：動作列只左右滑動捲動、點按執行——長按拖曳會跟橫向捲動打架；順序到「更多」裡拖。按下當下判斷（視窗可能拉寬拉窄）
  if (isMobile()) return;
  const bar = $('#actionbar'), buttons = () => [...bar.querySelectorAll('button[data-aid]')];
  holdToSort(e, b, {
    box: bar, items: buttons, axis: 'x',
    onDrop: async () => {
      // 只重排看得到的那幾項所佔的位置：這個 agent 不支援而沒畫出來的 pins 留在原位（同命令面板的 sortPinned，#77）
      const order = buttons().map((x) => x.dataset.aid);
      const all = S.actions.pins, slots = all.map((id, k) => (order.includes(id) ? k : -1)).filter((k) => k >= 0);
      const next = [...all]; slots.forEach((k, n) => { next[k] = order[n]; });
      if (JSON.stringify(next) === JSON.stringify(all)) return;
      await savePins(next); // 重抓動作清單，經 bus 同步重繪動作列
      flashDrop($(`#actionbar button[data-aid="${CSS.escape(b.dataset.aid)}"]`));
    },
  });
}
