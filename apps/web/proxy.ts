// Content Security Policy for every page (docs/VAULT.md V4: the key vault lives in this app, so no script may run
// unless this server sent it). A fresh nonce per request; Next applies it to its own scripts. Scripts: self + nonce
// + strict-dynamic (+ eval in development only, which React needs there). Styles allow inline attributes because
// components set style props. Network: this app, the tome API, Privy's sign-in. Frames: Privy only. Nobody may
// frame this app. See node_modules/next/dist/docs/01-app/02-guides/content-security-policy.md.
import { NextResponse, type NextRequest } from "next/server";
import { runtimeConfig } from "@/lib/runtime";
const PRIVY_CONNECT = "https://auth.privy.io https://*.privy.io https://*.rpc.privy.systems wss://relay.walletconnect.com wss://relay.walletconnect.org https://explorer-api.walletconnect.com";
const PRIVY_FRAMES = "https://auth.privy.io https://verify.walletconnect.com https://verify.walletconnect.org https://challenges.cloudflare.com";

export function cspFor(nonce: string, dev: boolean, API = runtimeConfig().apiBase): string {
  const httpsOnly = API.startsWith("https://");
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""} https://challenges.cloudflare.com`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data: https://pbs.twimg.com",
    "font-src 'self'",
    `connect-src 'self' ${API} ${PRIVY_CONNECT}${dev ? " ws: http://127.0.0.1:* http://localhost:*" : ""}`,
    `frame-src ${PRIVY_FRAMES}`,
    `child-src ${PRIVY_FRAMES}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    // only when the API itself is https: upgrading a local http API would break it
    ...(httpsOnly ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = cspFor(nonce, process.env.NODE_ENV === "development");
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", csp);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set("Content-Security-Policy", csp);
  return res;
}

export const config = {
  matcher: [
    // pages only: not static files, images, the favicon, or link prefetches
    { source: "/((?!_next/static|_next/image|favicon.ico|icon.svg).*)", missing: [{ type: "header", key: "next-router-prefetch" }, { type: "header", key: "purpose", value: "prefetch" }] },
  ],
};
