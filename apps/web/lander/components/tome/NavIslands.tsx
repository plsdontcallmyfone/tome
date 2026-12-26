"use client";

import {
  Bell, Check, Compass, Database, FileText, Fingerprint, Gem, GraduationCap, KeyRound, LayoutGrid,
  MessageCircle, PanelRight, Radio, ReceiptText, RefreshCw, ShieldCheck, Wallet, Workflow, Zap, Trophy, BookOpen, Rocket, Bot, CircleHelp,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { navLinks, type NavIcon } from "./home-content";
import { TomeLogo } from "./TomeFace";

const ICONS: Record<NavIcon, LucideIcon> = {
  chat: MessageCircle, page: PanelRight, check: Check, wallet: Wallet, signal: Radio, trigger: Bell, action: Zap,
  list: LayoutGrid, explore: Compass, file: FileText, sync: RefreshCw, teach: GraduationCap, receipt: ReceiptText,
  steps: Workflow, gem: Gem, vault: KeyRound, sign: Fingerprint, limits: ShieldCheck, data: Database,
  trophy: Trophy, book: BookOpen, start: Rocket, agent: Bot, help: CircleHelp,
};

/** How long the island waits before closing, so a pointer that slips off for a moment does not lose it. */
const CLOSE_AFTER_MS = 140;

/**
 * The desktop links. Each one opens an island of related links: on hover with a mouse, with the
 * down arrow from the keyboard, or with a first tap on a touch screen. Escape, a click elsewhere or following a link closes it.
 */
export function NavIslands({ isCurrent, pathname }: { isCurrent: (href: string) => boolean; pathname: string }) {
  // `swap` is set when moving from one island straight to another: they change places without an animation.
  const [island, setIsland] = useState<{ open: number | null; swap: boolean }>({ open: null, swap: false });
  // The pictures load the first time someone reaches for the menu, not with the page.
  const [armed, setArmed] = useState(false);
  const touch = useRef(false);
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
      // Focus inside a closing island would be lost: hand it back to the link it belongs to.
      const item = document.activeElement?.closest(".sp-nav__item");
      if (item && nav.current?.contains(item)) item.querySelector<HTMLElement>(".sp-nav__pill > a")?.focus();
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
        if (!l.rows?.length || !l.card) {
          // a plain link: no island, and hovering it closes any island that is open
          return (
            <div key={l.href} className="sp-nav__item" onPointerEnter={(e) => e.pointerType !== "touch" && hide()}>
              <div className="sp-nav__pill" data-current={isCurrent(l.href) || undefined}>
                <a href={l.href} aria-current={isCurrent(l.href) ? (l.href === pathname ? "page" : "location") : undefined}>{l.label}</a>
              </div>
            </div>
          );
        }
        const card = l.card;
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
                aria-expanded={open}
                aria-controls={id}
                onPointerDown={(e) => { touch.current = e.pointerType === "touch"; }}
                onKeyDown={(e) => {
                  touch.current = false;
                  if (e.key !== "ArrowDown") return;
                  e.preventDefault();
                  show(i);
                }}
                onClick={(e) => {
                  // no hover on a touch screen: the first tap opens the island, the second follows the link
                  if (touch.current && !open) { e.preventDefault(); show(i); } else hide();
                }}
              >
                {l.label}
              </a>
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
                <a className="sp-island__card" href={card.href} onClick={hide}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {armed ? <img src={card.image} alt="" /> : null}
                  <span className="sp-island__tag">{card.tag}</span>
                  <span className="sp-island__logo" aria-hidden><TomeLogo /></span>
                  <span className="sp-island__name">{card.title}</span>
                </a>
              </div>
            </div>
          </div>
        );
      })}
    </nav>
  );
}
