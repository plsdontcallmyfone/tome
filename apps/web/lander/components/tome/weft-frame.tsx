"use client";

import { useEffect, useRef, useState } from "react";

/**
 * One section of the strategy page (under /weft), shown with its own
 * scripts so its animations run exactly as on the original. The embedded
 * page reports its height, and hands scrolling back to this page.
 */
export function WeftFrame({ part }: { part: "graph" | "demo" }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(part === "graph" ? 500 : 1100);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== ref.current?.contentWindow) return;
      const data = e.data as { weftEmbed?: string; height?: number } | null;
      if (data?.weftEmbed === part && data.height) setHeight(data.height);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [part]);

  return (
    <iframe
      ref={ref}
      title="tome strategies"
      src={`/weft/index.html?part=${part}`}
      // loaded with the page (not lazily) so the graph has started by the time it is scrolled to
      style={{ height }}
      className="block w-full border-0"
    />
  );
}
