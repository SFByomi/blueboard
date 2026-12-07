import type { Metadata } from "next";
import Link from "next/link";
import { HousingSection } from "@/components/HousingSection";
import { InflationSection } from "@/components/InflationSection";
import { MacroSection } from "@/components/MacroSection";
import { RatesSection } from "@/components/RatesSection";
import { T } from "@/components/Names";
import { SectionNav } from "@/components/SectionNav";
import { PageHead, SectionHead } from "@/components/ui";
import { housingObs, inflationContrib, macroObs, ratesObs } from "@/lib/queries";

// 데이터는 하루 한 번(아침 ETL) 바뀌므로 방문마다 다시 그리지 않고 1시간 캐시 (Vercel 무료 사용량 초과 방지)
export const revalidate = 3600;
export const metadata: Metadata = { title: "매크로", description: "미국 물가(CPI·PCE) 구성요소 기여도, 집값·주거비(OER), 미 국채 금리(10년물·2년물)와 연준 대차대조표·TGA·역레포·순유동성·M2·연방부채" };

export default async function MacroPage() {
  const [infl, macro, housing, rates] = await Promise.all([inflationContrib(), macroObs(), housingObs(), ratesObs()]);
  return (
    <div className="space-y-6">
      <PageHead title={<T ko="매크로" en="Macro" />} sub="미국 물가 기여도 · 집값·주거비 · 국채 금리 · 거시 유동성 (FRED·BLS·BEA·FHFA, 일·월·주별)"
        info={<p>주가 배수(밸류에이션)를 움직이는 금리·유동성 쪽 지표. 회사채 시장·미 국채 곡선은 <Link className="text-accent" href="/credit">신용</Link> 탭, 발표 일정은 <Link className="text-accent" href="/calendar">일정</Link> 탭에 있습니다.</p>} />
      <SectionNav items={[{ id: "inflation", label: "물가 기여도" }, { id: "housing", label: "집값·주거비" }, { id: "rates", label: "금리" }, { id: "liquidity", label: "유동성" }]} />
      <section id="inflation" className="scroll-mt-28 space-y-3">
        <SectionHead title={<T ko="미국 물가 기여도" en="US inflation contributions" />} sub="CPI·PCE를 서비스·공산품·식품·에너지 기여도로" right={<Link href="/calendar" className="hover:text-fg">발표 일정 →</Link>} />
        {infl.length > 0 ? <InflationSection rows={infl} /> : <div className="card text-sm text-muted">수집 전입니다.</div>}
      </section>
      <section id="housing" className="scroll-mt-28 space-y-3">
        <SectionHead title={<T ko="미국 집값·주거비" en="US house prices & shelter" />} sub="FHFA 주택가격지수·CPI 자가주거비(OER)·30년 주담대" />
        {housing.length > 0 ? <HousingSection rows={housing} /> : <div className="card text-sm text-muted">수집 전입니다.</div>}
      </section>
      <section id="rates" className="scroll-mt-28 space-y-3">
        <SectionHead title={<T ko="미 국채 금리" en="US Treasury yields" />} sub="10년물·2년물·장단기 금리차 (일별)" right={<Link href="/credit" className="hover:text-fg">수익률 곡선·회사채 →</Link>} />
        <RatesSection rows={rates} />
      </section>
      <section id="liquidity" className="scroll-mt-28 space-y-3">
        <SectionHead title={<T ko="거시 유동성" en="Macro liquidity" />} sub="연준 대차대조표·TGA·역레포·M2·연방부채" right={<Link href="/calendar" className="hover:text-fg">FOMC 일정 →</Link>} />
        {macro.length > 0 ? <MacroSection rows={macro} /> : <div className="card text-sm text-muted">수집 전입니다.</div>}
      </section>
    </div>
  );
}
