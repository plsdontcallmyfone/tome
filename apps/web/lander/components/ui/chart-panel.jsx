"use client";
/**
 * Card header and chart panel shared by signal cards.
 */
import { createContext } from "react";
import { tv } from "tailwind-variants";
import { cn } from "@lander/components/lib/cn";

let DimFractionContext = createContext(false),
  n = /^(.*?\d)(\.\d+)(.*)$/;
function splitDimFraction(e) {
  let t = n.exec(e);
  if (null === t || "" !== t[3].trim()) return null;
  let [, i, r] = t;
  return /[1-9]/.test(i)
    ? {
        whole: i,
        fraction: r,
      }
    : null;
}
let fractionStyles = tv({
  base: ["text-[0.85em]"],
  variants: {
    tone: {
      dim: ["opacity-55"],
      muted: ["text-text-tertiary"],
      plain: [],
    },
  },
  defaultVariants: {
    tone: "dim",
  },
});
function DimFraction({ children, tone }) {
  if ("string" != typeof children && "number" != typeof children)
    return children;
  let r = String(children),
    s = splitDimFraction(r);
  return null === s ? (
    r
  ) : (
    <>
      {s.whole}
      <span
        className={fractionStyles({
          tone,
        })}
      >
        {s.fraction}
      </span>
    </>
  );
}
function signalStyle(e) {
  return {
    color:
      null != e && Number.isFinite(e) && 0 !== e
        ? e > 0
          ? "var(--color-graphs-line-green)"
          : "var(--color-graphs-line-red)"
        : "var(--color-text-secondary)",
  };
}
export function CardHeader({
  icon,
  iconClassName,
  title,
  titleClassName,
  caption,
  actions,
  className,
  children,
}) {
  return (
    <div className={cn("group/row flex items-center gap-1", className)}>
      {children}
      {icon ? (
        <div
          className={cn(
            "flex size-7 shrink-0 items-center justify-center rounded-[28%] text-icon-secondary [&_img]:rounded-[28%] [&>*]:rounded-[28%] [&_[data-logo-shape]]:border-0 [&:has([data-logo-shape])]:mr-1 [&:has(img)]:mr-1",
            iconClassName,
          )}
        >
          {icon}
        </div>
      ) : null}
      <div className="min-w-0 flex-1">
        <p
          className={cn(
            "text-widget-section leading-6 font-medium text-text-primary truncate @min-[28rem]/widget:text-widget-title",
            titleClassName,
          )}
        >
          {title}
        </p>
        {caption ? (
          <p className="-mt-0.5 text-widget-caption text-text-tertiary">
            {caption}
          </p>
        ) : null}
      </div>
      {actions ? <div className="ml-auto shrink-0">{actions}</div> : null}
    </div>
  );
}
export function CardList({ className, children }) {
  return (
    <div
      className={cn(
        "flex flex-col divide-y-2 divide-dotted divide-border-secondary",
        className,
      )}
    >
      {children}
    </div>
  );
}
export function CardRow({
  leading,
  meta,
  label,
  value,
  subValue,
  valueSignal,
  centered = false,
  className,
}) {
  let p = centered && "flex flex-col justify-center";
  return (
    <div className={cn("flex min-h-10 items-center gap-3 py-1", className)}>
      {leading ? <div className={cn("shrink-0", p)}>{leading}</div> : null}
      <div className={cn("min-w-0 flex-1", p)}>
        {meta ? (
          <div className="truncate text-widget-caption text-text-tertiary">
            {meta}
          </div>
        ) : null}
        <div className="truncate text-sm leading-5 font-normal text-text-primary">
          {label}
        </div>
      </div>
      {null != value ? (
        <div className={cn("shrink-0 text-right", p)}>
          <span
            className="text-widget-section leading-5 font-medium text-text-primary tabular-nums"
            style={
              undefined === valueSignal ? undefined : signalStyle(valueSignal)
            }
          >
            <DimFractionContext.Provider value={true}>
              <DimFraction>{value}</DimFraction>
            </DimFractionContext.Provider>
          </span>
          {null != subValue ? (
            <span className="block text-widget-caption text-text-tertiary tabular-nums">
              {subValue}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
export function ChartPanel({ header, action, className, children }) {
  return (
    <div
      data-chart-panel=""
      className={cn(
        "overflow-hidden rounded-xl bg-surface-tertiary px-2 pt-2.5 pb-1.5",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 px-1 pb-2">
        <div className="min-w-min flex-1">{header}</div>
        {action ? <div className="ml-auto shrink-0">{action}</div> : null}
      </div>
      {children}
    </div>
  );
}
export function HeroStat({ children, style }) {
  return (
    <div
      data-widget-stat=""
      className="flex min-w-0 flex-row items-center gap-2 tabular-nums"
    >
      <span
        className="shrink-0 truncate overflow-visible text-widget-stat font-medium tracking-[-0.02em] text-text-primary"
        style={style}
      >
        {children}
      </span>
    </div>
  );
}
export function ResearchCard({ stack = false, className, ...r }) {
  return (
    <div
      data-widget-surface=""
      className={cn(
        "research-card hide-scrollbar relative w-full min-w-0 rounded-xl bg-surface-secondary ring-[2.5px] ring-border-secondary [&_[data-logo-shape=circle]]:rounded-[28%] [&_[data-logo-shape=circle]>*]:rounded-[28%] @container/widget px-3 pt-3 pb-2",
        stack ? "flex flex-col gap-2" : "space-y-2",
        className,
      )}
      {...r}
    />
  );
}
export function StatTiles({ stats }) {
  return (
    <div className="grid auto-cols-[minmax(0,1fr)] grid-flow-col gap-2">
      {stats.map((e) => (
        <div
          key={e.label}
          data-widget-stat=""
          className="flex min-w-0 flex-col-reverse gap-2 rounded-lg bg-surface-tertiary p-4"
        >
          <span className="truncate text-lg leading-6 font-medium tracking-[-0.02em] text-text-primary">
            {e.value}
          </span>
          <span className="truncate text-xs leading-4 text-text-tertiary">
            {e.label}
          </span>
        </div>
      ))}
    </div>
  );
}
export const WIDGET_ROW =
  "flex min-w-0 flex-col gap-1.5 rounded-lg bg-surface-tertiary px-2 py-1.5";
export {
  DimFraction,
  DimFractionContext,
  fractionStyles,
  splitDimFraction,
  signalStyle,
};
