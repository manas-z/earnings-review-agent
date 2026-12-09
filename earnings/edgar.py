import os
import re
from datetime import date
from time import monotonic

from .sources import page

TAGS = {
    "revenue": ("Revenue", ["RevenueFromContractWithCustomerExcludingAssessedTax","Revenues","SalesRevenueNet","RevenueFromContractWithCustomerIncludingAssessedTax"]),
    "operating-income": ("Operating income", ["OperatingIncomeLoss"]),
    "net-income": ("Net income", ["NetIncomeLoss","ProfitLoss"]),
}

def normalize_ticker(text):
    ticker = text.strip().upper().replace("-",".") if isinstance(text,str) else ""
    if not re.fullmatch(r"[A-Z][A-Z0-9]{0,5}(?:\.[A-Z])?",ticker):
        raise ValueError("Enter a U.S. stock ticker, such as NVDA or BRK.B.")
    return ticker

def duration(fact):
    return (date.fromisoformat(fact["end"]) - date.fromisoformat(fact["start"])).days

def eligible(fact):
    try:
        return (fact["form"] in ("10-Q","10-K","10-Q/A","10-K/A")
                and re.fullmatch(r"\d{10}-\d{2}-\d{6}",fact["accn"])
                and type(fact["val"]) is int and abs(fact["val"]) <= 2**53-1
                and date.fromisoformat(fact["filed"]) >= date.fromisoformat(fact["end"])
                and 75 <= duration(fact) <= 110)
    except (KeyError,ValueError,TypeError):
        return False

def facts_to_releases(ticker,payload,expected_cik=None):
    try:
        cik = int(payload["cik"])
        company = payload["entityName"].strip()
        taxonomy = payload["facts"]["us-gaap"]
        if not 0 < cik < 10**10 or not company or (expected_cik and cik != int(expected_cik)) or not isinstance(taxonomy,dict):
            raise ValueError
    except (ValueError,TypeError,KeyError,AttributeError) as error:
        raise ValueError("The file is not valid SEC Company Facts for this company.") from error
    verified = {}
    for key, (_,tags) in TAGS.items():
        verified[key] = [(tag, [fact for fact in taxonomy.get(tag,{}).get("units",{}).get("USD",[]) if eligible(fact)])
                         for tag in tags]
    quarters = sorted({fact["end"] for concepts in verified.values() for _,entries in concepts for fact in entries},reverse=True)[:12]
    releases = []
    for end in quarters:
        rows = []
        for key,concepts in verified.items():
            for concept,entries in concepts:
                current = max((fact for fact in entries if fact["end"] == end),key=lambda fact:fact["filed"],default=None)
                if not current:
                    continue
                prior = next((fact for fact in entries if fact["accn"] == current["accn"]
                    and 350 <= (date.fromisoformat(end)-date.fromisoformat(fact["end"])).days <= 380
                    and abs(duration(current)-duration(fact)) <= 14),None)
                accn = current["accn"]
                citation = f"https://www.sec.gov/Archives/edgar/data/{cik}/{accn.replace('-','')}/{accn}-index.html"
                quote = f'{concept} | {current["start"]} to {end} | USD {current["val"]:,}'
                if prior:
                    quote += f' | {prior["start"]} to {prior["end"]} | USD {prior["val"]:,}'
                rows.append({"key":key,"label":TAGS[key][0],"current":current["val"]/1e6,
                             "prior":prior["val"]/1e6 if prior else None,"sourceUrl":citation,"quote":quote})
                break
        if rows:
            period = {"id":f"{ticker.lower()}-{end}","label":f"Ended {end}","ticker":ticker,"company":company,
                      "url":f"https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:010}.json",
                      "sourceName":"SEC EDGAR Company Facts","watched":True}
            releases.append({"period":period,"end":end,"rows":rows,"highlights":[],"tableHeader":f"Quarter ended {end} (USD millions)"})
    if not releases:
        raise ValueError("No supported quarterly US-GAAP income statement data was found.")
    return {"ticker":ticker,"cik":cik,"company":company,"releases":releases}

def create_edgar_loader(fetch=page):
    directory = ()
    loaded = 0
    def read(url):
        try:
            return fetch(url, headers={"User-Agent":os.getenv("SEC_USER_AGENT","Earnings Desk github.com/manas-z/earnings-review-agent"),
                                       "Accept":"application/json"},redirects=False,timeout=9).json()
        except Exception as error:
            raise ValueError(f"SEC EDGAR request failed. You can import its Company Facts JSON instead. {error}") from error
    def load(ticker,cik=None):
        nonlocal directory,loaded
        if not cik:
            if not directory or monotonic()-loaded > 86400:
                directory = tuple(read("https://www.sec.gov/files/company_tickers.json").values())
                loaded = monotonic()
            match = next((entry for entry in directory if entry["ticker"].replace("-",".") == ticker),None)
            if not match:
                raise ValueError("This ticker was not found in the SEC company directory.")
            cik = match["cik_str"]
        return facts_to_releases(ticker,read(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{int(cik):010}.json"),cik)
    return load
