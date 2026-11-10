"use client";
// Trading keys on the web: the vault in this browser, and an honest note on where keys are safest.
// tome's server never receives a key; it prepares an order and the vault on your device signs it.
import { KeysSection } from "@/lib/vault";

export function TradeKeys() {
  return (
    <div className="card">
      <div className="card-h"><span className="card-t">Trading keys</span></div>
      <div className="card-b stack">
        <KeysSection />
        <details className="keys-why">
          <summary>Where should I keep my keys?</summary>
          <div className="stack small muted" style={{ paddingTop: 8 }}>
            <p style={{ margin: 0 }}><b>The tome extension is the safer place.</b> It runs in its own sealed part of the browser. Websites cannot read its storage, and it loads no outside scripts. Someone would have to break the browser or the extension itself to reach a key.</p>
            <p style={{ margin: 0 }}><b>This website works without installing anything, with a larger exposure.</b> A site&apos;s storage can be reached by any script that runs on that site. If a script were ever injected into tome&apos;s pages (a bad dependency, a bug that lets someone run code here), it could ask an unlocked vault to sign. The vault only signs orders, cancels and leverage changes, never transfers or withdrawals, but the exposure is still larger than in the extension.</p>
            <p style={{ margin: 0 }}><b>Neither protects against</b> malware on your computer, or a fake page that gets you to type your vault password. Lock the vault when you are done, and prefer a Hyperliquid API key: it can trade but cannot withdraw, by Hyperliquid&apos;s own design.</p>
            <p style={{ margin: 0 }}>A key lives where you import it. To use one in both places, import it in both. Nothing trades while every device holding the key is closed or locked.</p>
          </div>
        </details>
      </div>
    </div>
  );
}
