"""전체 갱신: 시드 → 시계열 수집 → 매출 → 급등 탐지.

실행 (프로젝트 루트): .venv/bin/python -m etl.build [--skip-surge]
"""
import json
from pathlib import Path
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone

from etl import bigtech, breaks, consensus, credit, curation, dart, dart_prelim, dart_segment, econ_calendar, estimates, finra, guidance, housing, indicators, inflation, macro, market_credit, multiples, oi_estimates, partners, peers, prices, relstrength, reviews, scores, sec, sec6k, seed, sources, stockidx, surge
from etl.db import connect


def log(msg):
    print(msg, flush=True)


def load_plants(con) -> int:
    """data/plants.json → plants 테이블 (공장 지도). flows는 그 공장 출하를 보는 시리즈 id 목록(JSON)"""
    path = Path(__file__).resolve().parents[1] / "data" / "plants.json"
    if not path.exists():
        return 0
    rows = json.loads(path.read_text(encoding="utf-8"))
    con.execute("DELETE FROM plants")
    con.executemany("INSERT INTO plants (id, company, ticker, category, site, city, country, lat, lon, status, product, note, asof, flows) "
                    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    [(r["id"], r["company"], r.get("ticker"), r["category"], r["site"], r.get("city"), r.get("country"), r["lat"], r["lon"],
                      r.get("status"), r.get("product"), r.get("note"), r.get("asof"), json.dumps(r.get("flows") or [])) for r in rows])
    return len(rows)


def load_ai_labs(con) -> int:
    """data/ai_labs.json → ai_arr · ai_deals (AI 랩 ARR 공개 수치, 네오클라우드 계약 관계 — 손으로 관리)"""
    path = Path(__file__).resolve().parents[1] / "data" / "ai_labs.json"
    if not path.exists():
        return 0
    d = json.loads(path.read_text(encoding="utf-8"))
    con.execute("DELETE FROM ai_arr")
    con.execute("DELETE FROM ai_deals")
    con.executemany("INSERT INTO ai_arr VALUES (?,?,?,?,?,?)", [(r["lab"], r["date"], r["usd_b"], r.get("kind"), r.get("note"), r.get("url")) for r in d["arr"]])
    con.executemany("INSERT INTO ai_deals VALUES (?,?,?,?,?,?,?,?,?)", [(r["company"], r["counterparty"], r.get("date"), r.get("value"), r.get("status"),
                                                                       r.get("link"), r.get("note"), r.get("url"), i) for i, r in enumerate(d["deals"])])
    return len(d["arr"]) + len(d["deals"])


def load_dc_market(con) -> int:
    """data/dc_market.json → dc_market (북미 주요 시장 데이터센터 공실률·선임대율, CBRE 반기 보고서 — 손으로 관리)"""
    path = Path(__file__).resolve().parents[1] / "data" / "dc_market.json"
    if not path.exists():
        return 0
    rows = json.loads(path.read_text(encoding="utf-8"))["rows"]
    con.execute("DELETE FROM dc_market")
    con.executemany("INSERT INTO dc_market VALUES (?,?,?,?,?,?,?)",
                    [(r["period"], r.get("published"), r.get("vacancy"), r.get("prelease"), r.get("uc_mw"), r.get("source"), r.get("url")) for r in rows])
    return len(rows)


def apply_seed(con):
    con.executemany("INSERT OR IGNORE INTO companies (ticker, name, name_ko, market, sector, thesis, sec_ticker, fy_note, sort) "
                    "VALUES (?,?,?,?,?,?,?,?,?)", seed.COMPANIES)
    con.executemany("INSERT OR IGNORE INTO series (id, label, source, reporter, flow, region, hs, partner, spec) VALUES (?,?,?,?,?,?,?,?,?)",
                    [(k, *v[:7], json.dumps(v[7], ensure_ascii=False)) for k, v in seed.SERIES.items()])
    con.executemany("INSERT OR IGNORE INTO mappings (ticker, series_id, role, confidence, rationale, caveat, include_in_total, sort) "
                    "VALUES (?,?,?,?,?,?,?,?)", seed.MAPPINGS)
    con.executemany("UPDATE companies SET dart_fs=? WHERE ticker=? AND dart_fs IS NULL", [(v, k) for k, v in seed.DART_FS.items()])
    con.executemany("UPDATE companies SET dart_segment=? WHERE ticker=? AND dart_segment IS NULL", [(v, k) for k, v in seed.DART_SEGMENT.items()])
    con.executemany("INSERT OR IGNORE INTO hs_tags (hs_prefix, ticker, note) VALUES (?,?,?)", seed.HS_TAGS)
    con.executemany("INSERT INTO hs_names (hs, name_ko) VALUES (?,?) ON CONFLICT(hs) DO UPDATE SET name_ko=excluded.name_ko",
                    list(seed.HS_NAMES_KO.items()))
    con.commit()


PARALLEL = {"census"}  # 동시 호출해도 되는 소스 (관세청은 연결 끊김이 잦아 순차, e-Stat은 환율 캐시 공유)


