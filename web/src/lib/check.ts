import type { DcRow, GpuDay, InflationRow, MacroObs, NvdaQ, Obs } from "@/lib/queries";

/** 시장 점검 탭 — 다섯 가지 조건을 공개 데이터와 고정 규칙으로 판정. 규칙은 이 파일의 상수가 전부(화면 ⓘ에 그대로 적음) */
export type Status = "good" | "neutral" | "bad";
export type Line = { name: string; color: string; data: [string, number | null][]; kind?: "line" | "bar"; axis?: 0 | 1; dashed?: boolean };
export type CheckItem = {
  id: string; title: string; question: string; status: Status; label: string; headline: string; asof: string;
  facts: [string, string][]; rule: string; note?: string; href: string; hrefLabel: string; ext?: boolean;  // ext = 바깥 사이트 링크
  chart: { x: "time" | "category"; lines: Line[]; unit: string; unit2?: string; marks?: { y: number; label: string; axis?: 0 | 1; color?: string }[] };  // marks = 유지 조건 기준선
};
export type BigtechRow = { ticker: string; q_end: string; cal_q: string; oi: number | null; ocf: number; capex: number; fcf: number; raised: number | null };

type Pt = [string, number];
const C = { a: "#3b82f6", b: "#d95926", c: "#8a90ad", d: "#22c55e", e: "#f59e0b" };
const by = (rows: MacroObs[], sid: string): Pt[] => rows.filter((r) => r.series === sid).map((r) => [r.date, r.value]);
/** daysAgo일 전(또는 그 직전 관측) 값 */
const ago = (s: Pt[], days: number) => {
  if (!s.length) return null;
  const t = Date.parse(s.at(-1)![0]) - days * 864e5;
  for (let i = s.length - 1; i >= 0; i--) if (Date.parse(s[i][0]) <= t) return s[i][1];
  return null;
};
const avg = (s: Pt[], n: number) => (s.length ? s.slice(-n).reduce((a, [, v]) => a + v, 0) / Math.min(n, s.length) : null);
const since = (s: Pt[], days: number): Pt[] => (s.length ? s.filter(([d]) => Date.parse(d) >= Date.parse(s.at(-1)![0]) - days * 864e5) : []);
const sgn = (v: number, d = 1, unit = "") => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(d)}${unit}`;
const bp = (v: number | null) => (v == null ? "-" : `${v >= 0 ? "+" : "−"}${Math.abs(Math.round(v * 100))}bp`);
const usdB = (v: number) => `${v < 0 ? "−" : ""}$${Math.abs(v) >= 1000 ? `${(Math.abs(v) / 1000).toFixed(2)}T` : `${Math.abs(v).toFixed(0)}B`}`;

// ── 1. 10년물 금리
export const R10 = { calm13w: 0.10, calmMa: 0.05, rise13w: 0.25 };
export function check10y(rates: MacroObs[]): CheckItem | null {
  const s = by(rates, "DGS10");
  if (s.length < 100) return null;
  const last = s.at(-1)![1], w4 = ago(s, 28), w13 = ago(s, 91), ma = avg(s, 50)!;
  const d4 = w4 == null ? null : last - w4, d13 = w13 == null ? null : last - w13;
  const status: Status = d13 != null && d13 <= R10.calm13w && last <= ma + R10.calmMa ? "good" : d13 != null && d13 >= R10.rise13w && last > ma ? "bad" : "neutral";
  const year = since(s, 370);
  const maLine: [string, number | null][] = year.map(([d], i) => {
    const k = s.length - year.length + i;
    return [d, k >= 49 ? +(s.slice(k - 49, k + 1).reduce((a, [, v]) => a + v, 0) / 50).toFixed(3) : null];
  });
  return {
    id: "rates", title: "미국 10년물 금리", question: "추세적으로 안정됐나", status, label: status === "good" ? "안정" : status === "bad" ? "상승 중" : "방향 불분명",
    headline: `${last.toFixed(2)}%`, asof: s.at(-1)![0],
    facts: [["4주", bp(d4)], ["13주", bp(d13)], ["50일 평균", `${ma.toFixed(2)}%`]],
    rule: `안정 = 13주 변화가 +${R10.calm13w * 100}bp 이하이고 50일 평균(+${R10.calmMa * 100}bp) 아래 · 상승 중 = 13주 +${R10.rise13w * 100}bp 이상이고 50일 평균 위 · 그 사이는 방향 불분명. 미 재무부 일별 수익률(FRED DGS10).`,
    href: "/macro#rates", hrefLabel: "매크로 · 금리",
    chart: { x: "time", unit: "%", lines: [{ name: "10년물", color: C.a, data: year }, { name: "50일 평균", color: C.c, data: maLine, dashed: true }] },
  };
}

// ── 2. 근원물가
export const RCPI = { gap: 0.3 };
const nextMonth = (m: string) => { const [y, mo] = m.split("-").map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`; };
/** 전월비 → n개월 연율(%) — 달이 연속일 때만 (2025년 10·11월처럼 빠진 달이 끼면 null) */
function annualized(mom: Pt[], n: number): [string, number | null][] {
  return mom.map(([m], i) => {
    if (i < n - 1) return [m, null];
    const w = mom.slice(i - n + 1, i + 1);
    for (let k = 1; k < w.length; k++) if (nextMonth(w[k - 1][0]) !== w[k][0]) return [m, null];
    return [m, +((w.reduce((a, [, v]) => a * (1 + v), 1) ** (12 / n) - 1) * 100).toFixed(2)];
  });
}
export function checkCore(infl: InflationRow[]): CheckItem | null {
  const pick = (measure: string, kind: string): Pt[] => infl.filter((r) => r.measure === measure && r.basis === "core" && r.kind === kind).map((r) => [r.month, r.total]);
  const mom = pick("CPI", "mom"), yoy = pick("CPI", "yoy"), pce = pick("PCE", "mom");
  if (mom.length < 12) return null;
  const a3 = annualized(mom, 3), a6 = annualized(mom, 6), p3 = annualized(pce, 3);
  const v3 = a3.at(-1)![1], v6 = a6.at(-1)![1], month = mom.at(-1)![0], y = yoy.at(-1);
  if (v3 == null) return null;
  const gap = v6 == null ? null : v3 - v6;
  const status: Status = gap == null ? "neutral" : gap >= RCPI.gap ? "bad" : gap <= -RCPI.gap ? "good" : "neutral";
  const from = a3.length > 36 ? a3[a3.length - 36][0] : a3[0][0];
  const pv = p3.at(-1);
  return {
    id: "core", title: "근원물가", question: "다시 오르고 있나", status, label: status === "bad" ? "재상승" : status === "good" ? "둔화" : "횡보",
    headline: `${v3.toFixed(1)}%`, asof: `${month.slice(0, 4)}년 ${+month.slice(5)}월분`,
    facts: [["근원 CPI 3개월 연율", `${v3.toFixed(1)}%`], ["6개월 연율", v6 == null ? "-" : `${v6.toFixed(1)}%`], [`전년비(${y ? +y[0].slice(5) : "-"}월)`, y ? `${(y[1] * 100).toFixed(1)}%` : "-"],
      ...(pv && pv[1] != null ? [[`근원 PCE 3개월 연율(${+pv[0].slice(5)}월)`, `${pv[1].toFixed(1)}%`] as [string, string]] : [])],
    rule: `재상승 = 근원 CPI 3개월 연율이 6개월 연율보다 ${RCPI.gap}%p 이상 높음 · 둔화 = ${RCPI.gap}%p 이상 낮음 · 그 사이는 횡보. 연율 = 계절조정 전월비를 3(6)개월 곱해 1년으로 환산. 2025년 10월 CPI가 발표되지 않아 그 앞뒤 달은 비어 있고, 2026년 10월 전년비는 계산할 수 없음.`,
    href: "/macro#inflation", hrefLabel: "매크로 · 물가 기여도",
    chart: { x: "category", unit: "%", lines: [
      { name: "근원 CPI 3개월 연율", color: C.b, data: a3.filter(([m]) => m >= from) },
      { name: "6개월 연율", color: C.c, data: a6.filter(([m]) => m >= from), dashed: true },
      { name: "전년비", color: C.a, data: a3.filter(([m]) => m >= from).map(([m]) => { const r = yoy.find(([d]) => d === m); return [m, r ? +(r[1] * 100).toFixed(2) : null]; }) },
    ] },
  };
}

