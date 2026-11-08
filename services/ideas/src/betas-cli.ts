// pnpm --filter @tome/ideas betas   (rebuilds catalyst_betas from real candles and data/catalysts)
import { rebuildBetas } from "./betas.ts";
import { db } from "@tome/db";
const r = await rebuildBetas();
console.log(r);
await db().end();
