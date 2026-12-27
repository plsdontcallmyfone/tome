// Content Security Policy for every page (docs/VAULT.md V4: the key vault lives in this app, so no script may run
// unless this server sent it). A fresh nonce per request; Next applies it to its own scripts. Scripts: self + nonce
// + strict-dynamic (+ eval in development only, which React needs there). Styles allow inline attributes because
// components set style props. Network: this app, the tome API, Privy's sign-in. Frames: Privy only. Nobody may
// frame this app. See node_modules/next/dist/docs/01-app/02-guides/content-security-policy.md.
import { NextResponse, type NextRequest } from "next/server";
import { runtimeConfig } from "@/lib/runtime";
const PRIVY_CONNECT = "https://auth.privy.io https://*.privy.io https://*.rpc.privy.systems wss://relay.walletconnect.com wss://relay.walletconnect.org https://explorer-api.walletconnect.com";
// Deposit and withdraw (packages/vault/src/withdraw.ts): the device reads balances from and sends signed withdrawals
// straight to the venues, never through tome's API. These are the hosts of the config rows hl.exchange_url,
// hl.info_url, evm.<net>.rpc, sol.public_rpc and cctp.fee_api (Circle's Iris fee API for the CCTP move to Hyperliquid)
// (migrations 0029, 0036, 0040, 0041). An admin who points a row at another
// host adds it here through TOME_WALLET_CONNECT (space separated origins) at run time.
const WALLET_CONNECT_DEFAULT = "https://api.hyperliquid.xyz https://arb1.arbitrum.io https://mainnet.base.org https://ethereum-rpc.publicnode.com https://api.mainnet-beta.solana.com https://iris-api.circle.com";
const walletConnect = () => `${WALLET_CONNECT_DEFAULT} ${(process.env["TOME_WALLET_CONNECT"] ?? "").trim()}`.trim();
const PRIVY_FRAMES = "https://auth.privy.io https://verify.walletconnect.com https://verify.walletconnect.org https://challenges.cloudflare.com";

export function cspFor(nonce: string, dev: boolean, API = runtimeConfig().apiBase): string {
  const httpsOnly = API.startsWith("https://");
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""} https://challenges.cloudflare.com`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data: https://app.hyperliquid.xyz https://pbs.twimg.com", // market logos and X profile photos
    "font-src 'self'",
    `connect-src 'self' ${API} ${PRIVY_CONNECT} ${walletConnect()}${dev ? " ws: http://127.0.0.1:* http://localhost:*" : ""}`,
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

// The landing page embeds two prebuilt static pages from public/ (/mirror/index.html, /weft/index.html). They carry
// inline scripts, so they get their own policy: this origin only, no outside network, framed by this app only.
const EMBED_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
  "frame-ancestors 'self'",
].join("; ");
const isEmbed = (path: string) => path.startsWith("/mirror/") || path.startsWith("/weft/");
// the public site (app/(site)): it frames the two embeds above
const isSite = (path: string) => path === "/" || path === "/privacy-policy";

export function proxy(request: NextRequest) {
  const { pathname, searchParams } = request.nextUrl;
  // the chat lived at / before the landing page took it: old chat links keep working
  if (pathname === "/" && searchParams.has("c")) {
    const to = request.nextUrl.clone();
    to.pathname = "/chat";
    return NextResponse.redirect(to, 308);
  }
  if (isEmbed(pathname)) {
    const res = NextResponse.next();
    res.headers.set("Content-Security-Policy", EMBED_CSP);
    return res;
  }
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  let csp = cspFor(nonce, process.env.NODE_ENV === "development");
  if (isSite(pathname)) csp = csp.replace(/frame-src [^;]+/, "frame-src 'self'").replace(/child-src [^;]+/, "child-src 'self'");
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
