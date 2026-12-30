"use client";
import * as React from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis } from "recharts";
import { cellText, unwrap } from "@/lib/cells";
import type { QueryResult } from "@/lib/types";
import { fmtNum } from "@/lib/utils";

export type ChartType = "bar" | "line" | "area" | "pie" | "scatter" | "card" | "histogram";
export interface VizConfig {
  type: ChartType;
  source:
    | { kind: "table"; ref: { name: string; schema?: string; database?: string }; x: string; y?: string; agg: "count" | "sum" | "avg" | "min" | "max" | "none"; bucket: "none" | "day" | "month" | "year"; limit: number }
    | { kind: "query"; statement: string; database?: string };
  /** Column names in the result to use (query sources). */
  xCol?: string;
  yCol?: string;
}

export const PALETTE = ["#0e9a72", "#d08a2e", "#4a7fc4", "#c25a72", "#8b7cc4", "#6aa34a", "#9a9888", "#c46a3a"];
const AXIS = { fontSize: 11, fill: "var(--muted)" };
const TIP = { contentStyle: { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 6, fontSize: 12, color: "var(--fg)" }, cursor: { fill: "var(--surface-2)" } };

export interface Point { x: string | number; y: number; label?: string }

export function toSeries(result: QueryResult, xCol: string | undefined, yCol: string | undefined): Point[] {
  const xi = Math.max(0, result.columns.findIndex((c) => c.name === (xCol ?? "x")));
  const yi = result.columns.findIndex((c) => c.name === (yCol ?? "y"));
  return result.rows.map((r) => {
    const x = unwrap(r[xi]);
    const yv = yi >= 0 ? unwrap(r[yi]) : 1;
    return { x: typeof x === "number" ? x : cellText(x).replace(/T00:00:00(\.000)?Z$/, ""), y: Number(yv) };
  }).filter((p) => Number.isFinite(p.y));
}

export function suggestTypes(result: QueryResult | null, xCol?: string, yCol?: string): ChartType[] {
  if (!result || !result.rows.length) return [];
  const xc = result.columns.find((c) => c.name === (xCol ?? "x"));
  const yc = result.columns.find((c) => c.name === (yCol ?? "y"));
  const pts = toSeries(result, xCol, yCol);
  const distinct = new Set(pts.map((p) => p.x)).size;
  const isTime = xc && ["date", "datetime"].includes(xc.kind) || (pts.length > 0 && pts.every((p) => /^\d{4}-\d{2}(-\d{2})?/.test(String(p.x))));
  const out: ChartType[] = [];
  if (!yc) return ["histogram", "card"];
  if (result.rows.length === 1) return ["card", "bar"];
  if (isTime) out.push("line", "area", "bar");
  else if (xc && ["integer", "number"].includes(xc.kind) && distinct > 12) out.push("scatter", "line");
  else {
    out.push("bar");
    if (distinct <= 8) out.push("pie");
    out.push("line");
  }
  return [...new Set(out)];
}

function histogram(points: Point[], bins = 10): { x: string; y: number }[] {
  const v = points.map((p) => Number(p.x)).filter(Number.isFinite);
  if (!v.length) return [];
  const min = Math.min(...v), max = Math.max(...v);
  const w = (max - min) / bins || 1;
  const counts = Array(bins).fill(0) as number[];
  for (const n of v) counts[Math.min(bins - 1, Math.floor((n - min) / w))]++;
  return counts.map((c, i) => ({ x: `${fmtNum(Math.round((min + i * w) * 100) / 100)}`, y: c }));
}

export function ChartView({ type, points, height = 260, yLabel }: { type: ChartType; points: Point[]; height?: number | string; yLabel?: string }) {
  if (!points.length) return <div className="flex h-full min-h-24 items-center justify-center text-[13px] text-muted">No data to chart.</div>;
  const common = { data: points, margin: { top: 8, right: 12, bottom: 4, left: 0 } };
  const grid = <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />;
  const xa = <XAxis dataKey="x" tick={AXIS} axisLine={{ stroke: "var(--border)" }} tickLine={false} minTickGap={24} />;
  const ya = <YAxis tick={AXIS} axisLine={false} tickLine={false} width={48} tickFormatter={(v) => (Math.abs(v) >= 1000 ? `${Math.round(v / 100) / 10}k` : String(v))} />;
  const tip = <Tooltip {...TIP} formatter={(v) => [fmtNum(Number(v)), yLabel ?? "value"]} />;
  let chart: React.ReactElement;
  switch (type) {
    case "card": {
      const total = points.reduce((a, p) => a + p.y, 0);
      const v = points.length === 1 ? points[0].y : total;
      return <div className="flex h-full min-h-24 flex-col items-center justify-center"><div className="mono text-4xl font-semibold tracking-tight">{fmtNum(Math.round(v * 100) / 100)}</div><div className="mt-1 text-xs text-muted">{points.length === 1 ? yLabel ?? String(points[0].x) : `${yLabel ?? "total"} across ${points.length} groups`}</div></div>;
    }
    case "bar": chart = <BarChart {...common}>{grid}{xa}{ya}{tip}<Bar dataKey="y" fill={PALETTE[0]} radius={[2, 2, 0, 0]} maxBarSize={48} isAnimationActive={false} /></BarChart>; break;
    case "line": chart = <LineChart {...common}>{grid}{xa}{ya}{tip}<Line dataKey="y" stroke={PALETTE[0]} strokeWidth={2} dot={points.length < 40} isAnimationActive={false} /></LineChart>; break;
    case "area": chart = <AreaChart {...common}>{grid}{xa}{ya}{tip}<Area dataKey="y" stroke={PALETTE[0]} fill={PALETTE[0]} fillOpacity={0.18} strokeWidth={2} isAnimationActive={false} /></AreaChart>; break;
    case "histogram": chart = <BarChart data={histogram(points)} margin={common.margin}>{grid}{xa}{ya}{tip}<Bar dataKey="y" fill={PALETTE[2]} barSize={999} maxBarSize={60} isAnimationActive={false} /></BarChart>; break;
    case "scatter": chart = <ScatterChart margin={common.margin}>{grid}<XAxis dataKey="x" type="number" tick={AXIS} axisLine={{ stroke: "var(--border)" }} tickLine={false} name="x" /><YAxis dataKey="y" type="number" tick={AXIS} axisLine={false} tickLine={false} width={48} name="y" /><Tooltip {...TIP} cursor={{ strokeDasharray: "3 3" }} /><Scatter data={points.map((p) => ({ x: Number(p.x), y: p.y })).filter((p) => Number.isFinite(p.x))} fill={PALETTE[0]} fillOpacity={0.7} isAnimationActive={false} /></ScatterChart>; break;
    case "pie": {
      const top = [...points].sort((a, b) => b.y - a.y).slice(0, 10);
      chart = <PieChart><Tooltip {...TIP} formatter={(v) => [fmtNum(Number(v)), yLabel ?? "value"]} /><Pie data={top} dataKey="y" nameKey="x" innerRadius="48%" outerRadius="78%" paddingAngle={1} stroke="var(--surface)" isAnimationActive={false} label={({ name }) => String(name).slice(0, 12)}>{top.map((_, i) => <Cell key={i} fill={PALETTE[i % PALETTE.length]} />)}</Pie></PieChart>;
      break;
    }
  }
  return <div style={{ height }} className="w-full"><ResponsiveContainer width="100%" height="100%">{chart}</ResponsiveContainer></div>;
}
