# Running tome on a server

Testnets only (Hyperliquid testnet, Solana devnet) until the owner says mainnet. Nothing here deploys by itself.

## What runs

`deploy/compose.yml` starts four things on one machine:

- **db:** Postgres 16, data in the `pgdata` volume.
- **migrate:** runs every new file in `packages/db/migrations` once, then exits.
- **api:** the tome API on port 12201. It also runs the engine, ideas and coach loops, so run exactly one copy.
- **web:** the Next.js app on port 12200.

Both ports listen on 127.0.0.1 by default. Put a reverse proxy with TLS (Caddy, nginx) in front and point two names at them, for example `tome.example` to 12200 and `api.tome.example` to 12201. The chat and event routes stream, so turn response buffering off for the API name.

## Secrets

Key files are mounted read-only from `deploy/secrets/` (ignored by git) and never copied into an image.

| File in `deploy/secrets/` | What it is | Local source |
| --- | --- | --- |
| `providers.env` | `OPENROUTER_API_KEY=...` (and `ANTHROPIC_API_KEY` if the direct route is used) | `~/.config/units/providers.env` |
| `receipt-secret` | HMAC secret behind receipt ids (`openssl rand -hex 32`, made on the server). Back it up; losing it changes every id. | made on the server |
| `devnet-deployer.json` | Pays for devnet timestamp memos. Devnet only. | `~/.config/tome/devnet-deployer.json` |
| `attestor.json` | Signs royalty settles and posts payout epochs. Needs a little devnet SOL. | `~/.config/tome/devnet/attestor.json` |
| `telegram.env` (optional) | `TELEGRAM_BOT_TOKEN=...` for Telegram notices. | not created yet |
| `helius.env` (optional) | Solana RPC key for the wallet signal. Falls back to the public RPC. | `~/.config/instance/helius.env` |
| `apify-token` (optional) | X post signals. Without it those signals say they are unavailable. | `~/.config/apify-token` |

The API container runs as uid 1000 (`node`): `chown -R 1000:1000 deploy/secrets && chmod 500 deploy/secrets && chmod 400 deploy/secrets/*`, or chat fails with "no OPENROUTER_API_KEY in the key files". Put only `OPENROUTER_API_KEY` in `providers.env`, not every provider key.

Back up `receipt-secret` somewhere other than the server. (`key-enc` is no longer read: the server holds no keys since migration 0018.)

## Start

```
cp deploy/env.example deploy/.env      # fill it in
mkdir -p deploy/secrets                # put the key files there
docker compose -f deploy/compose.yml --env-file deploy/.env up -d --build
curl http://127.0.0.1:12201/api/ready  # {"ready":true}
```

`PUBLIC_API_URL` and `PRIVY_APP_ID` are read when the web server starts (as `TOME_PUBLIC_API` and `TOME_PRIVY_APP_ID`), not baked into the image. To move the API, change `deploy/.env` and run `up -d web`; no rebuild.

## Settings worth knowing

- `TOME_ADMIN`: a username or sign-in wallet address that becomes the first admin at start. Admins can edit every fee, limit and threshold at `/api/admin/config`; each change is recorded in `config_audit`.
- `PRIVY_APP_ID`: Google login. Empty means wallet sign-in only.
- `TOME_DEV_AUTH` must stay unset on a server. It lets any caller name a user and exists for local testing only.
- Loops can be turned off per process with `TOME_ENGINE=0`, `TOME_IDEAS=0`, `TOME_COACH=0`, `TOME_AGENTS=0`, `TOME_SETTLE=0`, `TOME_TELEGRAM=0`.
- Limits live in config, not env: `limits.chat_per_min`, `limits.api_per_min`, `limits.llm_daily_usd`.

## Health

- `GET /api/ready`: the API can reach the database (used by the compose health check).
- `GET /api/health`: process is up, and which sign-in methods are on.
- `GET /api/admin/health` (admin): uptime, which loops run, open event streams, row counts.
- `GET /api/admin/usage` (admin): model calls and cost by day and by user, priced from the provider's own list.

## Moving to a new box (one command)

