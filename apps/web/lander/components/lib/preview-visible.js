"use client";
/**
 * Reports whether a demo is visible enough inside the page scroller to play.
 */
import { useEffect, useState } from "react";

function watchPlayback(e, t) {
  var r;
  let n,
    a,
    i,
    o,
    l = false;
  r = () => {
    let r =
      (function (e) {
        let t;
        if (document.hidden) return 0;
        let r = e.closest('[role="group"]') ?? e,
          n = r.getBoundingClientRect(),
          a = r.closest("[data-site-scroller]")?.getBoundingClientRect(),
          i = {
            top: Math.max(0, a?.top ?? 0),
            bottom: Math.min(innerHeight, a?.bottom ?? innerHeight),
            left: Math.max(0, a?.left ?? 0),
            right: Math.min(innerWidth, a?.right ?? innerWidth),
          };
        return Math.min(
          (t = (e, t, r, n) => {
            let a = Math.min(t - e, n - r);
            return a <= 0
              ? 0
              : Math.max(
                  0,
                  Math.min(1, (Math.min(t, n) - Math.max(e, r) + 2) / a),
                );
          })(n.top, n.bottom, i.top, i.bottom),
          t(n.left, n.right, i.left, i.right),
        );
      })(e) >= 0.35;
    r !== l && t((l = r));
  };
  n = e.closest('[role="group"]') ?? e;
  a = false;
  (i = new IntersectionObserver(
    ([e]) => {
      let t = e?.isIntersecting ?? false;
      t !== a &&
        ((a = t),
        t
          ? window.addEventListener("scroll", r, {
              passive: true,
              capture: true,
            })
          : window.removeEventListener("scroll", r, true));
      r();
    },
    {
      root: n.closest("[data-site-scroller]"),
    },
  )).observe(n);
  (o = new ResizeObserver(r)).observe(e);
  window.addEventListener("resize", r);
  document.addEventListener("visibilitychange", r);
  r();
  return () => {
    i.disconnect();
    o.disconnect();
    window.removeEventListener("scroll", r, true);
    window.removeEventListener("resize", r);
    document.removeEventListener("visibilitychange", r);
  };
}
export function usePreviewVisible(e) {
  let [n, a] = useState(false);
  useEffect(() => {
    let t = e.current;
    if (t) return watchPlayback(t, a);
  }, [e]);
  return n;
}
export { watchPlayback };
