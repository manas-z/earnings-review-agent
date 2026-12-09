import io
import re
from datetime import date, datetime
from urllib.parse import urljoin

import httpx
from bs4 import BeautifulSoup
from pypdf import PdfReader

ANT_URL = "https://www.sec.gov/Archives/edgar/data/2130357/000162828026074944/anthropicpbc-424b4.htm?output=1"
ORDINAL = {1:"first",2:"second",3:"third",4:"fourth"}
QUARTER_END = re.compile(r"quarter ended ([A-Za-z]+ \d{1,2}, \d{4})", re.I)


def clean(text):
    return " ".join(text.split())


def tables(soup):
    for table in soup.find_all("table"):
        rows = []
        for row in table.find_all("tr"):
            if row.find_parent("table") is not table:
                continue
            cells = [clean(cell.get_text()) for cell in row.find_all(["td","th"], recursive=False)]
            rows.append([cell for cell in cells if cell and cell != "$"])
        yield rows


def page(url, *, headers=None, redirects=True, timeout=15):
    response = httpx.get(url, headers=headers, follow_redirects=redirects, timeout=timeout)
    if not response.is_success:
        raise ValueError(f"Source returned HTTP {response.status_code}.")
    return response


def money(cell):
    cell = re.sub(r"[$,\s]", "", cell)
    if not re.fullmatch(r"\d+|\(\d+\)", cell):
        raise ValueError("The source contains an unexpected financial cell.")
    return int(cell.replace("(", "-").replace(")", ""))


def regular_row(lines, label):
    row = next(item for item in lines if item and item[0] == label)
    return {"label":label,"current":money(row[1]),"prior":money(row[2]),"quote":" | ".join(row)}


def parse_microsoft(html, period):
    soup = BeautifulSoup(html, "lxml")
    labels = ("Total revenue","Operating income","Net income")
    income = next((table for table in tables(soup) if
                   all(any(row and row[0] == label for row in table) for label in labels)
                   and any(row and row[0].startswith("Three Months Ended") for row in table)), None)
    lines = dict.fromkeys(clean(el.get_text()) for el in soup.find_all(["p","li","div"]))
    end = next((match for line in lines if len(line) < 800
                and re.search(r"today announced (?:the following |its )?results for the quarter ended",line,re.I)
                and (match := QUARTER_END.search(line))), None)
    if not income or not end:
        raise ValueError("The release could not be matched to the requested fiscal quarter.")
    end = end[1]
    parsed = datetime.strptime(end, "%B %d, %Y")
    year = period["year"] - (period["quarter"] < 3)
    years = next((row for row in income if len(row) >= 2 and all(re.fullmatch(r"20\d{2}", x) for x in row)), [])
    if parsed.year != year or parsed.month != {1:9,2:12,3:3,4:6}[period["quarter"]] or years[:2] != [str(year),str(year-1)]:
        raise ValueError("The release could not be matched to the requested fiscal quarter.")
    highlights = [line for line in lines if len(line) < 800 and re.match(
        r"^(?:[·•]\s*)?(?:Revenue|Operating income|Net income)\s+(?:was|on a GAAP basis)",line,re.I)][:8]
    header = next(row[0] for row in income if row and row[0].startswith("Three Months Ended"))
    return {"period":period,"end":end,"rows":[regular_row(income,label) for label in labels],
            "tableHeader":f"{header} {year} and {year-1} (USD millions)","highlights":highlights}


def fetch_apple(period):
    soup = BeautifulSoup(page(period["url"]).text, "lxml")
    phrase = f'fiscal {period["year"]} {ORDINAL[period["quarter"]]} quarter ended'
    intro = next((line for el in soup.find_all(["p","div"]) if
                  len(line := clean(el.get_text())) < 700 and phrase in line), "")
    end = QUARTER_END.search(intro)
    if not end:
        raise ValueError("The Apple release does not match the selected quarter.")
    end = end[1]
    href = next((a["href"] for a in soup.select("a[href]") if a["href"].startswith("/newsroom/pdfs/")
                 and a["href"].lower().endswith("financial_statements.pdf")), None)
    if not href:
        raise ValueError("The consolidated financial statements PDF is missing.")
    url = urljoin(period["url"],href)
    pdf = page(url, redirects=False).content
    if len(pdf) > 8_000_000:
        raise ValueError("The Apple PDF exceeded the size limit.")
    lines = [line for raw in PdfReader(io.BytesIO(pdf)).pages[0].extract_text().splitlines()
             if (line := clean(raw))]
    header = " ".join(lines[:12])
    month_day,year = end.split(", ")
    if not all(part in header for part in ("STATEMENTS OF OPERATIONS","Three Months Ended",month_day,year,str(int(year)-1))):
        raise ValueError("The Apple financial statement does not match the selected quarter.")
    rows = []
    for label in ("Total net sales","Operating income","Net income"):
        compact = label.replace(" ","")
        at = next((i for i,line in enumerate(lines) if line.replace(" ","").startswith(compact)),None)
        if at is None:
            raise ValueError("Missing Apple statement row: " + label)
        quote = lines[at]
        numbers = re.findall(r"\b\d{1,3}(?:,\d{3})+\b",quote)
        if not numbers and re.fullmatch(r"[$\s\d,]+", lines[at+1]):
            quote += " " + lines[at+1]
            numbers = re.findall(r"\b\d{1,3}(?:,\d{3})+\b",quote)
        if len(numbers) < 2:
            raise ValueError("Missing Apple quarterly numbers for " + label)
        rows.append({"label":label,"current":money(numbers[0]),"prior":money(numbers[1]),"quote":quote})
    return {"period":period,"end":end,"rows":rows,"statementUrl":url,"highlights":[intro],
            "tableHeader":f"Three months ended {end} and prior-year quarter (USD millions)"}