// ── 3. 유동성
export function checkLiquidity(macro: MacroObs[]): CheckItem | null {
  const s = by(macro, "NETLIQ"), res = by(macro, "WRESBAL"), tga = by(macro, "WTREGEN");
  if (s.length < 30) return null;
  const last = s.at(-1)![1], w4 = ago(s, 28), w13 = ago(s, 91);
  const d4 = w4 == null ? null : last - w4, d13 = w13 == null ? null : last - w13;
  const status: Status = d4 != null && d13 != null && d4 > 0 && d13 > 0 ? "good" : d4 != null && d13 != null && d4 < 0 && d13 < 0 ? "bad" : "neutral";
  const r13 = res.length ? res.at(-1)![1] - (ago(res, 91) ?? res.at(-1)![1]) : null, t13 = tga.length ? tga.at(-1)![1] - (ago(tga, 91) ?? tga.at(-1)![1]) : null;
  return {
    id: "liquidity", title: "금융시장 유동성", question: "늘고 있나", status, label: status === "good" ? "개선" : status === "bad" ? "축소" : "엇갈림",
    headline: usdB(last), asof: s.at(-1)![0],
    facts: [["순유동성 4주", d4 == null ? "-" : sgn(d4, 0, "B")], ["13주", d13 == null ? "-" : sgn(d13, 0, "B")], ["지급준비금 13주", r13 == null ? "-" : sgn(r13, 0, "B")], ["TGA 13주", t13 == null ? "-" : sgn(t13, 0, "B")]],
    rule: "개선 = 순유동성이 4주 전·13주 전보다 모두 늘어남 · 축소 = 모두 줄어듦 · 그 밖은 엇갈림. 순유동성 = 연준 총자산 − 재무부 계좌(TGA) − 역레포(주간, 십억 달러). TGA가 늘면 시중에서 돈이 빠지고, 지급준비금은 은행 시스템에 남은 돈.",
    href: "/macro#liquidity", hrefLabel: "매크로 · 유동성",
    chart: { x: "time", unit: "$B", lines: [{ name: "순유동성", color: C.a, data: since(s, 740) }] },
  };
}

