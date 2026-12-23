import type { CSSProperties, ReactNode } from "react";

function Arrow() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 11 11" aria-hidden="true">
      <path
        stroke="currentColor"
        strokeLinecap="square"
        strokeWidth="1.5"
        d="m1 10 8.45-8.45M10 1H3.5M10 1v6.5"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

type Props = {
  href: string;
  children: ReactNode;
  /** Total width of the label pill, in rem. */
  width?: number;
  variant?: "dark" | "light";
  size?: "md" | "lg";
  className?: string;
};

/**
 * Pill + arrow-circle button. On hover the arrow circle "travels" from the
 * right side to the left: the right circle squashes away, the label slides
 * over by one circle width and a hidden left circle pops open.
 */
export function TomeButton({
  href,
  children,
  width = 12,
  variant = "dark",
  size = "md",
  className = "",
}: Props) {
  const external = /^https?:/.test(href);
  return (
    <a
      href={href}
      className={`sp-btn sp-btn--${variant} sp-btn--${size} ${className}`}
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
    >
      <span className="sp-btn__box">
        <span className="sp-btn__circle sp-btn__left">
          <small>
            <Arrow />
          </small>
        </span>
        <span className="sp-btn__main" style={{ width: `${width}rem` } as CSSProperties}>
          {children}
        </span>
        <span className="sp-btn__circle sp-btn__right">
          <small>
            <Arrow />
          </small>
        </span>
      </span>
    </a>
  );
}
