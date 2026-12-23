// Settings read when a request is served, not when the app is built, so one image runs against any API.
// Server only (app/layout.tsx and proxy.ts). Env names without NEXT_PUBLIC_ are never baked into the build;
// the NEXT_PUBLIC_ names still work as a build-time fallback for older setups.

const DEFAULT_API = "http://127.0.0.1:12201";

export function runtimeConfig(): { apiBase: string; privyAppId: string; extensionUrl: string } {
  const env = process.env;
  const apiBase = (env["TOME_PUBLIC_API"] || process.env.NEXT_PUBLIC_TOME_API || DEFAULT_API).trim().replace(/\/+$/, "");
  const privyAppId = (env["TOME_PRIVY_APP_ID"] || process.env.NEXT_PUBLIC_PRIVY_APP_ID || "").trim();
  // the Chrome Web Store page, once the listing is live; empty shows "Coming soon to Chrome" at sign-up
  const extensionUrl = (env["TOME_EXTENSION_URL"] || "").trim();
  return { apiBase, privyAppId, extensionUrl };
}
