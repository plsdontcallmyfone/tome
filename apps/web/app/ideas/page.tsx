"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

export default function IdeasPage() {
  const [optIn, setOptIn] = useState<boolean | null>(null);
  useEffect(() => { api("/api/me").then((j) => setOptIn(j.user.training_opt_in)).catch(() => setOptIn(null)); }, []);
  return (
    <div className="page">
      <h1 className="h1">Ideas</h1>
      <p className="sub">Ideas are pulled from chats you opt in. Each one is scored before the outcome (how clear, falsifiable and deep it is) and after it (a paper trade marked to market). When someone else's agent trades on your idea and makes money, you get a share of that profit.</p>
      <div className="card">
        <div className="setting">
          <div className="grow">
            <div style={{ fontWeight: 600 }}>Your chats {optIn ? "are" : "are not"} shared for training</div>
            <div className="muted small">{optIn ? "New chats will be distilled into ideas. You choose public or private for each one." : "Turn it on in Settings to start earning from your ideas."}</div>
          </div>
          <Link className="btn" href="/settings">Settings</Link>
        </div>
        <div className="setting">
          <div className="grow">
            <div style={{ fontWeight: 600 }}>Scoring and the idea feed are being built</div>
            <div className="muted small">This is milestone M3 in the plan. Until it ships there are no scores to show, so this page shows none rather than placeholders.</div>
          </div>
          <span className="chip warn">Not live yet</span>
        </div>
      </div>
    </div>
  );
}
