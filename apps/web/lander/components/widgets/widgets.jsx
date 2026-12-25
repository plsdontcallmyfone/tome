"use client";
/**
 * "Follow what matters to you": a sticky grid of nine research widgets that
 * expand row by row as the page scrolls.
 */
import NumberFlow from "@number-flow/react";
import PORTFOLIO from "@lander/data/portfolio.json";
import SNAPSHOT from "@lander/data/market-snapshot.json";
import {
  BookOpen,
  Candle,
  ChartPie,
  ChartSquare,
  ChartTrend,
  Coins,
  DocumentText,
  Gauge as GaugeGlyph,
  Globe,
  Messages,
  MoneySend,
  Pie2,
  Receipt,
  RepeatCircle,
  RotateLeft,
  Star,
  Trophy,
} from "@lander/components/icons";
import {
  ChevronLeft,
  ChevronRight,
  Gauge,
  Heart,
  Info,
  MessageCircle,
  Repeat2,
} from "lucide-react";
import {
  Children,
  Component,
  cloneElement,
  createContext,
  forwardRef,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { SlideSwap } from "@lander/components/ui/slide-swap";
import { tv as tv_ } from "tailwind-variants";
import { Popover } from "@lander/components/ui/popover";
import { usePrefersReducedMotion } from "@lander/components/lib/media";
import {
  NUMBER_LOCALE,
  amountValuePresentation,
  formatChartAxisValue,
  formatCompactUsd,
  formatReturnPercent,
  getNumberFormatter,
} from "@lander/components/lib/format";
import {
  CardHeader,
  CardList,
  CardRow,
  ChartPanel,
  DimFraction,
  DimFractionContext,
  HeroStat,
  ResearchCard,
  StatTiles,
  WIDGET_ROW,
  fractionStyles,
  signalStyle,
  splitDimFraction,
} from "@lander/components/ui/chart-panel";
import { cn } from "@lander/components/lib/cn";
import { Button } from "@lander/components/ui/button";
import {
  AnimatePresence,
  motion,
  useInView,
  useReducedMotion,
} from "motion/react";
import {
  BrandLogo,
  EntityLogo,
  EquityLogo,
  RemoteLogo,
  SiteLogo,
  TokenLogo,
} from "@lander/components/ui/logos";
import { SiteTransactionChip } from "@lander/components/widgets/transaction-chip";
import { MiniChart } from "@lander/components/ui/mini-chart";
import { Tag } from "@lander/components/ui/tag";
import { usePreviewVisible } from "@lander/components/lib/preview-visible";
import { useNearScroller } from "@lander/components/lib/near-scroller";
import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { AllocationDonut } from "./allocation-donut";

let D = createContext(false);
let B = () => useContext(D);
let z = createContext(false);
function H({ children, mask = <C_ /> }) {
  let r = B(),
    n = useContext(z);
  return (
    <SlideSwap swapKey={r ? "mask" : "value"} animate={n} passthrough={true}>
      {r ? mask : children}
    </SlideSwap>
  );
}
function C_({ className, label = "Hidden amount" }) {
  return (
    <span className={className}>
      <span aria-hidden="true">***</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}
let ta = createContext(false);
let ti = tv_({
  base: [
    "outline-none",
    "focus-visible:ring-2",
    "focus-visible:ring-focus-ring",
    "focus-visible:rounded-xs",
  ],
});
let to = tv_({
  base: [
    "max-w-[min(320px,calc(100vw-24px))]",
    "break-words",
    "whitespace-pre-line",
    "px-2",
    "py-1",
    "text-xs",
    "font-medium",
    "tabular-nums",
    "text-left",
  ],
});
let tl = tv_({
  base: [
    "inline-flex",
    "size-8",
    "shrink-0",
    "items-center",
    "justify-center",
    "rounded-md",
    "text-text-tertiary",
    "hover:bg-surface-tertiary",
    "hover:text-text-primary",
    "cursor-pointer",
  ],
});
function CTs_({
  value,
  handledByParent = false,
  enabled = true,
  sensitive = false,
  children,
}) {
  let i = children ?? (
      <span className={tl()} aria-label={`View full value: ${value}`}>
        <Info className="size-3.5" aria-hidden="true" />
      </span>
    ),
    o = value?.trim(),
    l = useContext(ta),
    s = B(),
    [c, u] = useState(false),
    [d, f] = useState(false),
    [p] = useState(() => Popover.createHandle()),
    [h, m] = useState(false),
    g = useCallback((e) => {
      e &&
        u(
          !!e?.parentElement?.closest(
            'button, a[href], input, select, textarea, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [contenteditable="true"], [data-amount-action]',
          ),
        );
    }, []);
  if (sensitive && s) return children ?? null;
  let y = enabled && !!(o && "—" !== o);
  if (!y && !children) return null;
  let x = y
    ? cloneElement(i, {
        title: "",
        "aria-label": i.props["aria-label"] ?? o,
      })
    : i;
  if (handledByParent || l) return x;
  if (
    "string" == typeof i.type &&
    ["td", "th", "dd", "dt", "p"].includes(i.type)
  )
    return cloneElement(
      i,
      {
        title: "",
      },
      <CTs_ value={o} enabled={y} sensitive={sensitive}>
        <span>{i.props.children}</span>
      </CTs_>,
    );
  if (
    c ||
    i.props.onClick ||
    ("string" == typeof i.type &&
      ["button", "a", "input", "select", "textarea", "summary"].includes(
        i.type,
      )) ||
    ["button", "link", "tab", "menuitem"].includes(i.props.role ?? "")
  )
    return x;
  let v = y
    ? cloneElement(x, {
        tabIndex: i.props.tabIndex ?? 0,
        className: ti({
          className: i.props.className,
        }),
      })
    : ({ ref }) =>
        cloneElement(i, {
          ref,
        });
  return (
    <ta.Provider value={y}>
      <Popover.Trigger
        handle={p}
        ref={g}
        render={v}
        nativeButton={false}
        disabled={!y}
        onPointerDown={() => {
          y && m(true);
        }}
        onFocus={(e) => {
          y && (m(true), e.currentTarget.matches(":focus-visible") && f(true));
        }}
        onClick={() => {
          y && !h && (m(true), f(true));
        }}
      />
      {h && (
        <Popover handle={p} open={y && d} onOpenChange={f}>
          <Popover.Popup
            label="Full value"
            surface="inverted"
            padding="none"
            side="top"
            sideOffset={8}
            collisionPadding={12}
            initialFocus={false}
            className={to()}
          >
            {o}
          </Popover.Popup>
        </Popover>
      )}
    </ta.Provider>
  );
}
let ty = createContext(null);
function tx(e, t, r = "") {
  return {
    kind: "rest",
    value: e,
    shown: t,
    unit: r,
  };
}
function tv(e) {
  return "roll" !== e.kind || e.started
    ? e
    : {
        ...e,
        started: true,
      };
}
function tb(e) {
  return "roll" === e.kind ? tx(e.to, e.shown, e.unit) : e;
}
let tL = {
  duration: 400,
  easing: "cubic-bezier(0.22, 1, 0.36, 1)",
};
let tj = {
  minimumIntegerDigits: 2,
  maximumFractionDigits: 0,
};
let tA = tv_({
  base: ["tabular-nums"],
  variants: {
    animated: {
      true: ["inline-flex", "items-baseline"],
    },
  },
});
let tk = tv_({
  base: [
    "inline-block",
    "leading-none",
    "py-[calc(2*round(nearest,calc(var(--number-flow-mask-height,0.25em)/2),1px))]",
  ],
});
let tO = new WeakMap();
let tS = null;
class CTM_ extends Component {
  getSnapshotBeforeUpdate(e) {
    if (e.value === this.props.value) return null;
    for (let e of this.props.host?.querySelectorAll("number-flow-react") ?? [])
      for (let t of [
        ...e.getAnimations(),
        ...(e.shadowRoot?.getAnimations() ?? []),
      ])
        t.finish();
    return null;
  }
  componentDidUpdate() {}
  render() {
    return null;
  }
}
let tE = tv_({
  extend: tk,
  base: ["whitespace-nowrap", "[font-kerning:none]"],
});
function tN({ compact, format }, r) {
  return (
    r &&
    !compact &&
    "currency" === format.style &&
    "USD" === format.currency &&
    2 === format.minimumFractionDigits &&
    2 === format.maximumFractionDigits
  );
}
function CTT_({ presentation, splitCents, fraction, timing, settle }) {
  let { value, format, suffix } = presentation,
    [s, c] = useState(null),
    [u, d] = useState(false);
  useEffect(
    () =>
      s
        ? ((tS ??= new IntersectionObserver((e) => {
            for (let t of e) tO.get(t.target)?.(t.isIntersecting);
          })),
          tO.set(s, d),
          tS.observe(s),
          () => {
            tS?.unobserve(s);
            tO.delete(s);
          })
        : undefined,
    [s],
  );
  let f = usePrefersReducedMotion(),
    p = "number" == typeof timing?.duration ? timing.duration : tL.duration,
    h = `${getNumberFormatter(format).format(value)}${suffix ?? ""}`,
    m = (function (e, t, r) {
      var n;
      let [a, i] = useState(() => ({
        shown: e,
        at: -1 / 0,
        quick: false,
      }));
      if (!t) return false;
      let o =
        ((n = performance.now()),
        e === a.shown
          ? a
          : {
              shown: e,
              at: n,
              quick: n - a.at < r,
            });
      o !== a && i(o);
      return o.quick;
    })(h, settle, p),
    [g, y] = useState(() => tx(value, h, suffix)),
    x = (function (e, t, r, n, a = "") {
      return r === e.shown
        ? "rest" === e.kind
          ? e.value === t
            ? e
            : {
                ...e,
                value: t,
              }
          : e.to === t
            ? e
            : {
                ...e,
                to: t,
              }
        : n && a === e.unit
          ? "rest" === e.kind
            ? {
                kind: "roll",
                from: e.value,
                to: t,
                shown: r,
                unit: a,
                started: false,
              }
            : {
                ...e,
                to: t,
                shown: r,
              }
          : tx(t, r, a);
    })(g, value, h, u && !m && !f, suffix);
  x !== g && y(x);
  let v = "roll" === x.kind,
    b = "roll" === x.kind && x.started,
    C = "roll" === x.kind ? x.to : null;
  useLayoutEffect(() => {
    v && !b && y(tv);
  }, [v, b]);
  useEffect(() => {
    let e;
    if (!b) return;
    let t = () => {
      [...(s?.parentElement?.querySelectorAll("number-flow-react") ?? [])].some(
        (e) =>
          e.shadowRoot?.getAnimations().some((e) => "running" === e.playState),
      )
        ? (e = setTimeout(t, 100))
        : y(tb);
    };
    e = setTimeout(t, p + 50);
    return () => clearTimeout(e);
  }, [b, C, p, s]);
  let w = "rest" === x.kind ? x.value : x.started ? x.to : x.from,
    L = <CTM_ value={w} host={s?.parentElement ?? null} />;
  if (tN(presentation, splitCents)) {
    let e = getNumberFormatter(format).formatToParts(w),
      t = Number(
        e
          .filter((e) => "integer" === e.type)
          .map((e) => e.value)
          .join(""),
      ),
      a = w < 0 ? -t : t,
      i = Number(e.find((e) => "fraction" === e.type)?.value ?? 0),
      l = {
        ...format,
        minimumFractionDigits: 0,
        maximumFractionDigits: 0,
      };
    return v ? (
      <>
        {L}
        <NumberFlow
          ref={c}
          data-amount-figure=""
          locales={NUMBER_LOCALE}
          value={a}
          format={l}
          transformTiming={timing}
          spinTiming={timing}
          opacityTiming={timing}
        />
        <NumberFlow
          data-amount-figure=""
          className={fractionStyles({
            tone: fraction,
          })}
          locales={NUMBER_LOCALE}
          value={i}
          prefix="."
          format={tj}
          transformTiming={timing}
          spinTiming={timing}
          opacityTiming={timing}
        />
      </>
    ) : (
      <>
        <span ref={c} data-amount-figure="" className={tE()}>
          {getNumberFormatter(l).format(a)}
        </span>
        <span
          data-amount-figure=""
          className={fractionStyles({
            tone: fraction,
            className: tE(),
          })}
        >
          .{getNumberFormatter(tj).format(i)}
        </span>
      </>
    );
  }
  return v ? (
    <>
      {L}
      <NumberFlow
        ref={c}
        data-amount-figure=""
        locales={NUMBER_LOCALE}
        value={w}
        format={format}
        suffix={suffix}
        transformTiming={timing}
        spinTiming={timing}
        opacityTiming={timing}
      />
    </>
  ) : (
    <span ref={c} data-amount-figure="" className={tE()}>
      {h}
    </span>
  );
}
function CTP_({
  value,
  format = "number",
  mode = "compact",
  digits,
  signed,
  options,
  price,
  className,
  animated = false,
  animationTiming = tL,
  settle = false,
  display = "compact",
  tooltip = "auto",
  hint,
  prefix = "",
  suffix = "",
  tabIndex,
  fraction,
  sensitive = false,
  reserveWidth = false,
  ...b
}) {
  let C = amountValuePresentation(value, {
      format,
      mode,
      digits,
      signed,
      options,
      price,
    }),
    w = useContext(DimFractionContext),
    L = useContext(ty),
    j = animated && "full" !== display && null === L,
    A = C.valid ? `${prefix}${C.exact}${suffix}` : "—",
    k = j && !C.static,
    M = "usd" === format || "price" === format,
    E = (
      <CTs_
        sensitive={sensitive}
        value={
          (("always" === tooltip || hint?.trim()) && C.valid) ||
          ("full" !== display && C.hasHiddenPrecision)
            ? hint
              ? `${A} — ${hint}`
              : A
            : null
        }
        handledByParent={"parent" === tooltip}
      >
        <span
          {...b}
          className={tA({
            animated: j,
            className,
          })}
          tabIndex={tabIndex}
        >
          {C.valid && prefix ? (
            <span className="whitespace-pre">{prefix}</span>
          ) : null}
          {"full" === display ? (
            C.exact
          ) : k ? (
            <CTT_
              presentation={C}
              splitCents={M}
              fraction={fraction}
              timing={animationTiming}
              settle={settle}
            />
          ) : w ? (
            <DimFraction tone={fraction}>{C.text}</DimFraction>
          ) : j ? (
            <span className={tk()}>{C.text}</span>
          ) : (
            C.text
          )}
          {C.valid && suffix ? (
            <span className="whitespace-pre">{suffix}</span>
          ) : null}
        </span>
      </CTs_>
    );
  if (!sensitive) return E;
  let N = (
    <span
      className={tA({
        animated: j,
        className,
      })}
    >
      <C_ className={j ? tk() : undefined} />
    </span>
  );
  if (!reserveWidth) return <H mask={N}>{E}</H>;
  let T = ("full" === display ? C.exact : C.text).replace(/\d/g, "0"),
    P =
      (k && tN(C, M)) ||
      (!j && w && "full" !== display && splitDimFraction(C.text))
        ? /^(.*)(\.\d+)$/.exec(T)
        : null,
    _ = j ? tE() : undefined;
  return (
    <H
      mask={
        <span className="inline-grid *:[grid-area:1/1]">
          {N}
          <span
            aria-hidden={true}
            className={tA({
              animated: j,
              className: cn("invisible", className),
            })}
          >
            {C.valid && prefix ? (
              <span className="whitespace-pre">{prefix}</span>
            ) : null}
            {P ? (
              <>
                <span className={_}>{P[1]}</span>
                <span
                  className={fractionStyles({
                    tone: fraction,
                    className: _,
                  })}
                >
                  {P[2]}
                </span>
              </>
            ) : (
              <span className={_}>{T}</span>
            )}
            {C.valid && suffix ? (
              <span className="whitespace-pre">{suffix}</span>
            ) : null}
          </span>
        </span>
      }
    >
      {E}
    </H>
  );
}
let tI = null;
let tR = [1, 2, 2.5, 5];
let tD = (e) => 10 ** Math.floor(Math.log10(e));
let tB = (e, t) => Number((e / t).toPrecision(6));
let tz = (e) => {
  let t = tD(e),
    r = tB(e, t);
  return (tR.find((e) => e > r) ?? 10) * t;
};
let tF = (e, t) => {
  let r = Math.min(100, Math.max(0, -Math.floor(Math.log10(t)) + 1));
  return Number(e.toFixed(r));
};
let tH = (e, t, r) => {
  let n = Math.ceil(e / r) * r,
    a = Math.floor((t - n) / r) + 2;
  if (!Number.isFinite(a) || a < 1) return [];
  let i = [];
  for (let o = 0; o < a; o++) {
    let a = tF(n + o * r, r);
    !(a < e) &&
      !(a > t) &&
      ((i.length > 0 && a <= i[i.length - 1]) || i.push(a));
  }
  return i;
};
let t$ = "var(--color-grayscale-400)";
let tV = (e) => Math.round(1e3 * e) / 1e3;
function tW(e, t) {
  if (0 === e.length) return "";
  let [r] = e,
    n = `${t}${tV(r[0])},${tV(r[1])}`;
  if (1 === e.length) return n;
  if (2 === e.length) return `${n}L${tV(e[1][0])},${tV(e[1][1])}`;
  let a = (e) => (e < 0 ? -1 : 1),
    i = e.length,
    o = Array.from(
      {
        length: i,
      },
      () => 0,
    );
  for (let t = 1; t < i - 1; t++) {
    let [r, n] = e[t - 1],
      [i, l] = e[t],
      [s, c] = e[t + 1],
      u = i - r,
      d = s - i,
      f = (l - n) / (u || (d < 0 ? -0 : 0)),
      p = (c - l) / (d || (u < 0 ? -0 : 0)),
      h = (f * d + p * u) / (u + d);
    o[t] =
      (a(f) + a(p)) * Math.min(Math.abs(f), Math.abs(p), 0.5 * Math.abs(h)) ||
      0;
  }
  let l = (t, r, n) => {
    let a = e[r][0] - e[t][0];
    return a ? ((3 * (e[r][1] - e[t][1])) / a - n) / 2 : n;
  };
  o[0] = l(0, 1, o[1]);
  o[i - 1] = l(i - 2, i - 1, o[i - 2]);
  for (let t = 1; t < i; t++) {
    let [r, a] = e[t - 1],
      [i, l] = e[t],
      s = (i - r) / 3;
    n += `C${tV(r + s)},${tV(a + s * o[t - 1])},${tV(i - s)},${tV(l - s * o[t])},${tV(i)},${tV(l)}`;
  }
  return n;
}
function CTU_({ points, domain, width, height, onHover }) {
  let i = `equity-${useId().replace(/:/g, "")}`;
  useEffect(() => () => onHover(null), [onHover]);
  let [o, l] = useState(null),
    s = useMemo(() => {
      let a,
        i,
        o,
        l,
        s = points.map((e) => e.value),
        [c, u] =
          ((a = Math.min(...s)),
          (o = Math.max(
            ((i = Math.max(...s)) - a) * 0.12,
            0.005 * Math.max(Math.abs(a), Math.abs(i)),
            0.01,
          )),
          [Math.max(0, a - o), i + o]),
        d =
          ((e, t = 5) => {
            var r;
            let n,
              a,
              i = Number.isFinite(t) ? Math.max(2, Math.floor(t)) : 2,
              o = 1 / 0,
              l = -1 / 0;
            for (let t of e)
              Number.isFinite(t) && (t < o && (o = t), t > l && (l = t));
            let s = l - o;
            if (!(s > 0)) return null;
            let c =
              ((n = tD((r = s / i))),
              (a = tB(r, n)),
              (tR.find((e) => a <= e) ?? 10) * n);
            if (!(c > 0)) return null;
            for (let e = 0; e < 8; e++) {
              let e = tH(o, l, c);
              if (e.length <= i) return e.length >= 2 ? e : null;
              c = tz(c);
            }
            return null;
          })([c, u], 5) ?? [],
        f =
          ((l = Math.max(...s) - Math.min(...s)),
          s.length < 2 || 0 === l
            ? 2
            : Math.min(Math.max(2, Math.ceil(-Math.log10(l)) + 1), 6)),
        p = (e) => formatChartAxisValue(e, "currency", f),
        h =
          width -
          4 -
          (({
            values,
            ticks,
            formatTick,
            fontSize,
            padding = 10,
            minWidth = 28,
          }) =>
            Math.max(
              minWidth,
              Math.ceil(
                (ticks && ticks.length > 0
                  ? ticks
                  : ((e) => {
                      let t = e.filter((e) => Number.isFinite(e));
                      if (0 === t.length) return [0];
                      let r = Math.min(...t),
                        n = Math.max(...t);
                      if (r === n) {
                        let e = 0.02 * Math.abs(r) || 1;
                        return [r - e, r, r + e];
                      }
                      let a = new Set([r, n]);
                      for (let e = 0; e < 5; e++) a.add(r + ((n - r) * e) / 4);
                      return [...a];
                    })(values)
                ).reduce((e, t) => {
                  var a, i;
                  return Math.max(
                    e,
                    ((a = formatTick(t)),
                    (i = fontSize),
                    "u" > typeof document &&
                    (tI ??= document.createElement("canvas").getContext("2d"))
                      ? ((tI.font = `${i}px system-ui, -apple-system, sans-serif`),
                        tI.measureText(a).width)
                      : a.length * i * 0.55),
                  );
                }, 0) + padding,
              ),
            ))({
            values: s,
            ticks: d,
            formatTick: p,
            fontSize: 12,
            padding: 12,
          }),
        m = height - 4,
        g = 8,
        y = h - 8,
        x = (e) => m - ((e - c) / (u - c || 1)) * (m - 12),
        v = points.map((e) => [
          g +
            ((e.timestamp - domain[0]) / (domain[1] - domain[0] || 1)) *
              (y - g),
          x(e.value),
        ]),
        b = tW(v, "M"),
        C = v.map(([e]) => [e, m]).reverse();
      return {
        plotRight: h,
        plotBottom: m,
        plotted: v,
        line: b,
        area: `${b}${tW(C, "L")}Z`,
        ticks: d.map((e) => ({
          y: x(e),
          label: p(e),
        })),
      };
    }, [points, domain, width, height]),
    c = s.plotted.at(-1),
    u = null === o ? null : s.plotted[o];
  return (
    <svg
      aria-hidden={true}
      width={width}
      height={height}
      className="absolute inset-0 touch-pan-y"
      onPointerMove={(t) => {
        let r, n;
        r = t.clientX - t.currentTarget.getBoundingClientRect().left;
        n = 0;
        return void (s.plotted.forEach(([e], t) => {
          Math.abs(e - r) < Math.abs(s.plotted[n][0] - r) && (n = t);
        }),
        l(n),
        onHover(points[n]?.value ?? null));
      }}
      onPointerLeave={() => {
        l(null);
        onHover(null);
      }}
    >
      <defs>
        <linearGradient id={i} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={t$} stopOpacity={0.18} />
          <stop offset="100%" stopColor={t$} stopOpacity={0.015} />
        </linearGradient>
      </defs>
      {[...s.ticks.map((e) => e.y), 12, s.plotBottom].map((e) => (
        <line
          key={e}
          x1={4}
          x2={s.plotRight}
          y1={e}
          y2={e}
          stroke="var(--color-surface-tertiary)"
          strokeOpacity={0.25}
          strokeDasharray="3 3"
        />
      ))}
      {s.ticks.map((e) => (
        <text
          key={e.label}
          x={s.plotRight + 8}
          y={e.y}
          dy="0.355em"
          fontSize={12}
          fontFamily="var(--font-inter)"
          fill="var(--color-text-tertiary)"
        >
          {e.label}
        </text>
      ))}
      <path d={s.area} fill={`url(#${i})`} />
      {u ? (
        <line
          x1={u[0]}
          x2={u[0]}
          y1={12}
          y2={s.plotBottom}
          stroke="var(--color-text-primary)"
          strokeOpacity={0.45}
        />
      ) : null}
      <path
        d={s.line}
        fill="none"
        stroke={t$}
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {c ? <circle cx={c[0]} cy={c[1]} r={3} fill={t$} /> : null}
      {u ? (
        <circle
          cx={u[0]}
          cy={u[1]}
          r={4}
          fill={t$}
          stroke="var(--color-surface-primary)"
          strokeWidth={2}
        />
      ) : null}
    </svg>
  );
}
function CGP_({
  page,
  pageCount,
  hasPrevious,
  hasNext,
  onPrevious,
  onNext,
  disabled = false,
}) {
  return (
    <div className="flex items-center gap-1 text-xs text-text-tertiary">
      <span className="mr-1 tabular-nums">
        {"Page "}
        {page}
        {undefined !== pageCount ? ` of ${pageCount}` : null}
      </span>
      <Button
        variant="v2-ghost"
        size="icon-xs"
        aria-label="Previous page"
        title="Previous page"
        disabled={disabled || !hasPrevious}
        onClick={onPrevious}
      >
        <ChevronLeft />
      </Button>
      <Button
        variant="v2-ghost"
        size="icon-xs"
        aria-label="Next page"
        title="Next page"
        disabled={disabled || !hasNext}
        onClick={onNext}
      >
        <ChevronRight />
      </Button>
    </div>
  );
}
let ym = tv_({
  slots: {
    base: [],
    list: ["inline-flex", "items-center"],
    trigger: [
      "leading-none",
      "relative",
      "text-text-secondary",
      "data-active:[&_svg]:text-text-secondary",
      "font-sans",
      "text-sm",
      "text-left",
      "transition-[color,background-color,border-color]",
      "duration-200",
      "ease-out",
      "motion-reduce:transition-none",
      "disabled:pointer-events-none",
      "disabled:opacity-50",
    ],
    content: ["mt-2", "focus-visible:ring-2", "focus-visible:ring-focus-ring"],
    divider: ["text-text-tertiary"],
    indicator: [],
    rule: [],
    triggerIcon: ["inline-flex", "[&>svg]:size-3.5", "[&>svg]:shrink-0"],
  },
  variants: {
    size: {
      default: {
        trigger: ["px-2.5", "h-[1.75rem]"],
        list: ["gap-x-2"],
      },
      sm: {
        trigger: ["px-1", "text-xs", "h-[1.5rem]"],
        list: ["gap-x-1"],
      },
      xs: {
        trigger: ["px-1.5", "text-xs", "h-6", "[&_svg]:size-3"],
        list: ["gap-x-0"],
      },
    },
    variant: {
      default: {
        trigger: [
          "min-w-[10rem]",
          "bg-transparent",
          "border-x",
          "border-t",
          "border-border-secondary",
          "hover:text-text-primary",
          "hover:bg-surface-tertiary-hovered",
          "hover:border-border-selected",
          "data-active:bg-surface-tertiary",
          "data-active:text-text-primary",
          "data-active:border-border-strong",
          "data-active:hover:bg-surface-tertiary-hovered",
          "data-active:hover:border-border-selected",
        ],
      },
      segmentedControl: {
        indicator: [
          "absolute",
          "inset-0",
          "-z-10",
          "rounded-[inherit]",
          "bg-surface-tertiary",
        ],
        list: [
          "p-0.5",
          "border",
          "border-border-secondary",
          "bg-surface-secondary",
          "rounded-md",
          "gap-x-0",
        ],
        trigger: [
          "bg-transparent",
          "border-transparent",
          "border",
          "isolate",
          "text-text-tertiary",
          "rounded-sm",
          "[&_svg]:size-4",
          "px-2.5",
          "py-0.5",
          "h-8",
          "text-base",
          "font-medium",
          "transition-all",
          "hover:text-text-primary",
          "data-active:bg-surface-tertiary",
          "data-active:border-border-primary",
          "data-active:text-text-primary",
          "data-active:shadow-sm",
        ],
      },
      segmentedSlider: {
        list: [
          "relative",
          "p-1",
          "bg-surface-secondary",
          "rounded-xl",
          "gap-x-0",
        ],
        trigger: [
          "isolate",
          "bg-transparent",
          "rounded-lg",
          "px-3.5",
          "h-8",
          "text-base",
          "font-medium",
          "text-text-tertiary",
          "hover:text-text-primary",
          "data-active:text-text-primary",
        ],
        indicator: [
          "absolute",
          "inset-0",
          "-z-10",
          "rounded-lg",
          "bg-surface-tertiary",
          "shadow-sm",
        ],
      },
      inputAttached: {
        list: [
          "pt-0.5",
          "px-0.5",
          "pb-0",
          "border",
          "border-b-0",
          "border-border-secondary",
          "bg-surface-secondary",
          "rounded-t-lg",
          "rounded-b-none",
          "gap-x-0",
        ],
        trigger: [
          "bg-transparent",
          "text-text-tertiary",
          "rounded-t-md",
          "rounded-b-none",
          "[&_svg]:size-4",
          "px-3",
          "py-1",
          "h-7",
          "text-xs",
          "font-medium",
          "transition-all",
          "data-active:bg-surface-tertiary",
          "data-active:text-text-primary",
        ],
      },
      underlineInline: {
        list: ["relative", "flex", "items-center", "gap-5"],
        trigger: [
          "group",
          "flex",
          "items-center",
          "px-3",
          "pb-3.5",
          "font-medium",
          "leading-(--text-body-small--line-height)",
          "text-text-tertiary",
          "hover:text-text-secondary",
          "data-active:text-text-primary",
        ],
        indicator: [
          "absolute",
          "inset-x-0",
          "bottom-0",
          "z-10",
          "h-0.5",
          "bg-text-primary",
        ],
        rule: [
          "absolute",
          "inset-x-0",
          "bottom-0",
          "h-px",
          "bg-border-secondary",
        ],
        triggerIcon: [
          "w-0",
          "justify-start",
          "overflow-hidden",
          "opacity-0",
          "transition-[width,opacity]",
          "duration-300",
          "ease-out",
          "group-hover:w-[1.5rem]",
          "group-hover:opacity-100",
          "group-focus-visible:w-[1.5rem]",
          "group-focus-visible:opacity-100",
          "group-data-active:w-[1.5rem]",
          "group-data-active:opacity-100",
          "motion-reduce:transition-none",
          "[&>svg]:translate-x-2",
          "[&>svg]:transition-transform",
          "[&>svg]:duration-300",
          "[&>svg]:ease-out",
          "group-hover:[&>svg]:translate-x-0",
          "group-focus-visible:[&>svg]:translate-x-0",
          "group-data-active:[&>svg]:translate-x-0",
          "motion-reduce:[&>svg]:transition-none",
        ],
      },
      underline: {
        list: [
          "items-stretch",
          "gap-x-0",
          "w-full",
          "border-b",
          "border-border-primary",
        ],
        trigger: [
          "flex-1",
          "px-3",
          "py-2.5",
          "h-auto",
          "text-xs",
          "text-center",
          "text-text-tertiary",
          "font-medium",
          "tracking-wide",
          "border-b-2",
          "border-transparent",
          "-mb-px",
          "hover:text-text-primary",
          "data-active:text-text-primary",
          "data-active:border-border-selected",
        ],
      },
      panelHeader: {
        list: ["items-stretch", "gap-x-6"],
        trigger: [
          "h-auto",
          "flex-none",
          "px-0",
          "py-0",
          "border-b-4",
          "border-transparent",
          "-mb-px",
          "font-sans",
          "text-metalab-body-md",
          "text-text-secondary",
          "outline-none",
          "hover:text-text-primary",
          "focus-visible:ring-1",
          "focus-visible:ring-focus-ring",
          "data-active:border-text-primary",
          "data-active:font-medium",
          "data-active:text-text-primary",
        ],
        content: ["mt-0"],
      },
    },
    uppercase: {
      true: {
        trigger: ["uppercase"],
      },
    },
    iconSize: {
      sm: {},
      md: {
        triggerIcon: ["[&>svg]:size-4"],
      },
    },
    spacing: {
      default: {},
      loose: {
        list: ["gap-10"],
      },
    },
  },
  compoundVariants: [
    {
      variant: "segmentedControl",
      size: "sm",
      class: {
        trigger: ["h-auto", "min-h-0", "py-0.5", "rounded-[3px]", "text-sm"],
      },
    },
  ],
  defaultVariants: {
    size: "default",
    variant: "default",
    uppercase: false,
    spacing: "default",
  },
});
let yg = createContext(null);
let yy = () => {
  let e = useContext(yg);
  if (!e)
    throw Error(
      "Tabs compound components must be used within a Tabs.Root component",
    );
  return e;
};
let yx = forwardRef(
  ({ size, variant, uppercase, spacing, className, ...i }, o) => {
    let l = useMemo(
        () =>
          ym({
            size,
            variant,
            uppercase,
            spacing,
          }),
        [size, variant, uppercase, spacing],
      ),
      { base } = l;
    return (
      <yg.Provider value={l}>
        <BaseTabs.Root
          ref={o}
          className={base({
            className,
          })}
          {...i}
        />
      </yg.Provider>
    );
  },
);
yx.displayName = "Tabs";
let yv = forwardRef(({ className, activateOnFocus = true, ...r }, n) => {
  let { list } = yy();
  return (
    <BaseTabs.List
      ref={n}
      className={list({
        className,
      })}
      activateOnFocus={activateOnFocus}
      {...r}
    />
  );
});
yv.displayName = "TabsList";
let yb = forwardRef(({ className, ...t }, r) => {
  let { trigger } = yy();
  return (
    <BaseTabs.Tab
      ref={r}
      className={trigger({
        className,
      })}
      {...t}
    />
  );
});
yb.displayName = "TabsTrigger";
let yC = ({ layoutId, className }) => {
  let { indicator } = yy();
  return (
    <motion.span
      data-tabs-indicator=""
      className={indicator({
        className,
      })}
      layoutId={layoutId}
      layoutDependency={layoutId}
      transformTemplate={(e, t) =>
        t.replace(/translate3d\(([^,]+),[^,]+,/, "translate3d($1, 0px,")
      }
      transition={{
        type: "spring",
        stiffness: 420,
        damping: 36,
      }}
    />
  );
};
yC.displayName = "TabsIndicator";
let yw = ({ children, size = "sm", className }) => {
  let { triggerIcon } = yy();
  return (
    <span
      aria-hidden="true"
      className={triggerIcon({
        iconSize: size,
        className,
      })}
    >
      {children}
    </span>
  );
};
yw.displayName = "TabsTriggerIcon";
let yL = ({ className }) => {
  let { rule } = yy();
  return (
    <span
      className={rule({
        className,
      })}
    />
  );
};
yL.displayName = "TabsRule";
let yj = forwardRef(({ className, ...t }, r) => {
  let { content } = yy();
  return (
    <BaseTabs.Panel
      ref={r}
      className={content({
        className,
      })}
      {...t}
    />
  );
});
yj.displayName = "TabsContent";
let yA = forwardRef(({ className, ...t }, r) => {
  let { divider } = yy();
  return (
    <div
      ref={r}
      className={divider({
        className,
      })}
      {...t}
    >
      //
    </div>
  );
});
yA.displayName = "TabsDivider";
let CYk_ = Object.assign(yx, {
  Content: yj,
  Divider: yA,
  Indicator: yC,
  List: yv,
  Rule: yL,
  Trigger: yb,
  TriggerIcon: yw,
});
let yM = [
  {
    value: "1d",
    label: "1D",
  },
  {
    value: "1w",
    label: "1W",
  },
  {
    value: "1m",
    label: "1M",
  },
  {
    value: "all",
    label: "ALL",
  },
];
let yE = Math.ceil(PORTFOLIO.holdings.length / 4);
let yN = PORTFOLIO.transactions;
let yT = PORTFOLIO.holdings.map((e) => ({
  id: e.id,
  symbol: e.symbol,
  assetId: e.assetId,
  accountRole: e.accountRole ? "parent" : undefined,
  positionType: e.positionType,
  logoUrl: e.logoUrl,
  value: e.value,
  percentage: (e.value / PORTFOLIO.total) * 100,
  color: e.color,
}));
let yP = [0.22, 1, 0.36, 1];
let y_ = [
  {
    view: "holdings",
    chartView: "allocation",
    durationMs: 1200,
  },
  {
    view: "holdings",
    chartView: "allocation",
    highlight: "nvda",
    durationMs: 1200,
  },
  {
    view: "holdings",
    chartView: "allocation",
    highlight: "aapl",
    durationMs: 1200,
  },
  {
    view: "holdings",
    chartView: "allocation",
    highlight: "btc",
    durationMs: 1200,
  },
  {
    view: "holdings",
    chartView: "graph",
    durationMs: 2400,
  },
  {
    view: "transactions",
    chartView: "graph",
    durationMs: 3e3,
  },
];
function CYI_({ holding, className }) {
  return "stock" === holding.positionType ? (
    <EquityLogo ticker={holding.symbol} className={className} />
  ) : (
    <TokenLogo
      symbol={holding.symbol}
      assetId={holding.assetId}
      accountRole={holding.accountRole ? "parent" : undefined}
      logoUrl={holding.logoUrl}
      positionType={holding.positionType}
      className={className}
    />
  );
}
function CYR_({ holding, dimmed, onHover }) {
  let n = holding.pnl ?? null;
  return (
    <div
      onMouseEnter={onHover}
      data-dimmed={dimmed || undefined}
      className="group/row flex h-12 shrink-0 w-full items-center border-dotted border-border-secondary transition-opacity duration-200 data-[dimmed]:opacity-50 [&+&]:border-t-2"
    >
      <div className="flex h-full min-w-0 flex-1 items-center gap-2.5 pt-0.5 pb-1">
        <span
          aria-hidden="true"
          className="h-3 w-3 shrink-0 rounded-[3px]"
          style={{
            backgroundColor: holding.color,
          }}
        />
        <CYI_ holding={holding} className="size-5 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-sm leading-5 font-normal text-text-primary">
          {holding.title}
        </span>
        <span
          className={cn(
            "flex shrink-0 flex-col items-end whitespace-nowrap transition-transform duration-250 ease-out motion-reduce:transition-none",
            null !== n && "translate-y-2 group-hover/row:translate-y-0",
          )}
        >
          <CTP_
            animated={true}
            format="usd"
            value={holding.value}
            digits={2}
            className="text-widget-section leading-5 font-medium text-text-primary"
          />
          {null !== n && (
            <span className="pointer-events-none flex translate-y-1 items-baseline gap-1 text-xs leading-4 tabular-nums opacity-0 transition-[opacity,transform] duration-250 ease-out group-hover/row:translate-y-0 group-hover/row:opacity-100 motion-reduce:transition-none text-text-accent-green">
              <CTP_ format="usd" value={n} digits={2} signed={true} />
              {`(${formatReturnPercent(holding.returnPercent)})`}
            </span>
          )}
        </span>
      </div>
    </div>
  );
}
function CYD_({ value, onChange }) {
  return (
    <div
      role="tablist"
      aria-label="Time range"
      className="relative flex shrink-0 items-center gap-3"
    >
      {yM.map((r) => (
        <button
          key={r.value}
          type="button"
          role="tab"
          aria-selected={r.value === value}
          data-active={r.value === value ? "" : undefined}
          onClick={() => onChange(r.value)}
          className="relative flex cursor-pointer items-center text-xs font-medium select-none text-text-tertiary outline-hidden transition-colors duration-150 ease-smooth hover:text-text-secondary focus-visible:ring-1 focus-visible:ring-focus-ring data-active:text-text-primary"
        >
          {r.label}
        </button>
      ))}
    </div>
  );
}
function CYB_({ range, onHover }) {
  let r = useRef(null),
    [n, a] = useState({
      width: 0,
      height: 0,
    });
  useEffect(() => {
    let e = r.current;
    if (!e) return;
    let t = new ResizeObserver(([e]) => {
      e &&
        a({
          width: Math.round(e.contentRect.width),
          height: Math.round(e.contentRect.height),
        });
    });
    t.observe(e);
    return () => t.disconnect();
  }, []);
  let { points, domain } = useMemo(() => {
    let { times, values } = PORTFOLIO.ranges[range],
      a = [times[0], times.at(-1)],
      i = times.map((e, t) => ({
        timestamp: e,
        value: values[t],
      }));
    return {
      domain: a,
      points:
        n.width > 0
          ? (function (e, t, r) {
              let n = e.map((e) =>
                (function (e, t, r) {
                  let n,
                    a,
                    i = r[1] - r[0];
                  if (
                    e.length < 3 ||
                    !Number.isFinite(t) ||
                    t <= 0 ||
                    !Number.isFinite(i) ||
                    i <= 0
                  )
                    return e;
                  let o = i / Math.max(2, Math.floor(t / 4)),
                    l = new Set([0, e.length - 1]),
                    s = [],
                    c = () => {
                      if (!s.length) return;
                      let t = s.toSorted((t, r) => e[t].value - e[r].value),
                        r = Math.floor(t.length / 2),
                        n =
                          e[t[Math.floor((t.length - 1) / 2)]].value / 2 +
                          e[t[r]].value / 2,
                        a = s[0];
                      for (let t of s)
                        Math.abs(e[t].value - n) <= Math.abs(e[a].value - n) &&
                          (a = t);
                      l.add(a);
                      s = [];
                    };
                  e.forEach((t, i) => {
                    if (
                      t.current ||
                      null === t.value ||
                      !Number.isFinite(t.value) ||
                      !Number.isFinite(t.timestamp)
                    ) {
                      c();
                      undefined !== a && l.add(a);
                      l.add(i);
                      i + 1 < e.length && l.add(i + 1);
                      n = undefined;
                      a = undefined;
                      return;
                    }
                    let u = Math.floor((t.timestamp - r[0]) / o);
                    n !== u && c();
                    n = u;
                    s.push(i);
                    a = i;
                  });
                  c();
                  return e.filter((e, t) => l.has(t));
                })(e, t, r),
              );
              if (e.length < 2) return n;
              let a = new Set(n.flatMap((e) => e.map((e) => e.timestamp)));
              return e.map((e) => e.filter((e) => a.has(e.timestamp)));
            })([i], n.width, a)[0]
          : [],
    };
  }, [range, n.width]);
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <div ref={r} className="relative w-full flex-1 min-h-0">
        {points.length > 0 && n.height > 0 && (
          <motion.div
            key={range}
            className="absolute inset-0"
            initial={{
              opacity: 0,
            }}
            animate={{
              opacity: 1,
            }}
            transition={{
              duration: 0.18,
            }}
          >
            <CTU_
              points={points}
              domain={domain}
              width={n.width}
              height={n.height}
              onHover={onHover}
            />
          </motion.div>
        )}
      </div>
    </div>
  );
}
function CYz_({ id, direction, distance, duration, className, children }) {
  let o = useReducedMotion(),
    l = (e) =>
      "number" == typeof distance
        ? e * distance
        : `${e * Number.parseFloat(distance)}%`;
  return (
    <AnimatePresence initial={false} custom={direction}>
      <motion.div
        key={id}
        custom={direction}
        variants={{
          enter: (e) => ({
            opacity: 0,
            x: l(e),
          }),
          center: {
            opacity: 1,
            x: 0,
          },
          exit: (e) => ({
            opacity: 0,
            x: l(-e),
          }),
        }}
        initial={!o && "enter"}
        animate="center"
        exit="exit"
        transition={{
          duration: o ? 0 : duration,
          ease: yP,
        }}
        style={{
          gridArea: "1 / 1",
          minWidth: 0,
        }}
        className={className}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
}
function CYF_() {
  let e = useRef(null),
    t = useId(),
    r = useInView(e, {
      amount: 0.2,
    }),
    n = useReducedMotion(),
    [a, i] = useState(true),
    [o, l] = useState(0),
    [s, c] = useState(false),
    [u, d] = useState("holdings"),
    [f, p] = useState("allocation"),
    [h, m] = useState("1d"),
    [g, y] = useState(0),
    [x, v] = useState(null),
    [b, C] = useState(null),
    w = y_[o],
    L = s ? u : w.view,
    j = s ? f : w.chartView,
    A = "allocation" === j ? (s ? x : (w.highlight ?? null)) : null;
  useEffect(() => {
    let t = e.current,
      r = t?.closest("[data-site-widgets]");
    if (!t || !r) return;
    let n = () => {
        let e = t.getBoundingClientRect().height;
        e > 0 && r.style.setProperty("--site-portfolio-height", `${e}px`);
      },
      a = new ResizeObserver(n);
    a.observe(t);
    n();
    return () => a.disconnect();
  }, []);
  useEffect(() => {
    let e = () => i(!document.hidden);
    document.addEventListener("visibilitychange", e);
    return () => document.removeEventListener("visibilitychange", e);
  }, []);
  useEffect(() => {
    r || (l(0), c(false));
  }, [r]);
  useEffect(() => {
    if (!r || !a || n || s) return;
    let e = window.setTimeout(
      () => l((e) => (e + 1) % y_.length),
      w.durationMs,
    );
    return () => window.clearTimeout(e);
  }, [r, a, n, s, o, w.durationMs]);
  let k = useRef({
    step: o,
    manual: s,
  });
  useEffect(() => {
    k.current = {
      step: o,
      manual: s,
    };
  }, [o, s]);
  useEffect(() => {
    let t,
      r = e.current;
    if (!r) return;
    let n = () => {
      k.current.manual ||
        (d(y_[k.current.step].view), p(y_[k.current.step].chartView), c(true));
      clearTimeout(t);
      t = setTimeout(() => {
        l(0);
        c(false);
        y(0);
      }, 1e4);
    };
    r.addEventListener("pointerdown", n, true);
    r.addEventListener("keydown", n, true);
    return () => {
      clearTimeout(t);
      r.removeEventListener("pointerdown", n, true);
      r.removeEventListener("keydown", n, true);
    };
  }, []);
  let M = PORTFOLIO.holdings.slice(4 * g, (g + 1) * 4);
  return (
    <div ref={e} data-widget-motion-scope="">
      <div className="research-card hide-scrollbar relative w-full min-w-0 rounded-xl bg-surface-secondary ring-[2.5px] ring-border-secondary [&_[data-logo-shape=circle]]:rounded-[28%] [&_[data-logo-shape=circle]>*]:rounded-[28%] @container/widget px-3 space-y-2 overflow-hidden pt-3 pb-3">
        <div className="relative flex items-end gap-1 after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-border-secondary">
          <div className="relative min-w-0 flex-1">
            <CYk_
              value={L}
              onValueChange={(e) => {
                d(e);
                v(null);
              }}
              variant="underlineInline"
            >
              <CYk_.List className="w-full gap-3 text-sm">
                {[
                  {
                    value: "holdings",
                    label: "Holdings",
                    Icon: Pie2,
                  },
                  {
                    value: "transactions",
                    label: "Transactions",
                    Icon: Receipt,
                  },
                ].map((e) => (
                  <CYk_.Trigger
                    key={e.value}
                    value={e.value}
                    className="h-8 whitespace-nowrap px-0 pb-2 text-[13px] font-normal"
                  >
                    <CYk_.TriggerIcon className="w-4 opacity-100 group-hover:w-4 group-data-active:w-4 [&>svg]:size-3.5 [&>svg]:translate-x-0">
                      <e.Icon weight="Filled" className="text-icon-secondary" />
                    </CYk_.TriggerIcon>
                    <span>{e.label}</span>
                    {L === e.value && (
                      <CYk_.Indicator layoutId={t} className="inset-x-0" />
                    )}
                  </CYk_.Trigger>
                ))}
              </CYk_.List>
            </CYk_>
          </div>
        </div>
        <div className="grid min-w-0 overflow-hidden">
          <CYz_
            id={L}
            direction={"transactions" === L ? 1 : -1}
            distance={24}
            duration={0.7}
            className={
              "holdings" === L
                ? "h-130 overflow-clip @min-[26rem]/widget:h-148"
                : undefined
            }
          >
            {"holdings" === L ? (
              <div className="flex h-full flex-col gap-2 pt-1">
                <div className="relative grid min-h-0 flex-1 overflow-hidden">
                  <div className="relative col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col gap-1 px-1">
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <CTP_
                        animated={true}
                        settle={"graph" === j && null != b}
                        format="usd"
                        value={
                          "graph" === j
                            ? (b ?? PORTFOLIO.total)
                            : PORTFOLIO.total
                        }
                        digits={2}
                        className="font-display text-3xl leading-none font-medium tracking-tight text-text-primary"
                      />
                    </div>
                    <div className="relative grid min-h-0 flex-1 overflow-hidden rounded-lg">
                      <CYz_
                        id={j}
                        direction={"graph" === j ? 1 : -1}
                        distance="100"
                        duration={0.65}
                        className="col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col"
                      >
                        {"graph" === j ? (
                          <div className="relative mx-0 flex min-h-0 flex-1 flex-col gap-1 overflow-hidden rounded-lg bg-surface-tertiary px-2 pt-2 pb-1.5">
                            <div className="relative z-elevated flex shrink-0 items-center justify-end gap-2">
                              <CYD_ value={h} onChange={m} />
                            </div>
                            <CYB_ range={h} onHover={C} />
                          </div>
                        ) : (
                          <div className="relative mx-0 flex min-h-0 flex-1 flex-col gap-1 overflow-hidden rounded-lg">
                            <div className="absolute inset-0 flex items-center justify-center">
                              <AllocationDonut
                                sensitive={true}
                                data={yT}
                                showLegend={false}
                                renderAssetLabel={(e) => (
                                  <span className="flex max-w-[7.5rem] min-w-0 items-center text-xs text-text-secondary">
                                    <span className="inline-flex min-w-0 items-center gap-1 text-left">
                                      <CYI_
                                        holding={PORTFOLIO.holdings.find(
                                          (t) => t.id === e.id,
                                        )}
                                        className="size-4 shrink-0"
                                      />
                                      <span className="truncate">
                                        {e.symbol}
                                      </span>
                                    </span>
                                  </span>
                                )}
                                className="absolute inset-0"
                                pieChartClassName="h-full min-h-0 aspect-auto"
                                activeItemId={A}
                                onActiveItemIdChange={v}
                              />
                            </div>
                          </div>
                        )}
                      </CYz_>
                    </div>
                  </div>
                </div>
                <div
                  className="flex shrink-0 flex-col"
                  onMouseLeave={() => v(null)}
                >
                  <div className="flex items-center justify-between gap-2">
                    <fieldset
                      aria-label="Holdings chart"
                      className="relative flex shrink-0 rounded-lg border-0 bg-surface-tertiary/60 p-0.5"
                    >
                      <span
                        aria-hidden={true}
                        className="pointer-events-none absolute top-0.5 left-0.5 h-7 w-8 rounded-md bg-surface-tertiary transition-transform duration-300 ease-out-quint motion-reduce:transition-none"
                        style={{
                          transform:
                            "allocation" === j
                              ? "translateX(100%)"
                              : "translateX(0)",
                        }}
                      />
                      {[
                        {
                          value: "graph",
                          label: "Show equity graph",
                          Icon: ChartTrend,
                        },
                        {
                          value: "allocation",
                          label: "Show allocation pie chart",
                          Icon: Pie2,
                        },
                      ].map((e) => (
                        <button
                          key={e.value}
                          type="button"
                          aria-label={e.label}
                          aria-pressed={j === e.value}
                          onClick={() => p(e.value)}
                          className={cn(
                            "relative flex h-7 w-8 items-center justify-center rounded-md transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-focus-ring",
                            j === e.value
                              ? "text-text-primary"
                              : "text-text-tertiary hover:text-text-primary",
                          )}
                        >
                          <e.Icon className="size-4" weight="Filled" />
                        </button>
                      ))}
                    </fieldset>
                    <CYH_ className="h-7 rounded-lg bg-surface-tertiary px-2.5" />
                  </div>
                  {M.map((e) => (
                    <CYR_
                      key={e.id}
                      holding={e}
                      dimmed={null !== A && A !== e.id}
                      onHover={() => {
                        "allocation" === j && v(e.id);
                      }}
                    />
                  ))}
                </div>
                <div className="flex shrink-0 items-center justify-end gap-2 px-1">
                  <CGP_
                    page={g + 1}
                    pageCount={yE}
                    hasPrevious={g > 0}
                    hasNext={g < yE - 1}
                    onPrevious={() => y(g - 1)}
                    onNext={() => y(g + 1)}
                  />
                </div>
              </div>
            ) : (
              <section
                aria-label="Recent transactions"
                className="flex max-h-130 flex-col gap-2 @min-[26rem]/widget:max-h-148"
              >
                <div className="flex h-7 shrink-0 items-center justify-end gap-2">
                  <CYH_ className="h-7 px-1" />
                </div>
                <div className="relative flex min-h-0 flex-col gap-1 overflow-x-hidden overflow-y-auto overscroll-contain hide-scrollbar scroll-fade [--scroll-fade:24px]">
                  {yN.map((e) => (
                    <div key={e.id} className="shrink-0">
                      <SiteTransactionChip data={e} now={PORTFOLIO.asOf} />
                    </div>
                  ))}
                </div>
                <div className="flex shrink-0 items-center justify-end gap-3 px-1">
                  <CGP_
                    page={1}
                    pageCount={1}
                    hasPrevious={false}
                    hasNext={false}
                    onPrevious={() => {}}
                    onNext={() => {}}
                  />
                </div>
              </section>
            )}
          </CYz_>
        </div>
      </div>
    </div>
  );
}
function CYH_({ className }) {
  return (
    <span
      className={cn(
        "ml-auto inline-flex items-center gap-1.5 border border-transparent py-1 text-xs font-sans font-medium text-text-tertiary",
        className,
      )}
    >
      <svg
        width="14"
        height="14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        viewBox="0 0 24 24"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M7.5 17.5v-11m0 0L11 10M7.5 6.5 4 10m12.5-3.5v11m0 0L20 14m-3.5 3.5L13 14" />
      </svg>
      Sort by
    </span>
  );
}
function yq(e, t = 2e3) {
  let r = useReducedMotion(),
    n = useRef(null),
    [a, i] = useState(0),
    [o, l] = useState({
      hover: false,
      focus: false,
      tap: false,
    }),
    s = useInView(n, {
      amount: 0.2,
    }),
    [c, u] = useState(true);
  useEffect(() => {
    let e = () => u(!document.hidden);
    document.addEventListener("visibilitychange", e);
    return () => document.removeEventListener("visibilitychange", e);
  }, []);
  useEffect(() => {
    let e = n.current,
      t = e?.closest("[data-widget-motion-scope]") ?? e;
    if (!t) return;
    let r = (e, t) =>
        l((r) => ({
          ...r,
          [e]: "function" == typeof t ? t(r[e]) : t,
        })),
      a = (e) => {
        "touch" !== e.pointerType && r("hover", true);
      },
      i = (e) => {
        "touch" !== e.pointerType && r("hover", false);
      },
      o = () => r("focus", true),
      s = (e) => {
        t.contains(e.relatedTarget) || r("focus", false);
      },
      c = (e) => {
        "touch" === e.pointerType && r("tap", (e) => !e);
      };
    t.addEventListener("pointerenter", a);
    t.addEventListener("pointerleave", i);
    t.addEventListener("focusin", o);
    t.addEventListener("focusout", s);
    t.addEventListener("pointerup", c);
    return () => {
      t.removeEventListener("pointerenter", a);
      t.removeEventListener("pointerleave", i);
      t.removeEventListener("focusin", o);
      t.removeEventListener("focusout", s);
      t.removeEventListener("pointerup", c);
    };
  }, []);
  let d = o.hover || o.focus || o.tap || !s || !c;
  useEffect(() => {
    if (d || r || e < 2) return;
    let n = setInterval(() => {
      document.hidden || i((e) => e + 1);
    }, t);
    return () => clearInterval(n);
  }, [e, t, d, r]);
  return {
    scopeRef: n,
    step: a,
    index: e ? a % e : 0,
    paused: d,
  };
}
function CYG_({
  children,
  visibleCount = 3,
  staggerInitial = false,
  fillHeight = false,
  onMeasure,
}) {
  let i = Children.toArray(children),
    o = yq(i.length),
    l = useReducedMotion(),
    s = useRef(null);
  useLayoutEffect(() => {
    let e = s.current,
      r = o.scopeRef.current;
    if (!onMeasure || !e || !r) return;
    let n = () => {
      let n = Array.from(e.children, (e) => e.getBoundingClientRect().height),
        i = Math.min(visibleCount, n.length),
        o = Number.parseFloat(getComputedStyle(e).rowGap) || 0,
        l = 0;
      for (let e = 0; e < n.length; e++) {
        let t = Math.max(0, i - 1) * o;
        for (let r = 0; r < i; r++) t += n[(e + r) % n.length];
        l = Math.max(l, t);
      }
      onMeasure(l, r);
    };
    n();
    let i = new ResizeObserver(n);
    for (let t of (i.observe(e), e.children)) i.observe(t);
    return () => i.disconnect();
  }, [children, visibleCount, onMeasure, o.scopeRef]);
  let c = Array.from(
      {
        length: Math.min(visibleCount, i.length),
      },
      (e, t) => ({
        item: i[(i.length - o.index + t) % i.length],
        occurrence: t - o.step,
      }),
    ),
    u = staggerInitial && 0 === o.step;
  return (
    <div
      ref={o.scopeRef}
      className={cn("relative overflow-hidden", fillHeight && "h-full")}
    >
      <motion.div
        layout={true}
        className={cn(
          "flex flex-col gap-2",
          fillHeight && "min-h-full justify-between",
        )}
        transition={{
          duration: 0.4 * !l,
        }}
      >
        <AnimatePresence initial={staggerInitial} mode="popLayout">
          {c.map(({ item, occurrence }, r) => (
            <motion.div
              key={occurrence}
              layout={true}
              initial={{
                opacity: +!!l,
                y: l ? 0 : u ? 16 : -20,
              }}
              whileInView={{
                opacity: 1,
                y: 0,
              }}
              viewport={{
                once: true,
                amount: 0.1,
              }}
              exit={{
                opacity: 0,
                y: 16,
              }}
              transition={{
                duration: 0.4 * !l,
                delay: !l && u ? 0.06 * r : 0,
                ease: "easeInOut",
              }}
            >
              {item}
            </motion.div>
          ))}
        </AnimatePresence>
      </motion.div>
      {onMeasure ? (
        <div
          ref={s}
          aria-hidden={true}
          inert={true}
          className="pointer-events-none invisible absolute inset-x-0 top-0 flex flex-col gap-2"
        >
          {i.map((e, t) => (
            <div key={t}>{e}</div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
function CYY_({ children, maxHeight = 260 }) {
  let r = useRef(null),
    n = useRef(null),
    a = useRef(null),
    i = useReducedMotion(),
    o = yq(0),
    l = (function (e) {
      let [t, r] = useState(0);
      useEffect(() => {
        let t = e.current;
        if (!t) return;
        let n = new ResizeObserver(() => r(t.offsetHeight));
        n.observe(t);
        return () => n.disconnect();
      }, [e]);
      return t;
    })(n),
    s = l > maxHeight,
    c = s && !i,
    u = useRef(null),
    d = useRef(0);
  useEffect(() => {
    let e = a.current;
    if (!e || !c) return;
    let t = (l / 18) * 1e3,
      r = e.animate(
        [
          {
            transform: "translateY(0)",
          },
          {
            transform: `translateY(-${l}px)`,
          },
        ],
        {
          duration: t,
          iterations: 1 / 0,
          easing: "linear",
        },
      );
    r.pause();
    r.currentTime = d.current * t;
    u.current = r;
    return () => {
      d.current = (Number(r.currentTime ?? 0) % t) / t;
      r.cancel();
      u.current = null;
    };
  }, [l, c]);
  useEffect(() => {
    let e = u.current;
    if (e)
      if (o.paused) e.pause();
      else {
        let t = r.current;
        if (t?.scrollTop && l) {
          let r = (l / 18) * 1e3;
          e.currentTime =
            (Number(e.currentTime ?? 0) + (t.scrollTop / 18) * 1e3) % r;
          t.scrollTop = 0;
        }
        e.play();
      }
  }, [l, c, o.paused]);
  return (
    <div
      ref={(e) => {
        r.current = e;
        o.scopeRef.current = e;
      }}
      role={s ? "region" : undefined}
      tabIndex={s ? 0 : undefined}
      aria-label={
        c
          ? "Scrolling list; focus, hover or tap to pause"
          : s
            ? "Scrollable list"
            : undefined
      }
      className={cn(
        "hide-scrollbar scroll-fade overflow-y-auto focus-visible:outline-2 focus-visible:outline-focus-ring",
        !c && "scroll-fade-progressive",
      )}
      style={{
        height: l ? Math.min(l, maxHeight) : undefined,
        maxHeight,
      }}
    >
      <div
        className={c ? "relative overflow-hidden" : undefined}
        style={
          c
            ? {
                height: l,
              }
            : undefined
        }
      >
        <div ref={a}>
          <div ref={n}>{children}</div>
          {c ? (
            <div aria-hidden={true} inert={true}>
              {children}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
function CYX_({ className, initialHeight = 0, children }) {
  let n = useRef(null),
    [a, i] = useState(initialHeight);
  useEffect(() => {
    let e = n.current;
    if (!e) return;
    let t = () => i(e.clientHeight),
      r = new ResizeObserver(t);
    r.observe(e);
    t();
    return () => r.disconnect();
  }, []);
  return (
    <div ref={n} className={className}>
      <CYY_ maxHeight={a}>{children}</CYY_>
    </div>
  );
}
let { etf } = SNAPSHOT;
let yK = [
  {
    label: "In",
    color: "var(--color-graphs-line-green)",
    line: false,
  },
  {
    label: "Out",
    color: "var(--color-graphs-line-red)",
    line: false,
  },
  {
    label: "Cumul.",
    color: "var(--color-data-yellow)",
    line: true,
  },
];
function CYJ_() {
  return (
    <ResearchCard
      stack={true}
      className="h-[var(--site-portfolio-height,556px)] overflow-hidden"
    >
      <CardHeader
        icon={<EntityLogo kind="token" id={etf.symbol} className="size-7" />}
        title={`${etf.symbol} ETF Flows`}
      />
      <div className="space-y-3">
        <ChartPanel
          className="[&>div:first-child]:pb-1"
          header={
            <>
              <p className="text-widget-caption text-text-tertiary">
                30-day net flow
              </p>
              <HeroStat style={signalStyle(etf.flow30d)}>
                <CTP_
                  value={etf.flow30d}
                  format="usd"
                  digits={2}
                  signed={true}
                />
              </HeroStat>
            </>
          }
        >
          <MiniChart chart={etf.chart} />
        </ChartPanel>
        <ul className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-widget-caption text-text-secondary">
          {yK.map((e) => (
            <li key={e.label} className="flex items-center gap-1.5">
              <span
                aria-hidden={true}
                className={cn(
                  "shrink-0",
                  e.line ? "h-0.5 w-3 rounded-full" : "size-2.5 rounded-[3px]",
                )}
                style={{
                  backgroundColor: e.color,
                }}
              />
              {e.label}
            </li>
          ))}
        </ul>
      </div>
      <CYX_ className="min-h-0 flex-1" initialHeight={260}>
        <CardList>
          {etf.issuers.map((e) => (
            <a key={e.ticker} rel="noreferrer noopener" className="block">
              <CardRow
                leading={
                  <EquityLogo
                    ticker={e.ticker}
                    alt={e.issuer}
                    logoUrl={
                      "MSBT" === e.ticker
                        ? "/api/backend/api/v1/data/logo/equity/MS"
                        : undefined
                    }
                    className={
                      "BRRR" === e.ticker ? "size-5 bg-[#171717]" : "size-5"
                    }
                    shape="square"
                  />
                }
                label={
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate">{e.ticker}</span>
                    {e.flow ? (
                      <Tag
                        size="xs"
                        color={e.flow > 0 ? "green" : "red"}
                        className="shrink-0 tabular-nums"
                      >
                        <CTP_
                          value={e.flow}
                          format="usd"
                          digits={2}
                          signed={true}
                        />
                      </Tag>
                    ) : null}
                  </span>
                }
                value={<CTP_ value={e.aum} format="usd" digits={2} />}
              />
            </a>
          ))}
        </CardList>
      </CYX_>
    </ResearchCard>
  );
}

let y0 = tv_({
  slots: {
    root: [],
    list: [
      "relative",
      "inline-flex",
      "items-center",
      "gap-0.5",
      "rounded-lg",
      "p-0.5",
    ],
    tab: [
      "relative",
      "flex",
      "cursor-pointer",
      "items-center",
      "gap-1",
      "rounded-md",
      "font-medium",
      "select-none",
      "transition-[color,background-color]",
      "duration-200",
      "ease-out",
      "motion-reduce:transition-none",
      "outline-hidden",
      "text-text-tertiary",
      "hover:text-text-primary",
      "data-active:text-text-primary",
      "focus-visible:ring-1",
      "focus-visible:ring-focus-ring",
      "data-disabled:cursor-default",
      "data-disabled:opacity-50",
      "data-disabled:hover:text-text-tertiary",
    ],
    indicator: [
      "absolute",
      "top-0.5",
      "bottom-0.5",
      "left-0",
      "rounded-md",
      "[translate:var(--active-tab-left)]",
      "[width:var(--active-tab-width)]",
      "transition-[translate,width]",
      "duration-200",
      "ease-out",
      "motion-reduce:transition-none",
    ],
  },
  variants: {
    variant: {
      sunken: {
        list: ["bg-surface-secondary"],
        indicator: ["bg-surface-tertiary"],
      },
      muted: {
        list: ["bg-surface-tertiary/60"],
        indicator: ["bg-surface-tertiary"],
      },
      soft: {
        list: ["bg-surface-primary"],
        indicator: ["bg-surface-background"],
      },
      plain: {
        root: ["contents"],
        list: ["flex", "shrink-0", "gap-3", "rounded-none", "p-0"],
        indicator: ["bg-text-primary/10"],
      },
      bare: {
        root: ["contents"],
        list: ["flex", "shrink-0", "gap-1", "rounded-none", "p-0"],
      },
    },
    size: {
      xs: {
        tab: ["h-5", "px-1.5", "text-[11px]", "leading-4"],
      },
      sm: {
        tab: ["h-7", "px-2.5", "text-xs", "leading-4"],
      },
    },
  },
  compoundVariants: [
    {
      variant: ["plain", "bare"],
      class: {
        tab: [
          "h-auto",
          "px-0",
          "gap-0",
          "rounded-none",
          "text-xs",
          "transition-colors",
          "duration-150",
          "ease-smooth",
          "hover:text-text-secondary",
          "data-active:text-text-primary",
        ],
      },
    },
    {
      variant: "plain",
      class: {
        indicator: [
          "-top-0.5",
          "-bottom-0.5",
          "-left-1",
          "rounded-sm",
          "[width:calc(var(--active-tab-width)+0.5rem)]",
        ],
      },
    },
  ],
  defaultVariants: {
    variant: "sunken",
    size: "sm",
  },
});
let y2 = createContext(undefined);
function CY5_({
  value,
  onValueChange,
  label,
  title,
  variant,
  size,
  className,
  children,
}) {
  let { root, list, indicator } = y0({
    variant,
    size,
  });
  return (
    <y2.Provider value={variant}>
      <BaseTabs.Root
        value={value}
        onValueChange={(e) => onValueChange(e)}
        className={root()}
      >
        <BaseTabs.List
          aria-label={label}
          title={title}
          className={list({
            className,
          })}
        >
          {"bare" !== variant && <BaseTabs.Indicator className={indicator()} />}
          {children}
        </BaseTabs.List>
      </BaseTabs.Root>
    </y2.Provider>
  );
}
CY5_.Item = function ({ value, size, className, children, ...a }) {
  let { tab } = y0({
    variant: useContext(y2),
    size,
  });
  return (
    <BaseTabs.Tab
      {...a}
      value={value}
      className={tab({
        className,
      })}
    >
      {children}
    </BaseTabs.Tab>
  );
};
let y6 = {
  "1D": "1D",
  "1W": "1W",
  "1M": "1M",
  "3M": "3M",
  "1Y": "1Y",
  ALL: "ALL",
};
function CY4_({ ranges, value, onValueChange }) {
  return (
    <CY5_
      label="Time range"
      value={value}
      onValueChange={onValueChange}
      variant="bare"
      className="gap-3"
    >
      {ranges.map((e) => (
        <CY5_.Item key={e} value={e}>
          {y6[e] ?? e}
        </CY5_.Item>
      ))}
    </CY5_>
  );
}
function CY3_({
  icon,
  title,
  price,
  change,
  changeLabel,
  charts,
  initialRange,
  stats,
}) {
  let [s, c] = useState(initialRange),
    u = Object.keys(charts);
  return (
    <ResearchCard stack={true}>
      <CardHeader icon={icon} title={title} />
      <ChartPanel
        className="pb-1"
        header={
          <HeroStat>
            <span className="inline-flex items-center gap-2">
              <span
                className={tk({
                  className: "tabular-nums",
                })}
              >
                {price}
              </span>
              <Tag
                size="xs"
                color={change > 0 ? "green" : change < 0 ? "red" : "gray"}
                className="tracking-normal"
              >
                {changeLabel}
              </Tag>
            </span>
          </HeroStat>
        }
        action={<CY4_ ranges={u} value={s} onValueChange={c} />}
      >
        <MiniChart chart={charts[s]} />
      </ChartPanel>
      {stats ? <StatTiles stats={stats} /> : null}
    </ResearchCard>
  );
}
let y7 = Object.keys(SNAPSHOT.fearGreed.charts);
let y8 = [
  {
    width: 25,
    color: "var(--color-graphs-line-red)",
  },
  {
    width: 20,
    color: "var(--color-data-orange)",
  },
  {
    width: 11,
    color: "var(--color-data-yellow)",
  },
  {
    width: 19,
    color: "var(--color-text-accent-green)",
  },
  {
    width: 25,
    color: "var(--color-graphs-line-green)",
  },
];
function CY9_() {
  let [e, t] = useState("3M"),
    { value } = SNAPSHOT.fearGreed;
  return (
    <ResearchCard className="space-y-1">
      <CardHeader
        icon={<Gauge className="size-5" aria-hidden={true} />}
        title="Fear & Greed Index"
      />
      <div className="relative pt-2">
        <ChartPanel
          header={
            <div className="space-y-3">
              <HeroStat>
                <span className="inline-flex items-baseline gap-2 text-[0.9em] whitespace-nowrap">
                  <span
                    style={{
                      color: y8[3].color,
                    }}
                  >
                    Greed
                  </span>
                  <span className="text-text-disabled tabular-nums">
                    {value}
                  </span>
                </span>
              </HeroStat>
              <div className="relative flex w-full">
                <div
                  aria-hidden={true}
                  className="pointer-events-none absolute bottom-full left-0 z-elevated mb-1.5 -translate-x-1/2"
                  style={{
                    left: `${value}%`,
                  }}
                >
                  <svg
                    width="14"
                    height="9"
                    viewBox="0 0 14 9"
                    className="text-text-tertiary"
                  >
                    <path
                      fill="currentColor"
                      d="M3 1.25C1.65 1.25 1 2.55 1.85 3.55L6.15 7.85c0.75 0.9 1.95 0.9 2.7 0l4.3-4.3c0.85-1 0.2-2.3-1.15-2.3H3z"
                    />
                  </svg>
                </div>
                {y8.map((e, t) => (
                  <span
                    key={e.color}
                    className="flex flex-col items-center gap-0.5"
                    style={{
                      width: `${e.width}%`,
                    }}
                  >
                    <span
                      className={cn(
                        "h-1.5 w-full",
                        0 === t && "rounded-l-sm",
                        t === y8.length - 1 && "rounded-r-sm",
                      )}
                      style={{
                        background: e.color,
                      }}
                    />
                  </span>
                ))}
              </div>
              <CY4_ ranges={y7} value={e} onValueChange={t} />
            </div>
          }
        >
          <MiniChart chart={SNAPSHOT.fearGreed.charts[e]} />
        </ChartPanel>
      </div>
    </ResearchCard>
  );
}
let xe = (e) => e.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
let xa = [
  {
    label: "Global",
    query: "world news",
    icon: <BookOpen weight="Filled" className="text-icon-secondary" />,
  },
  {
    label: "Sports",
    query: "sports",
    icon: <Trophy weight="Filled" className="text-icon-secondary" />,
  },
  {
    label: "Pop culture",
    query: "entertainment pop culture",
    icon: <Star weight="Filled" className="text-icon-secondary" />,
  },
  {
    label: "Bitcoin",
    query: "bitcoin",
    icon: <TokenLogo symbol="BTC" className="size-4" />,
  },
];
let xi = [
  {
    source: "fortune",
    url: "/images/publishers/fortune.png",
  },
  {
    source: "bloomberg",
    url: "/images/publishers/bloomberg.ico",
  },
  {
    source: "hindustan times",
    url: "/images/publishers/hindustan-times.png",
  },
  {
    source: "aol",
    url: "/images/publishers/aol.png",
  },
  {
    source: "aol.com",
    url: "/images/publishers/aol.png",
  },
  {
    source: "ap news",
    url: "/images/publishers/ap-news.png",
  },
  {
    source: "billboard",
    url: "/images/publishers/billboard.png",
  },
  {
    source: "economic times",
    url: "/images/publishers/economic-times.ico",
  },
  {
    source: "the jerusalem post",
    url: "/images/publishers/jerusalem-post.png",
  },
  {
    source: "lifehacker",
    url: "/images/publishers/lifehacker.png",
  },
  {
    source: "the motley fool",
    url: "/images/publishers/motley-fool.ico",
  },
  {
    source: "south china morning post",
    url: "/images/publishers/scmp.png",
  },
  {
    source: "the guardian",
    url: "/images/publishers/the-guardian.png",
  },
  {
    source: "the times of india",
    url: "/images/publishers/times-of-india.ico",
  },
  {
    source: "yahoo news",
    url: "/images/publishers/yahoo.png",
  },
  {
    source: "yahoo sports",
    url: "/images/publishers/yahoo.png",
  },
];
function CXo_({ article }) {
  var t;
  let r,
    n =
      ((t = article.source),
      (r = xe(t)) ? xi.find((e) => xe(e.source) === r) : undefined),
    a = (function (e, t) {
      let r = /^(.*)\s*(?:\||\s[-–—])\s*([^|]+?)\s*$/.exec(e);
      if (!r) return e;
      let n = xe(r[2]);
      return t.some((e) => xe(e) === n) && r[1].trim() ? r[1].trim() : e;
    })(article.title, [article.source, ...(n ? [n.source] : [])]);
  return (
    <a
      aria-label={`${a}, ${article.source}`}
      className="block rounded-lg focus-visible:outline-2 focus-visible:outline-focus-ring"
    >
      <article className={cn(WIDGET_ROW, "py-2")}>
        <div className="flex h-5 min-w-0 items-center justify-between gap-2 px-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            {n ? (
              <RemoteLogo
                src={n.url}
                name={article.source}
                decorative={true}
                shape="bare"
                className="size-5 shrink-0 rounded-[4px]"
              />
            ) : (
              <SiteLogo
                url={article.url}
                alt={article.source}
                className="size-5 shrink-0 rounded-[4px]"
                shape="bare"
              />
            )}
            <span className="truncate text-xs leading-4 font-medium text-text-secondary">
              {article.source}
            </span>
          </span>
          <time
            dateTime={article.pubDate}
            className="shrink-0 text-[10px] leading-4 text-text-tertiary"
          >
            {article.date}
          </time>
        </div>
        <h3 className="line-clamp-2 h-8 px-0.5 text-sm leading-4 font-medium text-text-primary">
          {a}
        </h3>
      </article>
    </a>
  );
}
function CXl_() {
  let [e, t] = useState("world news"),
    r = useId(),
    n = (function () {
      let [e, t] = useState(false),
        [r, n] = useState(false),
        [a, i] = useState(null),
        o = useRef({
          active: false,
          startX: 0,
          startLeft: 0,
          moved: false,
        }),
        l = useCallback(
          (e) => {
            i(e);
          },
          [undefined],
        );
      useEffect(() => {
        if (!a) return;
        let e = () => n(a.scrollWidth - a.clientWidth > 1);
        e();
        let t = new ResizeObserver(e);
        for (let e of (t.observe(a), a.children)) t.observe(e);
        return () => t.disconnect();
      }, [a]);
      useEffect(() => {
        if (!a) return;
        let e = (e) => {
            "mouse" === e.pointerType &&
              0 === e.button &&
              (o.current = {
                active: true,
                startX: e.clientX,
                startLeft: a.scrollLeft,
                moved: false,
              });
          },
          r = (e) => {
            if (!o.current.active) return;
            let r = e.clientX - o.current.startX;
            if (!o.current.moved) {
              if (4 > Math.abs(r)) return;
              o.current.moved = true;
              t(true);
              a.setPointerCapture(e.pointerId);
              a.style.scrollSnapType = "none";
            }
            a.scrollLeft = o.current.startLeft - r;
          },
          n = (e) => {
            o.current.active &&
              ((o.current.active = false),
              t(false),
              (a.style.scrollSnapType = ""),
              a.hasPointerCapture(e.pointerId) &&
                a.releasePointerCapture(e.pointerId));
          },
          i = (e) => {
            o.current.moved &&
              ((o.current.moved = false),
              e.preventDefault(),
              e.stopPropagation());
          };
        a.addEventListener("pointerdown", e);
        a.addEventListener("pointermove", r);
        a.addEventListener("pointerup", n);
        a.addEventListener("pointercancel", n);
        a.addEventListener("click", i, true);
        return () => {
          a.removeEventListener("pointerdown", e);
          a.removeEventListener("pointermove", r);
          a.removeEventListener("pointerup", n);
          a.removeEventListener("pointercancel", n);
          a.removeEventListener("click", i, true);
        };
      }, [a]);
      return {
        ref: l,
        dragging: e,
        overflowing: r,
      };
    })(),
    a = useReducedMotion();
  return (
    <ResearchCard
      data-widget-motion-scope={true}
      className="flex h-[var(--site-portfolio-height,556px)] flex-col overflow-hidden"
    >
      <CardHeader
        icon={
          <BookOpen
            weight="Filled"
            className="size-5 text-grayscale-400"
            aria-hidden={true}
          />
        }
        title="News Feed"
        titleClassName="text-[15px]"
      />
      <CYk_ value={e} onValueChange={(e) => t(e)} variant="underlineInline">
        <div
          ref={n.ref}
          className={cn(
            "hide-scrollbar overflow-x-auto overscroll-x-contain select-none",
            n.dragging ? "cursor-grabbing" : "cursor-grab",
          )}
        >
          <CYk_.List className="w-max min-w-full flex-nowrap gap-2 pt-2 text-sm">
            {xa.map((n) => (
              <CYk_.Trigger
                key={n.query}
                value={n.query}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  t(n.query);
                  e.currentTarget.focus({
                    preventScroll: true,
                  });
                }}
                className="shrink-0 cursor-[inherit] px-2"
              >
                <CYk_.TriggerIcon>{n.icon}</CYk_.TriggerIcon>
                <span className="whitespace-nowrap">{n.label}</span>
                {e === n.query ? (
                  <CYk_.Indicator
                    layoutId={`news-${r}`}
                    className="inset-x-0"
                  />
                ) : null}
              </CYk_.Trigger>
            ))}
            <CYk_.Rule />
          </CYk_.List>
        </div>
      </CYk_>
      <div className="relative -mx-1 min-h-[336px] flex-1 overflow-hidden">
        <AnimatePresence initial={false} mode="popLayout">
          <motion.div
            key={e}
            className="group/news h-full"
            initial={{
              opacity: +!!a,
            }}
            animate={{
              opacity: 1,
            }}
            exit={{
              opacity: 0,
            }}
            transition={{
              duration: 0.2 * !a,
            }}
          >
            <CYG_ visibleCount={6} staggerInitial={true} fillHeight={true}>
              {SNAPSHOT.news[e].map((e) => (
                <div
                  key={e.id}
                  className="transition-[opacity,filter] duration-180 ease-out motion-reduce:transition-none pointer-fine:group-has-[[data-news-item]:hover]/news:not-hover:opacity-62 pointer-fine:group-has-[[data-news-item]:hover]/news:not-hover:saturate-45"
                  data-news-item=""
                >
                  <CXo_ article={e} />
                </div>
              ))}
            </CYG_>
          </motion.div>
        </AnimatePresence>
      </div>
    </ResearchCard>
  );
}
function CXs_() {
  return (
    <ResearchCard>
      <CardHeader
        icon={<EquityLogo ticker="TSLA" className="size-7" />}
        title="TSLA Options Flow"
      />
      <div className="scroll-fade max-h-[240px] overflow-y-auto pr-1">
        <CardList>
          {SNAPSHOT.options.map((e) => (
            <div key={e.id}>
              <CardRow
                label={
                  <span className="inline-flex max-w-full min-w-0 items-center gap-2">
                    <span className="truncate">{e.label}</span>
                    <Tag
                      size="xs"
                      color={"call" === e.type ? "green" : "red"}
                      className="shrink-0 uppercase"
                    >
                      {e.type}
                    </Tag>
                  </span>
                }
                value={formatCompactUsd(e.premium)}
              />
            </div>
          ))}
        </CardList>
      </div>
    </ResearchCard>
  );
}
let xf = Object.keys(SNAPSHOT.perps[0].line);
let xp = "min-w-0 space-y-0.5 rounded-lg bg-surface-tertiary px-3 py-1.5";
function CXh_({ market }) {
  let [t, r] = useState("line"),
    [n, a] = useState("1W"),
    i = useId();
  return (
    <div
      data-widget-surface=""
      className="w-full min-w-0 overflow-hidden rounded-xl bg-surface-secondary ring-[2.5px] ring-border-secondary"
    >
      <ResearchCard stack={true} className="ring-0">
        <CardHeader
          icon={
            <EntityLogo
              kind={market.logoKind}
              id={market.coin}
              src={market.logo}
              alt={market.coin}
              className="size-7"
            />
          }
          title={market.title}
        />
        <dl
          aria-label="Perpetual market details"
          className="-mx-1 grid grid-cols-2 gap-2 text-widget-caption"
        >
          <div className={xp}>
            <dt className="text-text-tertiary">Open Interest</dt>
            <dd className="truncate text-base font-medium text-text-primary tabular-nums">
              {market.openInterest}
            </dd>
          </div>
          <div className={xp}>
            <dt className="text-text-tertiary">Funding Rate</dt>
            <dd
              className="mb-0.5 truncate text-base font-medium tabular-nums"
              style={signalStyle(market.funding)}
            >
              {market.fundingLabel}
            </dd>
          </div>
          <div className={xp}>
            <dt className="text-text-tertiary">Mark / Index Price</dt>
            <dd className="flex flex-wrap items-baseline gap-x-1 text-base font-medium whitespace-nowrap text-text-primary tabular-nums">
              <span className="max-w-full truncate">
                {market.markIndex[0]}{" "}
                <span className="text-text-tertiary">/</span>
              </span>
              <span className="max-w-full truncate">{market.markIndex[1]}</span>
            </dd>
          </div>
          <div className={xp}>
            <dt className="text-text-tertiary">Basis</dt>
            <dd
              className="truncate text-base font-medium tabular-nums"
              style={signalStyle(market.basisSign)}
            >
              {market.basis[0]}{" "}
              <span className="text-widget-caption">{market.basis[1]}</span>
            </dd>
          </div>
        </dl>
        <div className="flex flex-col gap-3">
          <CYk_
            value={t}
            onValueChange={(e) => r(e)}
            variant="underlineInline"
            className="relative pt-2"
          >
            <CYk_.List
              aria-label="Chart style"
              className="w-full pr-20 @max-[16rem]/widget:pr-0"
            >
              {["line", "candles"].map((e) => (
                <CYk_.Trigger key={e} value={e} className="h-auto pb-2 text-xs">
                  {t === e ? (
                    <CYk_.Indicator layoutId={i} className="inset-x-0" />
                  ) : null}
                  <CYk_.TriggerIcon>
                    {"line" === e ? (
                      <ChartSquare weight="Filled" />
                    ) : (
                      <Candle weight="Filled" />
                    )}
                  </CYk_.TriggerIcon>
                  {"line" === e ? "Line" : "Candles"}
                </CYk_.Trigger>
              ))}
              <CYk_.Rule />
            </CYk_.List>
            <Button
              variant="v2-chip"
              size="xs"
              disabled={true}
              className="absolute top-0 right-0 @max-[16rem]/widget:hidden"
            >
              <RotateLeft className="size-3" aria-hidden={true} />
              Reset
            </Button>
          </CYk_>
          <ChartPanel
            className="pb-2"
            header={
              <HeroStat>
                <span
                  className={tk({
                    className: "tabular-nums",
                  })}
                >
                  {market.quote}
                </span>
              </HeroStat>
            }
            action={<CY4_ ranges={xf} value={n} onValueChange={a} />}
          >
            <div className="pt-2">
              <MiniChart chart={market[t][n]} />
            </div>
          </ChartPanel>
        </div>
      </ResearchCard>
    </div>
  );
}
let xm = {
  duration: 0.5,
  ease: [0.4, 0, 0.2, 1],
};
function CXg_() {
  let e = useReducedMotion(),
    t = SNAPSHOT.perps,
    [r, n] = useState(() =>
      t.map((e, t) => ({
        id: t,
        market: t,
      })),
    ),
    a = useRef(t.length),
    [i, o] = useState(null),
    [l, s] = useState(null),
    c = useRef(false),
    u = r[0],
    d = i?.deck ?? r,
    f = i ? [u, ...i.deck] : r,
    p = yq(t.length),
    h = useRef(p.step),
    m = useCallback(
      (t, i = false) => {
        let l = r.find((e) => e.id === t);
        if (!l || t === u.id || c.current) return;
        s(null);
        let d = r.filter((e) => e.id !== u.id),
          f = {
            id: a.current++,
            market: u.market,
          },
          p = i ? [...d, f] : [l, ...d.filter((e) => e.id !== t), f];
        e
          ? n(p)
          : ((c.current = true),
            o({
              from: u.id,
              deck: p,
            }));
      },
      [u, r, e],
    );
  useEffect(() => {
    p.step !== h.current &&
      ((h.current = p.step), !p.paused && r[1] && m(r[1].id, true));
  }, [p.step, p.paused, m, r]);
  let g = e || !i ? 0 : xm.duration;
  return (
    <div
      ref={p.scopeRef}
      data-widget-motion-scope={true}
      className="relative"
      onMouseLeave={() => s(null)}
      onBlurCapture={(e) => {
        e.currentTarget.contains(e.relatedTarget) || s(null);
      }}
    >
      <div className="isolate grid items-start pt-24 pr-8 pb-2">
        {f.map((a) => {
          let f = t[a.market],
            p = i?.from === a.id,
            h = !r.some((e) => e.id === a.id),
            y = p
              ? 0
              : Math.max(
                  0,
                  d.findIndex((e) => e.id === a.id),
                ),
            x = a.id !== u.id,
            v = x && l === a.id && null === i,
            b = x ? 14 * y : 0;
          return (
            <motion.div
              key={a.id}
              initial={
                !!h &&
                !e && {
                  x: (y + 1) * 10,
                  y: -(16 * (y + 1)),
                  scale: 0.97,
                  opacity: 0,
                }
              }
              animate={{
                x: 10 * y,
                y: -(16 * y),
                scale: p ? 1.04 : 1,
                opacity: p ? [1, 0, 0] : 1,
              }}
              transition={{
                ...xm,
                duration: g,
                ...(p && {
                  opacity: {
                    duration: xm.duration,
                    times: [0, 0.65, 1],
                  },
                }),
                ...(h &&
                  !e && {
                    opacity: {
                      duration: 0.3,
                      delay: 0.15,
                    },
                  }),
              }}
              onAnimationComplete={() => {
                p && (n(i.deck), o(null), (c.current = false));
              }}
              style={{
                zIndex: p ? t.length + 1 : t.length - y,
                willChange: i ? "transform, opacity" : undefined,
              }}
              className="relative min-w-0 rounded-xl [grid-area:1/1]"
            >
              <motion.div
                initial={false}
                animate={{
                  y: v ? -40 : 0,
                }}
                transition={{
                  duration: 0.18 * !e,
                }}
                className="relative"
              >
                <button
                  type="button"
                  aria-label={`Show ${f.label} perpetual`}
                  aria-pressed={a.id === u.id}
                  tabIndex={x ? 0 : -1}
                  onClick={() => m(a.id)}
                  onPointerEnter={(e) => {
                    "touch" !== e.pointerType && s(a.id);
                  }}
                  onPointerLeave={() => s((e) => (e === a.id ? null : e))}
                  onFocus={() => s(a.id)}
                  onBlur={() => s((e) => (e === a.id ? null : e))}
                  style={{
                    bottom: b,
                  }}
                  className={cn(
                    "absolute inset-0 z-elevated rounded-xl focus-visible:outline-2 focus-visible:outline-focus-ring",
                    x && !i ? "cursor-pointer" : "pointer-events-none",
                  )}
                />
                <motion.div
                  initial={false}
                  inert={!!i || x}
                  aria-hidden={x}
                  className="overflow-hidden rounded-xl bg-surface-secondary"
                  animate={{
                    clipPath: `inset(0px 0px ${b}px 0px round 12px)`,
                  }}
                  transition={{
                    ...xm,
                    duration: g,
                  }}
                >
                  <CXh_ market={f} />
                </motion.div>
                <motion.div
                  initial={false}
                  aria-hidden={true}
                  className="pointer-events-none absolute inset-x-0 top-0 rounded-xl ring-[2.5px] ring-border-secondary"
                  animate={{
                    bottom: b,
                  }}
                  transition={{
                    ...xm,
                    duration: g,
                  }}
                />
              </motion.div>
            </motion.div>
          );
        })}
      </div>
    </div>
  );
}
function CXb_({ onReserveHeight }) {
  let t = useCallback(
    (t, r) => {
      let n = r.closest("[data-widget-motion-scope]");
      n && onReserveHeight?.(t + n.offsetHeight - r.offsetHeight);
    },
    [onReserveHeight],
  );
  return (
    <ResearchCard data-widget-motion-scope={true}>
      <CardHeader
        icon={
          <svg
            viewBox="0 0 24 24"
            fill="currentColor"
            className="size-5"
            aria-hidden={true}
          >
            <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.005 4.15H5.059z" />
          </svg>
        }
        title="Recent Posts"
      />
      <div className="-mx-1">
        <CYG_ onMeasure={onReserveHeight ? t : undefined}>
          {SNAPSHOT.posts.map((e) => (
            <article key={e.id} className={WIDGET_ROW}>
              <div className="flex min-w-0 items-center gap-2 px-0.5">
                <RemoteLogo
                  src={e.image}
                  name={e.username}
                  decorative={true}
                  size="lg"
                  shape="bare"
                  className="rounded-[9px] text-[22px] [&>img]:object-cover"
                />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-xs leading-4 font-medium text-text-secondary">
                    {e.name}
                  </span>
                  <span className="truncate text-[11px] leading-4 text-text-tertiary">
                    @{e.username}
                  </span>
                </span>
                <span className="ml-auto shrink-0 self-start text-right text-[11px] leading-4 text-text-tertiary">
                  <time dateTime={e.createdAt}>{e.date}</time>
                </span>
              </div>
              <p className="line-clamp-3 px-0.5 text-[13px] leading-5 break-words whitespace-pre-line text-text-secondary">
                {e.text}
              </p>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-0.5 pt-1 text-[11px] leading-4 text-text-tertiary">
                {[
                  {
                    label: "Likes",
                    Icon: Heart,
                    count: e.likes,
                  },
                  {
                    label: "Replies",
                    Icon: MessageCircle,
                    count: e.replies,
                  },
                  {
                    label: "Reposts",
                    Icon: Repeat2,
                    count: e.reposts,
                  },
                ].map(({ label, Icon, count }) => (
                  <span key={label} className="inline-flex items-center gap-1">
                    <Icon
                      strokeWidth={1.75}
                      className={
                        "Likes" === label
                          ? "size-3.5 text-data-pink"
                          : "size-3.5"
                      }
                      aria-hidden={true}
                    />
                    <span className="sr-only">
                      {label}
                      {": "}
                    </span>
                    <CTP_
                      value={count}
                      format="number"
                      options={{
                        maximumFractionDigits: 1,
                      }}
                    />
                  </span>
                ))}
                <a
                  className="ml-auto shrink-0 text-data-blue hover:underline"
                  aria-label={`View post by ${e.name}`}
                >
                  View post
                </a>
              </div>
            </article>
          ))}
        </CYG_>
      </div>
    </ResearchCard>
  );
}
let xw = SNAPSHOT.prediction.leaders;
let xL = SNAPSHOT.prediction.markets;
let xj = {
  duration: 0.55,
  ease: [0.22, 1, 0.36, 1],
};
let xA = [
  ["oklch(74% 0.17 55)", "oklch(63% 0.23 350)"],
  ["oklch(67% 0.17 245)", "oklch(76% 0.17 160)"],
  ["oklch(66% 0.19 295)", "oklch(73% 0.17 345)"],
  ["oklch(78% 0.17 80)", "oklch(66% 0.21 30)"],
  ["oklch(73% 0.14 195)", "oklch(66% 0.18 255)"],
];
function CXk_({ address }) {
  let [t, r] =
    xA[
      Array.from(address.toLowerCase()).reduce(
        (e, t) => (31 * e + t.charCodeAt(0)) >>> 0,
        0,
      ) % xA.length
    ];
  return (
    <div
      aria-hidden={true}
      className="size-7 shrink-0 rounded-[28%]"
      style={{
        background: `linear-gradient(135deg in oklab, ${t}, ${r})`,
      }}
    />
  );
}
function CXO_() {
  let e = useReducedMotion(),
    t = useRef(null),
    r = useInView(t),
    [n, a] = useState(0),
    i = r && !e;
  useEffect(() => {
    if (!i) return;
    let e = window.setInterval(() => {
      document.hidden || a((e) => e + 1);
    }, 3200);
    return () => window.clearInterval(e);
  }, [i]);
  let o = [0, 1, 2]
    .map((e) => ({
      market: xL[(n + e) % xL.length],
      index: e,
    }))
    .reverse();
  return (
    <span
      ref={t}
      aria-hidden={true}
      className="relative inline-block h-8 w-20 shrink-0"
    >
      <AnimatePresence initial={false}>
        {o.map(({ market, index }) => (
          <motion.span
            key={market.id}
            className="absolute top-0 left-0 flex size-8 items-center justify-center overflow-hidden rounded-[28%] border-[1.5px] border-border-secondary bg-surface-secondary"
            initial={
              !e && {
                opacity: 0,
                x: 72,
                y: 0,
                scale: 0.4,
              }
            }
            animate={{
              opacity: 1,
              x: 24 * index,
              y: 0,
              scale: 1 - 0.08 * index,
            }}
            whileHover={{
              y: -4,
              transition: {
                duration: 0.2 * !e,
              },
            }}
            exit={{
              opacity: 0,
              x: -12,
              y: 0,
              scale: 0.4,
            }}
            transition={{
              duration: 0.65 * !e,
              ease: [0.22, 1, 0.36, 1],
            }}
          >
            <RemoteLogo
              src={market.icon}
              name={market.title}
              shape="square"
              className="size-full rounded-none [&_img]:object-cover"
            />
          </motion.span>
        ))}
      </AnimatePresence>
    </span>
  );
}
function CXS_({ trader, active, onBack }) {
  let n = useReducedMotion();
  return (
    <ResearchCard stack={true} className="h-full min-h-0 bg-transparent ring-0">
      <CardHeader
        className="shrink-0 gap-1.5"
        icon={null}
        title={trader.name}
        caption="Recent trades"
        actions={
          <span
            aria-label="Weekly profit or loss"
            className="text-widget-section font-medium tabular-nums"
            style={signalStyle(trader.pnl)}
          >
            <CTP_ value={trader.pnl} format="usd" signed={true} />
          </span>
        }
      >
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to top traders"
          className="flex h-8 w-5 shrink-0 items-center justify-center bg-transparent text-text-quaternary hover:text-text-secondary focus-visible:outline-2 focus-visible:outline-focus-ring"
        >
          <ChevronLeft className="size-5" aria-hidden={true} />
        </button>
        <CXk_ address={trader.address} />
      </CardHeader>
      <CYX_ className="min-h-0 flex-1 overflow-hidden [mask-image:linear-gradient(to_bottom,transparent,black_20px,black)]">
        <CardList className="border-b-2 border-dotted border-border-secondary">
          {trader.trades.map((e, r) => (
            <motion.div
              key={e.key}
              initial={
                !n && {
                  opacity: 0,
                  y: -10,
                }
              }
              animate={{
                opacity: +!!active,
                y: active ? 0 : -10,
              }}
              transition={{
                duration: 0.5 * !n,
                delay: n || !active ? 0 : 0.15 + 0.04 * Math.min(r, 12),
                ease: "easeOut",
              }}
            >
              <CardRow
                className="gap-2"
                leading={
                  <RemoteLogo src={e.icon} name={e.title} className="size-8" />
                }
                label={e.label}
                meta={e.meta}
                value={<CTP_ value={e.usd} format="usd" />}
                subValue={
                  <span className="text-[10px] font-normal text-text-quaternary">
                    {e.ago}
                  </span>
                }
              />
            </motion.div>
          ))}
        </CardList>
      </CYX_>
    </ResearchCard>
  );
}
function CXM_() {
  let e = useRef(null),
    t = useRef(null),
    r = useRef(null),
    n = useRef(null),
    a = usePreviewVisible(e),
    i = useReducedMotion(),
    [o, l] = useState("leaders"),
    [s, c] = useState({
      hover: false,
      focus: false,
    }),
    [u, d] = useState(null),
    [f, p] = useState(null),
    [h, m] = useState(0),
    g = xw[h % xw.length],
    y = u ?? g,
    x = "trades" === o,
    v = useCallback(() => {
      m((e) => (e + 1) % xw.length);
      l("leaders");
      p(null);
    }, []);
  useEffect(() => {
    let e = n.current;
    if (!e) return;
    n.current = null;
    let a =
      "back" === e
        ? r.current?.querySelector("button")
        : t.current?.querySelector(`[data-leader="${e}"]`);
    a instanceof HTMLElement && a.focus();
  }, [o]);
  useEffect(() => {
    if (!a || i || s.hover || s.focus) return;
    if ("trades" === o) {
      let e = setTimeout(v, 3e3);
      return () => clearTimeout(e);
    }
    let e = [
      setTimeout(() => {
        d(g);
        p("hover");
      }, 650),
      setTimeout(() => p("press"), 1800),
      setTimeout(() => {
        d(g);
        l("trades");
        p(null);
      }, 1950),
    ];
    return () => {
      e.forEach(clearTimeout);
      p(null);
    };
  }, [a, i, s, g, o, v]);
  let b = {
    ...xj,
    duration: i ? 0 : xj.duration,
  };
  return (
    <div
      ref={e}
      className="relative z-elevated overflow-hidden rounded-xl bg-surface-secondary ring-[2.5px] ring-border-secondary"
      onMouseEnter={() =>
        c((e) => ({
          ...e,
          hover: true,
        }))
      }
      onMouseLeave={() =>
        c((e) => ({
          ...e,
          hover: false,
        }))
      }
      onFocusCapture={() =>
        c((e) => ({
          ...e,
          focus: true,
        }))
      }
      onBlurCapture={(e) => {
        e.currentTarget.contains(e.relatedTarget) ||
          c((e) => ({
            ...e,
            focus: false,
          }));
      }}
    >
      <motion.div
        ref={t}
        initial={false}
        animate={{
          x: x ? "-100%" : "0%",
          opacity: +!x,
        }}
        transition={b}
        inert={x}
        aria-hidden={x}
        className={x ? "pointer-events-none" : undefined}
      >
        <ResearchCard
          data-widget-motion-scope={true}
          className="bg-transparent ring-0"
        >
          <CardHeader
            icon={<BrandLogo provider="polymarket" className="size-full" />}
            iconClassName="size-8 overflow-hidden rounded-lg"
            title="Top Traders"
            actions={<CXO_ />}
          />
          <div className="-mx-1 max-h-[280px] overflow-hidden">
            <CYY_ maxHeight={280}>
              <CardList>
                {xw.map((e, t) => {
                  let r;
                  return (
                    <button
                      key={e.address}
                      type="button"
                      data-leader={e.address}
                      onClick={(e) => {
                        0 === e.detail && (n.current = "back");
                        m(t);
                        d(xw[t]);
                        l("trades");
                        p(null);
                      }}
                      aria-label={`View recent trades by ${e.name}`}
                      className={cn(
                        "relative isolate w-full px-2 text-left transition-transform duration-200 before:pointer-events-none before:absolute before:inset-x-0 before:inset-y-0.5 before:-z-10 before:rounded-lg before:transition-colors before:duration-200 before:content-[''] hover:before:bg-text-primary/5 focus-visible:before:bg-text-primary/5 active:scale-[0.98] motion-reduce:transition-none",
                        e.address === g.address &&
                          f &&
                          cn(
                            "before:bg-text-primary/5",
                            "press" === f && "scale-[0.98]",
                          ),
                      )}
                    >
                      <CardRow
                        centered={true}
                        className="gap-2 py-2"
                        leading={<CXk_ address={e.address} />}
                        label={
                          <span className="inline-flex max-w-full items-center gap-1">
                            <span
                              className="truncate font-[450] text-text-primary/85"
                              title={e.name}
                            >
                              {e.name}
                            </span>
                          </span>
                        }
                        value={
                          ((r = e.pnl),
                          `${r >= 0 ? "+" : ""}${formatCompactUsd(r)}`)
                        }
                        valueSignal={e.pnl}
                      />
                    </button>
                  );
                })}
              </CardList>
            </CYY_>
          </div>
        </ResearchCard>
      </motion.div>
      <motion.div
        ref={r}
        initial={false}
        animate={{
          x: x ? "0%" : "100%",
          opacity: +!!x,
        }}
        transition={b}
        inert={!x}
        aria-hidden={!x}
        className={cn("absolute inset-0", !x && "pointer-events-none")}
      >
        <CXS_
          key={y.address}
          trader={y}
          active={x}
          onBack={(e) => {
            0 === e.detail && (n.current = y.address);
            v();
          }}
        />
      </motion.div>
    </div>
  );
}
let xN = [
  {
    title: "Prediction markets",
    icon: Globe,
    description:
      "Follow market odds, trader activity, and positions across events.",
    render: () => <CXM_ />,
  },
  {
    title: "Stocks",
    icon: Coins,
    description: "Explore company performance, earnings, and price history.",
    render: () => (
      <CY3_
        icon={<EquityLogo ticker={SNAPSHOT.stock.symbol} className="size-7" />}
        title={SNAPSHOT.stock.symbol}
        price={SNAPSHOT.stock.price}
        change={SNAPSHOT.stock.change}
        changeLabel={SNAPSHOT.stock.changeLabel}
        charts={SNAPSHOT.stock.charts}
        initialRange="1D"
        stats={[
          {
            label: "Last close",
            value: SNAPSHOT.stock.lastClose,
          },
          {
            label: "Avg volume",
            value: SNAPSHOT.stock.avgVolume,
          },
        ]}
      />
    ),
  },
  {
    title: "Options",
    icon: Receipt,
    description:
      "Explore contracts, trading activity, and unusual options flow.",
    render: () => <CXs_ />,
  },
  {
    title: "Perpetuals",
    icon: RepeatCircle,
    description:
      "Track prices, funding rates, and open interest across markets.",
    render: () => <CXg_ />,
  },
  {
    title: "Sentiment",
    icon: GaugeGlyph,
    description: "Follow changes in market sentiment and trader positioning.",
    render: () => <CY9_ />,
  },
  {
    title: "Social activity",
    icon: Messages,
    description:
      "Follow posts from people and sources relevant to your research.",
    render: (e) => <CXb_ onReserveHeight={e} />,
  },
  {
    title: "Fund flows",
    icon: MoneySend,
    description: "Track money moving into and out of funds over time.",
    render: () => <CYJ_ />,
  },
  {
    title: "Portfolio",
    icon: ChartPie,
    description:
      "Track your holdings, allocation, transactions, and performance.",
    render: () => <CYF_ />,
  },
  {
    title: "News",
    icon: DocumentText,
    description: "Follow headlines and developments across markets and topics.",
    render: () => <CXl_ />,
  },
];
let xT = Math.ceil(xN.length / 3);
let CXP_ = memo(function ({
  widget,
  row,
  open,
  mounted,
  onSelect,
  reserveRowHeight,
}) {
  let CO_ = widget.icon,
    l = useRef(null),
    [s, c] = useState(),
    u = useCallback((e) => {
      let t = l.current;
      if (!t) return;
      let r = getComputedStyle(t);
      c(
        e +
          Number.parseFloat(r.paddingTop) +
          Number.parseFloat(r.paddingBottom),
      );
    }, []),
    d = useMemo(() => widget.render(u), [widget, u]),
    [f, p] = useState(!open);
  useEffect(() => {
    if (open) return void p(false);
    let e = setTimeout(() => p(true), 700);
    return () => clearTimeout(e);
  }, [open]);
  return (
    <article
      data-widget-surface=""
      className="relative isolate flex flex-col rounded-[2px] bg-text-primary/[0.04] p-4 [&_[role=alert]]:hidden"
    >
      <button
        type="button"
        onClick={() => onSelect(row)}
        aria-expanded={open}
        className="flex min-h-16 shrink-0 flex-col items-stretch justify-start gap-1 cursor-pointer text-left rounded-[2px] after:absolute after:inset-0 after:cursor-pointer after:content-[''] focus-visible:outline-none focus-visible:ring-0 focus-visible:after:outline-2 focus-visible:after:outline-focus-ring"
      >
        <span className="flex h-6 items-center text-[15px] leading-none font-medium text-text-primary">
          <span
            aria-hidden={true}
            className={cn(
              "flex h-6 shrink-0 items-center overflow-hidden transition-[width] duration-600 ease-[cubic-bezier(0.22,0.61,0.36,1)] motion-reduce:transition-none",
              open ? "w-7" : "w-0",
            )}
          >
            <CO_
              weight="Filled"
              className={cn(
                "size-4.5 shrink-0 text-grayscale-500 transition-[opacity,scale] duration-600 ease-[cubic-bezier(0.22,0.61,0.36,1)] motion-reduce:transition-none",
                open ? "scale-100 opacity-100" : "scale-75 opacity-0",
              )}
            />
          </span>
          <span className="inline-flex h-full items-center leading-none">
            {widget.title}
          </span>
        </span>
        <span className="block text-[14px] leading-5 text-text-tertiary">
          {widget.description}
        </span>
      </button>
      <div
        className={cn(
          "grid flex-1 transition-[grid-template-rows] duration-600 ease-[cubic-bezier(0.22,0.61,0.36,1)] motion-reduce:transition-none",
          open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
      >
        <div
          className="flex min-h-0 flex-col justify-center overflow-hidden"
          inert={!open}
          aria-hidden={!open}
        >
          <div
            ref={l}
            style={{
              minHeight: reserveRowHeight ? s : undefined,
            }}
            className={cn(
              "rounded-[2px] px-3 py-5 transition-transform duration-500 ease-out motion-reduce:transition-none",
              open ? "translate-y-0" : "translate-y-4",
              f && "[content-visibility:hidden]",
            )}
          >
            {mounted ? (
              <div className="relative z-elevated min-w-0">{d}</div>
            ) : null}
          </div>
        </div>
      </div>
    </article>
  );
});
let x_ = (e) => {
  window.addEventListener("resize", e);
  return () => window.removeEventListener("resize", e);
};
export function SiteWidgets() {
  let e = useRef(null),
    t = useSyncExternalStore(
      x_,
      () => !e.current || "sticky" === getComputedStyle(e.current).position,
      () => true,
    ),
    r = useRef(null),
    n = useRef(null);
  useEffect(() => {
    let r = e.current,
      a = n.current;
    if (!t || !r || !a) return;
    let i = r.offsetWidth,
      o = 0,
      l = () => {
        r.offsetWidth !== i && ((i = r.offsetWidth), (o = 0));
        o = Math.max(o, r.offsetHeight);
        a.style.height = `calc(${o}px + ${(xT - 1) * 45}svh)`;
      };
    l();
    let s = new ResizeObserver(l);
    s.observe(r);
    return () => s.disconnect();
  }, [t]);
  let { row, selectRow } = (function (e, t) {
      let [r, n] = useState(0);
      useEffect(() => {
        let r = e.current,
          a = r?.closest("[data-site-scroller]");
        if (!t || !r) return;
        const target = a ?? window;
        let i = 0,
          o = () => {
            i = 0;
            let e =
              (104 -
                r.getBoundingClientRect().top +
                (a?.getBoundingClientRect().top ?? 0)) /
              ((45 * (a?.clientHeight ?? window.innerHeight)) / 100);
            n((t) =>
              0.58 > Math.abs(e - t)
                ? t
                : Math.min(xT - 1, Math.max(0, Math.round(e))),
            );
          },
          l = () => {
            i || (i = requestAnimationFrame(o));
          };
        o();
        target.addEventListener("scroll", l, {
          passive: true,
        });
        window.addEventListener("resize", l);
        return () => {
          cancelAnimationFrame(i);
          target.removeEventListener("scroll", l);
          window.removeEventListener("resize", l);
        };
      }, [e, t]);
      return {
        row: r,
        selectRow: useCallback(
          (r) => {
            let n = e.current,
              a = n?.closest("[data-site-scroller]");
            t &&
              n &&
              (a ?? window).scrollTo({
                top:
                  (a?.scrollTop ?? window.scrollY) +
                  n.getBoundingClientRect().top -
                  (a?.getBoundingClientRect().top ?? 0) -
                  104 +
                  (r * (a?.clientHeight ?? window.innerHeight) * 45) / 100,
                behavior: window.matchMedia("(prefers-reduced-motion: reduce)")
                  .matches
                  ? "instant"
                  : "smooth",
              });
          },
          [e, t],
        ),
      };
    })(n, t),
    o = (function (e, t) {
      let [r, n] = useState(0),
        a = useNearScroller(e);
      useEffect(() => {
        if (!a || r >= xT) return;
        let e = () => n((e) => Math.min(xT, e + 1));
        if (!("requestIdleCallback" in window)) {
          let t = setTimeout(e, 50);
          return () => clearTimeout(t);
        }
        let t = requestIdleCallback(e, {
          timeout: 400,
        });
        return () => cancelIdleCallback(t);
      }, [a, r]);
      return a ? Math.max(r, t + 1) : 0;
    })(r, t ? row : -1);
  return (
    <section
      data-site-widgets={true}
      ref={r}
      className="mx-auto w-full max-w-[1280px] px-6 pb-16 md:px-10"
    >
      <div
        ref={n}
        className="relative"
        style={
          t
            ? {
                height: `calc(900px + ${(xT - 1) * 45}svh)`,
              }
            : undefined
        }
      >
        <div
          ref={e}
          className="flex flex-col gap-8 md:[@media(min-height:48rem)]:sticky md:[@media(min-height:48rem)]:min-h-[calc(100svh-128px)]"
          style={{
            top: 104,
          }}
        >
          <div className="flex shrink-0 flex-col gap-4">
            <h2 className="text-[32px] leading-[1.15] font-normal tracking-[-0.02em] text-text-primary">
              Follow what matters to you.
            </h2>
            <p className="max-w-[48rem] text-[15px] leading-[1.55] text-text-tertiary">
              Discover a few of the widgets you can use to research markets and
              track your portfolio. Data snapshot from October 8, 2026.
            </p>
          </div>
          <div
            className={cn(
              "grid grid-cols-1 items-stretch gap-4 md:grid-cols-3",
              row >= 0 && "flex-1",
            )}
          >
            {xN.map((e, r) => {
              let n = Math.floor(r / 3);
              return (
                <CXP_
                  key={e.title}
                  widget={e}
                  row={n}
                  onSelect={selectRow}
                  open={!t || n === row}
                  mounted={n < o}
                  reserveRowHeight={t}
                />
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}

/** Standalone widget cards reused by the chat. */
export function StockCard() {
  return (
    <CY3_
      icon={<EquityLogo ticker={SNAPSHOT.stock.symbol} className="size-7" />}
      title={SNAPSHOT.stock.symbol}
      price={SNAPSHOT.stock.price}
      change={SNAPSHOT.stock.change}
      changeLabel={SNAPSHOT.stock.changeLabel}
      charts={SNAPSHOT.stock.charts}
      initialRange="1D"
      stats={[
        { label: "Last close", value: SNAPSHOT.stock.lastClose },
        { label: "Avg volume", value: SNAPSHOT.stock.avgVolume },
      ]}
    />
  );
}
export { CXM_ as TopTradersCard, CXs_ as OptionsFlowCard };
export { CY4_ as RangeTabs };
export { xN as WIDGETS };
