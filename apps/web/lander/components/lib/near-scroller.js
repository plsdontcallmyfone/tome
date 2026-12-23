"use client";
/**
 * Defers mounting heavy demos until they are near the viewport and scrolling is idle.
 */
import { startTransition, useEffect, useState } from "react";

let r = 0,
  n = false;
export function useNearScroller(e, a = "100% 0px") {
  let [i, o] = useState(false);
  useEffect(() => {
    let l,
      s = e.current;
    if (i || !s) return;
    let c = s.closest("[data-site-scroller]"),
      u = () => {
        d.disconnect();
        f.disconnect();
        l?.();
        startTransition(() => o(true));
      },
      d = new IntersectionObserver(
        ([e]) => {
          l?.();
          l = e?.isIntersecting
            ? (function (e) {
                let t, a;
                if (!n) {
                  n = true;
                  let e = () => {
                    r = performance.now();
                  };
                  window.addEventListener("scroll", e, {
                    passive: true,
                    capture: true,
                  });
                  window.addEventListener("wheel", e, {
                    passive: true,
                    capture: true,
                  });
                }
                let i = false,
                  o = () => {
                    let n = r + 200 - performance.now();
                    if (n > 0) {
                      t = setTimeout(o, n);
                      return;
                    }
                    a = (function (e, t = 100) {
                      if ("requestIdleCallback" in window) {
                        let r = requestIdleCallback(e, {
                          timeout: t,
                        });
                        return () => cancelIdleCallback(r);
                      }
                      let r = setTimeout(e, 50);
                      return () => clearTimeout(r);
                    })(() => {
                      i || (performance.now() - r < 200 ? o() : e());
                    }, 1e3);
                  };
                o();
                return () => {
                  i = true;
                  clearTimeout(t);
                  a?.();
                };
              })(u)
            : undefined;
        },
        {
          root: c,
          rootMargin: a,
        },
      ),
      f = new IntersectionObserver(([e]) => e?.isIntersecting && u(), {
        root: c,
      });
    d.observe(s);
    f.observe(s);
    return () => {
      d.disconnect();
      f.disconnect();
      l?.();
    };
  }, [e, a, i]);
  return i;
}
