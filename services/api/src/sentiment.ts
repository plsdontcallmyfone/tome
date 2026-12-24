// The real classifier for sentiment triggers (services/signals/src/sentiment.ts), registered at start: one
// Claude call per item through packages/model, refused when the user's (or everyone's) model spend for the day
// is at its cap, and recorded on the user's usage ledger as purpose "sentiment". Any failure throws, and the
// signals side keeps the item unclassified.
import { config } from "@tome/db";
import { classifySentiment } from "@tome/model";
import type { Classifier } from "@tome/signals";
import { recordUsage, usageToday } from "./ops.ts";

export function sentimentClassifier(deps: { classify?: typeof classifySentiment } = {}): Classifier {
  const classify = deps.classify ?? classifySentiment;
  return async (x) => {
    if ((await usageToday(x.userId)).over) throw new Error("model spend for today is at its cap");
    const model = String(await config<string>("signals.sentiment_model"));
    const r = await classify({ subject: x.subject, text: x.text, by: x.by, model });
    void recordUsage(x.userId, r.model, "sentiment", r.usage).catch((e) => console.error(`[usage] ${(e as Error).message}`));
    return { sentiment: r.sentiment, model: r.version };
  };
}
