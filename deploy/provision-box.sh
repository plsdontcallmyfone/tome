#!/usr/bin/env bash
# Runs ON a fresh Ubuntu 24.04 box, as root: swap, Docker (log caps), Caddy (TLS for the two sslip.io names),
# password SSH off, nightly backup cron. Safe to run again. deploy/move.sh copies it up and runs it:
#   WEB_HOST=tome.1-2-3-4.sslip.io API_HOST=api.tome.1-2-3-4.sslip.io bash provision-box.sh
set -euo pipefail
: "${WEB_HOST:?set WEB_HOST}" "${API_HOST:?set API_HOST}"
export DEBIAN_FRONTEND=noninteractive LC_ALL=C.UTF-8

# a fresh box finishes its first boot and its automatic updates first: wait for both, or apt fails on the lock
cloud-init status --wait >/dev/null 2>&1 || true
for _ in $(seq 1 120); do
  fuser /var/lib/dpkg/lock-frontend /var/lib/dpkg/lock /var/lib/apt/lists/lock >/dev/null 2>&1 || break
  sleep 5
done
APT=(apt-get -o DPkg::Lock::Timeout=600)

if ! swapon --show | grep -q /swapfile; then
  fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com | sh >/dev/null 2>&1
fi
mkdir -p /etc/docker
echo '{"log-driver":"json-file","log-opts":{"max-size":"20m","max-file":"5"}}' > /etc/docker/daemon.json
systemctl restart docker

if ! command -v caddy >/dev/null; then
  "${APT[@]}" install -y -qq debian-keyring debian-archive-keyring apt-transport-https curl gnupg >/dev/null
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --batch --yes --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  "${APT[@]}" update -qq >/dev/null && "${APT[@]}" install -y -qq caddy >/dev/null
fi
cat > /etc/caddy/Caddyfile <<EOF
$WEB_HOST {
	reverse_proxy 127.0.0.1:12200
}
$API_HOST {
	reverse_proxy 127.0.0.1:12201 {
		flush_interval -1
	}
}
EOF
systemctl reload caddy || systemctl restart caddy

sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config
systemctl reload ssh || true

line='17 3 * * * cd /opt/tome && ./deploy/backup.sh >> /var/log/tome-backup.log 2>&1'
# a fresh box has no crontab yet: crontab -l fails there, which must not stop the script
{ crontab -l 2>/dev/null | grep -vF 'deploy/backup.sh' || true; echo "$line"; } | crontab -

echo "provision-box: ok ($(docker --version | cut -d, -f1), caddy $(caddy version | cut -d' ' -f1))"
