-- M2: the browser extension. Wallet sign-in and chat turns that wait on browser tools run in the side panel.

-- one-time sign-in nonces (wallet sign-in, services/api/src/auth-wallet.ts)
create table auth_nonces (
  nonce text primary key,
  created_at timestamptz not null default now(),
  used_at timestamptz
);

-- the Solana address a user proved by signing in with it; unlike sol_address (self-reported) it is unique
alter table users add column if not exists sol_login text unique;

-- a chat turn paused on browser tools: {uses: [{id,name,input}], server: [tool_result...]} until the side panel answers
alter table chats add column if not exists pending jsonb;
-- set once a chat has run in the extension, so later requests keep the browser tool definitions
alter table chats add column if not exists browser boolean not null default false;
