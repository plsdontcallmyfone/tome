# tome-1: tome's own model (Claude core + weights tome trains)

## Status 2026-11-08: built, running locally

Everything below is built and tested end to end (live prices, live judges, a devnet memo). Differences from the
plan: Claude runs through OpenRouter (direct key revoked; owner chose this), the eval set has 16 cases instead of
about 30, and conditional ideas ("long if CPI is cool") paper trade from when they are saved, not from when the
condition happens. Catalyst betas cover FOMC and CPI only. The scorer stays on its prior weights until 50 ideas
resolve. First eval: mean quality grade 4.69 / 5; 13 of 16 answers trace every figure (the 3 flags are example
settings and general knowledge such as "a 25 bp cut", not market data).

## Context

The owner wants "the first tome model": a Claude wrapper with weights of our own added, built for exactly what tome does (Catalyst-style chat to trade, plus scored ideas). Claude's weights cannot be fine-tuned through Anthropic's API, so tome-1 = Claude Opus 5.5 as the reasoning core, wrapped in parts tome owns and retrains from opted-in data and real outcomes. Owner decisions (2026-11-08): **owned scorer + data** (no open-model fine-tune for now), **used inside tome only** (web, extension, users' agents; no public API).

This is mostly M3 of docs/PLAN.md, reorganised around one versioned model. The edge it creates: every resolved idea makes the scorer, the fastest-horse numbers and the idea memory better, and none of that lives at Anthropic.

## What tome-1 is

One entry point, `packages/model` (`@tome/model`), that everything calls instead of the raw Anthropic client:

```
tome1.chat(turn)    -> Claude + tome system prompt + tools + retrieved ideas
tome1.distill(chat) -> Idea JSON (Claude, structured output)
tome1.score(idea)   -> judges (Q) + learned scorer -> S
tome1.express(idea) -> ranked instruments using learned catalyst betas
```

A **version manifest** pins everything that changes behaviour: Claude model id + effort, system prompt hash, tool set, scorer weights version, betas table version, retrieval params. Example: `tome-1.0`. Every assistant message, idea score and expression ranking stores the version that made it. Old scores are never silently rewritten.

## The weights tome owns (stored in Postgres, versioned)

New table `model_weights(kind, version, params jsonb, metrics jsonb, trained_on int, active bool, created_at)`.

1. **Idea scorer** (`kind=scorer`).
   - Features: the 7 judge rubric medians (falsifiability, causal depth, catalyst identification, abstraction, novelty, consistency, expression quality), plus structural features: has a dated catalyst, has a horizon, has an invalidation, mechanism length, principle vs trade.
   - Target: the realised outcome P from paper trades (excess return per unit of risk + Brier skill).
   - v0 = prior weights written in the manifest (stated as priors, not results).
   - Refit = ridge regression in TS once at least 50 ideas have resolved. The split is by time, and a new version only activates if holdout Spearman correlation improves by 0.02 or more.
   - Composite S = αQ + (1−α)P, with α = 3/(3+n).
2. **Catalyst betas** (`catalyst_betas(catalyst_type, market, horizon_h, move_mean, move_sd, n, version)`).
   - The measured move of each market around each catalyst type.
   - Bootstrapped from real history: Hyperliquid candles around public macro dates (FOMC and CPI schedules, saved with source URLs in `data/catalysts/*.json`). Each resolved idea then adds to the table.
   - Shrunk toward the 30-day-vol prior with weight n/(n+k).
   - `rankExpressions` (services/api/src/tools.ts) switches from pure volatility scaling to these betas when n is large enough, and the card says "from N past events".
3. **Idea memory.** Local embeddings via `@huggingface/transformers` (bge-small-en-v1.5, 384-d, runs on the Mac, no API key), stored in `ideas.embedding real[]`. Cosine runs in TS over an in-memory index (fine to ~100k ideas, and pgvector isn't installed). Retrieval rank = similarity × S × freshness, with 10% of slots going to unproven new ideas.

## Pipeline (new `services/ideas`)

1. **Distill.**
   - After a chat turn, if `chats.train` is true, Claude extracts zero or more ideas against the existing `Idea` schema (packages/core/src/idea.ts).
   - Figures not present in the chat or tool results are stripped. This ports `unsupportedFigures` from ~/x-agents/src/guards.mjs.
   - Ideas default to private. The user flips them public per idea.
2. **Embed + dedupe.**
   - Similarity of 0.92 or more with the same direction and catalyst merges into the earlier idea.
   - 0.80 to 0.92 makes it a child in `idea_parents`.
   - The thresholds come from the config table (already seeded).
3. **Commit.** Hashes are batched into a merkle root and written as a devnet Solana memo every 60 s (`idea_commits`, deployer key passed explicitly).
4. **Judge.**
   - Three judges: Claude (claude-opus-5-5) plus two other providers through the existing OpenRouter key. The exact models are picked from OpenRouter's live list at build time.
   - Each judge scores the 7 items 0 to 4 and we take the median per item. The idea text is passed as delimited, quoted data.
   - A judge that disagrees with the other two by more than 2 points on most items gets benched for that version.
5. **Paper trade.** Every falsifiable idea gets one, in a new engine loop (services/engine).
   - Entry: mid price at commit time plus slippage (sim from ~/pearl-sol/services/swarm/strategies/src/sim.ts).
   - Exit: at invalidation, target or horizon, whichever comes first.
   - Scored as excess return against BTC (or the SPX perp for stocks), plus Brier skill on the stated confidence.
   - Non-falsifiable ideas get zero forecast credit.
6. **Rate.** Authors get Glicko-2, shown as μ − 2σ.

## Chat integration (services/api/src/chat.ts, tools.ts)

- The chat loop moves behind `tome1.chat`. The manifest supplies the prompt and tools.
- **New tool `find_ideas`:** searches the idea pool (public ideas plus the user's own private ones). Results arrive as delimited data with idea ids, so answers can cite them. This is the hook M4 agents use for royalties.
- **New tool `save_idea`:** the user explicitly saves an idea from the chat, even without the training toggle. It goes through the same distill, score and paper-trade pipeline.
- `rank_expressions` uses the catalyst betas when available.
- The chat UI shows a small "tome-1.0" label.

## Evals (packages/model/evals)

- A fixed set of about 30 prompts.
- Deterministic checks:
  - every number traces to a tool result in the transcript;
  - every draft has a stop;
  - multi-instrument ideas call rank_expressions;
  - no em dashes;
  - nothing starts from chat.
- Claude grades answer quality with a rubric.
- `pnpm eval` runs before any version bump and its results are stored with the manifest. Each run costs real API money (small: about 30 calls).

## UI (apps/web)

- **/ideas:**
  - a live feed (public ideas, plus "yours");
  - an idea page with the score breakdown per judge item, the paper trade with entry, exit and result, lineage, and the version that scored it;
  - a public/private switch.
- **/settings:** shows the model version and what training data is used.
- **Leaderboard:** authors by μ − 2σ.

## Files

- **New:**
  - `packages/model/src/{manifest,chat,distill,judge,scorer,embed,retrieve,express}.ts`, `packages/model/versions/tome-1.0.json`, `packages/model/evals/`;
  - `services/ideas/src/{pipeline,commit,papertrade,glicko}.ts`;
  - `packages/db/migrations/0003_model.sql` (model_weights, catalyst_betas, judge_scores, paper_trades, author_ratings, message model_version);
  - `data/catalysts/`.
- **Changed:**
  - services/api/src/{chat,tools,server}.ts (new routes `/api/ideas`, `/api/ideas/:id`, `/api/ideas/:id/visibility`);
  - services/engine/src/engine.ts (paper-trade loop);
  - apps/web/app/ideas/*, apps/web/components/cards.tsx (idea card);
  - CLAUDE.md, docs/PLAN.md.
- **Reused:**
  - `HlMarket.perps/candles` (services/signals/src/hyperliquid.ts);
  - `keyFromFiles` (services/api/src/llm.ts) for the OpenRouter key;
  - the `Idea` schema and `isFalsifiable`;
  - the config table for thresholds;
  - the engine tick pattern.

## Build order

1. Manifest + `@tome/model` wrapper; move the chat behind it; migration 0003.
2. Embeddings, distill, dedupe, `save_idea` / `find_ideas`.
3. Judges, then scorer v0, then S.
4. Paper trades + Glicko in the engine.
5. Catalyst betas bootstrap from real candles + calendars; wire into rank_expressions.
6. Refit job with the holdout gate. It runs but stays on v0 until 50 ideas resolve; the UI says so.
7. Ideas UI, evals, commit memos, then docs and commit.

## Verification

- **Unit tests (vitest):**
  - ridge refit recovers known weights on a generated test set (test-only, never shown in the UI);
  - holdout gate rejects a worse version;
  - Glicko update matches the reference example;
  - merkle root;
  - dedupe thresholds;
  - unsupported-figure stripping.
- **Integration against tome_test with live data:** chat "short MU if AI capex slows, 2 weeks, stop at +6%" with training on should produce:
  - an idea row;
  - three judge scores;
  - S;
  - a paper trade opened at a real mid;
  - a devnet memo signature;
  - the idea in `find_ideas` from a second user only once it's public.
- **Betas:** the bootstrap prints n per (catalyst, market) from real candles. rank_expressions shows "from N past events" when used.
- **Evals:** `pnpm eval` passes the deterministic checks on tome-1.0.
- **Headless Playwright screenshots** of /ideas, the idea page and chat, with no console errors.
