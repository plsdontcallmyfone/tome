// The glow around the page tome is watching: the tab the open, signed-in side panel sees. Runs inside
// the page (chrome.scripting), so the function must be self-contained: no imports, no outer variables.
// The glow reads nothing from the page.
//   on:     one white blink, then green while tome is watching
//   steady: green with no blink (the page reloaded or navigated)
//   off:    one white blink, then red, then gone (the panel closed or the user signed out)
//   clear:  gone at once, quietly (the user moved to another tab)
//   hide / show: taken off screen for a screenshot
export const GLOW_PORT = 'tome:glow';
export type GlowMode = 'on' | 'steady' | 'off' | 'clear' | 'hide' | 'show';

export function pageGlow(mode: GlowMode): void {
  const ID = 'tome-glow';
  const glow = (rgb: string, a: number) =>
    `inset 0 0 0 2px rgba(${rgb},${a}), inset 0 0 34px 8px rgba(${rgb},${a * 0.8})`;
  const WHITE = '255,255,255',
    GREEN = '34,197,94',
    RED = '239,68,68';
  let el = document.getElementById(ID);
  if (!el) {
    if (mode !== 'on' && mode !== 'steady') return;
    el = document.createElement('div');
    el.id = ID;
    el.setAttribute('aria-hidden', 'true');
    el.style.cssText =
      'position:fixed;inset:0;z-index:2147483647;pointer-events:none;margin:0;padding:0;border:0;background:none;box-shadow:' +
      glow(GREEN, 0);
    document.documentElement.appendChild(el);
  }
  if (mode === 'clear') {
    el.remove();
    return;
  }
  if (mode === 'hide' || mode === 'show') {
    el.style.visibility = mode === 'hide' ? 'hidden' : 'visible';
    return;
  }
  const was = el.dataset.state;
  if ((mode === 'on' || mode === 'steady') && was === 'on') return;
  const node = el;
  node.getAnimations().forEach(a => a.cancel());
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const breathe = () => {
    node.style.boxShadow = glow(GREEN, 0.9);
    if (calm) return;
    node.animate([{ boxShadow: glow(GREEN, 0.9) }, { boxShadow: glow(GREEN, 0.5) }], {
      duration: 1800,
      direction: 'alternate',
      iterations: Infinity,
      easing: 'ease-in-out',
    });
  };
  if (mode === 'off') {
    node.dataset.state = 'off';
    const a = node.animate(
      [
        { boxShadow: glow(GREEN, 0.9), offset: 0 },
        { boxShadow: glow(WHITE, 1), offset: 0.18 },
        { boxShadow: glow(RED, 0.95), offset: 0.42 },
        { boxShadow: glow(RED, 0.95), offset: 0.78 },
        { boxShadow: glow(RED, 0), offset: 1 },
      ],
      { duration: 1700, easing: 'ease-out', fill: 'forwards' }
    );
    a.onfinish = () => {
      if (node.dataset.state === 'off') node.remove();
    };
    return;
  }
  node.dataset.state = 'on';
  if (mode === 'steady') {
    breathe();
    return;
  }
  const a = node.animate(
    [
      { boxShadow: glow(WHITE, 0), offset: 0 },
      { boxShadow: glow(WHITE, 1), offset: 0.35 },
      { boxShadow: glow(GREEN, 0.9), offset: 1 },
    ],
    { duration: 800, easing: 'ease-out' }
  );
  node.style.boxShadow = glow(GREEN, 0.9);
  a.onfinish = () => {
    if (node.dataset.state === 'on') breathe();
  };
}
