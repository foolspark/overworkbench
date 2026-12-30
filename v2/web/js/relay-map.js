const HEADER = /^【來自「(.+?)」的訊息】/;
const CONTROL = /\x1b\[[0-9;?<>]*[ -/]*[@-~]|[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

export const cleanText = (text) => String(text ?? '').replace(/\r\n?/g, '\n').replace(CONTROL, '').trim();

const cleanName = (name) => cleanText(name).replace(/\s+/g, ' ').replace(/」/g, '』');

export const relayMessage = (sourceName, text) => `【來自「${cleanName(sourceName)}」的訊息】\n${cleanText(text)}`;

export const relayTargets = (terms, sourceId) => (terms || []).filter((t) => t.alive && t.kind !== 'shell' && t.id !== sourceId);

export function relayMode({ live, tui, draft } = {}) {
  const status = live?.status;
  if (status === 'waiting') return 'blocked';
  if (status !== 'idle' && status !== 'busy') return 'fill';
  if (tui?.keys?.stash) return 'send';
  return status === 'idle' && draft === false ? 'send' : 'fill';
}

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
