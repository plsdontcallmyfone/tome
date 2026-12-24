"use client";
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useChat, Thread, Composer, Hello } from "@tome/ui-chat";

const EXAMPLES = [
  "What are prediction markets saying about the next Fed decision?",
  "Long ETH 3x with $50 if funding turns negative, stop at 15%",
  "I think AI capex slows next quarter. What is the fastest way to trade that?",
  "Buy BTC with $100 if Fear and Greed drops under 20",
];

function ChatInner() {
  const params = useSearchParams();
  const router = useRouter();
  const [urlChat, setUrlChat] = useState<string | null>(params.get("c"));
  useEffect(() => { setUrlChat(params.get("c")); }, [params]);
  const chat = useChat({ chatId: urlChat, onChatId: (id) => router.replace(`/chat?c=${id}`, { scroll: false }) });

  return (
    <div className={chat.turns.length === 0 ? "chat empty" : "chat"}>
      {chat.turns.length === 0 ? (
        <Hello title="What do you think will happen?">Say it in your own words. tome checks the market, finds the best way to trade it, and always asks before a trade.</Hello>
      ) : (
        <Thread chat={chat} />
      )}
      <Composer chat={chat} />
      {chat.turns.length === 0 && (
        <div className="examples">{EXAMPLES.map((e) => <button key={e} className="example" onClick={() => chat.send(e)}>{e}</button>)}</div>
      )}
    </div>
  );
}

export default function ChatPage() {
  return <Suspense><ChatInner /></Suspense>;
}
