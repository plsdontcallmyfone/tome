"use client";
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useChat, Thread, Composer, Hello, api } from "@tome/ui-chat";

// starters for an empty chat: sized in dollars; with something open, the first one is about it
const STARTERS = ["Buy $100 of SOL", "What's moving today?", "What are prediction markets saying about the next Fed decision?", "Long ETH 3x with $50 if funding turns negative, stop at 15%"];
const WITH_POSITIONS = ["Show my positions", "Buy $100 of SOL", "What's moving today?"];

/** Starters from the user's state: whether any position is open (GET /api/portfolio). */
function useStarters(active: boolean): string[] {
  const [open, setOpen] = useState(0);
  useEffect(() => {
    if (!active) return;
    let on = true;
    api<{ open: unknown[] }>("/api/portfolio").then((b) => { if (on) setOpen(Array.isArray(b.open) ? b.open.length : 0); }).catch(() => {});
    return () => { on = false; };
  }, [active]);
  return open > 0 ? WITH_POSITIONS : STARTERS;
}

function ChatInner() {
  const params = useSearchParams();
  const router = useRouter();
  const [urlChat, setUrlChat] = useState<string | null>(params.get("c"));
  useEffect(() => { setUrlChat(params.get("c")); }, [params]);
  const chat = useChat({ chatId: urlChat, onChatId: (id) => router.replace(`/chat?c=${id}`, { scroll: false }) });
  const starters = useStarters(chat.turns.length === 0);

  return (
    <div className={chat.turns.length === 0 ? "chat empty" : "chat"}>
      {chat.turns.length === 0 ? (
        <Hello title="What do you think will happen?">Say it in your own words. tome checks the market, finds the best way to trade it, and always asks before a trade.</Hello>
      ) : (
        <Thread chat={chat} />
      )}
      <Composer chat={chat} />
      {chat.turns.length === 0 && (
        <div className="examples">{starters.map((e) => <button key={e} className="example" onClick={() => chat.send(e)}>{e}</button>)}</div>
      )}
    </div>
  );
}

export default function ChatPage() {
  return <Suspense><ChatInner /></Suspense>;
}
