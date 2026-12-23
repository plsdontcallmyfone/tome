/**
 * Number, currency and percent formatting helpers.
 */

function M(a) {
  if (!Number.isFinite(a) || Number.isInteger(a)) return a;
  let e = Number(a.toPrecision(15)),
    n = Number(Math.abs(a).toExponential().split("e")[1]),
    d = Number(Math.abs(e).toExponential().split("e")[1]),
    r = (a) => (a < 6 ? 0 : Math.floor(a / 3));
  return n !== d && (n < 0 || r(n) !== r(d)) ? a : e;
}
function F(a, e, n) {
  let d = (function (a) {
      if (
        ("number" != typeof a &&
          "string" != typeof a &&
          "bigint" != typeof a) ||
        null == a ||
        ("number" == typeof a && !Number.isFinite(a))
      )
        return "—";
      let e = String("number" == typeof a ? M(a) : a).trim(),
        n = /^([+-]?)(\d*)(?:\.(\d*))?e([+-]?\d+)$/i.exec(e);
      if (!n) return e || "—";
      let d = `${n[2]}${n[3] ?? ""}`;
      if (!d) return e;
      let r = n[2].length + Number(n[4]);
      if (!Number.isSafeInteger(r) || Math.abs(r) > 1e4) return e;
      let t =
        r <= 0
          ? `0.${"0".repeat(-r)}${d}`
          : r >= d.length
            ? d.padEnd(r, "0")
            : `${d.slice(0, r)}.${d.slice(r)}`;
      return `${n[1]}${t}`;
    })(a),
    r = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(d);
  if (!r || (!r[2] && !r[3])) return d;
  let [, t, o] = r,
    s = (r[3] ?? "").replace(/0+$/, "");
  s && "currency" === e.style && "USD" === e.currency && (s = s.padEnd(2, "0"));
  let i = getNumberFormatter(
      {
        ...e,
        ...("+" === t
          ? {
              signDisplay: "always",
            }
          : {}),
      },
      n,
    ),
    b = i
      .formatToParts(BigInt(o || "0"))
      .filter((a) => "integer" === a.type || "group" === a.type)
      .map((a) => a.value)
      .join(""),
    c = getNumberFormatter(
      {
        useGrouping: false,
      },
      n,
    ),
    m = c.formatToParts(1.1).find((a) => "decimal" === a.type).value,
    f = Array.from(
      {
        length: 10,
      },
      (a, e) => c.format(e),
    ),
    k = b + (s ? m + s.replace(/\d/g, (a) => f[Number(a)]) : ""),
    l = false;
  return i
    .formatToParts("-" === t ? -1 : 1)
    .map((a) =>
      ["integer", "group", "decimal", "fraction"].includes(a.type)
        ? l
          ? ""
          : ((l = true), k)
        : a.value,
    )
    .join("");
}
function O(a, e = NUMBER_LOCALE) {
  return F(a, {}, e);
}
let NUMBER_LOCALE = "en-US";
let L = new Map();
function getNumberFormatter(a = {}, e = NUMBER_LOCALE) {
  let n = JSON.stringify([
      e,
      Object.entries(a).sort(([a], [e]) => a.localeCompare(e)),
    ]),
    d = L.get(n);
  if (d) return d;
  let r = new Intl.NumberFormat(e, a);
  L.size >= 128 && L.clear();
  L.set(n, r);
  return r;
}
function G(a, e = 0) {
  return a.toFixed(e);
}
let H = {
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
  roundingMode: "trunc",
};
function U(a) {
  return {
    minimumFractionDigits: a,
    maximumFractionDigits: a,
  };
}
function K(a, { digits, signed = false } = {}) {
  let d = digits ?? 2;
  return {
    style: "currency",
    currency: "USD",
    ...U(d),
    ...(2 === d
      ? {
          roundingMode: "trunc",
          cents: true,
        }
      : {}),
    ...(signed
      ? {
          signDisplay: "exceptZero",
        }
      : {}),
  };
}
function z(a, e = {}, n = "compact") {
  "number" == typeof a && (a = M(a));
  let d = "compact" === e.notation,
    { cents, quantityDigits, subscriptBelow, ...s } = e;
  e = {
    ...s,
    notation: "standard",
  };
  let i = Math.abs(Number(a));
  if (cents && i > 0 && i < 0.01) {
    var b, c;
    let n, d, r, t;
    b = a;
    c = e;
    d =
      (n = 0 > Number(b)) && "never" !== c.signDisplay
        ? "-"
        : !n && ["always", "exceptZero"].includes(String(c.signDisplay))
          ? "+"
          : "";
    r = getNumberFormatter({
      ...c,
      signDisplay: "never",
    }).format(0.01);
    t = {
      ...c,
      notation: "standard",
    };
    return {
      text: `${d}<${r}`,
      exact: String(b).trim(),
      value: Number(b),
      format: t,
      suffix: "",
      static: true,
      compact: false,
    };
  }
  let m =
      i > 0 &&
      i <
        (subscriptBelow ??
          (undefined === quantityDigits ? 0 : 10 ** -quantityDigits)),
    f =
      ("detailed" === n && !m) ||
      "percent" === e.style ||
      (cents && i < 1) ||
      (undefined !== quantityDigits && i < 1 && i >= 10 ** -quantityDigits)
        ? null
        : (function (a) {
            let e = String("number" == typeof a ? M(a) : a).trim(),
              n = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(e);
            if (!n || !(n[2] || n[3])) return null;
            let d = `${n[2]}${n[3] ?? ""}`,
              r = d.search(/[1-9]/);
            if (r < 0) return null;
            let t = n[2].length - r - 1 + Number(n[4] ?? 0);
            if (!Number.isSafeInteger(t) || (t >= 0 && t < 6)) return null;
            let o = d.slice(r),
              s = "-" === n[1];
            if (t >= -3 && t < 0) {
              let a = `${"0".repeat(-t - 1)}${o}`
                  .slice(0, 4)
                  .replace(/0+$/, ""),
                e = `0.${a}`;
              return {
                text: e,
                negative: s,
                value: Number(e),
                digits: a.length,
                suffix: "",
                static: false,
              };
            }
            if (t < -3) {
              let a = o.slice(0, 2).replace(/0+$/, ""),
                e = -t - 1;
              return {
                text: `0.0${String(e).replace(/\d/g, (a) => "₀₁₂₃₄₅₆₇₈₉"[Number(a)])}${a}`,
                negative: s,
                value: Number(`0.${a}e${t + 1}`),
                digits: e + a.length,
                suffix: "",
                static: true,
              };
            }
            let i = Math.floor(t / 3),
              b = i > 4,
              c = b ? 1 : t - 3 * i + 1,
              m = o.slice(0, c + 2).padEnd(c + 2, "0"),
              f = `${m.slice(0, c)}.${m.slice(c)}`,
              k = b ? `e${t}` : ["M", "B", "T"][i - 2];
            return {
              text: f + k,
              negative: s,
              value: Number(f),
              digits: 2,
              suffix: k,
              static: false,
            };
          })(a),
    k = String(a).trim();
  if (!f) {
    let r = "bigint" == typeof a ? a : Number(a),
      o = Math.min(6, Math.floor(Math.log10(Math.abs(Number(r)))) + 1);
    if ("compact" === n && "percent" !== e.style && o >= 4)
      if (d) {
        let { minimumSignificantDigits, maximumSignificantDigits, ...d } = e;
        e = {
          ...d,
          minimumFractionDigits: 0,
          maximumFractionDigits: 0,
        };
      } else if (undefined !== e.maximumSignificantDigits)
        e = {
          ...e,
          maximumSignificantDigits: Math.min(
            Math.max(e.maximumSignificantDigits, o),
            o + 2,
          ),
        };
      else {
        let a = quantityDigits ?? e.maximumFractionDigits ?? 2;
        e = {
          ...e,
          maximumFractionDigits: a,
          minimumFractionDigits: Math.min(e.minimumFractionDigits ?? 0, a),
        };
      }
    let s = getNumberFormatter(e),
      i = Object.is(r, -0) ? 0 : r,
      b = "bigint" == typeof r || Number.isFinite(r),
      c = "string" == typeof a && 0 !== r ? k : i,
      m =
        "compact" === n &&
        "percent" !== e.style &&
        b &&
        Math.abs(Number(a)) >= 999999 &&
        1e6 >= Math.abs(Number(a)) &&
        Number(
          s
            .formatToParts(c)
            .filter((a) => "integer" === a.type)
            .map((a) => a.value)
            .join(""),
        ) >= 1e6,
      f = m
        ? {
            ...e,
            roundingMode: "trunc",
          }
        : e;
    m && (s = getNumberFormatter(f));
    let l =
        "detailed" === n &&
        "percent" !== e.style &&
        b &&
        /[1-9]/.test(k.split(/[eE]/)[0]) &&
        s
          .formatToParts(c)
          .filter((a) => "integer" === a.type || "fraction" === a.type)
          .every((a) => !/[1-9]/.test(a.value)),
      h = l ? F(a, e, NUMBER_LOCALE) : b ? s.format(c) : "—",
      u = b ? s.format(i) : "—";
    return {
      text: h,
      exact: k,
      value: Object.is(Number(a), -0) ? 0 : Number(a),
      format: f,
      suffix: "",
      static: l || !Number.isFinite(Number(a)) || h !== u,
      compact: false,
    };
  }
  let l =
    e.minimumFractionDigits ??
    2 * ("currency" === e.style && "USD" === e.currency);
  if (!f.static && f.suffix && 0 === e.minimumFractionDigits) {
    let a = f.text
      .slice(0, -f.suffix.length)
      .replace(/0+$/, "")
      .replace(/\.$/, "");
    f.text = a + f.suffix;
    f.digits = a.split(".")[1]?.length ?? 0;
  }
  if (!f.static && f.digits < l) {
    let a = f.suffix ? f.text.slice(0, -f.suffix.length) : f.text;
    f.text =
      a + (0 === f.digits ? "." : "") + "0".repeat(l - f.digits) + f.suffix;
    f.digits = l;
  }
  let h = false,
    u = getNumberFormatter({
      ...e,
      notation: "standard",
    })
      .formatToParts(f.negative ? -1 : 1)
      .map((a) =>
        ["integer", "group", "decimal", "fraction"].includes(a.type)
          ? h
            ? ""
            : ((h = true), f.text)
          : a.value,
      )
      .join(""),
    { minimumSignificantDigits, maximumSignificantDigits, ...x } = e;
  return {
    text: u,
    exact: k,
    value: (f.negative ? -1 : 1) * f.value,
    format: {
      ...x,
      ...U(Math.min(f.digits, 20)),
      notation: "standard",
    },
    suffix: f.suffix,
    static: f.static,
    compact: true,
  };
}
function W(a, e = {}) {
  return z(a, e).text;
}
function q(a, { signed = false, digits, notation } = {}) {
  return W(a, {
    ...(undefined === digits
      ? K(Number(a), {
          signed,
        })
      : {
          style: "currency",
          currency: "USD",
          ...U(digits),
          ...(signed
            ? {
                signDisplay: "always",
              }
            : {}),
        }),
    ...(notation
      ? {
          notation,
        }
      : {}),
  });
}
let j = (a) => {
  let e = Math.abs(a);
  if (e >= 1 || 0 === a) return 2;
  if (e >= 0.01) return 4;
  let n = e.toPrecision(2);
  return n.includes("e")
    ? Math.min(20, 1 - Math.floor(Math.log10(e)))
    : (n.split(".")[1]?.length ?? 0);
};
export function amountValuePresentation(
  a,
  {
    format = "number",
    mode = "compact",
    digits,
    signed = false,
    options,
    price,
  } = {},
) {
  var s, i;
  let b,
    c,
    m,
    f =
      null != a &&
      /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(String(a).trim()),
    k = {
      ...("usd" === format
        ? {
            ...K(Number(a), {
              digits,
              signed,
            }),
          }
        : "price" === format
          ? {
              ...(undefined === digits
                ? {
                    ...(function (a, { signed: e = false } = {}) {
                      return {
                        style: "currency",
                        currency: "USD",
                        ...U(Number.isFinite(a) ? j(a) : 2),
                        ...(e
                          ? {
                              signDisplay: "always",
                            }
                          : {}),
                      };
                    })(Number(a), {
                      signed,
                    }),
                    ...("compact" === mode
                      ? {
                          notation: "compact",
                        }
                      : {}),
                  }
                : K(Number(a), {
                    digits,
                    signed,
                  })),
              ...("detailed" === mode && undefined === digits
                ? {
                    minimumFractionDigits: 2,
                  }
                : {}),
            }
          : "detailed" === mode
            ? {
                maximumFractionDigits: Math.max(
                  8,
                  Number.isFinite(Number(a)) ? j(Number(a)) : 8,
                ),
              }
            : "quantity" === format
              ? ((c = Math.abs(Number(price))),
                null ===
                (m =
                  null == price || !Number.isFinite(c) || 0 === c
                    ? null
                    : Math.min(8, Math.max(2, Math.ceil(Math.log10(c)))))
                  ? H
                  : {
                      ...H,
                      maximumFractionDigits: m,
                      quantityDigits: m,
                    })
              : {}),
      ...("usd" !== format && "price" !== format && undefined !== digits
        ? U(digits)
        : {}),
      ...(signed
        ? {
            signDisplay: "exceptZero",
          }
        : {}),
      ...options,
    },
    l =
      undefined !== digits ||
      options?.minimumFractionDigits !== undefined ||
      options?.maximumFractionDigits !== undefined;
  "quantity" === format &&
    l &&
    ((k.maximumFractionDigits = Math.max(
      k.maximumFractionDigits ?? 0,
      options?.minimumFractionDigits ?? 0,
    )),
    (k.quantityDigits = options?.quantityDigits ?? k.maximumFractionDigits));
  let h = z(
      f && null != a ? a : NaN,
      k,
      1 > Math.abs(Number(a)) &&
        (l ||
          options?.maximumSignificantDigits !== undefined ||
          options?.minimumSignificantDigits !== undefined)
        ? "detailed"
        : mode,
    ),
    u = f
      ? "currency" === k.style
        ? (function (a, e = "USD", n = NUMBER_LOCALE) {
            return F(
              a,
              {
                style: "currency",
                currency: e,
                currencyDisplay: "narrowSymbol",
              },
              n,
            );
          })("bigint" == typeof a ? String(a) : a, k.currency)
        : O(a)
      : "—";
  if (f && "percent" === k.style) {
    let [e, n = "0"] = String("number" == typeof a ? M(a) : a)
      .trim()
      .toLowerCase()
      .split("e");
    u = `${O(`${e}e${Number(n) + 2}`).replace(/^([+-]?)0+(?=\d)/, "$1")}%`;
  }
  !f ||
    u.startsWith("-") ||
    u.startsWith("+") ||
    ("always" !== k.signDisplay &&
      ("exceptZero" !== k.signDisplay || 0 === Number(a))) ||
    (u = `+${u}`);
  return {
    ...h,
    exact: u,
    valid: f,
    hasHiddenPrecision:
      f &&
      ((s = h.text),
      (i = u),
      (b = (a) =>
        a
          .replace(/[,+\s]/g, "")
          .replace(/−/g, "-")
          .replace(/\d+(?:\.\d+)?/g, (a) => {
            let [e, n = ""] = a.split("."),
              d = n.replace(/0+$/, "");
            return `${e.replace(/^0+(?=\d)/, "")}${d ? `.${d}` : ""}`;
          }))(s) !== b(i)),
  };
}
export const formatChartAxisValue = (a, e, n = 2) => {
  if ("currency" === e)
    return q(a, {
      digits: n,
    }).replace(/\.(\d*?[1-9])?0+(?=[MBT]|e\d+$|$)/, (a, e) =>
      e ? `.${e}` : "",
    );
  let d = a % 1 == 0 ? a.toString() : G(a, n);
  return `${d}%`;
};
export function formatCompactUsd(a, e = 2) {
  return null == a
    ? "—"
    : q(a, {
        digits: e,
        notation: "compact",
      });
}
export function formatReturnPercent(a, { preserveSmallChanges = false } = {}) {
  if (!Number.isFinite(a)) return "—";
  let n = Math.abs(a),
    d =
      preserveSmallChanges && n > 0 && n < 0.005
        ? W(n, {
            maximumSignificantDigits: 2,
          })
        : getNumberFormatter(U(2)).format("number" == typeof n ? M(n) : n);
  return /[1-9]/.test(d) ? `${a < 0 ? "-" : "+"}${d}%` : `${d}%`;
}
export { NUMBER_LOCALE, getNumberFormatter };
