"use client";
// Connect this browser: the tome extension opens this page with ?c=<hash of its secret>. The signed-in
// user checks the code against the one in the extension and approves; the extension then collects its
// token on its own. Same look as the opening screen, no sidebar (see BARE in components/shell.tsx).
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { PixelField } from "@tome/ui-chat";
import { api } from "@/lib/api";

type Phase = "load" | "ask" | "busy" | "ok" | "err";

function Connect() {
  const c = useSearchParams().get("c") ?? "";
  const [phase, setPhase] = useState<Phase>("load");
  const [code, setCode] = useState("");
  const [say, setSay] = useState("");

  useEffect(() => {
    if (!/^[0-9a-f]{64}$/.test(c)) { setPhase("err"); setSay("This connect link is not valid. Press Connect in the extension again."); return; }
    api<{ code: string | null; status: "pending" | "approved" | "expired" }>(`/api/auth/connect/info?c=${c}`)
      .then((r) => {
        setCode(r.code ?? "");
        if (r.status === "pending" && r.code) setPhase("ask");
        else if (r.status === "approved") { setPhase("ok"); setSay("Already connected. You can close this tab."); }
        else { setPhase("err"); setSay("This connect request expired or is not known. Press Connect in the extension again."); }
      })
      .catch((e) => { setPhase("err"); setSay((e as Error).message); });
  }, [c]);

  const approve = async () => {
    setPhase("busy");
    try { await api("/api/auth/connect/approve", { body: { challenge: c } }); setPhase("ok"); setSay("Connected. You can close this tab."); }
    catch (e) { setPhase("err"); setSay((e as Error).message); }
  };

  const asking = phase === "ask" || phase === "busy";
  return (
    <div className="open open-page" data-phase={phase === "load" ? "busy" : phase}>
      <PixelField />
      <div className="open-box" data-pixel-clear>
        <div className="open-mark">tome</div>
        <div className="open-line" aria-hidden />
        <p className="open-say" role="status">{asking ? "Connect this browser to tome?" : say || " "}</p>
        {asking && (
          <>
            <div className="open-code" aria-label={`Code ${code.split("").join(" ")}`}>{code}</div>
            <p className="open-say">Check this matches the code in the extension</p>
            <button className="open-go" onClick={approve} disabled={phase === "busy"}>Connect</button>
            <div className="open-links"><a href="/chat">Cancel</a></div>
          </>
        )}
        {phase === "err" && <div className="open-links"><a href="/chat">Go to tome</a></div>}
      </div>
    </div>
  );
}

export default function ConnectPage() {
  return <Suspense><Connect /></Suspense>;
}
