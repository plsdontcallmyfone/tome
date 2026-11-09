// chrome.runtime message channels of the wallet engine. Every extension page sees
// a message a content script sends, so the wallet's page listeners must leave these
// unanswered: only the background replies to them.
export const TOME_UI = 'tome:ui';
export const TOME_DAPP = 'tome:dapp';
export const TOME_EVENT = 'tome:event';

export function isTomeChannelMessage(msg: unknown): boolean {
  const c = (msg as { channel?: unknown } | null)?.channel;
  return typeof c === 'string' && c.startsWith('tome:');
}
