/** The four stacked blocks of the mark: [halo outline, silhouette, top face, face colour]. */
const MARK_BLOCKS: { silhouette: string; face: string; color: string }[] = [
  {
    silhouette:
      "M13.645 10.633Q13.645 9.972 14.219 9.645L19.758 6.481Q21.567 5.448 23.376 6.481L28.916 9.645Q29.490 9.972 29.490 10.633L29.490 24.306Q29.490 24.966 28.916 25.294L23.376 28.457Q21.567 29.491 19.758 28.457L14.219 25.294Q13.645 24.966 13.645 24.306Z",
    face: "M16.018 11.011Q15.361 10.636 16.018 10.260L20.777 7.541Q21.567 7.089 22.358 7.541L27.116 10.260Q27.773 10.636 27.116 11.011L22.358 13.731Q21.567 14.183 20.777 13.731Z",
    color: "var(--color-logo-back)",
  },
  {
    silhouette:
      "M6.006 19.796Q6.006 19.135 6.580 18.807L12.119 15.644Q13.928 14.611 15.737 15.644L21.277 18.807Q21.851 19.135 21.851 19.796L21.851 28.749Q21.851 29.409 21.277 29.737L15.737 32.901Q13.928 33.934 12.119 32.901L6.580 29.737Q6.006 29.409 6.006 28.749Z",
    face: "M8.379 20.174Q7.722 19.799 8.379 19.423L13.138 16.704Q13.928 16.252 14.719 16.704L19.477 19.423Q20.134 19.799 19.477 20.174L14.719 22.894Q13.928 23.346 13.138 22.894Z",
    color: "var(--color-logo-left)",
  },
  {
    silhouette:
      "M22.152 25.154Q22.152 24.493 22.726 24.166L28.265 21.002Q30.074 19.969 31.883 21.002L37.422 24.166Q37.996 24.493 37.996 25.154L37.996 28.749Q37.996 29.409 37.422 29.737L31.883 32.901Q30.074 33.934 28.265 32.901L22.726 29.737Q22.152 29.409 22.152 28.749Z",
    face: "M24.525 25.533Q23.868 25.157 24.525 24.782L29.284 22.062Q30.074 21.610 30.864 22.062L35.623 24.782Q36.280 25.157 35.623 25.533L30.864 28.252Q30.074 28.704 29.284 28.252Z",
    color: "var(--color-logo-right)",
  },
  {
    silhouette:
      "M14.079 26.780Q14.079 26.119 14.653 25.791L20.192 22.628Q22.001 21.595 23.810 22.628L29.350 25.791Q29.924 26.119 29.924 26.780L29.924 33.364Q29.924 34.025 29.350 34.353L23.810 37.516Q22.001 38.549 20.192 37.516L14.653 34.353Q14.079 34.025 14.079 33.364Z",
    face: "M16.452 27.158Q15.795 26.783 16.452 26.407L21.211 23.688Q22.001 23.236 22.792 23.688L27.550 26.407Q28.207 26.783 27.550 27.158L22.792 29.878Q22.001 30.330 21.211 29.878Z",
    color: "var(--color-logo-front)",
  },
];

/**
 * Wordmark set in the site typeface. The box is cap-height tall so the
 * word aligns with the mark; `tall` adds room below the baseline.
 */
export function Wordmark({
  className,
  tall = false,
  label,
}: {
  className?: string;
  tall?: boolean;
  label?: string;
}) {
  return (
    <svg
      viewBox={`0 0 262 ${tall ? 94 : 74}`}
      fill="none"
      className={className}
      {...(label
        ? { role: "img", "aria-label": label }
        : { "aria-hidden": true })}
    >
      <text
        x="0"
        y="74"
        fill="currentColor"
        fontFamily="bdoGrotesk, sans-serif"
        fontSize="100"
        fontWeight="500"
        letterSpacing="-2"
      >
        Tome
      </text>
    </svg>
  );
}

/** Isometric block mark. `halo` adds the outline used on dark surfaces. */
export function LogoMark({
  className,
  halo = false,
  tight = false,
}: {
  className?: string;
  halo?: boolean;
  /** Crop to the drawn bounds (used at small inline sizes). */
  tight?: boolean;
}) {
  return (
    <svg
      viewBox={tight ? "4.565 4.5645 34.87 34.87" : "4 4 36 36"}
      fill="none"
      overflow={tight ? undefined : "visible"}
      aria-hidden="true"
      className={className}
    >
      {MARK_BLOCKS.map((block) => (
        <path
          key={`halo-${block.color}`}
          d={block.silhouette}
          fill="var(--color-logo-halo)"
          stroke="var(--color-logo-halo)"
          strokeWidth={halo ? 2.88 : 0}
          strokeLinejoin="round"
        />
      ))}
      {MARK_BLOCKS.map((block) => (
        <g key={block.color}>
          <path d={block.silhouette} fill="var(--color-logo-silhouette)" />
          <path d={block.face} fill={block.color} />
        </g>
      ))}
    </svg>
  );
}
