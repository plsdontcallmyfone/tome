# tome: data receipts the Kled way, and models that learn from use

## Context

The owner wants tome's data handled like Kled's, on chain, and wants the models and the way tome operates to keep improving. Two pieces of research shaped this plan.

**What Kled really does (verified 2026-11-10).** Each contribution gets a public receipt in the `trace-v1.0` format: a hash of the content, type and size, a pseudonymous contributor id, the terms and privacy versions the person accepted, timestamps including when they were paid. No content, no amounts, no wallet. Receipts are posted to Trace (DATA Foundation) with an API key, and each one is written individually to a registry contract; later changes (payment, withdrawal of consent) are appended, never erased. Buyers check a list of hashes on a public verify page. Two facts matter for us: write access to Trace is by invitation (the owner has to ask the DATA Foundation for keys), and their chain is being replaced by one on Sui "in the coming months".

**Where tome's models stand.** tome-1.1 is prompts around a base model plus a hand-set idea scorer. The learning loops exist in code but nothing flows through them: no refit was ever accepted (2 resolved ideas, 50 needed), all 6 users have both data switches off, the one linked address is unproven, no consent version or timestamp exists anywhere, nothing reads approve/reject decisions or agent outcomes back, there is no feedback capture in chat, and the eval set (16 cases) was last run on tome-1.0.

So: build receipts exactly in Kled's format behind a small adapter (so the anchor can be Trace when keys arrive, and can follow them to Sui), and spend the model effort on getting real signal flowing and closing loops, not on new algorithms.

## Phases (each ends with tests passing and a commit)

### D1. Consent and receipts (the Kled record)

Status: BUILT 2026-11-10 (`services/receipts`, migration 0017, `/data` and `/verify`; details in CLAUDE.md,
"Data receipts and consent"). Receipts anchor on Solana devnet today. Still open, both with the owner: Trace
write access (the adapter is written and tested against a stand-in for the documented endpoints, but tome has no
provider keys; ask the DATA Foundation), and the terms text, which ships as "draft-1" and is marked as a draft.
What differs from the sketch below: updates live in `receipt_events` and anchors in `receipt_anchors` (one
receipt can be on both anchors), receipts get their own memo (`tome-receipts:`) instead of sharing the idea
memo, and the time a record itself was made is left out of the receipt (an exact trade or post time can point
at a person).

- **Consent, versioned:** `terms_versions` (version, hash, uri, kind tos|privacy, effective_at) and `consents` (user, version, accepted_at, withdrawn_at). The two switches today (`training_opt_in`, `teach_opt_in`) become one "Teach tome" consent that records which version was accepted and when. Withdrawing stops all future use and writes a lifecycle event.
- **Receipts:** `data_receipts` (id, user, kind idea|trade|decision|feedback, source_record_id, content_sha256, metadata_json in `trace-v1.0` shape, metadata_root, seq, prev_metadata_root, anchor, anchor_ref, created_at).
  - `file.content_sha256` = hash of the canonical record JSON (reuse the idea and trade leaf hashing in `services/ideas/src/merkle.ts` and `packages/coach/src/learn.ts`), `mime_type: application/json`, `media_category: document`.
  - `contributor.anon_id` = HMAC of the user id under a server secret (stable, not reversible, no wallet), `geo_region` omitted unless known, `consent{tos_version, tos_hash, ...}`.
  - `timestamps.payment_credited_at` set by an update when a royalty or reward is credited (no amounts).
  - `metadata_root` = sha256 of the sorted-key compact JSON without `attestation`, the rule that reproduced Kled's on-chain value.
  - Updates chain by `prev_metadata_root`, at most 100 per record, full state each time.
- **Anchors behind one interface** (`services/receipts`):
  - `trace`: the documented webhook (`records:batch`, `metadata-updates:batch`, provider policy), staging URL first. Off until keys exist.
  - `solana`: what runs today. Receipts batch into the existing Merkle memo (`services/ideas/src/commit.ts`), with the receipt's `metadata_root` as the leaf, so every receipt is provable now on devnet.
  - Both can run at once; a receipt records where it was anchored.
- **Public verify page** (web, no sign-in): paste hashes or drop a file (hashed in the browser), see whether a receipt exists, the consent version, lifecycle events, and the anchor proof. Plus "My data" for a signed-in user: every receipt of theirs, and withdraw.
- **What never goes public:** content, amounts, addresses, usernames.

### D2. Get real signal flowing