// ── 4. AI 투자 기업(빅테크 5곳) 이익·현금흐름
export const BIGTECH = ["MSFT", "GOOGL", "AMZN", "META", "ORCL"];
const BIG_KO: Record<string, string> = { MSFT: "마이크로소프트", GOOGL: "알파벳", AMZN: "아마존", META: "메타", ORCL: "오라클" };
export function checkBigtech(rows: BigtechRow[]): (CheckItem & { table: { name: string; q: string; oi: number | null; ocf: number; capex: number; fcf: number }[] }) | null {
  const qs = [...new Set(rows.map((r) => r.cal_q))].sort();
  const full = qs.filter((q) => BIGTECH.every((t) => rows.some((r) => r.cal_q === q && r.ticker === t)));
  if (full.length < 6) return null;
  const sum = (q: string, k: "oi" | "ocf" | "capex" | "fcf") => rows.filter((r) => r.cal_q === q && BIGTECH.includes(r.ticker)).reduce((a, r) => a + (r[k] ?? 0), 0) / 1e9;
  const q = full.at(-1)!, prev = `${+q.slice(0, 4) - 1}${q.slice(4)}`;
  if (!full.includes(prev)) return null;
  const g = (k: "oi" | "ocf" | "capex") => sum(q, k) / sum(prev, k) - 1;
  const fcf = sum(q, "fcf"), fcf0 = sum(prev, "fcf"), oiG = g("oi"), ocfG = g("ocf"), capG = g("capex");
  const status: Status = oiG > 0 && fcf > fcf0 ? "good" : fcf < fcf0 && (oiG <= 0 || fcf < 0) ? "bad" : "neutral";
  const qLab = (x: string) => `${x.slice(2, 4)}.${x.slice(5)}Q`;
  const show = full.slice(-12);
  return {
    id: "bigtech", title: "AI 투자 기업의 이익·현금흐름", question: "좋아지고 있나", status,
    label: status === "good" ? "개선" : status === "bad" ? "현금흐름 악화" : oiG > 0 ? "이익 증가·현금 감소" : "엇갈림",
    headline: `FCF ${usdB(fcf)}`, asof: `${q.slice(0, 4)}년 ${q.slice(5)}분기 · 5곳 합산`,
    facts: [["영업이익 전년비", sgn(oiG * 100, 0, "%")], ["영업현금흐름", sgn(ocfG * 100, 0, "%")], ["설비투자", sgn(capG * 100, 0, "%")], ["FCF 1년 전", usdB(fcf0)], ["설비투자 ÷ 영업현금흐름", `${((sum(q, "capex") / sum(q, "ocf")) * 100).toFixed(0)}%`]],
    rule: "개선 = 영업이익이 1년 전보다 늘고 FCF도 1년 전보다 큼 · 현금흐름 악화 = FCF가 1년 전보다 줄었는데 영업이익이 줄었거나 FCF가 마이너스 · 그 밖은 엇갈림. 마이크로소프트·알파벳·아마존·메타·오라클 합산(SEC 분기 공시), FCF = 영업현금흐름 − 설비투자(유형자산 취득, 금융리스 제외 — 회사 자체 정의와 다를 수 있음). 오라클은 8·11·2·5월 결산이라 가장 가까운 분기에 붙였고, 다섯 곳이 모두 공시한 분기까지만 표시.",
    note: "설비투자가 영업현금흐름을 넘으면 부족분은 보유 현금·차입으로 메웁니다.",
    href: "/credit", hrefLabel: "신용 탭",
    chart: { x: "category", unit: "$B", lines: [
      { name: "영업현금흐름", color: C.a, kind: "bar", data: show.map((x) => [qLab(x), +sum(x, "ocf").toFixed(1)]) },
      { name: "설비투자", color: C.b, kind: "bar", data: show.map((x) => [qLab(x), +sum(x, "capex").toFixed(1)]) },
      { name: "FCF", color: C.d, data: show.map((x) => [qLab(x), +sum(x, "fcf").toFixed(1)]) },
      { name: "영업이익", color: C.c, dashed: true, data: show.map((x) => [qLab(x), +sum(x, "oi").toFixed(1)]) },
    ] },
    table: BIGTECH.map((t) => { const r = rows.find((x) => x.cal_q === q && x.ticker === t)!; return { name: BIG_KO[t], q: r.q_end.slice(0, 7), oi: r.oi == null ? null : r.oi / 1e9, ocf: r.ocf / 1e9, capex: r.capex / 1e9, fcf: r.fcf / 1e9 }; }),
  };
}

