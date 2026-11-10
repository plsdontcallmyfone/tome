-- Sign-in for the extension (docs/KEYS.md N3): opaque access tokens and the connect-this-browser flow.
-- Wallet sign-in is gone; the auth_nonces table and users.sol_login from 0005 stay in place but nothing
-- writes auth_nonces any more.

-- A token is "tome_" + 32 random bytes; only its sha256 is stored. kind 'browser' comes from the connect
-- flow, kind 'key' is an access key the user made on the Keys page.
create table access_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  kind text not null check (kind in ('browser', 'key')),
  label text not null,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index access_tokens_user on access_tokens (user_id) where revoked_at is null;

-- One row per Connect press in the extension. challenge = sha256 hex of a secret only the extension holds;
-- the signed-in web user approves it, then the extension claims its token once by presenting the secret.
create table browser_connects (
  challenge text primary key check (challenge ~ '^[0-9a-f]{64}$'),
  code text not null,                    -- short code shown in the extension and on the web page
  user_id uuid references users(id),     -- who approved
  approved_at timestamptz,
  claimed_at timestamptz,
  created_at timestamptz not null default now()
);

insert into config (key, value) values
  ('auth.connect_ttl_secs', '600'),             -- a connect request must be approved and claimed within this
  ('auth.max_access_keys', '10'),               -- access keys one user may hold at a time (revoked ones do not count)
  ('auth.token_touch_secs', '60'),              -- last_used_at of a token is written at most this often
  ('limits.connect_per_min', '60')              -- connect start + claim calls per IP per minute (the extension polls claim)
on conflict (key) do nothing;
