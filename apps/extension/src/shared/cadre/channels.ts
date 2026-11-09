// chrome.runtime message channels of the Cadre engine. Every extension page sees
// a message a content script sends, so the wallet's page listeners must leave these
// unanswered: only the background replies to them.
export const CADRE_UI = 'cadre-wallet:ui';
export const CADRE_DAPP = 'cadre-wallet:dapp';

export function isCadreChannelMessage(msg: unknown): boolean {
  const c = (msg as { channel?: unknown } | null)?.channel;
  return typeof c === 'string' && c.startsWith('cadre-wallet:');
}
