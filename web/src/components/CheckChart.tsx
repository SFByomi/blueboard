"use client";

import { axis, baseOption, EChart } from "@/components/EChart";
import type { CheckItem } from "@/lib/check";

/** 시장 점검 카드의 작은 차트 — 선(점선)·막대, 필요하면 오른쪽 축(unit2)과 유지 조건 기준선(marks) */
export function CheckChart({ chart, height = 190 }: { chart: CheckItem["chart"]; height?: number }) {
  const cat = chart.x === "category";
  const two = chart.unit2 != null && chart.lines.some((l) => l.axis === 1);
  const sfx = (u: string) => (u === "$B" ? "B" : u === "$" ? "" : u), pre = (u: string) => (u === "$B" || u === "$" ? "$" : "");
  const fmt = (u: string) => (v: unknown) => (v == null ? "-" : `${pre(u)}${Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 })}${sfx(u)}`);
  const lim = (i: 0 | 1) => (chart.marks ?? []).filter((m) => (m.axis ?? 0) === i).map((m) => m.y);  // 기준선이 축 범위 밖이면 보이도록 넓힘
  const yAxis = (u: string, i: 0 | 1) => ({
    ...(lim(i).length && !chart.lines.some((l) => (l.axis ?? 0) === i && l.kind === "bar") ? { min: (v: { min: number }) => +Math.min(v.min, ...lim(i).map((y) => y - Math.abs(y) * 0.05)).toFixed(2), max: (v: { max: number }) => +Math.max(v.max, ...lim(i).map((y) => y + Math.abs(y) * 0.05)).toFixed(2) } : lim(i).length ? { max: (v: { max: number }) => +Math.max(v.max, ...lim(i).map((y) => y * 1.05)).toFixed(2) } : {}),
    type: "value" as const, scale: !chart.lines.some((l) => (l.axis ?? 0) === i && l.kind === "bar"), ...axis,
    ...(i === 1 ? { splitLine: { show: false } } : {}),
    axisLabel: { ...axis.axisLabel, formatter: u === "$B" ? "{value}" : u === "$" ? "${value}" : `{value}${u}` },
  });
  const mark = (i: 0 | 1) => {
    const ms = (chart.marks ?? []).filter((m) => (m.axis ?? 0) === i);
    return ms.length ? { markLine: { symbol: "none", silent: true, data: ms.map((m) => ({ yAxis: m.y, lineStyle: { color: m.color ?? "#8a90ad", type: "dotted" as const, width: 1.5 }, label: { formatter: m.label, color: m.color ?? "#8a90ad", fontSize: 10, position: (i === 1 ? "insideEndTop" : "insideStartTop") as "insideEndTop" | "insideStartTop" } })) } } : {};
  };
  const firstOf = (i: 0 | 1) => chart.lines.findIndex((l) => (l.axis ?? 0) === i);
  const opt = {
    ...baseOption(),
    grid: { left: 44, right: two ? 40 : 12, top: 14, bottom: 50 },
    xAxis: cat ? { type: "category" as const, data: chart.lines[0].data.map(([d]) => d), ...axis, axisLabel: { ...axis.axisLabel, hideOverlap: true } }
      : { type: "time" as const, ...axis, axisLabel: { ...axis.axisLabel, hideOverlap: true } },
    yAxis: two ? [yAxis(chart.unit, 0), yAxis(chart.unit2!, 1)] : yAxis(chart.unit, 0),
    series: chart.lines.map((l, k) => {
      const ax = two ? (l.axis ?? 0) : 0;
      const common = { name: l.name, yAxisIndex: ax, tooltip: { valueFormatter: fmt(ax === 1 ? chart.unit2! : chart.unit) }, ...(firstOf(ax as 0 | 1) === k ? mark(ax as 0 | 1) : {}) };
      return l.kind === "bar"
        ? { ...common, type: "bar" as const, barMaxWidth: 10, data: cat ? l.data.map(([, v]) => v) : l.data, itemStyle: { color: l.color } }
        : { ...common, type: "line" as const, showSymbol: cat && l.data.length <= 6, connectNulls: cat && l.data.length <= 6, data: cat ? l.data.map(([, v]) => v) : l.data,
            lineStyle: { color: l.color, width: l.dashed ? 1.5 : 2, type: l.dashed ? ("dashed" as const) : ("solid" as const) }, itemStyle: { color: l.color } };
    }),
  };
  return <EChart option={opt} height={height} />;
}
