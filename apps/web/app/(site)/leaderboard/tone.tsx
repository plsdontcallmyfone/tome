"use client";
// Turns the site header dark while the leaderboard's dark hero is under it (same switch the landing page's dark
// prompt uses: html[data-header-tone]).
import { useEffect, useRef } from "react";

export function DarkHeader() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const hero = ref.current?.parentElement;
    if (!hero) return;
    const read = () => {
      const b = hero.getBoundingClientRect();
      if (b.top <= 40 && b.bottom > 40) document.documentElement.dataset.headerTone = "dark";
      else delete document.documentElement.dataset.headerTone;
    };
    read();
    window.addEventListener("scroll", read, { passive: true });
    window.addEventListener("resize", read);
    return () => {
      window.removeEventListener("scroll", read);
      window.removeEventListener("resize", read);
      delete document.documentElement.dataset.headerTone;
    };
  }, []);
  return <span ref={ref} hidden />;
}
