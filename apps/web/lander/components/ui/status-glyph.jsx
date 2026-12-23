"use client";
import { Check, Minus } from "../icons";
import { cn } from "../lib/cn";

// Distance of each dot from the centre of the 3x3 grid; the ripple animation
// is staggered by ring so it reads as a pulse travelling outwards.
const DOT_RINGS = [2, 1, 2, 1, 0, 1, 2, 1, 2];
const RIPPLE = {
  running: [702.857, 94.286],
  enabled: [2400, 280],
  paused: [5590.909, 750],
};

/** 3x3 dot grid that ripples while something is in progress. */
export function StatusDots({ status = "running", className }) {
  const [duration, stagger] = RIPPLE[status] ?? RIPPLE.running;
  return (
    <span aria-hidden className={cn("status-dots", className)}>
      {DOT_RINGS.map((ring, index) => (
        <span
          key={index}
          className="status-dot status-dot-ripple"
          style={{
            animationDuration: `${duration}ms`,
            animationDelay: `${ring * stagger}ms`,
            "--status-dot-ring": ring,
          }}
        />
      ))}
    </span>
  );
}

function present(status) {
  switch (status.state) {
    case "live":
      return { glyph: "dot", tone: "text-text-accent-green" };
    case "pending":
      return { glyph: "dots", tone: "text-text-tertiary" };
    case "settled":
      return { glyph: "check", tone: "text-text-accent-green" };
    default:
      return { glyph: "minus", tone: "text-text-tertiary" };
  }
}

/**
 * Small indicator for a node or run status: a breathing dot when live, the
 * rippling grid while pending, a check once settled.
 */
export function StatusGlyph({ status, className }) {
  const { glyph, tone } = present(status);
  if (glyph === "dot")
    return (
      <span
        aria-hidden
        className={cn(
          "size-1.5 shrink-0 rounded-full bg-current ring-3 ring-current/15 motion-safe:animate-status-breathe",
          tone,
          className,
        )}
      />
    );
  if (glyph === "dots")
    return (
      <span
        aria-hidden
        className={cn(
          "relative grid size-4 shrink-0 place-items-center",
          tone,
          className,
        )}
      >
        <StatusDots />
      </span>
    );
  const Glyph = glyph === "check" ? Check : Minus;
  return (
    <Glyph
      aria-hidden
      className={cn("size-4 shrink-0", tone, className)}
      weight="Filled"
    />
  );
}