// ── 5. 중소형주·경기민감주 상대 강세
export function checkBreadth(rel: MacroObs[]): CheckItem | null {
  const S = { SMALL: by(rel, "SMALL"), CYC: by(rel, "CYC"), EQUAL: by(rel, "EQUAL") };
  if (S.SMALL.length < 100 || S.CYC.length < 100) return null;
  const m = (s: Pt[]) => {
    const last = s.at(-1)![1], w4 = ago(s, 28), w13 = ago(s, 91), ma = avg(s, 50)!;
    return { d4: w4 == null ? null : (last / w4 - 1) * 100, d13: w13 == null ? null : (last / w13 - 1) * 100, above: last >= ma };
  };
  const sm = m(S.SMALL), cy = m(S.CYC), eq = S.EQUAL.length ? m(S.EQUAL) : null;
  const up = (x: typeof sm) => x.d13 != null && x.d13 > 0 && x.above, down = (x: typeof sm) => x.d13 != null && x.d13 < 0 && !x.above;
  const status: Status = up(sm) && up(cy) ? "good" : down(sm) && down(cy) ? "bad" : "neutral";
  const f = (v: number | null) => (v == null ? "-" : sgn(v, 1, "%"));
  const rebase = (s: Pt[]): [string, number][] => { const y = since(s, 370); const b = y[0]?.[1] ?? 1; return y.map(([d, v]) => [d, +((v / b) * 100).toFixed(2)]); };
  return {
    id: "breadth", title: "중소형주·경기민감주", question: "대형주보다 강한 흐름이 이어지나", status, label: status === "good" ? "상대 강세" : status === "bad" ? "상대 약세" : "엇갈림",
    headline: `중소형 ${f(sm.d13)}`, asof: S.SMALL.at(-1)![0],
    facts: [["중소형주 4주", f(sm.d4)], ["13주", f(sm.d13)], ["경기민감 4주", f(cy.d4)], ["13주", f(cy.d13)], ...(eq ? [["동일가중 13주", f(eq.d13)] as [string, string]] : [])],
    rule: "상대 강세 = 중소형주·경기민감주 모두 S&P 500 대비 13주 수익률이 플러스이고 50일 평균 위 · 상대 약세 = 둘 다 13주 마이너스이고 50일 평균 아래 · 그 밖은 엇갈림. 숫자는 S&P 500(SPY) 대비 초과 수익률: 중소형주 = 러셀 2000(IWM), 경기민감 = 산업재·소재·금융·에너지 업종 ETF 평균, 동일가중 = S&P 500 동일가중(RSP) — 동일가중이 약하면 상승이 소수 대형주에 쏠렸다는 뜻. 차트는 1년 전 = 100인 S&P 500 대비 비율(오르면 S&P 500보다 강함). 배당 반영 종가로 계산한 비율만 표시.",
    href: "/macro", hrefLabel: "매크로",
    chart: { x: "time", unit: "", lines: [{ name: "중소형주", color: C.b, data: rebase(S.SMALL) }, { name: "경기민감", color: C.a, data: rebase(S.CYC) }, { name: "동일가중", color: C.d, data: rebase(S.EQUAL), dashed: true }] },
  };
}

// ═══ AI 투자 논리 점검 — '가격이 아니라 수요 지표로' 보는 여섯 가지. 유지 조건(상수)은 여기가 전부
export const AI = { vac: 2, pre: 75, h100: 2.5, h100drop: -10, fcfNi: 60, dso: 55, hyWatch: -2, hyBreak: -4, krBreak: -5 };
export const keepLabel = (s: Status) => (s === "good" ? "유지" : s === "bad" ? "이탈" : "경계");
const two = (a: boolean, b: boolean): Status => (a && b ? "good" : !a && !b ? "bad" : "neutral");
const H = { o: "#f59e0b", g: "#22c55e", b: "#38bdf8", r: "#f87171" };  // 주황·초록·파랑·빨강 — 한 차트엔 계열이 다른 색만
const pctS = (v: number | null, d = 0) => (v == null ? "-" : sgn(v, d, "%"));

