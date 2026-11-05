import { market } from "../src/index.ts";
const all = await market.perps();
console.log("markets loaded:", all.size);
for (const c of ["NVDA", "xyz:TSLA", "GOLD", "ETH"]) { const p = await market.perp(c); console.log(c, "->", p.coin, p.mid ?? p.mark, "lev", p.maxLeverage, "vol24h", Math.round(p.dayVolumeUsd)); }
