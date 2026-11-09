// Opens a route of the popup app (popup.html, hash router) in a centred
// popup window, the same way the wallet opens its own approval requests. The app's
// AccountGate shows the unlock screen first when the wallet is locked.
import { popup } from '@background/popup';

export async function openPopupWindow(path: string): Promise<number | undefined> {
  const w = await popup({ url: `/popup.html#${path}` });
  return w?.id;
}
