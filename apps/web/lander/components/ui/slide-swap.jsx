"use client";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { useState } from "react";
import { cn } from "../lib/cn";

const SLIDE = { duration: 0.36, ease: [0.22, 1, 0.36, 1] };
const INSTANT = { duration: 0 };
const VARIANTS = {
  below: { y: "100%" },
  shown: (slides) => ({ y: 0, transition: slides ? SLIDE : INSTANT }),
  above: (slides) => ({ y: "-100%", transition: slides ? SLIDE : INSTANT }),
};

const prefersReducedMotion = () =>
  typeof window !== "undefined" &&
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

function Slide({ slides, className, children }) {
  const present = useIsPresent();
  return (
    <motion.span
      aria-hidden={!present || undefined}
      className={className}
      custom={slides}
      variants={VARIANTS}
      initial="below"
      animate="shown"
      exit="above"
    >
      {children}
    </motion.span>
  );
}

/**
 * Swaps inline content with a vertical slide: the old value leaves upwards
 * while the new one rises from below. `swapKey` identifies the content.
 */
export function SlideSwap({
  swapKey,
  children,
  from,
  animate = true,
  passthrough = false,
  shimmer = false,
}) {
  const slides = animate && !prefersReducedMotion();
  const [leaving, setLeaving] = useState(() =>
    slides && from !== swapKey ? from : undefined,
  );
  const [stacked, setStacked] = useState(leaving !== undefined);
  const [lastKey, setLastKey] = useState(swapKey);
  if (lastKey !== swapKey) {
    setLastKey(swapKey);
    setStacked(true);
  }
  const layer = cn(
    "contents whitespace-pre group-data-stacked/slide:block group-data-stacked/slide:[grid-area:1/1]",
    shimmer && "cm-shimmer",
  );
  return (
    <span
      data-stacked={stacked || !passthrough ? "" : undefined}
      className="group/slide contents data-stacked:inline-grid data-stacked:overflow-clip"
    >
      {leaving !== undefined && (
        <motion.span
          aria-hidden
          className={layer}
          initial={{ y: 0 }}
          animate={{ y: "-100%" }}
          transition={SLIDE}
          onAnimationComplete={() => setLeaving(undefined)}
        >
          {leaving}
        </motion.span>
      )}
      <AnimatePresence
        initial={leaving !== undefined}
        custom={slides}
        onExitComplete={() => setStacked(false)}
      >
        <Slide key={swapKey} slides={slides} className={layer}>
          {children}
        </Slide>
      </AnimatePresence>
    </span>
  );
}