// ── A. 데이터센터 공실률·선임대율 (CBRE 반기)
export function checkDc(rows: DcRow[]): CheckItem | null {
  const v = rows.filter((r) => r.vacancy != null), p = rows.filter((r) => r.prelease != null);
  if (!v.length) return null;
  const last = v.at(-1)!, pre = p.at(-1) ?? null, prevV = v.at(-3) ?? v.at(-2) ?? null, prevP = p.at(-2) ?? null;
  const status = two(last.vacancy! <= AI.vac, pre == null || pre.prelease! >= AI.pre);
  const half = (x: string) => `${x.slice(2, 4)}.${x.endsWith("H1") ? "상" : "하"}`;
  return {
    id: "ai-dc", title: "데이터센터 공실률 · 선임대율", question: "지은 만큼 다 차고 있나", status, label: keepLabel(status),
    headline: `공실 ${last.vacancy!.toFixed(1)}%${pre ? ` · 선임대 ${pre.prelease!.toFixed(1)}%` : ""}`,
    asof: `${last.period.slice(0, 4)}년 ${last.period.endsWith("H1") ? "상" : "하"}반기 · CBRE${last.published ? ` ${last.published} 발표` : ""}`,
    facts: [...(prevV && prevV !== last ? [[`공실률 ${half(prevV.period)}`, `${prevV.vacancy!.toFixed(1)}%`] as [string, string]] : []),
      ...(prevP ? [[`선임대율 ${half(prevP.period)}`, `${prevP.prelease!.toFixed(1)}%`] as [string, string]] : []),
      ...(last.uc_mw ? [["건설 중", `${Math.round(last.uc_mw).toLocaleString("en-US")}MW`] as [string, string]] : [])],
    rule: `유지 = 공실률 ${AI.vac}% 이하이고 건설 중 물량의 선임대율 ${AI.pre}% 이상 · 이탈 = 둘 다 벗어남 · 하나만 벗어나면 경계. 북미 주요 8개 시장, CBRE 'North America Data Center Trends'(반기 — 보통 2~3월·8~9월 발표)라 매일 바뀌지 않고, 조사 시점이 발표보다 몇 달 앞섭니다. 공실률 = 완공된 임대용 데이터센터 중 비어 있는 비율, 선임대율 = 짓고 있는 용량 중 이미 임차인이 정해진 비율.`,
    note: "반기에 한 번 나오는 숫자입니다 — 그 사이의 변화는 아래 GPU 임대료가 먼저 보여줍니다.",
    href: last.url ?? "https://www.cbre.com/insights/reports", hrefLabel: "CBRE 보고서", ext: true,
    chart: { x: "category", unit: "%", unit2: "%", marks: [{ y: AI.vac, label: `공실 ${AI.vac}%`, color: H.o }, { y: AI.pre, label: `선임대 ${AI.pre}%`, axis: 1, color: H.b }],
      lines: [{ name: "공실률", color: H.o, data: rows.map((r) => [half(r.period), r.vacancy]) }, { name: "선임대율(오른쪽)", color: H.b, kind: "bar", axis: 1, data: rows.map((r) => [half(r.period), r.prelease]) }] },
  };
}

