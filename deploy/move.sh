#!/usr/bin/env bash
# Move tome to a new server in one command, from the owner's Mac (docs/DEPLOY.md "Moving to a new box").
#
#   deploy/move.sh                    buy a new BitLaunch box (nibble-4096, Dallas, Ubuntu 24.04) and move there
#   deploy/move.sh --box 1.2.3.4      use a fresh Ubuntu box you already have (root SSH with ~/.ssh/tome_vps)
#   options: --no-pointer (do not repoint installed extensions), --no-restore (start with an empty database)
#
# What it does: provision the box (deploy/provision-box.sh), ship the committed code (git archive HEAD), write
# deploy/.env, copy only the secrets the server needs (OpenRouter key, two devnet keys, the receipt secret from
# ~/Backups/tome when there is one) readable by the container user, restore the newest dump from ~/Backups/tome
# (deploy/pull-backup.sh keeps it), build and start, check HTTPS, then point site/tome.json at the new box and
# push it (GitHub Pages republishes; every installed extension follows on its next start).
# Real-money switches come up off (migration 0031). The old box is left alone: delete it yourself once the new one
# works. Privy's allowed domains cannot be changed from here: the script prints the address to add.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
KEY="${TOME_SSH_KEY:-$HOME/.ssh/tome_vps}"
BACKUPS="${TOME_BACKUP_DIR:-$HOME/Backups/tome}"
BL_TOKEN_FILE="$HOME/.config/bitlaunch/token"
BL_SSH_KEY_ID="6b0f0f954a4e523b87d519df" # BitLaunch key "tome-2026-12" = ~/.ssh/tome_vps.pub
BOX="" POINTER=1 RESTORE=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    --box) BOX="$2"; shift 2 ;;
    --no-pointer) POINTER=0; shift ;;
    --no-restore) RESTORE=0; shift ;;
    *) echo "move: unknown option $1" >&2; exit 2 ;;
  esac
done
say() { echo "move: $*"; }
die() { echo "move: $*" >&2; exit 1; }
[[ -r "$KEY" ]] || die "no SSH key at $KEY"
[[ -z "$(git -C "$REPO" status --porcelain -- site/tome.json)" ]] || die "site/tome.json has uncommitted changes"

# ---- 1. the box ----
bl() { # bl METHOD PATH [BODY]: BitLaunch API. This Mac's DNS has answered app.bitlaunch.io wrongly, so use public DNS.
  local ip; ip="$(dig +short app.bitlaunch.io @1.1.1.1 | grep -E '^[0-9.]+$' | head -1)"
  [[ -n "$ip" ]] || die "cannot resolve app.bitlaunch.io through 1.1.1.1"
  local a=(-fsS -m 30 --resolve "app.bitlaunch.io:443:$ip" -X "$1" -H "Authorization: Bearer $(cat "$BL_TOKEN_FILE")" -H 'Content-Type: application/json')
  [[ -n "${3:-}" ]] && a+=(-d "$3")
  curl "${a[@]}" "https://app.bitlaunch.io/api$2"
}
if [[ -z "$BOX" ]]; then
  [[ -r "$BL_TOKEN_FILE" ]] || die "no BitLaunch token at $BL_TOKEN_FILE (or pass --box)"
  bal="$(bl GET /user | python3 -c 'import sys,json; print(json.load(sys.stdin)["balance"]/1000)')"
  say "BitLaunch balance \$$bal; buying a nibble-4096 in Dallas (\$52/month)"
  name="tome-$(date +%Y%m%d-%H%M)"
  id="$(bl POST /servers "{\"server\":{\"name\":\"$name\",\"hostID\":4,\"hostImageID\":\"10006\",\"sizeID\":\"nibble-4096\",\"regionID\":\"dal1\",\"sshKeys\":[\"$BL_SSH_KEY_ID\"]}}" |
    python3 -c 'import sys,json; d=json.load(sys.stdin); print(d.get("server",d)["id"])')"
  say "server $name ($id) launching"
  for _ in $(seq 1 60); do
    read -r st BOX < <(bl GET "/servers/$id" | python3 -c 'import sys,json; d=json.load(sys.stdin); d=d.get("server",d); print(d.get("status"), d.get("ipv4") or "-")')
    [[ "$st" == ok && "$BOX" != - ]] && break
    sleep 10
  done
  [[ "$st" == ok ]] || die "server $id did not come up (status $st)"
fi
DASH="${BOX//./-}"
WEB_HOST="tome.$DASH.sslip.io" API_HOST="api.tome.$DASH.sslip.io"
SSH=(ssh -i "$KEY" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 -o ServerAliveInterval=30 -o BatchMode=yes "root@$BOX")
SCP=(scp -q -i "$KEY" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new)
say "box $BOX: waiting for SSH"
for _ in $(seq 1 30); do "${SSH[@]}" true 2>/dev/null && break; sleep 10; done
"${SSH[@]}" true || die "no SSH to $BOX"

# ---- 2. provision ----
"${SCP[@]}" "$REPO/deploy/provision-box.sh" "root@$BOX:/root/provision-box.sh"
"${SSH[@]}" "WEB_HOST=$WEB_HOST API_HOST=$API_HOST bash /root/provision-box.sh" 2>&1 | grep -v -E 'perl: warning|locale' | tail -2

# ---- 3. code, env, secrets ----
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT; chmod 700 "$WORK"
git -C "$REPO" archive --format=tar.gz -o "$WORK/tome.tgz" HEAD
"${SCP[@]}" "$WORK/tome.tgz" "root@$BOX:/root/tome.tgz"
"${SSH[@]}" 'mkdir -p /opt/tome && tar xzf /root/tome.tgz -C /opt/tome && rm /root/tome.tgz && mkdir -p /opt/tome/deploy/secrets'
say "code at $(git -C "$REPO" log -1 --format=%h) shipped"

