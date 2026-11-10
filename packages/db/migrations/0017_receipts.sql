-- D1 (docs/DATA.md): one versioned consent, and a public receipt for every contribution in the
-- trace-v1.0 shape (DATA Foundation Trace). A receipt holds a fingerprint, a type, a pseudonymous id,
-- the terms versions and timestamps: never content, amounts, addresses or names. Later changes
-- (payment credited, consent withdrawn, corrected) are appended as events, never erased.

create table terms_versions (
  id bigserial primary key,
  kind text not null check (kind in ('tos', 'privacy')),
  version text not null,
  hash text not null,                 -- "sha256:<64 hex>" of the body text exactly as served
  uri text not null,                  -- path the body is served at (GET, no sign-in); receipts.public_base goes in front
  body text not null,
  effective_at timestamptz not null default now(),
  unique (kind, version)
);

create table consents (
  id bigserial primary key,
  user_id uuid not null references users(id),
  tos_version text not null,
  privacy_version text not null,
  accepted_at timestamptz not null default now(),
  withdrawn_at timestamptz             -- set when the user withdraws, or when a newer acceptance replaces this one
);
create unique index consents_one_active on consents (user_id) where withdrawn_at is null;
create index consents_user on consents (user_id, accepted_at desc);

create table data_receipts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  kind text not null check (kind in ('idea', 'trade', 'decision', 'feedback')),
  source_record_id text not null unique,   -- opaque: a keyed hash of the internal record id
  content_sha256 text not null,            -- 64 hex, the fingerprint of the record
  metadata jsonb not null,                 -- the full latest public state, trace-v1.0
  metadata_root text not null,             -- "sha256:<64 hex>" of the latest state
  seq int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index data_receipts_user on data_receipts (user_id, created_at desc);
create index data_receipts_content on data_receipts (content_sha256);

-- seq 0 is the registration; 1..N are updates, each chained to the root before it
create table receipt_events (
  receipt_id uuid not null references data_receipts(id) on delete cascade,
  seq int not null,
  prev_metadata_root text,
  metadata_root text not null,
  metadata jsonb not null,                 -- full state at this seq, never a patch
  reason text not null check (reason in ('registered', 'payment_credited', 'consent_withdrawn', 'corrected')),
  occurred_at timestamptz not null default now(),
  unique (receipt_id, seq)
);
create index receipt_events_root on receipt_events (metadata_root);

-- one row per batch written to an anchor: the leaves stay here so anyone can rebuild the root
create table receipt_batches (
  batch bigserial primary key,
  anchor text not null check (anchor in ('solana', 'trace')),
  root text,                               -- merkle root (solana); null for trace
  leaves jsonb not null default '[]',
  network text,
  ref text,                                -- memo signature, or the Trace request id
  slot bigint,
  error text,
  created_at timestamptz not null default now()
);

create table receipt_anchors (
  receipt_id uuid not null references data_receipts(id) on delete cascade,
  seq int not null,
  anchor text not null check (anchor in ('solana', 'trace')),
  ref text not null,                       -- transaction signature (solana) or data_id (trace)
  batch text,
  proof jsonb,                             -- solana: leaf, index, merkle path, root, memo text; trace: item status
  anchored_at timestamptz not null default now(),
  unique (receipt_id, seq, anchor)
);

insert into config (key, value) values
  ('receipts.anchors', '["solana"]'),                                  -- where receipts are anchored: "solana" (devnet memo), "trace" (needs provider keys)
  ('receipts.trace_base', '"https://staging-api.storyprotocol.net"'),  -- Trace staging; the production host is refused in code
  ('receipts.trace_provider', '""'),                                   -- X-Provider value the DATA Foundation assigns
  ('receipts.trace_max_batch_bytes', '26214400'),                      -- Trace limit per webhook batch (25 MiB)
  ('receipts.trace_max_record_bytes', '358400'),                       -- Trace limit per serialized record (350 KiB)
  ('receipts.batch_secs', '60'),                                       -- how often pending receipts and events are anchored
  ('receipts.batch_max', '256'),                                       -- most receipts or events in one anchor batch
  ('receipts.max_updates', '100'),                                     -- updates per receipt; Trace's own hard cap is 100 and the code never goes above it
  ('receipts.platform_name', '"tome"'),
  ('receipts.legal_entity', '""'),                                     -- left out of receipts while empty
  ('receipts.public_base', '""'),                                      -- public address of the API; while empty, terms links are left out of receipts
  ('receipts.verify_max_hashes', '500'),                               -- most hashes in one verify call
  ('receipts.page_size', '50'),                                        -- rows per page of "my receipts"
  ('limits.verify_per_min', '30')                                      -- public verify and terms calls per IP per minute
on conflict (key) do nothing;

-- Draft terms, pending the owner's approval. A new version is a new row; a row is never edited (its hash is in receipts).
insert into terms_versions (kind, version, hash, uri, body) values
  ('tos', 'draft-1', '', '/api/terms/tos/draft-1',
$$Teach tome: data terms (draft-1)

This text is a draft. It is waiting for the owner's approval and may change. If it changes, you will be asked again; nothing carries over to a new version without your say.

What is used
If you accept, tome may use these four things to improve its models:
1. Trade ideas you publish or save.
2. Your own trading history, only from addresses you have proved are yours.
3. Your decisions when tome asks before a trade: approve, reject, or letting it expire.
4. Feedback you give on tome's answers.
Nothing else is used. Without your acceptance none of it is used.

The public receipt
For each item used, tome writes a public receipt. Anyone can read it. It shows a fingerprint (a hash) of the item, its type, a pseudonymous id that stands for you, the version of these terms you accepted, and timestamps. It never shows the content, amounts, addresses or names.

Withdrawing
You can withdraw at any time on the Data page. Withdrawing stops all future use of your data and adds a public "withdrawn" event to each of your receipts. Receipts are never erased; they are marked. Models that were already fitted with your data before you withdrew are not recomputed.$$),
  ('privacy', 'draft-1', '', '/api/terms/privacy/draft-1',
$$Teach tome: privacy notice (draft-1)

This text is a draft. It is waiting for the owner's approval and may change.

What tome keeps
tome keeps the items you agreed to share (ideas you publish or save, trading history from addresses you proved, your approve and reject decisions, your feedback) so its models can learn from them. They stay on tome's servers.

What becomes public
Only the receipt: a fingerprint of the item, its type, a pseudonymous id, the terms versions you accepted, and timestamps. The pseudonymous id is made from your account with a secret only tome's server holds, so it cannot be turned back into your account. Content, amounts, addresses and names are never put in a receipt. Someone who already holds the exact item can compute its fingerprint and find its receipt; that is what a receipt is for.

Where receipts go
Receipts are anchored on public test networks (Solana devnet today). What is written there cannot be removed, which is why a receipt holds nothing private.

Withdrawing
When you withdraw, tome stops using your data from then on and marks each of your receipts as withdrawn. Models already fitted before that are not recomputed.$$)
on conflict (kind, version) do nothing;
update terms_versions set hash = 'sha256:' || encode(sha256(convert_to(body, 'UTF8')), 'hex') where hash = '';