// ── B. H100 임대료 (Vast.ai 온디맨드 매물 중앙값)
export function checkH100(rows: GpuDay[]): CheckItem | null {
  const med: Pt[] = rows.filter((r) => r.stat === "median").map((r) => [r.date, r.value]), p25: Pt[] = rows.filter((r) => r.stat === "p25").map((r) => [r.date, r.value]);
  if (!med.length) return null;
  const mean = (s: Pt[]) => (s.length ? s.reduce((a, [, x]) => a + x, 0) / s.length : null);
  const lastT = Date.parse(med.at(-1)![0]), win = (from: number, to: number) => med.filter(([d]) => { const t = Date.parse(d); return t > lastT - from * 864e5 && t <= lastT - to * 864e5; });
  const w30 = win(30, 0), a30 = mean(w30)!, old = mean(win(121, 91)), chg = old ? (a30 / old - 1) * 100 : null;
  const thin = w30.length < 10;  // 매물이 20개 안팎이라 하루 값은 크게 튐 — 30일 중 10일 이상 쌓여야 판정
  const status: Status = thin ? "neutral" : a30 < AI.h100 ? "bad" : chg != null && chg <= AI.h100drop ? "neutral" : "good";
  return {
    id: "ai-h100", title: "H100 임대료", question: "GPU 빌리는 값이 버티나", status, label: thin ? "관측 부족" : status === "neutral" ? "하락 중" : keepLabel(status),
    headline: `$${med.at(-1)![1].toFixed(2)}/시간`, asof: med.at(-1)![0],
    facts: [["30일 평균", `$${a30.toFixed(2)}`], ["13주 전 대비", pctS(chg)], ...(p25.length ? [["싼 쪽 25%", `$${p25.at(-1)![1].toFixed(2)}`] as [string, string]] : []), ["관측", `${med.length}일`]],
    rule: `유지 = 30일 평균이 $${AI.h100} 이상이고 13주 전보다 ${-AI.h100drop}% 넘게 내리지 않음 · 하락 중 = $${AI.h100} 이상이지만 13주 전보다 ${-AI.h100drop}% 넘게 내림 · 이탈 = 30일 평균이 $${AI.h100} 아래. Vast.ai에 올라온 H100(SXM) 온디맨드 매물의 GPU 1개·1시간 가격 중앙값(매일 한 번). 1년 약정 가격은 보통 이보다 낮아, 약정가 $${AI.h100} 기준보다 느슨한 잣대입니다. 매물이 20개 안팎이라 하루 값은 크게 튀므로 30일 평균으로 판정하고, 30일 중 관측이 10일 미만이면 판정하지 않습니다.`,
    href: "/prices", hrefLabel: "업황 · GPU 렌탈가",
    chart: { x: "time", unit: "$", marks: [{ y: AI.h100, label: `$${AI.h100}`, color: H.r }],
      lines: [{ name: "중앙값", color: H.b, data: since(med, 370) }, { name: "싼 쪽 25%", color: H.g, data: since(p25, 370), dashed: true }] },
  };
}

// ── C. 엔비디아 현금 회수 (FCF ÷ 순이익 · 매출채권 회수일)
export function checkNvda(rows: NvdaQ[]): CheckItem | null {
  if (rows.length < 5) return null;
  const last = rows.at(-1)!, yr = rows.at(-5)!, t4 = rows.slice(-4);
  const ratio = (r: NvdaQ) => (r.fcf / r.net_income) * 100, r0 = ratio(last);
  const ttm = (t4.reduce((a, r) => a + r.fcf, 0) / t4.reduce((a, r) => a + r.net_income, 0)) * 100;
  const fOk = r0 >= AI.fcfNi, dOk = last.dso <= AI.dso, status = two(fOk, dOk);
  const q = (e: string) => `${e.slice(2, 4)}.${+e.slice(5, 7)}월`;
  const show = rows.slice(-12);
  return {
    id: "ai-nvda", title: "엔비디아 현금 회수", question: "판 만큼 현금이 들어오나", status,
    label: status === "neutral" ? (dOk ? "현금 전환 약화" : "회수 지연") : keepLabel(status),
    headline: `회수일 ${last.dso.toFixed(0)}일 · FCF ${r0.toFixed(0)}%`, asof: `${last.q_end} 마감 분기`,
    facts: [["FCF ÷ 순이익", `${r0.toFixed(0)}%`], ["FCF", usdB(last.fcf / 1e9)], ["순이익", usdB(last.net_income / 1e9)], ["매출채권", usdB(last.ar / 1e9)], ["최근 4분기 FCF ÷ 순이익", `${ttm.toFixed(0)}%`], ["1년 전 회수일", `${yr.dso.toFixed(0)}일`]],
    rule: `유지 = 분기 FCF가 순이익의 ${AI.fcfNi}% 이상이고 매출채권 회수일(DSO)이 ${AI.dso}일 이하 · 이탈 = 둘 다 벗어남 · 하나만 벗어나면 경계. FCF = 영업현금흐름 − 설비투자, 회수일 = 분기 말 매출채권 ÷ 분기 매출 × 91일(SEC 분기 공시). 회수일이 길어지면 팔았지만 돈을 아직 못 받은 매출이 늘고 있다는 뜻 — 고객의 결제 여력이나 결제 조건 완화를 의심해 볼 신호입니다.`,
    href: "/stocks/NVDA", hrefLabel: "엔비디아 종목 화면",
    chart: { x: "category", unit: "%", unit2: "일", marks: [{ y: AI.fcfNi, label: `${AI.fcfNi}%`, color: H.b }, { y: AI.dso, label: `${AI.dso}일`, axis: 1, color: H.o }],
      lines: [{ name: "FCF ÷ 순이익", color: H.b, kind: "bar", data: show.map((r) => [q(r.q_end), +ratio(r).toFixed(0)]) }, { name: "회수일(오른쪽)", color: H.o, axis: 1, data: show.map((r) => [q(r.q_end), +r.dso.toFixed(1)]) }] },
  };
}

