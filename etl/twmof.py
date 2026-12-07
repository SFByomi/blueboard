"""대만 무역 통계 — 재정부(財政部) 貿易統計資料查詢 (web02.mof.gov.tw/njswww, 키 불필요, 금액만·수량 없음).

관세청 포털(portal.sw.nat.gov.tw, 11자리 세번 × 국가)은 해외 클라우드 IP에서 접속이 끊겨 못 씀 → 재정부 조회 DB의 두 표를 씀:
- `ctyprod`  국가/地區 × 貨品細分類 교차표 (수출 i9203 · 수입 i9204): 미리 묶인 품목군(컴퓨터·서버, 컴퓨터 부품, 스위치·라우터,
             집적회로, DRAM, 인쇄회로, 콘덴서·저항기, 반도체 장비 …) × 주요 70여 나라. 품목·나라는 조회 화면의 코드(예: 1200, 50431)
- `hs6`      HS 6자리 전 세계 합계 (i8142, 수출/수입). 나라별은 없음

조회는 체크박스 '순번'으로 요청하므로(fld39=1, cod021=1) 순번이 바뀌어도 되게 매번 조회 화면을 읽어 코드 → 순번을 찾는다.
금액은 천 달러 → 달러. 월별은 다음 달 초(7~9일)에 속보, 두 달 뒤 수정.
"""
import csv
import io
import re
from functools import lru_cache

import pandas as pd
import requests

BASE = "https://web02.mof.gov.tw/njswww/webMain.aspx"
UA = {"User-Agent": "Mozilla/5.0 (compatible; trade-stats-fetch)"}
FUN = {("ctyprod", "export"): "i9203", ("ctyprod", "import"): "i9204", ("hs6", "export"): "i8142", ("hs6", "import"): "i8142"}
START = "2020-01"


@lru_cache(maxsize=None)
def _form(funid: str) -> tuple[dict[str, list[str]], int]:
    """조회 화면 → ({체크박스 이름: [value, …] (화면 순서)}, 가장 최근 통계월(민국 연월 예: 11510))"""
    r = requests.get(BASE, params={"sys": 210, "kind": 21, "type": 1, "funid": funid}, headers=UA, timeout=(15, 180))
    r.raise_for_status()
    html = r.content.decode("utf-8", "replace")
    boxes: dict[str, list[str]] = {}
    for name, value in re.findall(r"<input name=(fldchk|codchk\d) type=checkbox value='([^']+)'", html):
        boxes.setdefault(name, []).append(value)
    m = re.search(r"setYmList\([^)]*?'(\d{4,5})','(\d{5})'", html)
    if not boxes or not m:
        raise RuntimeError(f"대만 재정부 조회 화면 형식이 바뀜 ({funid})")
    return boxes, int(m.group(2))


def _index(values: list[str], want, what: str) -> int:
    hits = [i for i, v in enumerate(values) if want(v)]
    if len(hits) != 1:
        raise ValueError(f"대만 재정부: {what} 항목을 찾지 못함 (일치 {len(hits)}개)")
    return hits[0]


def _roc(month: str) -> int:
    return (int(month[:4]) - 1911) * 100 + int(month[5:7])


def _query(funid: str, picks: dict[str, int], last: int) -> pd.DataFrame:
    params = {"sys": 220, "ym": _roc(START), "ymt": last, "kind": 21, "type": 1, "funid": funid, "cycle": 1, "outmode": 2, "compmode": "00", "outkind": 1}
    params.update({k: 1 for k in picks})
    r = requests.get(BASE, params=params, headers=UA, timeout=(15, 180))
    r.raise_for_status()
    rows = []
    for row in csv.reader(io.StringIO(r.content.decode("big5", "replace"))):
        m = re.fullmatch(r"\s*(\d+)年\s*(\d+)月\s*", row[0]) if row else None
        if not m or len(row) < 2:
            continue
        try:
            v = float(row[1].replace(",", ""))
        except ValueError:  # '-' · 빈 칸 = 값 없음
            continue
        rows.append((pd.Period(f"{int(m.group(1)) + 1911}-{int(m.group(2)):02d}", freq="M"), v * 1000))  # 천 달러 → 달러
    return pd.DataFrame(rows, columns=["month", "value_usd"])


def fetch(table: str, flow: str = "export", product: str | None = None, country: str = "0", hs: str | None = None) -> pd.DataFrame:
    """table='ctyprod': product(품목군 코드)·country(나라 코드, '0' = 전 세계) / table='hs6': hs(6자리)"""
    funid = FUN[(table, flow)]
    boxes, last = _form(funid)
    if table == "ctyprod":
        picks = {
            f"fld{_index(boxes['fldchk'], lambda v: v.rstrip('/').rsplit('/', 1)[-1] == str(country), f'나라 {country}')}": 1,
            f"cod0{_index(boxes['codchk0'], lambda v: v.split(':')[-1] == str(product), f'품목군 {product}')}": 1,
        }
    else:
        picks = {
            f"fld{_index(boxes['fldchk'], lambda v: v.startswith('224422481:'), '달러 기준')}": 1,  # 0 = 달러(천), 1 = 신대만달러
            f"cod0{_index(boxes['codchk0'], lambda v: v.split(':')[-1] == ('2' if flow == 'export' else '1'), flow)}": 1,
            f"cod1{_index(boxes['codchk1'], lambda v: v.split(':')[-1] == '160' + str(hs), f'HS {hs}')}": 1,
        }
    return _query(funid, picks, last)
