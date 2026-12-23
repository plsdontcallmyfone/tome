import type { NextRequest } from "next/server";

/**
 * The embedded product section was built for Next's image service. Serve its
 * requests by redirecting to the plain file, only for the section's own images.
 */
export function GET(req: NextRequest) {
  const url = req.nextUrl.searchParams.get("url") ?? "";
  if (!url.startsWith("/mirror/images/") || url.includes("..")) {
    return new Response("Not found", { status: 404 });
  }
  return Response.redirect(new URL(url, req.nextUrl.origin), 307);
}
