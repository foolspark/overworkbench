// 每個內建插件都要明寫適用的 agent（agents：空陣列＝通用；非空＝只給清單上的），插件卡顯示「適用」一行。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readManifests } from './plugin-lock.js';
import { agentScopeText } from '../web/js/agents-map.js';

test('每個內建插件的 plugin.json 都有 agents 陣列', () => {
  const miss = Object.entries(readManifests()).filter(([, m]) => !Array.isArray(m.agents)).map(([id]) => id);
  assert.deepEqual(miss, [], `沒寫 agents 的插件：${miss.join('、')}（通用寫 []）`);
});

const info = { list: [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }, { id: 'gemini', label: 'Gemini' }] };
test('agentScopeText：指定 agent／通用／通用但有 Claude 端', () => {
  assert.equal(agentScopeText(info, { agents: ['claude'] }), '適用：Claude Code');
  assert.equal(agentScopeText(info, { agents: ['claude', 'codex'] }), '適用：Claude Code、Codex');
  assert.equal(agentScopeText(info, { agents: [] }), '適用：所有 agent');
  assert.equal(agentScopeText(info, { agents: [], claude: { plugin: 'x' } }), '適用：所有 agent（Claude 端的 skill／hook 只在 Claude Code 有作用）');
});