def fetch_release(period):
    return fetch_apple(period) if period["ticker"] == "AAPL" else parse_microsoft(page(period["url"]).text,period)


def fetch_nvidia(now=None):
    now = now or date.today()
    candidates = [(fiscal,quarter) for year in [now.year,now.year-1]
                  for fiscal,quarter,month in [(year+1,3,11),(year+1,2,8),(year+1,1,5),(year,4,2)]
                  if year != now.year or month <= now.month][:4]
    releases = []
    for year,quarter in candidates:
        suffix = "fourth-quarter-and-fiscal-" if quarter == 4 else ORDINAL[quarter] + "-quarter-fiscal-"
        url = "https://nvidianews.nvidia.com/news/nvidia-announces-financial-results-for-" + suffix + str(year)
        response = httpx.get(url, follow_redirects=True, timeout=10)
        if response.status_code == 404:
            continue
        response.raise_for_status()
        soup = BeautifulSoup(response.text,"lxml")
        heading = clean(soup.h1.get_text()) if soup.h1 else ""
        if ORDINAL[quarter] + " quarter" not in heading.lower() or str(year) not in heading:
            raise ValueError("NVIDIA release did not match this fiscal quarter.")
        end = next((match[1] for p in soup.find_all("p") if (match := QUARTER_END.search(clean(p.get_text())))), None)
        labels = ("Revenue","Operating income","Net income")
        income = next((table for table in tables(soup) if
                       any(row and row[0] == "Three Months Ended" for row in table)
                       and all(any(row and row[0] == label for row in table) for label in labels)), None)
        if not income or not end or not any(row and row[0] == end.split(",")[0]+"," for row in income):
            raise ValueError("Could not locate the matching NVIDIA three-month income statement.")
        period = {"id":f"nvda-{year}-Q{quarter}","year":year,"quarter":quarter,"label":f"FY{year} Q{quarter}",
                  "ticker":"NVDA","company":"NVIDIA","url":url,"sourceName":"NVIDIA Newsroom","watched":True}
        releases.append({"period":period,"end":end,"rows":[regular_row(income,label) for label in labels],
                         "tableHeader":f"Three months ended {end} and prior-year quarter (USD millions)","highlights":[]})
    if not releases:
        raise ValueError("No NVIDIA releases were available.")
    return {"ticker":"NVDA","company":"NVIDIA","cik":1045810,"releases":releases}


def parse_anthropic(html):
    soup = BeautifulSoup(html,"lxml")
    if not soup.title or not re.search(r"Anthropic.*424\(b\)\(4\)",soup.title.get_text(),re.I):
        raise ValueError("The source is not Anthropic’s final IPO prospectus.")
    metrics = dict(zip(("revenue","operating-income","net-income"),("Revenue","Operating income (loss)","Net loss")))
    income = next((table for table in tables(soup) if all(any(row and row[0] == label for row in table)
        for label in ["Three Months Ended","(in millions)",*metrics.values()])), None)
    if not income:
        raise ValueError("Could not locate the quarterly statements in Anthropic’s prospectus.")
    dates = [datetime.strptime(re.sub(r",\s*",", ",cell),"%B %d, %Y").date()
             for cell in next(row for row in income if row and row[0] == "(in millions)")[1:]]
    by_date = {(period.year,period.month):index for index,period in enumerate(dates)}
    charge = next((row for row in income if row and row[0].startswith("Change in fair value of convertible notes")), None)
    releases = []
    for index,end in enumerate(dates):
        year,quarter = end.year,end.month//3
        prior_index = by_date.get((year-1,end.month))
        label = f"{end:%B} {end.day}, {year}"
        rows = []
        for key,name in metrics.items():
            cells = next(row for row in income if row and row[0] == name)
            quote = f"{name} | {label} {cells[index+1]}"
            prior = None
            if prior_index is not None:
                prior = money(cells[prior_index+1])
                previous = dates[prior_index]
                quote += f" | {previous:%B} {previous.day}, {previous.year} {cells[prior_index+1]}"
            rows.append({"key":key,"label":name,"current":money(cells[index+1]),"prior":prior,"quote":quote})
        items = [{"title":charge[0],"amount":money(charge[index+1]),"sourceUrl":ANT_URL}] if charge else []
        period = {"id":f"ant-{year}-Q{quarter}","label":f"FY{year} Q{quarter}","ticker":"ANT","company":"Anthropic",
                  "exchange":"NASDAQ","sourceName":"Anthropic final IPO prospectus","url":ANT_URL,"watched":True}
        releases.append({"period":period,"end":label,"rows":rows,"highlights":[],"items":items,
                         "tableHeader":"Quarterly results (USD millions)"})
    return {"ticker":"ANT","company":"Anthropic","cik":2130357,"releases":list(reversed(releases))}


def fetch_anthropic():
    return parse_anthropic(page(ANT_URL, redirects=False).text)
