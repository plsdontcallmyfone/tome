/**
 * Compact chart drawn from precomputed geometry: optional grid, reference
 * line, candles or bars, a line, axis labels and an end dot. The plot
 * stretches horizontally while labels and the dot keep their pixel size.
 */
const UP = "var(--color-graphs-line-green)";
const DOWN = "var(--color-graphs-line-red)";
const AXIS_TEXT = { fontSize: 11, fill: "var(--color-icon-secondary)" };

export function MiniChart({ chart, color, height }) {
  let H = height ?? chart.h,
    k = H / chart.h,
    [n, a, i] = chart.plot,
    o = chart.w - i,
    l = color ?? chart.line?.color ?? UP,
    s = (t) => {
      if (t > n + i)
        return {
          x: "100%",
          dx: t - chart.w,
        };
      let r = (t - n) / i;
      return {
        x: `${100 * r}%`,
        dx: n - r * o,
      };
    };
  return (
    <div
      className="relative w-full"
      style={{
        height: H,
      }}
    >
      <svg
        aria-hidden={true}
        className="absolute top-0 overflow-visible"
        style={{
          left: n,
          width: `calc(100% - ${o}px)`,
          height: H,
        }}
        viewBox={`${n} 0 ${i} ${chart.h}`}
        preserveAspectRatio="none"
      >
        <g className="[&_*]:[vector-effect:non-scaling-stroke]">
          {chart.grid?.y.map((e) => (
            <line
              key={`y${e}`}
              x1={n}
              x2={n + i}
              y1={e}
              y2={e}
              stroke="var(--color-border-secondary)"
              strokeOpacity={0.3}
            />
          ))}
          {chart.grid?.x.map((r) => (
            <line
              key={`x${r}`}
              x1={r}
              x2={r}
              y1={a}
              y2={a + chart.plot[3]}
              stroke="var(--color-border-secondary)"
              strokeOpacity={0.3}
            />
          ))}
          {null != chart.ref ? (
            <line
              x1={n}
              x2={n + i}
              y1={chart.ref}
              y2={chart.ref}
              stroke={l}
              strokeDasharray="4 4"
              strokeOpacity={0.45}
            />
          ) : null}
          {chart.columns?.map((e, r) => (
            <path key={r} d={e.d} fill={e.up ? UP : DOWN} />
          ))}
          {chart.wicks?.map(([e, r, n, a], i) => (
            <line key={i} x1={e} x2={e} y1={r} y2={n} stroke={a ? UP : DOWN} />
          ))}
          {chart.bars?.map(([e, r, n, a, i], o) => (
            <rect
              key={o}
              x={e}
              y={r}
              width={n}
              height={a}
              rx={0.5}
              fill={i ? UP : DOWN}
            />
          ))}
          {chart.line ? (
            <path d={chart.line.d} fill="none" stroke={l} strokeWidth={1.5} />
          ) : null}
        </g>
      </svg>
      <svg
        aria-hidden={true}
        className="absolute inset-0 size-full overflow-visible"
      >
        {chart.xTicks?.map((r) => {
          let n;
          return (
            <text
              key={r.label}
              {...s(r.x)}
              y={chart.xBase * k}
              textAnchor={
                "end" === (n = r.anchor) || "middle" === n ? n : "start"
              }
              {...AXIS_TEXT}
            >
              {r.label}
            </text>
          );
        })}
        {chart.yTicks?.map((e) => (
          <text key={e.label} {...s(e.x)} y={e.y * k} dy="0.355em" {...AXIS_TEXT}>
            {e.label}
          </text>
        ))}
        {chart.dot ? (
          <svg x={s(chart.dot[0]).x} className="overflow-visible">
            <circle
              cx={s(chart.dot[0]).dx}
              cy={chart.dot[1] * k}
              r={6}
              fill="var(--color-surface-secondary)"
            />
            <circle
              cx={s(chart.dot[0]).dx}
              cy={chart.dot[1] * k}
              r={3.5}
              fill={l}
            />
          </svg>
        ) : null}
      </svg>
    </div>
  );
}