def fetch_series(con):
    rows = con.execute("SELECT id, source, spec FROM series").fetchall()
    with ThreadPoolExecutor(6) as pool:  # Census 수출 조회는 건당 15~40초 → 병렬로 받고 DB 쓰기는 이 스레드에서
        futs = {pool.submit(sources.fetch, src, json.loads(spec)): sid for sid, src, spec in rows if src in PARALLEL}
        for f in as_completed(futs):
            save_series(con, futs[f], f)
    for sid, src, spec in rows:
        if src not in PARALLEL:
            save_series(con, sid, lambda src=src, spec=spec: sources.fetch(src, json.loads(spec)))


def save_series(con, sid, job):
    """job: 완료된 Future 또는 호출하면 DataFrame을 돌려주는 함수"""
    try:
        df = job.result() if hasattr(job, "result") else job()
    except Exception as e:  # noqa: BLE001 — 한 시리즈 실패가 전체를 막지 않게
        log(f"  ✗ {sid}: {e}")
        return
    unit = df["unit"].iloc[0] if "unit" in df and len(df) else None
    con.execute("DELETE FROM observations WHERE series_id=?", (sid,))
    con.executemany("INSERT INTO observations (series_id, month, value_usd, qty) VALUES (?,?,?,?)",
                    [(sid, str(r.month), float(r.value_usd), float(r.qty) if "qty" in df and r.qty is not None and r.qty == r.qty else None)
                     for r in df.itertuples()])
    con.execute("UPDATE series SET last_month=?, unit=?, updated_at=? WHERE id=?",
                (str(df["month"].max()) if len(df) else None, unit, datetime.now().isoformat(timespec="seconds"), sid))
    con.commit()
    log(f"  ✓ {sid}: {len(df)}개월 ~{df['month'].max() if len(df) else '-'}")


def apply_hs_names_ko(con):
    """data/hs_names_ko.json(git 원본)의 HS6 한국어 품목명 적용. seed의 짧은 이름이 있으면 그걸 유지."""
    path = curation.PATH.parent / "hs_names_ko.json"
    if not path.exists():
        return
    names = json.loads(path.read_text(encoding="utf-8"))
    con.executemany("INSERT INTO hs_names (hs, name_ko) VALUES (?,?) ON CONFLICT(hs) DO UPDATE SET name_ko=coalesce(hs_names.name_ko, excluded.name_ko)",
                    list(names.items()))
    missing = [h for (h,) in con.execute("SELECT DISTINCT s.hs6 FROM surge s LEFT JOIN hs_names n ON n.hs=s.hs6 WHERE n.name_ko IS NULL")]
    if missing:  # 새로 급등 목록에 들어온 품목 — hs_names_ko.json에 추가할 것 (그 전까진 영문 표시)
        log(f"  한국어 품목명 없음 {len(missing)}개: {', '.join(missing[:20])}{' …' if len(missing) > 20 else ''}")


SEG_NAME = {"DsDivision": "DS", "ElectroMaterialsBg": "전자BG", "Component": "컴포넌트"}  # DART XBRL 부문 키워드 → 화면 이름 ("DsDivision 부문" 오타처럼 보이던 것)


def fetch_financials(con):
    targets = con.execute("SELECT ticker, sec_ticker, dart_fs, dart_segment FROM companies "
                          "WHERE sec_ticker IS NOT NULL OR dart_fs IS NOT NULL OR dart_segment IS NOT NULL").fetchall()
    store = guidance.load_store()
    for ticker, sec_ticker, dart_fs, dart_seg in targets:
        basis = None
        try:
            if dart_seg:
                kw, _, scope = dart_seg.partition(":")
                q, cur = dart_segment.quarterly_segment_revenue(ticker.split(".")[0], kw, scope or "Consolidated"), "KRW"
                basis = f"{SEG_NAME.get(kw, kw)} 부문{' (별도)' if scope == 'Separate' else ''}"
            elif dart_fs:
                q, cur = dart.quarterly_revenue(ticker.split(".")[0], dart_fs), "KRW"
                basis = "별도" if dart_fs == "OFS" else "연결"
            elif sec_ticker in sec6k.FILERS:  # 20-F 제출 외국 기업 — 분기 매출은 6-K 보도자료에서
                q, cur = sec6k.quarterly_revenue(sec_ticker), sec6k.FILERS[sec_ticker]["currency"]
            else:
                q, cur = sec.quarterly_revenue(sec_ticker), "USD"
        except Exception as e:  # noqa: BLE001
            log(f"  ✗ 매출 {ticker}: {e}")
            continue
        con.execute("DELETE FROM financials WHERE ticker=?", (ticker,))
        con.executemany("INSERT INTO financials (ticker, period_end, period_start, revenue, currency, basis) VALUES (?,?,?,?,?,?)",
                        [(ticker, r.end.strftime("%Y-%m-%d"), r.start.strftime("%Y-%m-%d"), float(r.revenue), cur, basis) for r in q.itertuples()])
        if sec_ticker and not dart_seg and not dart_fs and len(q):  # 10-Q 전에 실적 보도자료로 먼저 (과거 일치율 90% 이상 회사만)
            _, press = guidance.actuals(store, sec_ticker, [e.strftime("%Y-%m-%d") for e in q.end], [float(v) for v in q.revenue])
            for x in press:
                con.execute("INSERT OR REPLACE INTO financials (ticker, period_end, period_start, revenue, currency, basis) VALUES (?,?,?,?,?,?)",
                            (ticker, x["end"].strftime("%Y-%m-%d"), x["start"].strftime("%Y-%m-%d"), x["revenue"], cur, "보도자료"))
                log(f"  ✓ 매출 {ticker}: {x['end']:%Y-%m} 분기 {x['revenue'] / 1e6:,.0f}M — 실적 보도자료({x['filed']}), 10-Q 전")
        con.commit()
        log(f"  ✓ 매출 {ticker}: {len(q)}분기 ({cur}{', ' + basis if basis else ''})")


