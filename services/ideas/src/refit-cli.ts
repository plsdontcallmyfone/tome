import { refitScorer } from "./refit.ts";
import { db } from "@tome/db";
console.log(await refitScorer());
await db().end();
