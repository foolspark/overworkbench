// motion-map.js（JS 動畫共用時長，#102）：已知類別、減少動態、未知類別。
import test from 'node:test';
import assert from 'node:assert/strict';
import { leaveDeadline, LEAVE_SLACK_MS, motionMs, motionEase, animOpts, prefersReducedMotion, DURATIONS } from '../web/js/motion-map.js';

test('已知類別回對應毫秒，退場較短', () => {
  assert.equal(motionMs('fast'), 100);
  assert.equal(motionMs('base'), 160);
  assert.equal(motionMs('slow'), 240);
  for (const l of ['fast', 'base', 'slow']) {
    const o = motionMs(l, { out: true });
    assert.ok(o < DURATIONS[l] && o > 0 && Math.abs(o / DURATIONS[l] - 0.65) < 0.01);
  }
});

test('減少動態一律 0（含退場）', () => {
  for (const l of ['fast', 'base', 'slow', 'nope']) {
    assert.equal(motionMs(l, { reduced: true }), 0);
    assert.equal(motionMs(l, { reduced: true, out: true }), 0);
  }
});

test('未知類別不拋錯、回預設（base）', () => {
  for (const l of ['nope', undefined, null, 42, '', '__proto__', 'toString']) assert.equal(motionMs(l), DURATIONS.base);
  assert.equal(motionMs('x', { reduced: false, out: true }), motionMs('base', { out: true }));
  assert.equal(motionEase('nope'), motionEase('out'));
  assert.doesNotThrow(() => motionMs());
});

test('prefersReducedMotion 注入 matchMedia；沒有或拋錯當作否', () => {
  assert.equal(prefersReducedMotion(() => ({ matches: true })), true);
  assert.equal(prefersReducedMotion(() => ({ matches: false })), false);
  assert.equal(prefersReducedMotion(null), false);
  assert.equal(prefersReducedMotion(() => { throw new Error('x'); }), false);
});

test('animOpts 組出 animate() 選項', () => {
  assert.deepEqual(animOpts('base', { reduced: false }), { duration: 160, easing: motionEase('out') });
  assert.deepEqual(animOpts('base', { reduced: true }), { duration: 0, easing: motionEase('out') });
  assert.equal(animOpts('slow', { reduced: false, ease: 'in', out: true }).easing, motionEase('in'));
});

test('leaveDeadline：退場時長＋保險；減少動態 0', () => {
  for (const l of ['fast', 'base', 'slow']) {
    assert.equal(leaveDeadline(l), motionMs(l, { out: true }) + LEAVE_SLACK_MS);
    assert.equal(leaveDeadline(l, { reduced: true }), 0);
  }
});
