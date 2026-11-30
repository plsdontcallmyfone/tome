// The API client lives in @tome/ui-chat (shared with the extension). Where the API is comes from the server
// at request time: lib/runtime.ts -> app/layout.tsx -> Shell, which calls configure() before anything renders.
export { configure, api, postStream, getStream, setTokenGetter, devUser, setDevUser, usd, compactUsd, pct, price, apiBase } from "@tome/ui-chat";
export type { SseHandler } from "@tome/ui-chat";
