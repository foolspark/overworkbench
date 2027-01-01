import { injectPlan } from './tui-map.js';

const HEADER = /^【來自「(.+?)」的訊息】/;
const CONTROL = /\x1b\[[0-9;?<>]*[ -/]*[@-~]|[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

export const cleanText = (text) => String(text ?? '').replace(/\r\n?/g, '\n').replace(CONTROL, '').trim();

const cleanName = (name) => cleanText(name).replace(/\s+/g, ' ').replace(/」/g, '』');

export const relayMessage = (sourceName, text) => `【來自「${cleanName(sourceName)}」的訊息】\n${cleanText(text)}`;

export const relayTargets = (terms, sourceId) => (terms || []).filter((t) => t.alive && t.kind !== 'shell' && t.id !== sourceId);

// 目標輸入框有沒有草稿一律當作不知道：分頁的 draft 只由這個視窗自己的輸入推測，別的視窗打的字、上次傳到一半留下的本文都看不到。
// 所以有暫存鍵的才直接送（一律先暫存），沒有的改走填入
export function relayMode({ live, tui } = {}) {
  const status = live?.status;
  if (status === 'waiting') return 'blocked';
  if (status !== 'idle' && status !== 'busy') return 'fill';
  return tui?.keys?.stash ? 'send' : 'fill';
}

export const relaySteps = (message, tui) => injectPlan(message, tui);

export const lastReply = (messages) => cleanText((messages || []).findLast((m) => m.role === 'assistant' && cleanText(m.text))?.text);

export function lastSender(messages) {
  const received = (messages || []).findLast((m) => m.role === 'user' && HEADER.test(cleanText(m.text)));
  return received ? cleanText(received.text).match(HEADER)[1] : null;
}

export function defaultTarget(targets, senderName, titleOf) {
  const sender = senderName && targets.find((t) => cleanName(titleOf(t)) === senderName);
  return (sender || (targets.length === 1 && targets[0]) || null)?.id ?? null;
}

export async function deliverSteps(steps, write, sleep) {
  for (const { d, wait } of steps) {
    if (wait) await sleep(wait);
    const refused = await write(d);
    if (refused) return refused;
  }
  return null;
}
