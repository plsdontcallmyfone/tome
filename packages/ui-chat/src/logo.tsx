// tome's mark (the TOME face) and wordmark. The four strokes are the owner's, copied from the logo
// pack "TOME Face v1" (logo/TOME face black transparent.svg); do not redraw or regenerate them.
// The live, interactive version of the same face is TomeFace (face.tsx).

/** The face's strokes in the logo's own 1000-unit space: left eye, right eye, nose, smile. */
export const FACE_STROKES = [
  "M 358 344 L 358 436",
  "M 642 344 L 642 436",
  "M 515 344 L 515 542 Q 515 575 467 575",
  "M 345 651 Q 501.5 790 658 651",
];
const STROKE = 63.5;

/**
 * The face, still. Ink follows the text colour. `frame` is the side of the square shown, in logo units,
 * centred on the face; 520 is the logo file's own framing.
 */
export function LogoMark({ size = 24, className, frame = 520 }: { size?: number; className?: string; frame?: number }) {
  const box = frame === 520 ? "241.5 272 520 520" : `${500 - frame / 2} ${532 - frame / 2} ${frame} ${frame}`;
  return (
    <svg viewBox={box} width={size} height={size} fill="none" aria-hidden="true" className={className}>
      {FACE_STROKES.map((d) => (
        <path key={d} d={d} stroke="currentColor" strokeWidth={STROKE} strokeLinecap="round" strokeLinejoin="round" />
      ))}
    </svg>
  );
}

/** "tome" set in the site typeface, all lowercase (owner 2026-12-01); the box is cap-height tall so it lines up with the mark and 240 wide, the word's measured width. */
export function Wordmark({ height = 16, className, label }: { height?: number; className?: string; label?: string }) {
  return (
    <svg viewBox="0 0 240 74" height={height} fill="none" className={className} {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}>
      <text x="0" y="74" fill="currentColor" fontFamily="bdoGrotesk, sans-serif" fontSize="100" fontWeight="500" letterSpacing="-2">tome</text>
    </svg>
  );
}
