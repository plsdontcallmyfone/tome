/**
 * The Tome face mark, drawn from the logo's own strokes (see
 * `TOME components/TOME/logo`). Colour follows `currentColor`.
 */
export const FACE_VIEWBOX = "241.5 272 520 520";
export const FACE_STROKE = 63.5;

const STROKES = [
  { part: "eye", d: "M358 344V436" },
  { part: "eye", d: "M642 344V436" },
  { part: "nose", d: "M515 344V542Q515 575 467 575" },
  { part: "smile", d: "M345 651Q501.5 790 658 651" },
];

export function FaceStrokes() {
  return (
    <g
      className="tome-face__strokes"
      fill="none"
      stroke="currentColor"
      strokeWidth={FACE_STROKE}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {STROKES.map((s) => (
        <path key={s.d} className={`tome-face__${s.part}`} d={s.d} />
      ))}
    </g>
  );
}

type FaceProps = {
  className?: string;
  /** Blink now and then (used where the face sits still, e.g. the header). */
  alive?: boolean;
};

export function TomeFace({ className = "", alive = false }: FaceProps) {
  return (
    <svg
      className={`tome-face${alive ? " tome-face--alive" : ""} ${className}`}
      viewBox={FACE_VIEWBOX}
      overflow="visible"
      aria-hidden="true"
    >
      <FaceStrokes />
    </svg>
  );
}

/** Face + "Tome" wordmark lockup. Scales with its width; height follows. */
export function TomeLogo({ className = "", alive = false }: FaceProps) {
  return (
    <svg
      className={`tome-logo${alive ? " tome-face--alive" : ""} ${className}`}
      viewBox="0 0 366 100"
      role="img"
      aria-label="Tome"
    >
      <svg x="0" y="0" width="100" height="100" viewBox={FACE_VIEWBOX}>
        <FaceStrokes />
      </svg>
      <text
        x="122"
        y="82"
        fill="currentColor"
        fontSize="94"
        fontWeight="650"
        textLength="244"
        lengthAdjust="spacingAndGlyphs"
      >
        Tome
      </text>
    </svg>
  );
}
