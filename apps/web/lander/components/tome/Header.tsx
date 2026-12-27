"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { APP_URL, navLinks } from "./home-content";
import { NavIslands } from "./NavIslands";
import { TomeLogo } from "./TomeFace";

/**
 * Site header: logo on the left, links in the middle, the app button on the right.
 * `intro` hands the fade-in to the hero's opening animation; pages without the hero leave it off.
 */
const X_URL = "https://x.com/tomedotfi";

export function Header({ intro = false }: { intro?: boolean }) {
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState("");
  const pathname = usePathname();

  // Lock scrolling while the mobile menu is open; close on Escape.
  useEffect(() => {
    document.body.classList.toggle("sp-menu-open", open);
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  // Highlight the link of the section that is under the middle of the screen.
  // Pages that scroll inside their own container mark it with data-header-scroll.
  useEffect(() => {
    const ids = navLinks.filter((l) => l.href.startsWith("/#")).map((l) => l.href.slice(2));
    if (pathname !== "/" || !ids.length) return;
    const root = document.querySelector<HTMLElement>("[data-header-scroll]");
    const target: HTMLElement | Window = root ?? window;
    const read = () => {
      const line = window.innerHeight * 0.4;
      let current = "";
      for (const id of ids) {
        const box = document.getElementById(id)?.getBoundingClientRect();
        if (box && box.top <= line && box.bottom > line) current = id;
      }
      setSection(current);
    };
    read();
    target.addEventListener("scroll", read, { passive: true });
    window.addEventListener("resize", read);
    return () => {
      target.removeEventListener("scroll", read);
      window.removeEventListener("resize", read);
    };
  }, [pathname]);

  // Past the top, the header gets a background so page text never runs under the links.
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const root = document.querySelector<HTMLElement>("[data-header-scroll]");
    const read = () => setScrolled((root ? root.scrollTop : window.scrollY) > 24);
    read();
    (root ?? window).addEventListener("scroll", read, { passive: true });
    return () => (root ?? window).removeEventListener("scroll", read);
  }, []);

  const isCurrent = (href: string) => href === pathname || (pathname === "/" && href === `/#${section}`);

  return (
    <>
      <header className={`sp-header${scrolled ? " is-scrolled" : ""}`}>
        <div className="sp-nav-wrap" data-intro={intro ? "header" : undefined}>
          <Link href="/" className="sp-logo" aria-label="Tome">
            <TomeLogo alive />
          </Link>
          <NavIslands isCurrent={isCurrent} pathname={pathname} />
          <div className="sp-nav-cta" data-intro={intro ? "header-cta" : undefined}>
            <a className="sp-nav-x" href={X_URL} target="_blank" rel="noopener noreferrer" aria-label="tome on X"><svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" /></svg></a>
            <a href={APP_URL}>Open tome</a>
          </div>
          <button
            type="button"
            className={`sp-burger${open ? " is-open" : ""}`}
            aria-label={open ? "Close menu" : "Open menu"}
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            <span />
            <span />
          </button>
        </div>
      </header>

      {/* Mobile menu: tapping the blurred backdrop closes it. */}
      <div
        className={`sp-menu${open ? " is-open" : ""}`}
        aria-hidden={!open}
        onClick={() => setOpen(false)}
      >
        <nav className="sp-menu__nav" aria-label="Mobile">
          <div className="sp-menu__box">
            {navLinks.map((l) => (
              <a key={l.href} href={l.href} tabIndex={open ? 0 : -1}>
                {l.label}
              </a>
            ))}
          </div>
          <a className="sp-menu__x" href={X_URL} target="_blank" rel="noopener noreferrer" tabIndex={open ? 0 : -1}><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" /></svg>Follow tome on X</a>
          <a className="sp-menu__cta" href={APP_URL} tabIndex={open ? 0 : -1}>
            Open tome
          </a>
        </nav>
      </div>
    </>
  );
}
