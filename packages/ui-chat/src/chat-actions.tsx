// What a card inside the chat thread may do to the chat itself: send a message as the user (a tapped
// chip), or put the cursor in the composer. The thread provides it per turn; cards shown outside a chat
// (the pending strip, a strategy page) get none and leave such buttons out.
import { createContext, useContext } from "react";

export interface ChatActions {
  /** send this text as the user's next message */
  send(text: string): void;
  /** move focus to the composer so the user can type their own answer */
  focusComposer(): void;
  /** a turn is streaming right now */
  busy: boolean;
  /** this card's turn is the last one (nothing was said after it) */
  latest: boolean;
  /** the text of the user message right after this card's turn, when there is one */
  nextUser: string | null;
}

export const ChatActionsContext = createContext<ChatActions | null>(null);
export const useChatActions = () => useContext(ChatActionsContext);

/** The composer's text box, found in the document (there is one per chat view). */
export function focusComposer() {
  const el = document.querySelector<HTMLTextAreaElement>(".composer textarea");
  el?.focus();
}
