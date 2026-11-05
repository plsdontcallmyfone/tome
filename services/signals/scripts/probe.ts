// Live probe: reads one signal of each wired kind from the real sources.
import { readSignal } from "../src/index.ts";
const probes = [
  { id: "a", kind: "price", label: "", params: { market: "ETH" } },
  { id: "b", kind: "funding", label: "", params: { market: "ETH" } },
  { id: "c", kind: "indicator", label: "", params: { market: "BTC", name: "rsi", period: 14, timeframe: "4h" } },
  { id: "d", kind: "fear_greed", label: "", params: {} },
  { id: "e", kind: "x_posts", label: "", params: { handle: "x" } },
];
for (const s of probes) console.log(s.kind, JSON.stringify(await readSignal(s as any)));
