"use client";

import { useEffect, useRef, type ReactNode } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

type Props = {
  as?: "h1" | "h2";
  className?: string;
  children: ReactNode;
};

/**
 * Heading whose lines slide up from behind a mask when it scrolls into view
 * (1.2s power3.out, 0.1s stagger, triggered at 85% viewport height).
 *
 * Lines are either the elements marked `data-line` inside the heading, or —
 * for plain text — detected from where the text actually wraps. Headings
 * already on screen at load are left alone, like on the original site.
 */
export function RevealHeading({ as = "h1", className, children }: Props) {
  const ref = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const heading = ref.current!;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (heading.getBoundingClientRect().top < window.innerHeight + 50) return;

    gsap.registerPlugin(ScrollTrigger);
    heading.style.opacity = "0";
    let cancelled = false;
    let cleanup = () => {};

    document.fonts.ready.then(() => {
      if (cancelled) return;
      heading.style.opacity = "1";

      const original = heading.innerHTML;
      let lines = Array.from(heading.querySelectorAll<HTMLElement>("[data-line]"));
      const isTextSplit = lines.length === 0;

      if (isTextSplit) {
        // Wrap words, group them by the row they landed on, rebuild as lines.
        const words = (heading.textContent ?? "").trim().split(/\s+/);
        heading.textContent = "";
        const spans = words.map((w) => {
          const s = document.createElement("span");
          s.style.display = "inline-block";
          s.textContent = w;
          heading.append(s, " ");
          return s;
        });
        const rows: string[][] = [];
        let top = -Infinity;
        for (const s of spans) {
          if (s.offsetTop > top + 2) rows.push([]);
          top = s.offsetTop;
          rows[rows.length - 1].push(s.textContent!);
        }
        heading.textContent = "";
        lines = rows.map((row) => {
          const line = document.createElement("div");
          line.textContent = row.join(" ");
          heading.append(line);
          return line;
        });
      }

      // Mask each line; the padding/margin pair protects descenders.
      for (const line of lines) {
        const mask = document.createElement("div");
        mask.style.cssText = "overflow:hidden;display:block;padding-bottom:.1em;margin-bottom:-.1em";
        line.parentNode!.insertBefore(mask, line);
        mask.appendChild(line);
      }

      const tween = gsap.from(lines, {
        scrollTrigger: { trigger: heading, start: "top 85%", toggleActions: "play none none none" },
        yPercent: 100,
        opacity: 0,
        duration: 1.2,
        ease: "power3.out",
        stagger: 0.1,
        force3D: true,
        // Hand plain-text headings back to normal flow so they re-wrap on resize.
        onComplete: () => {
          if (isTextSplit) heading.innerHTML = original;
        },
      });

      cleanup = () => {
        tween.scrollTrigger?.kill();
        tween.kill();
        if (isTextSplit) heading.innerHTML = original;
      };
    });

    return () => {
      cancelled = true;
      cleanup();
      heading.style.opacity = "";
    };
  }, []);

  const Tag = as;
  return (
    <Tag ref={ref} className={className} suppressHydrationWarning>
      {children}
    </Tag>
  );
}
