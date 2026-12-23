"use client";
/**
 * One-line summary chip for a portfolio transaction.
 */
import { cn } from "@lander/components/lib/cn";
import {
  BrandLogo,
  ChainLogo,
  ProtocolLogo,
  TokenLogo,
  hasBrandMark,
  resolveChainLogo,
} from "@lander/components/ui/logos";
import { ArrowDownLeft, ArrowRight, ArrowUpRight } from "lucide-react";
import { default as Image } from "next/image";
import { siteImage } from "@lander/components/lib/site-image";
import { StatusGlyph } from "@lander/components/ui/status-glyph";

let h = "@max-[24rem]/chip:text-[13px] @max-[24rem]/chip:tracking-normal",
  d = cn(
    "font-display text-sm leading-5 font-medium tracking-[0.28px] text-text-tertiary",
    h,
  ),
  p =
    "text-sm leading-5 tracking-[0.28px] text-text-primary min-w-0 whitespace-normal",
  m = cn(
    "flex items-baseline gap-1.5 @max-[24rem]/chip:gap-1 font-display text-sm leading-5 font-medium tracking-[0.28px] text-text-secondary",
    h,
  ),
  f =
    "rounded-[4px] bg-button-primary-default/[0.08] px-1.5 @max-[24rem]/chip:px-1 py-1 leading-none whitespace-nowrap text-text-secondary",
  g = cn(
    "flex items-baseline gap-1.5 @max-[24rem]/chip:gap-1 font-display text-sm font-medium tracking-[0.28px]",
    h,
    f,
  ),
  v = "border-t-2 border-dotted border-border-secondary",
  y =
    "overflow-x-auto overflow-y-hidden scroll-fade-x scroll-fade-progressive hide-scrollbar",
  x = "calc(var(--chip-py) + var(--chip-heading-height, 24px) + 9px)",
  C = {
    maskImage: `radial-gradient(circle at 0 ${x}, transparent 5px, black 5.5px), radial-gradient(circle at 100% ${x}, transparent 5px, black 5.5px)`,
    maskComposite: "intersect",
  };
