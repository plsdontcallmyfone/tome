"use client";
// The docs' table of contents: on a wide screen it stays on the left and marks the section under the reading line.
import { useEffect, useState } from "react";

export function DocsToc({ items }: { items: { id: string; title: string }[] }) {
  const [current, setCurrent] = useState(items[0]?.id ?? "");
  useEffect(() => {
    const read = () => {
      const line = window.innerHeight * 0.3;
      let at = items[0]?.id ?? "";
      for (const it of items) {
        const top = document.getElementById(it.id)?.getBoundingClientRect().top;
        if (top !== undefined && top <= line) at = it.id;
      }
      // at the very bottom the last section is the one being read, however short it is
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) at = items[items.length - 1]?.id ?? at;
      setCurrent(at);
    };
    read();
    window.addEventListener("scroll", read, { passive: true });
    window.addEventListener("resize", read);
    return () => { window.removeEventListener("scroll", read); window.removeEventListener("resize", read); };
  }, [items]);
  return (
    <nav className="tm-docs__toc" aria-label="On this page">
      <p className="tm-docs__toc-cap">On this page</p>
      <ul>
        {items.map((it) => (
          <li key={it.id}>
            <a href={`#${it.id}`} aria-current={current === it.id ? "location" : undefined}>{it.title}</a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
