import { useLayoutEffect, useRef } from 'react';

/** Scales a one-line heading down to fit its parent; re-measured on every render. */
export function useScaleText() {
  const ref = useRef<HTMLHeadingElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const parentWidth = el.parentElement?.offsetWidth || 0;
    const naturalWidth = el.scrollWidth;
    const scale = naturalWidth ? parentWidth / naturalWidth : 1;
    el.style.transform = scale < 1 ? `scale(${scale})` : 'none';
  });

  return ref;
}