privy="$(sed -n 's/^PRIVY_APP_ID=//p' "$HOME/.config/tome/privy.env")"
cat > "$WORK/.env" <<EOF
POSTGRES_PASSWORD=$(openssl rand -hex 24)
TOME_WEB_ORIGINS=https://$WEB_HOST
PUBLIC_API_URL=https://$API_HOST
TOME_ADMIN=${TOME_ADMIN:-}
PRIVY_APP_ID=$privy
TOME_SOL_RPC=https://api.devnet.solana.com
API_BIND=127.0.0.1:12201
WEB_BIND=127.0.0.1:12200
EOF
# only what the server reads: the OpenRouter key alone, never the whole provider file
grep -h '^OPENROUTER_API_KEY=' "$HOME/.config/tome/providers.env" "$HOME/.config/units/providers.env" 2>/dev/null | head -1 > "$WORK/providers.env"
[[ -s "$WORK/providers.env" ]] || die "no OPENROUTER_API_KEY in ~/.config/tome/providers.env or ~/.config/units/providers.env"
cp "$HOME/.config/tome/devnet-deployer.json" "$WORK/devnet-deployer.json"
cp "$HOME/.config/tome/devnet/attestor.json" "$WORK/attestor.json"
files=("$WORK/providers.env" "$WORK/devnet-deployer.json" "$WORK/attestor.json")
if [[ -s "$BACKUPS/receipt-secret" ]]; then cp "$BACKUPS/receipt-secret" "$WORK/receipt-secret"; files+=("$WORK/receipt-secret"); fi
"${SCP[@]}" "$WORK/.env" "root@$BOX:/opt/tome/deploy/.env"
"${SCP[@]}" "${files[@]}" "root@$BOX:/opt/tome/deploy/secrets/"
# the API container runs as uid 1000: it must be able to read the folder and the files, nobody else
"${SSH[@]}" 'cd /opt/tome/deploy && { [ -s secrets/receipt-secret ] || openssl rand -hex 32 > secrets/receipt-secret; } &&
  chmod 600 .env && chown -R 1000:1000 secrets && chmod 500 secrets && chmod 400 secrets/*'
say "env and secrets in place"

# ---- 4. database ----
C="docker compose -f deploy/compose.yml --env-file deploy/.env"
"${SSH[@]}" "cd /opt/tome && $C up -d db >/dev/null 2>&1 && for i in \$(seq 1 30); do $C exec -T db pg_isready -U tome -d tome >/dev/null 2>&1 && break; sleep 2; done"
dump="$(ls -t "$BACKUPS"/dumps/tome-*.sql.gz 2>/dev/null | head -1 || true)"
if [[ $RESTORE == 1 && -n "$dump" ]]; then
  say "restoring $(basename "$dump")"
  "${SCP[@]}" "$dump" "root@$BOX:/root/restore.sql.gz"
  "${SSH[@]}" "cd /opt/tome && gunzip -c /root/restore.sql.gz | $C exec -T db psql -q -v ON_ERROR_STOP=1 -U tome -d tome >/dev/null && rm /root/restore.sql.gz"
else
  say "starting with an empty database"
fi

# ---- 5. build and start (on the box, so a dropped SSH session does not stop it) ----
say "building (about 10 minutes on 4 GB)"
"${SSH[@]}" "cd /opt/tome && nohup sh -c '$C up -d --build > /root/build.log 2>&1; echo done >> /root/build.log' >/dev/null 2>&1 &"
for _ in $(seq 1 120); do
  sleep 15
  "${SSH[@]}" 'tail -1 /root/build.log' 2>/dev/null | grep -qx done && break
done
"${SSH[@]}" "curl -fsS 127.0.0.1:12201/api/ready" >/dev/null || { "${SSH[@]}" 'tail -20 /root/build.log'; die "API not ready"; }
"${SSH[@]}" "cd /opt/tome && $C exec -T db psql -U tome -d tome -Atc \"select key||'='||value from config where key like '%.mainnet_enabled' order by 1\"" | tr '\n' ' ' | sed 's/^/move: real-money switches: /'; echo

# ---- 6. public check ----
for _ in $(seq 1 30); do
  health="$(curl -fsS -m 15 "https://$API_HOST/api/health" 2>/dev/null || true)"
  [[ "$health" == *'"ok":true'* ]] && break
  sleep 10
done
[[ "$health" == *'"ok":true'* ]] || die "https://$API_HOST/api/health does not answer (Caddy certificate?)"
web="$(curl -s -m 20 -o /dev/null -w '%{http_code}' "https://$WEB_HOST/")"
say "live: API $health, web $web"

# ---- 7. pointer ----
if [[ $POINTER == 1 ]]; then
  printf '{\n  "api": "https://%s",\n  "web": "https://%s"\n}\n' "$API_HOST" "$WEB_HOST" > "$REPO/site/tome.json"
  git -C "$REPO" commit -q -m "Pointer: tome moved to $BOX (deploy/move.sh)" -- site/tome.json
  git -C "$REPO" push -q origin HEAD:main
  say "pointer pushed: installed extensions follow on their next start (GitHub Pages takes a minute)"
fi
echo "$BOX" > "$BACKUPS/box" 2>/dev/null || true

cat <<EOF

move: done. Still yours:
  1. Privy dashboard > allowed domains: add https://$WEB_HOST (Google sign-in fails until then)
  2. Once the new box works, delete the old one in BitLaunch
  3. Update the box address in ~/tome/CLAUDE.md (Backend > Deploy kit) if it matters to you
EOF
