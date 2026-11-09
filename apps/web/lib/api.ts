// The API client lives in @tome/ui-chat (shared with the extension); the web app only sets where the API is.
import { configure } from "@tome/ui-chat";
configure({ apiBase: process.env.NEXT_PUBLIC_TOME_API ?? "http://127.0.0.1:12201" });
export { api, postStream, getStream, setTokenGetter, devUser, setDevUser, usd, compactUsd, pct, price, apiBase } from "@tome/ui-chat";
export type { SseHandler } from "@tome/ui-chat";
