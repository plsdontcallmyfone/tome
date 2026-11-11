"use client";
// The right column of a strategy page: results, what it holds, what it did. Filled in by W3.
import type { StrategyLive } from "@tome/ui-chat";

export function StrategySide({ id, live }: { id: string; live: StrategyLive | null }) {
  void id;
  const open = (live?.positions ?? []).filter((p: any) => !p.closed_at);
  return (
    <div className="card card-b faint small">{live ? `${open.length} open position${open.length === 1 ? "" : "s"}.` : "Loading."}</div>
  );
}