- **Proven addresses without a wallet:** importing a trading key (N4) proves the address is the user's. Mark those addresses proven, so their history can count once they consent.
- **One clear ask:** after connecting a key, a single screen explains "Teach tome" in plain words (what is used, what the receipt shows publicly, that withdrawal stops future use) with the terms version. No pre-ticked boxes.
- **Backfill on consent:** the 748 existing round trips for a consenting user get outcomes, flags, fingerprints and receipts in one pass (`services/coach/src/learn.ts` already does the work; it has just never had an eligible user).
- **Public pretraining data:** Hyperliquid's public fills for a sample of active addresses feed the habit-cost model as low-trust rows (public data, no consent needed, never attributed). This gives the shared model rows from day one; consenting users' rows outweigh it.

### D3. Every ask is a label

- **Decisions:** each approve, reject or expiry on a trade request becomes a training record. Reject gets one-tap reasons (too big, wrong timing, disagree with the idea, price moved, other).
- **Counterfactuals:** rejected and expired requests are paper-traded anyway with the existing paper-trade resolver (`services/ideas/src/papertrade.ts`). Result: an outcome for every proposal, not only the ones taken. The coach can then say what passing on trades cost or saved, with real numbers.
- **Uses:**
  - a per-user prior (size, side, timing they accept), shown to the agent and chat as context, so tome stops proposing what this person always rejects;
  - an "ask quality" score (will this be approved, and was it right), fit with the existing gated ridge (`refitGateOn` in `packages/model/src/scorer.ts`);
  - agent lessons: after each closed position or resolved counterfactual, a short structured lesson is stored per agent and retrieved on later ticks.

### D4. Feedback and evals that grow from use

- **In chat:** thumbs and "this was wrong" with a correction on any answer, stored per message.
- **Eval set from real use:** flagged answers become proposed eval cases; an admin page approves them into the set. The set stops being 16 hand-written prompts.
- **Fix and run evals:** repair the broken eval script path, run tome-1.1, store results with every version, and add coach and trade-request cases.
- **Gate for prompt changes:** a new prompt version is adopted only if it beats the current one on the eval set and on a replay of recent consenting chats, the same accept-if-better rule the scorer already uses. Results are recorded in `model_weights` style rows so every change is traceable.

### D5. Scoring that matches the plan

- Implement what `docs/PLAN.md` promised and the code lacks: principle scores as a shrunk mean over instantiations, "good bet that lost" at half weight, betas updating on every resolution (today CLI only), and a hand-labelled gold set to bench weak judges.
- Fix the habit model target to next-trade excess return, as `docs/COACH.md` states.

### D6. Speed and cost

- **Routing:** a small model for reads, status and tool plumbing; the strong model only for plans and judgement. Chosen per step by config keys, adopted only if evals hold. Faster answers, lower spend.
- **Contribution scores:** each consenting user's marginal effect on a refit (leave-one-out on the validation split) is stored. That is the measured basis for rewards later; the UI shows it only when measured.

## Order

D1 first (everything else writes receipts). D2 and D4 next, in parallel. Then D3, D5, D6.

## Needs the owner

- **Trace access:** ask the DATA Foundation (their Discord) to whitelist tome as a provider. Until then receipts anchor on Solana devnet in the same format.
- **Terms text:** the wording of the "Teach tome" terms and privacy policy (I draft, you approve). Note Kled's licence is perpetual and irrevocable; I will draft tome's as revocable for future use unless you say otherwise.
- **Mainnet:** receipts stay on test networks under the current rule.

## Verification

- Receipts: unit tests for canonical hashing and `metadata_root` (checked against the Kled record the research reproduced), update chaining, the 100-update cap; Trace adapter against a local mock of the documented endpoints; Solana anchor proven on devnet end to end; verify page checked headless with a real receipt and a tampered one.
- Consent: withdraw stops new receipts and training rows, and appends a lifecycle event; nothing is used without a recorded version.
- Signal: a test user imports a key, consents, and the backfill produces outcomes, flags, receipts and a non-empty refit input.
- Decisions: approve, reject and expiry each create a record; counterfactuals resolve; the agent prompt shows the user prior.
- Evals: tome-1.1 results stored; a deliberately worse prompt is refused by the gate.
- Full run: `TOME_DATABASE_URL=postgres:///tome_test TOME_SETTLE=0 TOME_AGENTS=0 pnpm -r --workspace-concurrency=1 test`.
