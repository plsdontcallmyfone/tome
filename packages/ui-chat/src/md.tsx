// Minimal markdown for assistant replies: paragraphs, **bold**, bullet and numbered lists, headings, tables.
// Builds React elements (never innerHTML), so model text cannot inject markup.
import React from "react";

function inline(s: string, key: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const re = /\*\*([^*]+)\*\*|`([^`]+)`/g;
  let last = 0, m: RegExpExecArray | null, i = 0;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index));
    out.push(m[1] !== undefined ? <strong key={`${key}b${i++}`}>{m[1]}</strong> : <span key={`${key}c${i++}`} className="num">{m[2]}</span>);
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

export function Md({ text }: { text: string }) {
  const lines = text.split("\n");
  const blocks: React.ReactNode[] = [];
  let i = 0, k = 0;
  while (i < lines.length) {
    const l = lines[i]!;
    if (!l.trim()) { i++; continue; }
    if (/^\|.*\|\s*$/.test(l) && i + 1 < lines.length && /^\|[\s:|-]+\|\s*$/.test(lines[i + 1]!)) {
      const cells = (r: string) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const head = cells(l);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && /^\|.*\|\s*$/.test(lines[i]!)) rows.push(cells(lines[i++]!));
      blocks.push(
        <div key={k++} className="card" style={{ overflowX: "auto" }}>
          <table className="tbl">
            <thead><tr>{head.map((h, j) => <th key={j}>{inline(h, `h${j}`)}</th>)}</tr></thead>
            <tbody>{rows.map((r, ri) => <tr key={ri}>{r.map((c, j) => <td key={j}>{inline(c, `r${ri}${j}`)}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^#{1,4}\s/.test(l)) { blocks.push(<h4 key={k++} style={{ margin: "6px 0 0" }}>{inline(l.replace(/^#+\s/, ""), `t${k}`)}</h4>); i++; continue; }
    if (/^\s*[-*]\s/.test(l)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s/.test(lines[i]!)) items.push(lines[i++]!.replace(/^\s*[-*]\s/, ""));
      blocks.push(<ul key={k++} style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 4 }}>{items.map((t, j) => <li key={j}>{inline(t, `l${k}${j}`)}</li>)}</ul>);
      continue;
    }
    if (/^\s*\d+[.)]\s/.test(l)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s/.test(lines[i]!)) items.push(lines[i++]!.replace(/^\s*\d+[.)]\s/, ""));
      blocks.push(<ol key={k++} style={{ margin: 0, paddingLeft: 20, display: "flex", flexDirection: "column", gap: 4 }}>{items.map((t, j) => <li key={j}>{inline(t, `o${k}${j}`)}</li>)}</ol>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^\s*[-*]\s|^\s*\d+[.)]\s|^#{1,4}\s|^\|/.test(lines[i]!)) para.push(lines[i++]!);
    blocks.push(<p key={k++} style={{ margin: 0 }}>{inline(para.join(" "), `p${k}`)}</p>);
  }
  return <div className="stack" style={{ gap: 10 }}>{blocks}</div>;
}
