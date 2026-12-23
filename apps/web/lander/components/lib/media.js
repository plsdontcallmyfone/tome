"use client";
import { useSyncExternalStore } from "react";

const subscribeTo = (query) => (onChange) => {
  const media = window.matchMedia(query);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
};

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
const DESKTOP = "(min-width: 48rem)";
const subscribeReducedMotion = subscribeTo(REDUCED_MOTION);
const subscribeDesktop = subscribeTo(DESKTOP);
const never = () => false;

/** True when the visitor asked the OS to minimise animation. */
export function usePrefersReducedMotion() {
  return useSyncExternalStore(
    subscribeReducedMotion,
    () => window.matchMedia(REDUCED_MOTION).matches,
    never,
  );
}

/** True below the `md` breakpoint (48rem). */
export function useIsMobile() {
  return useSyncExternalStore(
    subscribeDesktop,
    () => !window.matchMedia(DESKTOP).matches,
    never,
  );
}
