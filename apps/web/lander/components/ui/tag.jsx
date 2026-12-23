import { cn } from "../lib/cn";

const COLORS = {
  gray: "text-text-secondary",
  green: "text-text-accent-green",
  red: "text-text-accent-red",
  aqua: "text-data-cyan",
  yellow:
    "text-[color:var(--tag-yellow-text)] bg-[color-mix(in_oklab,var(--color-data-yellow)_16%,transparent)]",
  orange: "text-data-orange",
  purple: "text-data-purple",
  pink: "text-data-pink",
  "pastel-blue": "text-data-blue",
  "neon-green": "text-text-accent-green-light",
};

const SIZES = {
  md: "px-2 py-1.5 text-xs leading-none",
  sm: "px-1.5 py-1 text-[11px] leading-none",
  xs: "px-1 py-[3px] text-[11px] leading-none",
};

/** Small tinted label; the background is a 16% mix of the text colour. */
export function Tag({
  children,
  color = "gray",
  size = "md",
  className,
  style,
}) {
  return (
    <div
      data-tag=""
      className={cn(
        "inline-flex items-center justify-center rounded-[4px] bg-[color-mix(in_oklab,currentColor_16%,transparent)] font-sans font-medium whitespace-nowrap",
        COLORS[color],
        SIZES[size],
        className,
      )}
      style={style}
    >
      {children}
    </div>
  );
}
