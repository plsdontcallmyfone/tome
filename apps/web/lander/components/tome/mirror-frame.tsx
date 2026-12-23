"use client";

import { useEffect, useRef, useState } from "react";
import { APP_URL, EXTENSION_URL } from "./home-content";

/**
 * The product section (web chat and extension), embedded below the Tome hero. Its own navbar is
 * hidden (the Tome header is the page nav) and the frame grows to the
 * full height of its document so the whole page scrolls as one.
 */
const HIDE_NAV = `
  body > header, [data-site-chrome] { display: none !important; }
  html, body { overscroll-behavior: auto !important; min-height: 0 !important; }
  /* Feature rows: title and body read as one block, with the body dark enough to read. */
  div[class*="md:flex-row"][class*="py-8"] { border-top: 1px solid rgba(17, 17, 17, 0.1); margin-top: 20px; padding-top: 24px !important; }
  div[class*="md:flex-row"][class*="py-8"] > h3 { flex: 0 0 40% !important; }
  div[class*="md:flex-row"][class*="py-8"] > p { color: rgba(17, 17, 17, 0.84) !important; max-width: 46ch; }
  /* The row of venue names under the product panels repeats the strip above the frame. */
  [class*="trust-bar-module"], div:has(> [class*="trust-bar-module"]) { display: none !important; }
  /* Let the headline wrap naturally on narrow screens. */
  @media (max-width: 640px) { h1[aria-label] span[class*="__word"] { white-space: nowrap !important; } h1[aria-label] { text-wrap: balance; } }
`;

export function MirrorFrame() {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(1200);

  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    let observer: ResizeObserver | undefined;
    let mutations: MutationObserver | undefined;

    const attach = () => {
      const doc = frame.contentDocument;
      if (!doc?.body) return;
      if (!doc.getElementById("tome-embed")) {
        const style = doc.createElement("style");
        style.id = "tome-embed";
        style.textContent = HIDE_NAV;
        doc.head.appendChild(style);
      }
      // Drop sections that don't belong on this page.
      const prune = () => {
        doc.querySelectorAll<HTMLElement>('[role="dialog"]').forEach((d) => {
          if (d.textContent?.includes("We use cookies")) d.style.display = "none";
        });
        doc.querySelectorAll("h2").forEach((h) => {
          if (/Two ways to use|Success stories/.test(h.textContent ?? "")) {
            const section = h.closest("section") as HTMLElement | null;
            if (section) section.style.display = "none";
          }
        });
        // The mission section and footer close the page; the Weft sections
        // render after this frame in their place.
        const heading = [...doc.querySelectorAll("h1,h2,h3")].find((h) =>
          h.textContent?.includes("Making the job market"),
        );
        const mission = heading?.closest("section") as HTMLElement | null;
        if (mission) mission.style.display = "none";
        const footer = doc.querySelector("body footer") as HTMLElement | null;
        if (footer) footer.style.display = "none";
        // The user-count section carries the original site's figures; tome has none to show.
        doc.querySelectorAll("p").forEach((p) => {
          if (p.textContent?.trim() === "Companies using Jill") {
            const section = p.closest("section") as HTMLElement | null;
            if (section) section.style.display = "none";
          }
        });
        // The venue strip and the testnets note now live on the page itself, above this frame.
        doc.querySelectorAll<HTMLImageElement>('img[alt="Hyperliquid"]').forEach((img) => {
          const section = img.closest("section") as HTMLElement | null;
          if (section) section.style.display = "none";
        });
        // The row of venue names under the product panels repeats the strip above.
        doc.querySelectorAll('img[alt="Jupiter"]').forEach((img) => {
          const row = img.closest("ul")?.parentElement as HTMLElement | null;
          if (row) row.style.display = "none";
        });
        doc.querySelectorAll<HTMLAnchorElement>("a").forEach((a) => {
          if (a.textContent?.trim().startsWith("tome trades on testnets")) a.style.display = "none";
        });
        // Tighten the space above the headline: the page's own nav is hidden, and the
        // venue strip sits just above this frame.
        const headline = doc.querySelector<HTMLElement>("h1[aria-label]");
        if (headline && !headline.dataset.tomeTight) {
          headline.dataset.tomeTight = "1";
          const box = headline.parentElement;
          if (box) box.style.paddingTop = "clamp(40px, 6vw, 80px)";
          const wrap = headline.closest("main")?.firstElementChild as HTMLElement | null;
          if (wrap) wrap.style.paddingTop = "0";
        }
        // Links leave the frame: the web app's links go to the app, the extension's to its store page (or
        // say it is coming until there is one), and the rest stay put.
        doc.querySelectorAll<HTMLAnchorElement>("a[href]").forEach((a) => {
          if (a.dataset.tome) return;
          a.dataset.tome = "1";
          a.target = "_top";
          const text = (a.textContent ?? "") + " " + (a.getAttribute("aria-label") ?? "");
          if (/Open tome|tome on the web/.test(text)) a.href = APP_URL;
          else if (/Get the extension|tome in your browser/.test(text)) {
            if (EXTENSION_URL) a.href = EXTENSION_URL;
            else {
              a.removeAttribute("href");
              a.setAttribute("aria-disabled", "true");
              a.style.cursor = "default";
              if (a.textContent?.trim() === "Get the extension") {
                a.textContent = "Coming soon to Chrome";
                a.style.opacity = "0.55";
              }
            }
          } else if (a.textContent?.includes("Skip to main content")) {
            a.target = "_self";
            a.href = "#main-content";
          } else {
            a.removeAttribute("href");
            a.style.cursor = "default";
          }
        });
      };
      const measure = () => {
        prune();
        setHeight(Math.ceil(doc.body.getBoundingClientRect().height));
      };
      measure();

      observer?.disconnect();
      observer = new ResizeObserver(measure);
      observer.observe(doc.body);
      // The cookie dialog mounts after load, so watch for it.
      mutations?.disconnect();
      mutations = new MutationObserver(prune);
      mutations.observe(doc.body, { childList: true, subtree: true });
    };

    if (frame.contentDocument?.readyState === "complete" && frame.contentWindow?.location.pathname.startsWith("/mirror")) attach();
    frame.addEventListener("load", attach);
    return () => {
      frame.removeEventListener("load", attach);
      observer?.disconnect();
      mutations?.disconnect();
    };
  }, []);

  return (
    <iframe
      ref={ref}
      title="tome on the web and in your browser"
      src="/mirror/index.html"
      style={{ height }}
      className="block w-full border-0"
    />
  );
}
