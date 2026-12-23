# The companion incentives program

Owner's direction, 2026-12-23. The sign-up flow shows the short version (`Rewards` in
`apps/web/components/onboarding.tsx`); this is the reasoning behind it and what still has to be decided.

## The idea

Trading is moving to AI agents. Agents are only as good as the data they learn from, and the data that exists
today is the wrong half of the picture:

- **What is public:** prices, order books, fills, wallet histories. Every lab and every fund can download them,
  so nobody gets an edge from them.
- **What nobody has:** the reasoning around a trade. What the person was looking at when the idea came, what
  they asked for in their own words, the plan they were shown, whether they approved it or turned it down (and
  why), and how it turned out, including the trades they passed on.

That second half is the data an agent needs to learn judgement rather than price patterns, and it cannot be
scraped. It only exists where a person and a trading assistant work together, with the person's consent.

The tome companion (the Chrome extension) sits exactly there. It sees the page the person trades from, the chat,
the plan, the ask, the yes or no, and the result. We think this is some of the most valuable data going into
2027, because the agent wave needs it and almost nobody is set up to collect it honestly. Our view is that the
people who produce it should be paid for it, and the program is how.

## How it works

It reuses what tome already has (CLAUDE.md, "Data receipts and consent"):

1. **Opt in, once, on purpose.** "Teach tome" on the Data page. Nothing is used before it is on, there are no
   pre-ticked boxes, and turning it off stops all future use at once.
2. **Every contribution gets a receipt.** Ideas, trade fingerprints, decisions (approve, reject, expire) and
   feedback each get a public trace-v1.0 receipt: a hash that proves the item was counted, with no content,
   amounts, markets, addresses or names. Anyone can check one on `/verify`.
3. **Rewards are credited against receipts.** A credit is stamped on the receipt itself
   (`payment_credited`), so a contributor can prove what was counted and when it was paid.
4. **The companion counts most.** The extension captures the full loop (page, ask, decision, outcome), so its
   contributions are the richest. That is why the program is tied to the companion, and why the sign-up flow
   points to it.

## Why people can trust it

- Consent is versioned: each receipt names the terms version the person accepted.
- Receipts are public and anchored (Solana devnet today, Trace when keys arrive), and they can only be appended
  to, never changed.
- Keys never leave the person's device, and tome still asks before every trade. The program adds nothing that
  could move money.

## Built and open

Built: consent and withdrawal, receipts for ideas, trade fingerprints and royalty credits, public verify,
the sign-up flow's explanation.

Open, for the owner to decide before the program pays anything:

- **What a reward is:** the currency or token, and where it is paid.
- **How much:** a rate per contribution, a pool split by share, or both. Like every fee and split, this must be
  an admin-editable config value, never hardcoded, and the UI must not show a figure until one is set.
- **What counts and how much each kind weighs:** for example whether a decision with an outcome is worth more
  than a bare idea, and how extension contributions are weighted against web ones.
- **Receipts not built yet:** decisions (D3) and chat feedback (D4) are designed in docs/DATA.md but not issued.
- **Terms:** the data terms are still "draft-1". They need the owner's approval, and probably a line on rewards,
  before anyone is paid.
- **Trace write access:** by invitation from the DATA Foundation (ask for provider keys, staging first).