`deploy/move.sh` does the whole move from the owner's Mac: buys a BitLaunch box (nibble-4096, Dallas, Ubuntu 24.04, $52/month; or `--box 1.2.3.4` for one you have), provisions it (`deploy/provision-box.sh`: swap, Docker with capped logs, Caddy TLS, key-only SSH, backup cron), ships the committed code, writes `deploy/.env`, copies only the secrets the server reads (the OpenRouter key alone, two devnet keys, the receipt secret from `~/Backups/tome`) readable by the container user, restores the newest dump from `~/Backups/tome` (`--no-restore` skips it), builds, checks HTTPS, then repoints `site/tome.json` and pushes it (`--no-pointer` skips that). A fresh box first installs its own security updates, so the first run takes 25 to 35 minutes. It never deletes the old box and cannot change Privy: it prints the address to add to Privy's allowed domains (`node scripts/privy-check.mjs` checks it). BitLaunch is reached through public DNS because this Mac's resolver has answered app.bitlaunch.io with a wrong address.

## Backups off the box

`deploy/pull-backup.sh` runs on the owner's Mac every day at 10:30 (launchd `com.tome.pull-backup`, log `~/Backups/tome/pull.log`): it makes a fresh dump on the box and copies every dump plus the receipt secret to `~/Backups/tome` (60 days kept). It finds the box from the live pointer. `deploy/move.sh` restores from there. The Mac must be awake for it to run (launchd runs a missed job at the next wake).

## Uptime alerts

`.github/workflows/uptime.yml` checks the API health and the web app every 15 minutes, at whatever address the live pointer names. When either fails three times in a row it opens one issue, "tome is down" (label `uptime`; GitHub emails the repo owner), and closes it by itself when tome answers again. GitHub pauses scheduled workflows after 60 days without a commit; turn it back on in the Actions tab if that happens.

## Real money is off by default

Migration 0031 sets `sol.mainnet_enabled`, `hl.mainnet_enabled` and `evm.mainnet_enabled` to false (audited), so a fresh database, a new box included, cannot trade real money until an admin turns a switch on at `/api/admin/config`. Tests that need one on switch it on in tome_test for their own run. `apps/extension/scripts/mainnet-check.mjs` (the owner's capped test) does the same for its run. A real-money Solana trade on the server should go through a paid RPC (`TOME_SOL_MAINNET_RPC`): the public one answers 429 to simulations.

## Backups

`deploy/backup.sh` writes a dated, gzipped dump to `deploy/backups/`. Run it from cron and copy the files off the machine. Restore command is in the script's header.

## Not covered yet

- First run end to end 2026-12-01 on a 4 GB box with 4 GB swap: about 13 GB of disk after the build.

- More than one API copy (the loops assume one).
- Log shipping and alerting.
## Moving servers without a new extension upload

The extension decides its server each time the panel starts (apps/extension/src/sidepanel/session.ts), first match wins:

1. The user's own choice in Settings > Server (checked with `GET /api/health`; changing it signs out).
2. The pointer file at `TOME_CONFIG_URL`, a build constant, https only: `{"api": "https://api.example", "web": "https://example"}` (`web` optional, default drops `api.` from the API host). The last good answer is kept, so a pointer that is down changes nothing.
3. The build default `TOME_API`.

A store build: `cd apps/extension && TOME_API=https://api.<current host> TOME_CONFIG_URL=https://plsdontcallmyfone.github.io/tome/tome.json scripts/build-store.sh` (the pointer is required since 2026-12-20) (checks the manifest and writes `store/tome-<version>.zip`; see apps/extension/CLAUDE.md "Store build"). Whoever can edit the pointer decides where every installed copy connects, including which server prepares the trades users sign, so keep it on a host only the owner controls. Moving later: deploy the new server, edit the pointer, and every copy follows on its next start.

### What lives off the server (owner's choice 2026-12-20: GitHub Pages)

`site/` in this repo is published to https://plsdontcallmyfone.github.io/tome/ by `.github/workflows/pages.yml` on every push to main that touches `site/`. It holds:

- `site/tome.json`, the pointer. Edit it by hand. It is never generated.
- `site/privacy/` and `site/terms/`, static renders of the web app's pages, made by `node scripts/build-site.mjs`. Rerun it and commit after changing either page. These are the URLs for the store listing, so they keep working while the server is down or moving. Their "Open tome" links follow the pointer.

To move servers: bring up the new box (this file, from the top), add its web address to Privy's allowed domains, set `site/tome.json` to the new `api` and `web`, then commit and push. Every installed extension follows on its next start. A copy that cannot reach the pointer keeps the last address that worked. Users who set their own server in Settings stay on it.
