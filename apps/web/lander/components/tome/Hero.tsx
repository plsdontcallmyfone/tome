"use client";

import { useEffect, useRef } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { APP_URL } from "./home-content";
import { TomeButton } from "./TomeButton";
import { FACE_STROKE, FACE_VIEWBOX, FaceStrokes } from "./TomeFace";
import { applyStoredColour, startFaceMoods, type FaceMoods } from "./face-moods";

/**
 * Stroke width at which the face's strokes swell into one solid blob, and
 * that blob's size in face units (the path bounds grown by the stroke).
 */
const BLOB_STROKE = 400;
/**
 * Hidden strokes that bridge the gaps between the eyes and the smile, so the
 * swollen face ends as one clean shape. They only start growing once the
 * face's own strokes have closed over them (at FILL_FROM).
 */
const FILL_PATHS = ["M358 344H642", "M358 436L345 651", "M642 436L658 651"];
const FILL_FROM = 220;
const FACE_BOX = 520;
const BLOB = { w: 313 + BLOB_STROKE, h: 376.5 + BLOB_STROKE };
/** How far the blob overshoots the viewport once scrolling has swollen it. */
const OVERSHOOT = 1.4;
/** The drawn face (strokes included), in face units. */
const FACE = { w: 313 + FACE_STROKE, h: 376.5 + FACE_STROKE };
/** How much of the first screen the resting face takes up. */
const REST = { w: 0.9, h: 0.82 };

export function Hero() {
  const root = useRef<HTMLElement>(null);

  useEffect(() => {
    gsap.registerPlugin(ScrollTrigger);
    applyStoredColour(document.documentElement);
    const section = root.current!;
    const q = gsap.utils.selector(section);
    const intro = q(".sp-intro")[0] as HTMLElement;
    const box = q(".sp-intro__box")[0] as HTMLElement;
    const svg = q(".sp-intro__svg");
    const strokes = q(".tome-face__strokes");
    const fill = q(".sp-intro__fill");
    const eyes = q(".tome-face__eye");
    const headerBar = document.querySelector('[data-intro="header"]');
    const headerCta = document.querySelector('[data-intro="header-cta"]');
    const fadeIns = [headerBar, ...q('[data-intro="sub"], [data-intro="cta"], [data-intro="trial"], [data-intro="icon"]')];
    const mm = gsap.matchMedia();
    // Once the intro is over the face can be clicked, like tome's face in the extension (face-moods.ts).
    let moods: FaceMoods | null = null;
    const startMoods = () => { moods ??= startFaceMoods(section, svg[0] as unknown as SVGSVGElement, document.documentElement); };

    const unit = () => box.offsetWidth / FACE_BOX;
    // Resting size: one big face that fits the first screen.
    const rest = () =>
      Math.min((intro.offsetWidth * REST.w) / (FACE.w * unit()), (intro.offsetHeight * REST.h) / (FACE.h * unit()));
    // Scale that stretches the swollen face over the whole screen.
    const targetX = () => (intro.offsetWidth * OVERSHOOT) / (BLOB.w * unit());
    const targetY = () => (intro.offsetHeight * OVERSHOOT) / (BLOB.h * unit());

    const swell = { width: FACE_STROKE };
    const applySwell = () => {
      const grown = Math.max(0, (swell.width - FILL_FROM) / (BLOB_STROKE - FILL_FROM));
      gsap.set(strokes, { attr: { "stroke-width": swell.width } });
      gsap.set(fill, { attr: { "stroke-width": grown * BLOB_STROKE } });
    };

    // Scrolling swells the face's strokes into one pink shape that grows
    // until it covers the whole screen (scrubbed).
    const scrollCover = () => {
      const create = (end: string) => {
        const cover = gsap
          .timeline({ defaults: { ease: "none" } })
          .fromTo(swell, { width: FACE_STROKE }, { width: BLOB_STROKE, onUpdate: applySwell }, 0)
          .fromTo(svg, { scaleX: rest, scaleY: rest }, { scaleX: targetX, scaleY: targetY, force3D: false }, 0);
        ScrollTrigger.create({
          trigger: section,
          start: "top top",
          end,
          scrub: 0.5,
          invalidateOnRefresh: true,
          animation: cover,
        });
      };
      mm.add("(min-width: 768px)", () => create("45% top"));
      mm.add("(max-width: 767px)", () => create("25% top"));
    };

    const ctx = gsap.context(() => {
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        gsap.set(svg, { opacity: 1, scale: rest, transformOrigin: "50% 50%" });
        gsap.set([q('[data-intro="heading"]'), fadeIns, headerCta], { opacity: 1 });
        return;
      }

      // 1. Initial state
      gsap.set(svg, { opacity: 0, rotation: 45, scale: 0.5, transformOrigin: "50% 50%" });
      gsap.set(q('[data-intro="heading"]'), { opacity: 0, y: 30 });
      gsap.set([headerBar, headerCta], { y: -20, opacity: 0 });

      // 2. Intro: the face spins in and blinks, then grows into a big face
      //    behind the copy while the copy and header fade in.
      const tl = gsap.timeline();
      tl.to(svg, { scale: 1, opacity: 1, rotation: 0, duration: 0.4, ease: "power1.inOut" })
        .to(eyes, { scaleY: 0.12, duration: 0.09, repeat: 1, yoyo: true, ease: "power1.inOut" }, 0.58)
        .to(svg, { scaleX: rest, scaleY: rest, duration: 0.7, ease: "power3.out", force3D: false }, 0.93)
        .to(q('[data-intro="heading"]'), { y: 0, opacity: 1, duration: 0.7 }, "-=0.3")
        .to(fadeIns, { y: 0, opacity: 1, duration: 0.5, stagger: 0.1 }, "<")
        .to(headerCta, { y: 0, opacity: 1, duration: 0.2 }, "-=0.2");

      // 3. After the intro, scrolling takes over.
      tl.add(scrollCover);
      tl.call(startMoods);
    }, section);

    return () => {
      moods?.destroy();
      mm.revert();
      ctx.revert();
    };
  }, []);

  return (
    <section className="sp-hero" ref={root}>
      <div className="sp-intro" aria-hidden="true">
        <div className="sp-intro__box">
          <svg className="sp-intro__svg" viewBox={FACE_VIEWBOX} overflow="visible">
            <g className="sp-intro__fill" fill="none" stroke="currentColor" strokeWidth={0} strokeLinecap="round">
              {FILL_PATHS.map((d) => (
                <path key={d} d={d} />
              ))}
            </g>
            <FaceStrokes />
          </svg>
        </div>
      </div>

      <div className="sp-hero__content">
        <h1 className="sp-h1 sp-hero__title" data-intro="heading">
          Say the trade. <br />
          tome does <br />
          the rest.
        </h1>
        <p className="sp-large sp-hero__sub" data-intro="sub">
          A chat for markets that reads the page you are on,
          turns ideas into strategies and asks before every trade.
        </p>
        <div className="sp-hero__cta" data-intro="cta">
          <TomeButton href={APP_URL} variant="light" size="lg" width={13}>
            Open tome
          </TomeButton>
        </div>
      </div>
    </section>
  );
}
