// Stand-in for page-capture.ts in a build without the rewards companion (TOME_COLLECT unset).
export interface CaptureOpts {
  sampleMs: number;
  maxPoints: number;
  staleMs: number;
  pairPattern: string;
  maxMatches: number;
}

export function pageCapture(_cmd: string, _opts: CaptureOpts): null {
  return null;
}
