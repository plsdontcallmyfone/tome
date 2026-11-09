// tome only runs in the side panel, so approvals are answered there instead of in a popup window.
// A new request is announced to the panel and counted on the toolbar icon. Chrome lets an extension
// open its side panel only on a user action, so opening it here may be refused; then the badge stays
// until the user clicks tome, and the panel shows the waiting requests when it opens.
export const PANEL_CHANNEL = 'tome:panel';

export async function setApprovalBadge(count: number) {
  try {
    await chrome.action.setBadgeText({ text: count > 0 ? String(count) : '' });
    if (count > 0) await chrome.action.setBadgeBackgroundColor({ color: '#191917' });
  } catch {
    // no action API (tests): nothing to show
  }
}

export async function announceApproval(id: string, count: number) {
  await setApprovalBadge(count);
  chrome.runtime.sendMessage({ channel: PANEL_CHANNEL, type: 'approval', id }).catch(() => {});
  try {
    const w = await chrome.windows.getLastFocused();
    if (w.id !== undefined) await chrome.sidePanel.open({ windowId: w.id });
  } catch {
    // not a user action: the badge asks the user to open tome
  }
}

export function announceResolved(count: number) {
  void setApprovalBadge(count);
  chrome.runtime.sendMessage({ channel: PANEL_CHANNEL, type: 'resolved' }).catch(() => {});
}
