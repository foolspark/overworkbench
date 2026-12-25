// T-026（CC-73）：詳細接續文件的純邏輯（v2/web/js/fullho-map.js）；CC-82 拿掉自動詳細接續後，舊的設定與狀態鍵正規化時丟掉。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isFullPrompt, newPrefill, maskSecrets, MASK } from '../web/js/fullho-map.js';
import { normalizeSettings, normalizeState } from '../core/settings.js';

// 假憑證在執行期串接，追蹤檔裡不留完整 token 字面值（T-017 公開閘門 D15）
const FAKE_GH = 'gh' + 'p_' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const FAKE_AWS = 'AK' + 'IA' + 'ABCDEFGHIJKLMNOP';
const ID = '0f8e2c4a-1111-4222-8333-944455556666';

test('CC-82 舊的自動詳細接續設定與逐筆覆寫，正規化時丟掉', () => {
  const se = normalizeSettings({ fullHandoffAuto: true, fullHandoffModel: 'opus' });
  assert.equal(Object.hasOwn(se, 'fullHandoffAuto'), false);
  assert.equal(Object.hasOwn(se, 'fullHandoffModel'), false);
  assert.equal(Object.hasOwn(normalizeState({ fullHandoff: { [ID]: true } }), 'fullHandoff'), false);
});

test('AC6.2 新對話第一句只帶路徑', () => {
  const p = `C:\\cc-home\\.claude\\handoff\\${ID}-full.md`;
  const s = newPrefill({ oldId: ID, paths: [p] });
  assert.equal(/[\r\n]/.test(s), false);
  assert.ok(s.includes(p));
  assert.ok(s.includes(ID.slice(0, 8)));
  assert.ok(s.length < 400, String(s.length));
  assert.ok(!s.includes('## 目標'));
  const two = newPrefill({ oldId: ID, paths: [p, p.replace('-full', '-brief')] });
  assert.ok(two.includes('，再讀 ') && two.includes('-brief.md'));
});

test('舊版注入句仍認得（擷取時不算使用者原話）', () => {
  assert.equal(isFullPrompt('（工作台自動訊息）這個對話已閒置約 50 分鐘，提示快取快過期。'), true);
  assert.equal(isFullPrompt('  （工作台自動訊息）這個對話已閒置約 50 分鐘'), true);
  assert.equal(isFullPrompt('幫我看一下 bug'), false);
});

test('maskSecrets：憑證片段換成遮蔽字', () => {
  const cases = [
    'key sk-ant-api03-abcdefghijklmnop done',
    'openai sk-abcdefghijklmnopqrstuvwxyz123456',
    'gh ' + FAKE_GH,
    'gho_abcdefghijklmnopqrstuv',
    'github_pat_11ABCDEFG_abcdefghijk',
    'slack xoxb-123-456-abcdef',
    'aws ' + FAKE_AWS,
    'curl -H "Authorization: Bearer xyz"',
    'password=hunter2',
    'API_KEY: abc123',
    'secret : s3cr3t',
  ];
  for (const c of cases) {
    const m = maskSecrets(c);
    assert.ok(m.includes(MASK), c);
    for (const bad of ['abcdefghijklmnop', 'hunter2', 's3cr3t', 'xyz"', FAKE_AWS, 'abc123', 'xoxb-']) if (c.includes(bad)) assert.ok(!m.includes(bad), `${c} → ${m}`);
  }
  assert.equal(maskSecrets('一般文字 tokens: 12000，跑 npm test'), '一般文字 tokens: 12000，跑 npm test');
  assert.equal(maskSecrets(''), '');
  assert.equal(maskSecrets(null), '');
});

test('AC6.3 過期小卡多一個選項', async () => {
  const { hintActions } = await import('../web/js/cachehint-map.js');
  const { FULLNEW_HINT } = await import('../web/js/fullho-map.js');
  assert.deepEqual(hintActions([FULLNEW_HINT]).map((a) => a.label), ['送出 /compact', '開新對話', '用詳細接續開新對話', '略過']);
  assert.deepEqual({ ...FULLNEW_HINT }, { id: 'fullnew', icon: 'file-text', label: '用詳細接續開新對話' });
});