function CW_({ asset, className }) {
  return (
    <TokenLogo
      symbol={asset.symbol}
      assetId={asset.assetId}
      accountRole={asset.accountRole}
      logoUrl={asset.logoUrl}
      className={className}
    />
  );
}
function CB_({ venue }) {
  let i = venue.toLowerCase().replaceAll(" ", "-"),
    r = "size-5 shrink-0 @max-[24rem]/chip:size-4";
  return "robinhood" === i ? (
    <span
      className={cn(
        "inline-flex items-center justify-center rounded-[4px] bg-[#13211c] p-0.5",
        r,
      )}
    >
      <BrandLogo provider={i} decorative={true} className="size-full" />
    </span>
  ) : hasBrandMark(i) ? (
    <BrandLogo provider={i} decorative={true} className={r} />
  ) : resolveChainLogo(venue).known ? (
    <ChainLogo chain={venue} decorative={true} className={r} />
  ) : (
    <ProtocolLogo protocol={venue} decorative={true} className={r} />
  );
}
function CK_({ verb, venue }) {
  return (
    <div className="flex min-w-0 max-w-full items-center gap-1.5">
      <span className="flex min-w-0 max-w-full shrink-0 items-center gap-1.5">
        <span className={p}>{verb}</span>
      </span>
      <span className="flex min-w-0 items-center gap-1.5 overflow-hidden">
        <span aria-hidden="true">·</span>
        <CB_ venue={venue} />
        <span className="font-display text-sm tracking-[0.28px] text-text-secondary truncate">
          {venue}
        </span>
      </span>
    </div>
  );
}
function CJ_({ asset, gap }) {
  return (
    <span className="cursor-default inline-block max-w-full whitespace-nowrap align-baseline min-w-0">
      <CW_
        asset={asset}
        className={cn(
          "size-5 align-[calc(0.3645em-10px)] @max-[24rem]/chip:size-4 @max-[24rem]/chip:align-[calc(0.3645em-8px)]",
          gap,
        )}
      />
      <span>{asset.symbol}</span>
    </span>
  );
}
export function SiteTransactionChip({
  data,
  now,
  selected = false,
  className,
}) {
  return (
    <div
      data-surface="inset"
      data-selected={selected ? "" : undefined}
      className={cn(
        "@container/chip group/chip flex w-full min-h-[82px] shrink-0 min-w-0 flex-col overflow-hidden text-left transition-all duration-150 ease-smooth",
        className,
      )}
    >
      <div data-chip-track="" className="flex w-full min-w-0">
        <div
          style={C}
          className="flex min-w-0 flex-1 items-center justify-between overflow-hidden rounded-[6px] transition-colors duration-150 @max-[24rem]/chip:flex-col @max-[24rem]/chip:items-stretch @max-[24rem]/chip:gap-3 @max-[24rem]/chip:px-3 @max-[24rem]/chip:py-2 gap-3 px-2.5 py-2 group-data-[selected]/chip:bg-surface-tertiary/60 bg-[var(--transaction-chip-fill,color-mix(in_oklab,var(--color-surface-transaction)_60%,transparent))] [--chip-px:10px] [--chip-py:8px] [--chip-heading-height:24px]"
        >
          <div className="flex w-full min-w-0 flex-col gap-2">
            <div
              data-chip-header=""
              className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2"
            >
              <div className="flex h-[calc(var(--chip-heading-height,24px)+16px)] -m-2 p-2 min-w-0 flex-wrap content-start items-center gap-x-2 gap-y-2 overflow-hidden">
                <div
                  data-chip-heading=""
                  className="flex min-h-6 min-w-0 max-w-full shrink-0 items-center"
                >
                  {(function (e) {
                    switch (e.kind) {
                      case "trade":
                      case "perp":
                        return <CK_ verb={e.verb} venue={e.venue} />;
                      case "transfer": {
                        let CI_ =
                          "deposit" === e.direction
                            ? ArrowDownLeft
                            : ArrowUpRight;
                        return (
                          <span className="flex min-w-0 max-w-full items-center gap-1.5">
                            <CI_
                              aria-hidden={true}
                              className="size-4 shrink-0 text-text-tertiary"
                            />
                            <span className={p}>
                              {"deposit" === e.direction
                                ? "Deposit"
                                : "Withdrawal"}
                            </span>
                          </span>
                        );
                      }
                      case "prediction":
                        return (
                          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-1.5 gap-y-1">
                            <span className="flex max-w-full shrink-0 flex-wrap items-center gap-1.5">
                              <span
                                title={e.question}
                                className="relative block shrink-0 mr-1.5 size-6"
                              >
                                <Image
                                  src={
                                    siteImage(e.imageUrl) ??
                                    "/images/polymarket-logo.png"
                                  }
                                  alt={e.question}
                                  width={24}
                                  height={24}
                                  className="size-6 rounded-md object-cover"
                                />
                                <BrandLogo
                                  provider="polymarket"
                                  decorative={true}
                                  className="absolute -bottom-1 -right-1 size-3 rounded-full ring-2 ring-surface-secondary"
                                />
                              </span>
                              <span className="text-sm leading-5 tracking-[0.28px] text-text-primary shrink-0 whitespace-nowrap">
                                Buy
                              </span>
                            </span>
                          </div>
                        );
                    }
                  })(data)}
                </div>
                {"prediction" === data.kind && (
                  <div className="flex h-6 shrink-0 items-center">
                    <span
                      className={cn(
                        d,
                        "flex shrink-0 items-center gap-1.5 @max-[24rem]/chip:gap-1",
                      )}
                    >
                      <span className={g}>
                        <span className="tabular-nums">{data.shares}</span>
                      </span>
                      <span>shares</span>
                    </span>
                  </div>
                )}
                <div
                  data-chip-meta=""
                  className="ml-auto flex h-6 shrink-0 items-center"
                >
                  <span className={cn(d, "whitespace-nowrap")}>
                    {(function (e, t) {
                      let i = Math.max(Math.floor((t - e) / 1e3), 0);
                      if (i < 60) return `${i}s ago`;
                      let r = Math.floor(i / 60);
                      if (r < 60) return `${r}m ago`;
                      let s = Math.floor(r / 60);
                      return s < 24
                        ? `${s}h ago`
                        : `${Math.floor(s / 24)}d ago`;
                    })(data.at, now)}
                  </span>
                </div>
              </div>
              <span
                className={cn(
                  "flex h-6 min-w-6 shrink-0 items-center justify-center whitespace-nowrap rounded-md px-1 py-0.5 bg-text-accent-green/10",
                  d,
                  "text-text-accent-green",
                )}
              >
                <StatusGlyph
                  status={{
                    state: "settled",
                  }}
                />
                <span className="duration-300 ease-out motion-reduce:transition-none grid transition-[grid-template-columns,opacity] grid-cols-[0fr] opacity-0 group-hover/chip:grid-cols-[1fr] group-hover/chip:opacity-100">
                  <span className="overflow-hidden">
                    <span className="block pl-1.5">Completed</span>
                  </span>
                </span>
              </span>
            </div>
            {(function (e) {
              switch (e.kind) {
                case "trade":
                  return (
                    <div
                      className={cn(
                        "grid min-w-0 h-[34px] items-center gap-3 pt-1 @max-[24rem]/chip:gap-1.5",
                        v,
                      )}
                    >
                      <div
                        data-chip-figures=""
                        className={cn("flex h-7 min-w-0 items-center", y)}
                      >
                        <div className="flex shrink-0 items-baseline gap-2 @max-[24rem]/chip:gap-1">
                          <div className="flex items-baseline justify-end gap-2 select-none @max-[24rem]/chip:gap-1 @max-[24rem]/chip:justify-start shrink-0">
                            <div className={cn(m, "min-w-0")}>
                              <span className={cn(f, "shrink-0")}>
                                <span className="tabular-nums">
                                  {e.sent.amount}
                                </span>
                              </span>
                              <CJ_ asset={e.sent.asset} gap="mr-1" />
                            </div>
                            <ArrowRight
                              aria-hidden={true}
                              className="size-3 shrink-0 self-center text-text-tertiary"
                            />
                            <div className={cn(m, "min-w-0")}>
                              <span className={cn(f, "shrink-0")}>
                                <span className="tabular-nums">
                                  {e.received.amount}
                                </span>
                              </span>
                              <CW_
                                asset={e.received.asset}
                                className="size-5 self-center @max-[24rem]/chip:size-4"
                              />
                              <span className="truncate">
                                {e.received.asset.symbol}
                              </span>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                case "perp":
                  return (
                    <div
                      className={cn(
                        "grid min-w-0 h-[34px] items-center gap-3 pt-1 @max-[24rem]/chip:gap-1.5 grid-cols-[minmax(0,1fr)_auto]",
                        v,
                      )}
                    >
                      <div
                        data-chip-figures=""
                        className={cn("flex h-7 min-w-0 items-center", y)}
                      >
                        <div className="flex shrink-0 items-baseline gap-2 @max-[24rem]/chip:gap-1 select-none">
                          <div className={m}>
                            <span className="tabular-nums">{e.size}</span>
                            <CW_
                              asset={e.asset}
                              className="size-5 self-center @max-[24rem]/chip:size-4"
                            />
                            <span>{e.asset.symbol}</span>
                          </div>
                          {e.leverage ? (
                            <span className={cn(g, "gap-0")}>
                              <span className="tabular-nums">
                                {e.leverage}
                                <span className="whitespace-pre">×</span>
                              </span>
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex items-center justify-end gap-x-1.5 gap-y-1 text-right whitespace-nowrap @max-[24rem]/chip:flex-col @max-[24rem]/chip:items-end">
                        <span className={cn("tabular-nums", g)}>{e.value}</span>
                      </div>
                    </div>
                  );
                case "transfer":
                  return (
                    <div
                      className={cn(
                        "grid min-w-0 h-[34px] items-center gap-3 pt-1 @max-[24rem]/chip:gap-1.5",
                        v,
                      )}
                    >
                      <div
                        data-chip-figures=""
                        className={cn("flex h-7 min-w-0 items-center", y)}
                      >
                        <div
                          className={cn(m, "min-w-0 flex-1 whitespace-nowrap")}
                        >
                          <span className={cn("tabular-nums", g, "shrink-0")}>
                            {e.amount}
                          </span>
                          <CJ_ asset={e.asset} gap="mr-1.5" />
                        </div>
                      </div>
                    </div>
                  );
                case "prediction":
                  return (
                    <div
                      className={cn(
                        "flex h-[34px] w-full min-w-0 items-center justify-between gap-2",
                        y,
                        v,
                      )}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2 @max-[24rem]/chip:gap-1.5">
                        <span className="flex shrink-0">
                          <span
                            className={cn(
                              "inline-flex items-center gap-1 h-[22px] @max-[24rem]/chip:h-[21px] box-border rounded-[4px] px-1.5 @max-[24rem]/chip:px-1 py-1 font-display text-sm font-medium tracking-[0.28px] leading-none whitespace-nowrap",
                              h,
                            )}
                            style={{
                              color: `oklch(from ${e.outcomeColor} var(--chip-outcome-lightness) c h)`,
                              backgroundColor: `color-mix(in srgb, ${e.outcomeColor} 10%, transparent 90%)`,
                            }}
                          >
                            {e.outcome}{" "}
                            <span className="tabular-nums inline-flex items-baseline">
                              {e.probability}
                            </span>
                          </span>
                        </span>
                        <span
                          title={e.question}
                          className={cn(d, "min-w-0 truncate")}
                        >
                          {e.question}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-baseline gap-2">
                        <span className={g}>
                          <span className="tabular-nums">{e.cost}</span>
                        </span>
                      </div>
                    </div>
                  );
              }
            })(data)}
          </div>
        </div>
      </div>
    </div>
  );
}
