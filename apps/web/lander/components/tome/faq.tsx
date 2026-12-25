"use client";
// Landing FAQ, just before the closing call to action. Styles: .sp-faq* in tome.css (from the original template).
// Every answer states what tome does today (CLAUDE.md "Rules", "Venues", "Trade requests"); no figures that live in
// admin config (the practice balance, fees) are written here.
import { useState } from "react";
import { APP_URL } from "./home-content";
import { TomeButton } from "./TomeButton";

const QA: { q: string; a: string[] }[] = [
  {
    q: "What is tome?",
    a: [
      "A chat for markets. Ask about a coin, a stock or a prediction market and the answer comes back as a live widget. Say the trade and tome prepares it for you to approve.",
    ],
  },
  {
    q: "Does tome hold my keys or my money?",
    a: [
      "No. Your keys stay in a vault on your own device, locked with your password. tome's server never receives a private key, and there is no way for tome to move funds out of your wallet.",
    ],
  },
  {
    q: "Will tome ever trade without asking?",
    a: [
      "No. You see every order before it is placed and approve it yourself, and a live trade is signed on your device. A stop or target you set rests on Hyperliquid, so it still works with your computer off.",
    ],
  },
  {
    q: "What can I trade?",
    a: [
      "Crypto and stock perps and prediction markets on Hyperliquid, Solana tokens through Jupiter, and tokens on Ethereum, Base and Arbitrum through Uniswap.",
    ],
  },
  {
    q: "Can I try it without real money?",
    a: [
      "Yes. Every account also has practice USDC at real prices, with each venue's real fees. tome trades live once a wallet is switched on, and practice stays one switch away.",
    ],
  },
  {
    q: "What is a strategy?",
    a: [
      "An idea turned into a plan: a signal to watch, a trigger, and the trade to make when it fires. Run it in practice, as alerts only, or live, where each trade still waits for your approval.",
    ],
  },
  {
    q: "What does the extension do?",
    a: [
      "It puts tome in Chrome's side panel, next to the page you are reading. tome only reads a site after you allow it, and never reads or types into private fields.",
    ],
  },
];

export function Faq() {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <section id="faq" className="sp-section tm-faq">
      <div className="tm-faq__wrap">
        <div className="tm-faq__aside">
          <h2 className="sp-h2">Questions</h2>
          <p className="sp-small">Still unsure? Open tome and ask it. Practice costs nothing.</p>
          <TomeButton href={APP_URL}>Open tome</TomeButton>
        </div>
        <div className="tm-faq__main">
          <div className="sp-faq">
            {QA.map((item, i) => {
              const isOpen = open === i;
              return (
                <div key={item.q} className={`sp-faq__item${isOpen ? " is-open" : ""}`}>
                  <button type="button" className="sp-faq__q" aria-expanded={isOpen} aria-controls={`faq-a-${i}`} onClick={() => setOpen(isOpen ? null : i)}>
                    <span>{item.q}</span>
                    <span className="sp-plus" aria-hidden />
                  </button>
                  <div id={`faq-a-${i}`} className="sp-faq__a" role="region" aria-hidden={!isOpen}>
                    <div>
                      <div className="sp-faq__a-inner">
                        {item.a.map((p) => <p key={p}>{p}</p>)}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