// ── D. 하이퍼스케일러 설비투자 (실제 집행액)
export function checkCapex(rows: BigtechRow[]): CheckItem | null {
  const qs = [...new Set(rows.map((r) => r.cal_q))].sort();
  const full = qs.filter((x) => BIGTECH.every((t) => rows.some((r) => r.cal_q === x && r.ticker === t)));
  if (full.length < 6) return null;
  const cap = (x: string) => rows.filter((r) => r.cal_q === x && BIGTECH.includes(r.ticker)).reduce((a, r) => a + r.capex, 0) / 1e9;
  const s = full.map((x): [string, number] => [x, cap(x)]), n = s.length;
  const qoq = (i: number) => (s[i][1] / s[i - 1][1] - 1) * 100, yoy = (i: number) => (i >= 4 ? (s[i][1] / s[i - 4][1] - 1) * 100 : null);
  const q0 = qoq(n - 1), q1 = qoq(n - 2), y0 = yoy(n - 1);
  const status: Status = q0 > 0 && (y0 ?? 1) > 0 ? "good" : (q0 < 0 && q1 < 0) || (y0 ?? 1) < 0 ? "bad" : "neutral";
  const qLab = (x: string) => `${x.slice(2, 4)}.${x.slice(5)}Q`, show = s.slice(-12), off = n - show.length;
  const top = BIGTECH.map((t) => { const r = rows.find((x) => x.cal_q === full.at(-1) && x.ticker === t)!; return [BIG_KO[t], usdB(r.capex / 1e9)] as [string, string]; });
  return {
    id: "ai-capex", title: "하이퍼스케일러 설비투자", question: "AI 투자를 계속 늘리나", status, label: status === "neutral" ? "주춤" : status === "bad" ? "감소" : "증가",
    headline: `${usdB(s[n - 1][1])} · 전분기 ${pctS(q0)}`, asof: `${full.at(-1)!.slice(0, 4)}년 ${full.at(-1)!.slice(5)}분기 · 5곳 합산`,
    facts: [["전년비", pctS(y0)], ["직전 분기의 전분기비", pctS(q1)], ...top],
    rule: "증가 = 합산 설비투자가 전분기보다 늘고 1년 전보다도 많음 · 감소 = 두 분기 연속 전분기보다 줄었거나 1년 전보다 적음 · 그 밖은 주춤. 마이크로소프트·알파벳·아마존·메타·오라클의 분기 설비투자(유형자산 취득, SEC 공시) 합계 — 금융리스로 빌린 데이터센터는 빠져 있습니다. 내년 계획(가이던스)이 아니라 실제 집행액이라, 계획을 줄이면 한두 분기 뒤에야 여기에 나타납니다.",
    note: "내년 설비투자 계획은 각 사 실적 발표에서 확인해야 합니다 — 이 숫자는 이미 쓴 돈입니다.",
    href: "#bigtech", hrefLabel: "AI 투자 기업의 이익·현금흐름",
    chart: { x: "category", unit: "$B", unit2: "%", lines: [{ name: "설비투자", color: H.b, kind: "bar", data: show.map(([x, v]) => [qLab(x), +v.toFixed(1)]) },
      { name: "전년비(오른쪽)", color: H.o, axis: 1, data: show.map(([x], i) => { const y = yoy(off + i); return [qLab(x), y == null ? null : +y.toFixed(0)]; }) }] },
  };
}

// ── E. 하이일드 회사채 (스프레드 대용: HYG ÷ IEI)
export function checkHy(rel: MacroObs[]): CheckItem | null {
  const s = by(rel, "HY");
  if (s.length < 100) return null;
  const last = s.at(-1)![1], w4 = ago(s, 28), w13 = ago(s, 91), year = since(s, 370);
  const d4 = w4 == null ? null : (last / w4 - 1) * 100, d13 = w13 == null ? null : (last / w13 - 1) * 100;
  const hi = Math.max(...year.map(([, v]) => v));
  const status: Status = d13 == null ? "neutral" : d13 <= AI.hyBreak ? "bad" : d13 <= AI.hyWatch ? "neutral" : "good";
  const b = year[0]?.[1] ?? 1;
  return {
    id: "ai-hy", title: "하이일드 회사채", question: "신용 시장이 불안해지나", status, label: status === "good" ? "안정" : status === "bad" ? "스프레드 급등" : "스프레드 확대",
    headline: `13주 ${pctS(d13, 1)}`, asof: s.at(-1)![0],
    facts: [["4주", pctS(d4, 1)], ["1년 고점 대비", pctS((last / hi - 1) * 100, 1)]],
    rule: `안정 = 국채 대비 하이일드 채권 수익률(13주)이 ${AI.hyWatch}%보다 나음 · 스프레드 확대 = ${AI.hyWatch}% 이하 · 스프레드 급등 = ${AI.hyBreak}% 이하. 하이일드 스프레드 지수(ICE BofA)는 재게시가 제한돼, 하이일드 회사채 ETF(HYG) ÷ 미 국채 3~7년 ETF(IEI)의 배당 반영 수익률 비율로 대신 봅니다 — 스프레드가 벌어지면 이 비율이 내려갑니다. 최근 3년 중 가장 나빴던 때는 2025년 4월 초(13주 −6%)였습니다. 실제 스프레드 수치는 아래 링크(FRED)에서 확인하세요.`,
    note: "AI 데이터센터 투자의 상당 부분이 회사채·사모 대출로 조달됩니다 — 신용 시장이 막히면 투자 속도가 먼저 느려집니다.",
    href: "https://fred.stlouisfed.org/series/BAMLH0A0HYM2", hrefLabel: "실제 하이일드 스프레드 (FRED)", ext: true,
    chart: { x: "time", unit: "", marks: [], lines: [{ name: "하이일드 ÷ 국채 (1년 전 = 100)", color: H.g, data: year.map(([d, v]) => [d, +((v / b) * 100).toFixed(2)]) }] },
  };
}

