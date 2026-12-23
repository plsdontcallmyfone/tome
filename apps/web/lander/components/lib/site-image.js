import LOCAL_COPIES from "../../data/site-images.json";

/**
 * Resolve an image reference to a file this site serves itself. Remote and
 * API-backed URLs are looked up in the table of local copies; anything
 * without a copy resolves to `null` so callers can fall back to initials.
 */
export function siteImage(source) {
  if (!(source.startsWith("/api/") || /^https?:\/\//.test(source)))
    return source;
  const proxied = source.startsWith("/api/backend/api/v1/data/logo/proxy?")
    ? new URLSearchParams(source.slice(source.indexOf("?") + 1)).get("url")
    : null;
  return (
    LOCAL_COPIES[source] ?? (proxied ? LOCAL_COPIES[proxied] : null) ?? null
  );
}
