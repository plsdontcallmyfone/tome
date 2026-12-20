#!/usr/bin/env bash
# Runs on the owner's Mac (launchd, daily; see docs/DEPLOY.md "Backups off the box"). Makes a fresh dump on the
# production box, then copies every dump and the receipt secret to ~/Backups/tome, so losing the box loses at
# most a day. deploy/move.sh restores the newest dump from there onto a new box.
#   deploy/pull-backup.sh            (host from the live pointer; TOME_BOX=1.2.3.4 overrides)
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
DEST="${TOME_BACKUP_DIR:-$HOME/Backups/tome}"
KEY="${TOME_SSH_KEY:-$HOME/.ssh/tome_vps}"
POINTER="https://plsdontcallmyfone.github.io/tome/tome.json"

if [[ -z "${TOME_BOX:-}" ]]; then
  api="$(curl -fsS -m 20 "$POINTER" 2>/dev/null || cat "$REPO/site/tome.json")"
  api="$(printf '%s' "$api" | sed -n 's/.*"api"[[:space:]]*:[[:space:]]*"https:\/\/\([^"/]*\).*/\1/p')"
  # an sslip.io name carries the address itself: api.tome.1-2-3-4.sslip.io -> 1.2.3.4
  if [[ "$api" =~ ([0-9]+-[0-9]+-[0-9]+-[0-9]+)\.sslip\.io$ ]]; then TOME_BOX="${BASH_REMATCH[1]//-/.}"; else TOME_BOX="$api"; fi
fi
[[ -n "$TOME_BOX" ]] || { echo "pull-backup: no box (pointer unreadable); set TOME_BOX" >&2; exit 1; }

SSH=(ssh -i "$KEY" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=20 -o BatchMode=yes)
mkdir -p "$DEST/dumps" && chmod 700 "$DEST"

"${SSH[@]}" "root@$TOME_BOX" 'cd /opt/tome && ./deploy/backup.sh' >/dev/null
rsync -a -e "${SSH[*]}" "root@$TOME_BOX:/opt/tome/deploy/backups/" "$DEST/dumps/"
# the receipt secret behind every public receipt id: losing it changes every id from then on
"${SSH[@]}" "root@$TOME_BOX" 'cat /opt/tome/deploy/secrets/receipt-secret' > "$DEST/receipt-secret.tmp"
[[ -s "$DEST/receipt-secret.tmp" ]] && mv "$DEST/receipt-secret.tmp" "$DEST/receipt-secret" && chmod 600 "$DEST/receipt-secret"
rm -f "$DEST/receipt-secret.tmp"
echo "$TOME_BOX" > "$DEST/box"

find "$DEST/dumps" -name 'tome-*.sql.gz' -mtime +"${TOME_BACKUP_KEEP_DAYS:-60}" -delete
newest="$(ls -t "$DEST"/dumps/tome-*.sql.gz | head -1)"
echo "pull-backup: $(date -u +%FT%TZ) from $TOME_BOX, newest $(basename "$newest") ($(du -h "$newest" | cut -f1 | tr -d ' '))"
