// Glicko-2 (Glickman, "Example of the Glicko-2 system"). Authors play each resolved idea as a game
// against the market, scored P/100. Shown as mu - 2*phi so a short lucky streak does not top the board.
const SCALE = 173.7178;
const TAU = 0.5;

export interface Rating { mu: number; phi: number; sigma: number }
export interface Game { mu: number; phi: number; score: number }

export function updateGlicko(r: Rating, games: Game[]): Rating {
  const m = (r.mu - 1500) / SCALE, ph = r.phi / SCALE;
  if (games.length === 0) return { ...r, phi: Math.min(350, Math.sqrt(ph * ph + r.sigma * r.sigma) * SCALE) };
  const g = (p: number) => 1 / Math.sqrt(1 + (3 * p * p) / (Math.PI * Math.PI));
  const E = (mj: number, pj: number) => 1 / (1 + Math.exp(-g(pj) * (m - mj)));
  let vInv = 0, dSum = 0;
  for (const o of games) {
    const mj = (o.mu - 1500) / SCALE, pj = o.phi / SCALE;
    const e = E(mj, pj);
    vInv += g(pj) ** 2 * e * (1 - e);
    dSum += g(pj) * (o.score - e);
  }
  const v = 1 / vInv, delta = v * dSum;
  const a = Math.log(r.sigma ** 2);
  const f = (x: number) => (Math.exp(x) * (delta ** 2 - ph ** 2 - v - Math.exp(x))) / (2 * (ph ** 2 + v + Math.exp(x)) ** 2) - (x - a) / TAU ** 2;
  let A = a, B: number;
  if (delta ** 2 > ph ** 2 + v) B = Math.log(delta ** 2 - ph ** 2 - v);
  else { let k = 1; while (f(a - k * TAU) < 0) k++; B = a - k * TAU; }
  let fA = f(A), fB = f(B);
  while (Math.abs(B - A) > 1e-6) {
    const C = A + ((A - B) * fA) / (fB - fA), fC = f(C);
    if (fC * fB <= 0) { A = B; fA = fB; } else fA /= 2;
    B = C; fB = fC;
  }
  const sigma = Math.exp(A / 2);
  const phStar = Math.sqrt(ph ** 2 + sigma ** 2);
  const phNew = 1 / Math.sqrt(1 / phStar ** 2 + 1 / v);
  const mNew = m + phNew ** 2 * dSum;
  return { mu: mNew * SCALE + 1500, phi: phNew * SCALE, sigma };
}

export const conservative = (r: Rating) => r.mu - 2 * r.phi;
/** The market as an opponent: average strength, well known. */
export const MARKET: Omit<Game, "score"> = { mu: 1500, phi: 50 };
