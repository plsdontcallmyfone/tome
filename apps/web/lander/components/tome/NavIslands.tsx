"use client";

import {
  Bell, Check, Compass, Database, FileText, Fingerprint, Gem, GraduationCap, KeyRound, LayoutGrid,
  MessageCircle, PanelRight, Plus, Radio, ReceiptText, RefreshCw, ShieldCheck, Wallet, Workflow, Zap,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { navLinks, type NavIcon } from "./home-content";
import { TomeLogo } from "./TomeFace";

const ICONS: Record<NavIcon, LucideIcon> = {
  chat: MessageCircle, page: PanelRight, check: Check, wallet: Wallet, signal: Radio, trigger: Bell, action: Zap,
  list: LayoutGrid, explore: Compass, file: FileText, sync: RefreshCw, teach: GraduationCap, receipt: ReceiptText,
  steps: Workflow, gem: Gem, vault: KeyRound, sign: Fingerprint, limits: ShieldCheck, data: Database,
};

/** How long the island waits before closing, so a pointer that slips off for a moment does not lose it. */
const CLOSE_AFTER_MS = 140;

/**
 * The desktop links. Each one opens an island of related links: on hover with a mouse, or with its plus
 * button by keyboard and touch. Escape, a click elsewhere or following a link closes it.
 */
export function NavIslands({ isCurrent, pathname }: { isCurrent: (href: string) => boolean; pathname: string }) {
  // `swap` is set when moving from one island straight to another: they change places without an animation.
  const [island, setIsland] = useState<{ open: number | null; swap: boolean }>({ open: null, swap: false });
  // The pictures load the first time someone reaches for the menu, not with the page.
  const [armed, setArmed] = useState(false);
  const nav = useRef<HTMLElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const show = (i: number) => {
    clearTimeout(timer.current);
    setArmed(true);
    setIsland((s) => (s.open === i ? s : { open: i, swap: s.open !== null }));
  };
  const hide = () => {
    clearTimeout(timer.current);
    setIsland({ open: null, swap: false });
  };

  useEffect(() => () => clearTimeout(timer.current), []);

  useEffect(() => {
    if (island.open === null) return;
    const close = () => setIsland({ open: null, swap: false });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Focus inside a closing island would be lost: hand it back to the button that opened it.
      const item = document.activeElement?.closest(".sp-nav__item");
      if (item && nav.current?.contains(item)) item.querySelector<HTMLElement>(".sp-nav__more")?.focus();
      close();
    };
    const onDown = (e: PointerEvent) => !nav.current?.contains(e.target as Node) && close();
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [island.open]);

  return (
    <nav
      ref={nav}
      className={`sp-nav${island.open !== null ? " has-island" : ""}${island.swap ? " is-swap" : ""}`}
      aria-label="Main"
      onPointerLeave={(e) => {
        if (e.pointerType === "touch") return;
        clearTimeout(timer.current);
        timer.current = setTimeout(hide, CLOSE_AFTER_MS);
      }}
      onPointerEnter={() => clearTimeout(timer.current)}
      onBlur={(e) => e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && hide()}
    >
      {navLinks.map((l, i) => {
        const open = island.open === i;
        const id = `nav-island-${l.label.toLowerCase()}`;
        return (
          <div
            key={l.href}
            className={`sp-nav__item${open ? " is-open" : ""}`}
            onPointerEnter={(e) => e.pointerType !== "touch" && show(i)}
          >
            <div className="sp-nav__pill" data-current={isCurrent(l.href) || undefined}>
              <a
                href={l.href}
                aria-current={isCurrent(l.href) ? (l.href === pathname ? "page" : "location") : undefined}
                onClick={hide}
              >
                {l.label}
              </a>
              <button
                type="button"
                className="sp-nav__more"
                aria-label={`More about ${l.label}`}
                aria-expanded={open}
                aria-controls={id}
                // A mouse has already opened it by hovering, so only keyboard and touch toggle.
                onClick={(e) => (open && (e.nativeEvent as PointerEvent).pointerType !== "mouse" ? hide() : show(i))}
              >
                <Plus size={17} strokeWidth={1.9} aria-hidden />
              </button>
            </div>

            <div id={id} className="sp-island" role="group" aria-label={l.label}>
              <div className="sp-island__box">
                <div className="sp-island__list">
                  <p className="sp-island__cap">{l.label}</p>
                  {l.rows.map((r) => {
                    const Icon = ICONS[r.icon];
                    return (
                      <a key={r.title} className="sp-island__row" href={r.href} onClick={hide}>
                        <span className="sp-island__icon"><Icon size={19} strokeWidth={1.7} aria-hidden /></span>
                        <span>
                          <span className="sp-island__title">{r.title}</span>
                          <span className="sp-island__body">{r.body}</span>
                        </span>
                      </a>
                    );
                  })}
                </div>
                <a className="sp-island__card" href={l.card.href} onClick={hide}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {armed ? <img src={l.card.image} alt="" /> : null}
                  <span className="sp-island__tag">{l.card.tag}</span>
                  <span className="sp-island__logo" aria-hidden><TomeLogo /></span>
                  <span className="sp-island__name">{l.card.title}</span>
                </a>
              </div>
            </div>
          </div>
        );
      })}
    </nav>
  );
}
