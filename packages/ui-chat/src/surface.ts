// Where this chat runs. The Chrome Web Store allows no prediction markets in an extension (2026-12-28), so the
// extension turns them off: their cards and Polymarket trader cards render nothing there. The server refuses
// them to the extension too (services/api/src/surface.ts); this only keeps old chats from showing them.
let predictionMarkets = true;
export const setPredictionMarkets = (on: boolean) => { predictionMarkets = on; };
export const predictionMarketsOn = () => predictionMarkets;
export const isPredictionMarket = (m: unknown) => typeof m === "string" && /^outcome:/i.test(m);
