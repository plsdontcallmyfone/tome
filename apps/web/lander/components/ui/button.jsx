"use client";
import { forwardRef } from "react";
import { cn } from "../lib/cn";

const BASE =
  "relative inline-flex items-center justify-center whitespace-nowrap rounded-none w-fit transition-all duration-300 ease-out motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&:where(button)]:select-none cursor-pointer disabled:cursor-not-allowed data-disabled:cursor-not-allowed";

const SIZES = {
  xs: "h-7 px-2 text-xs",
  sm: "h-10 px-4 text-sm",
  md: "h-14 px-8 text-base",
  "icon-xs": "size-7 aspect-square px-0 [&_svg]:size-4",
  "icon-sm": "size-10 aspect-square px-0 [&_svg]:size-5",
};

const VARIANTS = {
  "v2-primary":
    "rounded-lg bg-button-primary-default font-medium text-text-inverted-primary hover:bg-button-primary-hovered active:scale-[0.97] active:bg-button-primary-default data-[selected]:bg-button-primary-hovered disabled:bg-button-disabled disabled:text-text-disabled data-disabled:bg-button-disabled data-disabled:text-text-disabled data-disabled:hover:bg-button-disabled data-disabled:active:bg-button-disabled data-disabled:active:scale-100",
  "v2-chip":
    "rounded-md gap-1.5 shrink-0 bg-surface-tertiary/60 font-medium text-text-secondary hover:bg-surface-tertiary hover:text-text-primary data-disabled:cursor-default data-disabled:hover:bg-surface-tertiary/60 data-disabled:hover:text-text-secondary",
  "v2-ghost":
    "rounded-lg bg-transparent font-medium text-text-tertiary hover:bg-button-primary-default/10 hover:text-text-primary active:scale-[0.97] active:bg-transparent active:text-text-tertiary",
  "v2-outline":
    "rounded-lg bg-transparent font-medium text-text-tertiary ring-1 ring-inset ring-border-secondary hover:bg-button-primary-default/10 hover:text-text-primary hover:ring-border-secondary active:scale-[0.97] active:bg-transparent active:text-text-tertiary",
  "v2-keycap":
    "rounded-md border-2 border-border-secondary bg-surface-secondary text-text-secondary shadow-[0_3px_0_var(--color-border-secondary)] transition-[translate,background-color,box-shadow] duration-150 hover:translate-y-0.5 hover:shadow-[0_1px_0_var(--color-border-secondary)] active:translate-y-[3px] active:scale-100 active:shadow-none motion-reduce:transition-none motion-reduce:hover:translate-y-0 motion-reduce:active:translate-y-0",
  "v2-link":
    "px-0 py-0 h-fit text-left justify-start text-text-tertiary hover:text-text-secondary rounded-lg active:scale-[0.97]",
};

/**
 * Button primitive. `variant` picks the visual style and `size` the box;
 * anything in `className` overrides either.
 */
export const Button = forwardRef(function Button(
  {
    className,
    variant = "v2-primary",
    size = "md",
    disabled,
    children,
    ...rest
  },
  ref,
) {
  return (
    <button
      type="button"
      ref={ref}
      className={cn(BASE, SIZES[size], VARIANTS[variant], className)}
      disabled={disabled}
      data-disabled={disabled ? "" : undefined}
      aria-disabled={disabled}
      {...rest}
    >
      {children}
    </button>
  );
});