def main():
    t0 = time.time()
    step = lambda msg: log(f"{msg}  [{time.time() - t0:.0f}s]")  # noqa: E731 — 단계별 경과 시간 (Actions 지연 진단용)
    con = connect()
    if curation.load(con):
        log("1) 큐레이션: data/curation.json 적용")
    else:
        log("1) 시드 → data/curation.json 생성"); apply_seed(con); curation.export(con)
    log(f"  ✓ 공장 지도 {load_plants(con)}곳 (data/plants.json) · AI 랩 ARR·계약 {load_ai_labs(con)}행 (data/ai_labs.json) · 데이터센터 공실률 {load_dc_market(con)}행 (data/dc_market.json)"); con.commit()
    step("2) 시계열"); fetch_series(con)
    step("3) 회사 매출 가이던스·실적 보도자료")
    guidance.collect([t for (t,) in con.execute("SELECT sec_ticker FROM companies WHERE sec_ticker IS NOT NULL ORDER BY sec_ticker")], log)
    step("3-0) 분기 매출 (SEC·DART)"); fetch_financials(con)
    step("3-0b) 공시 전 실적: DART 잠정실적 · 추정 복기(data/estimate_reviews.json)")
    log(f"  잠정실적 {dart_prelim.apply(con, log)}건 · 복기 {reviews.load(con, log)}건")
    step("3-1) 통계 단절 탐지"); n = breaks.scan(con, log); con.commit(); log(f"  경고 {n}건")
    step("3-2) 매출 상관 점수"); scores.score_all(con, log); con.commit()
    step("3-3) 컨센서스 (로컬 전용)"); consensus.collect(con, log); con.commit()
    step("3-4) 진행 분기 매출 추정·백테스트"); estimates.estimate_all(con, log); con.commit()
    step("3-5) 진행 분기 영업이익 추정"); oi_estimates.estimate_all(con, log); con.commit()
    if "--skip-surge" not in sys.argv:
        step("4) 급등 탐지")
        tagged = sorted({h for (h,) in con.execute("SELECT hs_prefix FROM hs_tags WHERE length(hs_prefix)=6")})
        n = surge.scan(con, tagged, log)
        con.commit()
        log(f"  ✓ 급등 후보 {n}건")
    apply_hs_names_ko(con); con.commit()
    step("5) GPU 렌탈가·토큰 가격"); prices.collect(con, log)
    step("6) 가격지수 (PPI·수출입 가격)"); indicators.collect(con, log)
    step("6-1) 미국 물가 기여도 (CPI·PCE)"); inflation.collect(con, log)
    step("6-2) 주요 일정"); econ_calendar.collect(con, log)
    step("6-3) 거시 유동성 (연준·TGA·M2)"); macro.collect(con, log)
    step("6-3b) 집값·주거비 (FHFA·OER·주담대)"); housing.collect(con, log)
    step("6-4) 신용: 기업 재무 지표·회사채 시장·국채 곡선"); credit.collect(con, log); finra.collect(con, log); market_credit.collect(con, log)
    step("6-4b) 시장 점검: 빅테크 이익·현금흐름 · 중소형·경기민감 상대 강도"); bigtech.collect(con, log); bigtech.collect_nvda(con, log); relstrength.collect(con, log); stockidx.collect(con, log)
    step("6-5) 피어 비교·밸류에이션 (대만 CCL·두산 NAV)"); peers.collect(con, log)
    step("6-6) 밸류에이션 밴드·시나리오 (추정 실적 × 과거 3년 배수)"); multiples.collect(con, log)
    step("6-7) 상대국별 추이 (매핑 품목의 나라별 월 금액)"); partners.collect(con, log)
    # 시간대를 붙여 저장(UTC) — 웹은 한국 시간으로 표시. 예전 값(시간대 없음)은 Actions 러너 기준 UTC로 해석
    con.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('built_at', ?)", (datetime.now(timezone.utc).isoformat(timespec="seconds"),))
    con.commit()
    step("완료")


if __name__ == "__main__":
    main()
