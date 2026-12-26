set -e
# bundles main.tsx (the sheets + the real vault) and styles.css into $1
OUT="$1"
HERE="$(cd "$(dirname "$0")" && pwd)"
W="$(cd "$HERE/../../../.." && pwd)"
ESB="$W/node_modules/.pnpm/esbuild@0.28.2/node_modules/esbuild/bin/esbuild"
export NODE_PATH="$W/packages/ui-chat/node_modules:$W/packages/vault/node_modules:$W/apps/web/node_modules"
cd "$W/packages/ui-chat"
"$ESB" "$HERE/main.tsx" --bundle --format=esm --jsx=automatic --define:process.env.NODE_ENV=\"development\" --outfile="$OUT/app.js" --alias:@tome/ui-chat="$W/packages/ui-chat/src/index.ts" --alias:@tome/vault/ui="$W/packages/vault/src/ui.tsx" --alias:@tome/vault="$W/packages/vault/src/index.ts" --log-level=warning
"$ESB" "$W/packages/ui-chat/src/styles.css" --bundle --outfile="$OUT/app.css" --external:/fonts/* --log-level=warning