// ── F. 한국 메모리 반도체 수출 물량 (중량)
export const KR_MEM = ["kr_exp_dram", "kr_exp_flash", "kr_exp_hbm"];
export function checkKrSemi(obs: Obs[]): CheckItem | null {
  const months = [...new Set(obs.filter((o) => o.series_id === "kr_exp_dram").map((o) => o.month))].sort();
  if (months.length < 16) return null;
  const tot = (m: string, k: "qty" | "value_usd", ids = KR_MEM) => obs.filter((o) => o.month === m && ids.includes(o.series_id)).reduce((a, o) => a + (o[k] ?? 0), 0);
  const yoy3 = (i: number, k: "qty" | "value_usd", ids = KR_MEM) => {
    if (i < 14) return null;
    const cur = [0, 1, 2].reduce((a, j) => a + tot(months[i - j], k, ids), 0), old = [12, 13, 14].reduce((a, j) => a + tot(months[i - j], k, ids), 0);
    return old > 0 ? (cur / old - 1) * 100 : null;
  };
  const n = months.length - 1, q3 = yoy3(n, "qty"), v3 = yoy3(n, "value_usd");
  if (q3 == null) return null;
  const m1 = tot(months[n - 12], "qty") > 0 ? (tot(months[n], "qty") / tot(months[n - 12], "qty") - 1) * 100 : null;
  const status: Status = q3 > 0 ? "good" : q3 <= AI.krBreak ? "bad" : "neutral";
  const show = months.slice(-36), off = months.length - show.length, lab = (m: string) => `${m.slice(2, 4)}.${+m.slice(5)}`;
  return {
    id: "ai-krsemi", title: "한국 메모리 수출 물량", question: "실제로 나가는 양이 늘고 있나", status, label: status === "good" ? "증가" : status === "bad" ? "감소" : "제자리",
    headline: `3개월 물량 ${pctS(q3)}`, asof: `${months[n].slice(0, 4)}년 ${+months[n].slice(5)}월분`,
    facts: [["최근 월", pctS(m1)], ["금액(3개월)", pctS(v3)], ["DRAM", pctS(yoy3(n, "qty", ["kr_exp_dram"]))], ["플래시", pctS(yoy3(n, "qty", ["kr_exp_flash"]))], ["HBM 등", pctS(yoy3(n, "qty", ["kr_exp_hbm"]))]],
    rule: `증가 = 최근 3개월 수출 중량이 1년 전 같은 3개월보다 많음 · 감소 = ${-AI.krBreak}% 넘게 적음 · 그 사이는 제자리. 한국 관세청 품목별 수출의 DRAM·플래시메모리·복합구조칩(HBM 포함) 중량(kg) 합계 — 금액은 가격이 올라도 늘지만 중량은 실제로 나간 양에 가깝습니다. 칩이 고용량·고적층으로 바뀌면 같은 무게에 더 많은 용량이 담기므로 '비트' 증가율보다는 낮게 나옵니다. 매달 15일쯤 전달 치가 나옵니다.`,
    href: "/memory", hrefLabel: "메모리 가격·주가",
    chart: { x: "category", unit: "%", marks: [{ y: 0, label: "0%", color: "#8a90ad" }],
      lines: [{ name: "물량(중량) 3개월 전년비", color: H.b, data: show.map((m, i) => { const y = yoy3(off + i, "qty"); return [lab(m), y == null ? null : +y.toFixed(1)]; }) }] },
  };
}
