// The glow around the page tome is watching: the tab the open, signed-in side panel sees. Runs inside
// the page (chrome.scripting), so the function must be self-contained: no imports, no outer variables.
// The glow reads nothing from the page.
//   on:     a white blink, two soft green pulses, then nothing: it says "tome is on" and gets out of the way
//   steady: nothing to see (the page reloaded or navigated while watched); only marks the page as watched
//   pulse:  one short green pulse (tome started reading or acting on the page in this run)
//   off:    a white blink, then red, then gone (the panel closed or the user signed out)
//   clear:  gone at once, quietly (the user moved to another tab)
//   hide / show: taken off screen for a screenshot
export const GLOW_PORT = 'tome:glow';
export type GlowMode = 'on' | 'steady' | 'pulse' | 'off' | 'clear' | 'hide' | 'show';

export function pageGlow(mode: GlowMode): void {
  const ID = 'tome-glow';
  const glow = (rgb: string, a: number) =>
    `inset 0 0 0 1px rgba(${rgb},${a * 0.7}), inset 0 0 16px 2px rgba(${rgb},${a * 0.55})`;
  const WHITE = '255,255,255',
    GREEN = '34,197,94',
    RED = '239,68,68';
  let el = document.getElementById(ID);
  if (!el) {
    if (mode !== 'on' && mode !== 'steady' && mode !== 'pulse') return;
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
  node.style.boxShadow = glow(GREEN, 0);
  if (mode === 'off') {
    node.dataset.state = 'off';
    const a = node.animate(
      [
        { boxShadow: glow(WHITE, 0), offset: 0 },
        { boxShadow: glow(WHITE, 1), offset: 0.2 },
        { boxShadow: glow(RED, 1), offset: 0.45 },
        { boxShadow: glow(RED, 1), offset: 0.7 },
        { boxShadow: glow(RED, 0), offset: 1 },
      ],
      { duration: calm ? 900 : 1500, easing: 'ease-out' }
    );
    a.onfinish = () => {
      if (node.dataset.state === 'off') node.remove();
    };
    return;
  }
  node.dataset.state = 'on';
  if (mode === 'steady') return;
  if (mode === 'pulse') {
    node.animate(
      [
        { boxShadow: glow(GREEN, 0), offset: 0 },
        { boxShadow: glow(GREEN, 1), offset: 0.3 },
        { boxShadow: glow(GREEN, 0), offset: 1 },
      ],
      { duration: 900, easing: 'ease-out' }
    );
    return;
  }
  node.animate(
    [
      { boxShadow: glow(WHITE, 0), offset: 0 },
      { boxShadow: glow(WHITE, 1), offset: 0.14 },
      { boxShadow: glow(GREEN, 1), offset: 0.32 },
      { boxShadow: glow(GREEN, 0.35), offset: 0.5 },
      { boxShadow: glow(GREEN, 1), offset: 0.68 },
      { boxShadow: glow(GREEN, 0), offset: 1 },
    ],
    { duration: calm ? 1200 : 2200, easing: 'ease-out' }
  );
}
