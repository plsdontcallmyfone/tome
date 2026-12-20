#!/usr/bin/env bash
# The Chrome Web Store copy: a production build with the published version, checked, then zipped to
# store/tome-<version>.zip (gitignored). Run from anywhere:
#
#   TOME_API=https://api.example TOME_CONFIG_URL=https://plsdontcallmyfone.github.io/tome/tome.json scripts/build-store.sh
#
# TOME_API (required, https) is the built-in server, used only until the pointer has answered once.
# TOME_CONFIG_URL (required, https) is the pointer file the panel reads on every start (site/tome.json on
# GitHub Pages; see src/sidepanel/session.ts and docs/DEPLOY.md). A store copy without one could never move
# servers without a new upload and review, so the build refuses to run without it.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

fail() {
  echo "build-store: $*" >&2
  exit 1
}

API="${TOME_API:-}"
[[ "$API" =~ ^https://[^/[:space:]]+ ]] || fail "TOME_API must be an https URL (got '${API}')"
CONFIG="${TOME_CONFIG_URL:-}"
[[ "$CONFIG" =~ ^https://[^/[:space:]]+ ]] ||
  fail "TOME_CONFIG_URL must be an https URL: a store copy needs the pointer to stay hotswappable (got '${CONFIG}')"
[[ "${TOME_CHECK_HOSTS:-}" == "1" ]] && fail "TOME_CHECK_HOSTS is for the headless checks only"
[[ -n "${TOME_ENVIRONMENT:-}" ]] && fail "unset TOME_ENVIRONMENT (a store build is a production build)"

VERSION="$(node -p "require('./package.json').version")"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/tome-store.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
DIST="$WORK/dist"

echo "build-store: building tome $VERSION against $API${CONFIG:+ (pointer $CONFIG)}"
env -u PREVIEW_RELEASE -u TARGET_BROWSER -u TOME_CHECK_HOSTS \
  IS_PUBLISHING=1 TOME_API="$API" TOME_CONFIG_URL="$CONFIG" TOME_DIST="$DIST" \
  npx webpack --config webpack/webpack.config.prod.js >"$WORK/build.log" 2>&1 ||
  {
    cat "$WORK/build.log" >&2
    fail "webpack failed"
  }

# ---- checks on what would be uploaded ----
node - "$DIST" "$VERSION" <<'EOF'
const fs = require('node:fs');
const path = require('node:path');
const [dist, version] = process.argv.slice(2);
const m = JSON.parse(fs.readFileSync(path.join(dist, 'manifest.json'), 'utf8'));
const bad = [];
if (m.manifest_version !== 3) bad.push('manifest_version is not 3');
if (m.name !== 'tome') bad.push(`name is "${m.name}", not "tome"`);
if (m.version !== version) bad.push(`version is ${m.version}, package.json says ${version}`);
if (m.host_permissions?.length) bad.push(`host_permissions present: ${m.host_permissions.join(' ')}`);
if (JSON.stringify(m.optional_host_permissions) !== JSON.stringify(['*://*/*']))
  bad.push('optional_host_permissions is not exactly *://*/*');
if (m.content_scripts) bad.push('content_scripts present');
if (m.side_panel?.default_path !== 'sidepanel.html') bad.push('no side panel');
const perms = (m.permissions ?? []).join(',');
if (perms !== 'storage,sidePanel,tabs,scripting,activeTab') bad.push(`unexpected permissions: ${perms}`);
if (/Ctrl\+Shift\+B/.test(JSON.stringify(m.commands ?? {}))) bad.push('shortcut is Ctrl+Shift+B');
for (const f of ['LICENSE', 'THIRD-PARTY-NOTICES', 'sidepanel.html', 'sidepanel.js', 'tome-background.js'])
  if (!fs.existsSync(path.join(dist, f))) bad.push(`missing ${f}`);
const walk = d =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]
  );
const files = walk(dist);
for (const f of files) if (f.endsWith('.map')) bad.push(`source map ${path.relative(dist, f)}`);
for (const f of files.filter(f => f.endsWith('.js'))) {
  const js = fs.readFileSync(f, 'utf8');
  // the bundle's own map link sits at the end (comments left inside by dependencies point nowhere)
  if (/sourceMappingURL=/.test(js.slice(-300))) bad.push(`${path.basename(f)} points at a source map`);
}
const panel = fs.readFileSync(path.join(dist, 'sidepanel.js'), 'utf8');
// the built-in server is the https one asked for, never the local default
const built = /BUILD_API\s*=\s*\w*trim\(\s*"([^"]*)"/.exec(panel)?.[1];
if (built === undefined) bad.push('could not find the built-in server in sidepanel.js');
else if (built !== process.env.TOME_API.replace(/\/$/, ''))
  bad.push(`built-in server is ${built}, not ${process.env.TOME_API}`);
// the pointer is built in, so every installed copy follows site/tome.json
const ptr = /CONFIG_URL\s*=\s*\w*trim\(\s*"([^"]*)"/.exec(panel)?.[1];
if (ptr !== process.env.TOME_CONFIG_URL) bad.push(`built-in pointer is ${ptr ?? 'missing'}, not ${process.env.TOME_CONFIG_URL}`);
if (/BUILD_API\s*=\s*\w*trim\(\s*"http:\/\/(127\.0\.0\.1|localhost)/.test(panel))
  bad.push('the built-in server is the local default');
if (/[\u2013\u2014]/.test(fs.readFileSync(path.join(dist, 'manifest.json'), 'utf8')))
  bad.push('manifest has an em or en dash');
if (bad.length) {
  console.error('build-store: the build is not fit for the store:\n  ' + bad.join('\n  '));
  process.exit(1);
}
console.log(`build-store: manifest ${m.name} ${m.version}, ${files.length} files, no source maps`);
EOF

mkdir -p "$ROOT/store"
ZIP="$ROOT/store/tome-$VERSION.zip"
rm -f "$ZIP"
(cd "$DIST" && zip -qrX "$ZIP" . -x '.*')
echo "build-store: wrote store/tome-$VERSION.zip ($(du -h "$ZIP" | cut -f1 | tr -d ' '))"
