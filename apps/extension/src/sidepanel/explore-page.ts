// Explore, the part that runs inside the page (chrome.scripting): pick the links worth visiting, then show
// tome's cursors leaving the user's pointer, landing on those links and "clicking" them. Nothing is really
// clicked and nothing opens; the pages behind the links are read by the side panel in the background.
// Every function here is serialized into the page, so each must be self-contained.

export interface ExploreLink {
  url: string;
  text: string;
  x: number;
  y: number;
}

/** Remember where the user's pointer is, so the cursors can start from it. Safe to call again. */
export function trackPointer(): void {
  const w = window as unknown as {
    __tomePointer?: { x: number; y: number };
    __tomeTrack?: boolean;
  };
  if (w.__tomeTrack) return;
  w.__tomeTrack = true;
  window.addEventListener(
    'mousemove',
    e => {
      w.__tomePointer = { x: e.clientX, y: e.clientY };
    },
    { passive: true, capture: true }
  );
}

/** Links on the page worth visiting: visible ones first, content over navigation, matches of `focus` first. */
export function collectLinks(focus: string | null, max: number): ExploreLink[] {
  const here = location.href.split('#')[0];
  const words = (focus || '')
    .toLowerCase()
    .split(/\s+/)
    .filter(w => w.length > 2);
  const seen = new Set<string>();
  const out: (ExploreLink & { score: number })[] = [];
  const vw = innerWidth,
    vh = innerHeight;
  for (const a of Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
    let url: URL;
    try {
      url = new URL(a.href);
    } catch {
      continue;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
    url.hash = '';
    const key = url.href;
    if (key === here || seen.has(key)) continue;
    if (/\.(png|jpe?g|gif|webp|svg|zip|pdf|mp4|mp3|dmg|exe)$/i.test(url.pathname)) continue;
    if (/log(in|out)|sign(in|up|out)|register|account|settings|privacy|terms|cookie/i.test(key))
      continue;
    const text = (a.innerText || a.getAttribute('aria-label') || a.title || '')
      .replace(/\s+/g, ' ')
      .trim();
    if (text.length < 3) continue;
    const r = a.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const s = getComputedStyle(a);
    if (s.visibility === 'hidden' || s.display === 'none') continue;
    const onScreen = r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw;
    let score = onScreen ? 3 : 0;
    if (a.closest('main, article, [role="main"], [role="feed"], [role="article"]')) score += 3;
    if (a.closest('nav, header, footer, aside, [role="navigation"], [role="banner"]')) score -= 4;
    score += Math.min(3, text.length / 25);
    if (url.host !== location.host) score += 1;
    const hay = (text + ' ' + key).toLowerCase();
    for (const w of words) if (hay.includes(w)) score += 5;
    seen.add(key);
    out.push({
      url: key,
      text: text.slice(0, 120),
      x: Math.max(8, Math.min(vw - 8, r.left + Math.min(r.width / 2, 60))),
      y: Math.max(8, Math.min(vh - 8, r.top + r.height / 2)),
      score,
    });
  }
  out.sort((p, q) => q.score - p.score);
  return out.slice(0, Math.max(1, Math.min(8, max))).map(({ score: _s, ...l }) => l);
}

/** Show the cursors: each one leaves the user's pointer, lands on its link and clicks (only an animation:
 *  nothing on the page is clicked). COLORS is EXPLORE_COLORS, so each cursor matches its window in the panel. */
export function exploreShow(links: { x: number; y: number }[], COLORS: string[]): void {
  const ID = 'tome-explore';
  document.getElementById(ID)?.remove();
  const w = window as unknown as { __tomePointer?: { x: number; y: number } };
  const from = w.__tomePointer ?? { x: innerWidth / 2, y: innerHeight / 2 };
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const root = document.createElement('div');
  root.id = ID;
  root.setAttribute('aria-hidden', 'true');
  root.style.cssText =
    'position:fixed;inset:0;z-index:2147483646;pointer-events:none;overflow:hidden';
  links.forEach((l, i) => {
    const c = COLORS[i % COLORS.length];
    const el = document.createElement('div');
    el.dataset.i = String(i);
    el.style.cssText = `position:absolute;left:0;top:0;width:0;height:0;transform:translate(${from.x}px,${from.y}px)`;
    el.innerHTML =
      `<span data-ring style="position:absolute;left:-14px;top:-14px;width:28px;height:28px;border-radius:50%;border:2px solid ${c};opacity:0"></span>` +
      `<svg width="22" height="22" viewBox="0 0 24 24" style="position:absolute;left:-3px;top:-2px;filter:drop-shadow(0 1px 2px rgba(0,0,0,.35))">` +
      `<path d="M4 2.5 20 11l-7 1.8L10 20z" fill="${c}" stroke="#000" stroke-width="1.5" stroke-linejoin="round"/></svg>` +
      `<span data-tag style="position:absolute;left:16px;top:16px;display:inline-flex;align-items:center;gap:5px;height:18px;padding:0 6px;border-radius:4px;background:#141414;color:#f4f4f4;font:500 11px/1 system-ui,sans-serif;white-space:nowrap;opacity:0">` +
      `<i data-dot style="width:8px;height:8px;border-radius:50%;box-sizing:border-box;border:1.5px solid rgba(255,255,255,.35);border-top-color:#fff;display:block"></i>reading</span>`;
    root.appendChild(el);
    const ring = el.querySelector<HTMLElement>('[data-ring]')!;
    const tag = el.querySelector<HTMLElement>('[data-tag]')!;
    const dot = el.querySelector<HTMLElement>('[data-dot]')!;
    const land = () => {
      el.style.transform = `translate(${l.x}px,${l.y}px)`;
      ring.animate(
        [
          { opacity: 0.9, transform: 'scale(0.3)' },
          { opacity: 0, transform: 'scale(1.6)' },
        ],
        { duration: 520, easing: 'ease-out' }
      );
      tag.style.opacity = '1';
      if (!calm)
        dot.animate([{ transform: 'rotate(0)' }, { transform: 'rotate(360deg)' }], {
          duration: 900,
          iterations: Infinity,
        });
    };
    if (calm) {
      land();
      return;
    }
    // fan out a little first, then travel: the cursors visibly come out of the pointer
    const fly = el.animate(
      [
        { transform: `translate(${from.x}px,${from.y}px) scale(0.4)`, opacity: 0 },
        {
          transform: `translate(${from.x + Math.cos(i * 2.4) * 26}px,${from.y + Math.sin(i * 2.4) * 26}px) scale(1)`,
          opacity: 1,
          offset: 0.22,
        },
        { transform: `translate(${l.x}px,${l.y}px) scale(1)`, opacity: 1 },
      ],
      {
        duration: 900 + i * 60,
        delay: i * 110,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'backwards',
      }
    );
    fly.onfinish = land;
  });
  document.documentElement.appendChild(root);
}

/** One link has been read (or could not be): its cursor shows a check or a cross. */
export function exploreMark(i: number, ok: boolean): void {
  const el = document.querySelector<HTMLElement>(`#tome-explore [data-i="${i}"]`);
  const tag = el?.querySelector<HTMLElement>('[data-tag]');
  if (!el || !tag) return;
  tag.textContent = ok ? 'read' : 'skipped';
  tag.style.background = ok ? '#456b09' : '#4f4f4f';
  tag.style.opacity = '1';
}

/** Take the cursors away. */
export function exploreEnd(): void {
  const root = document.getElementById('tome-explore');
  if (!root) return;
  const a = root.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 350, easing: 'ease-out' });
  a.onfinish = () => root.remove();
}
