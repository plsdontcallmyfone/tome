import { isCadreChannelMessage } from '@shared/cadre/channels';

import { useOnMount } from '@app/common/hooks/use-on-mount';
import { keyActions } from '@app/store/software-keys/software-key.actions';

export function useOnSignOut(handler: () => void) {
  useOnMount(() => {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.method === keyActions.signOut.type) handler();
      // Cadre dApp requests must be answered by the background, not by this page
      if (!isCadreChannelMessage(message)) sendResponse();
    });
  });
}
