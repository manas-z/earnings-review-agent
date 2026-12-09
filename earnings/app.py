import json
import os
import re
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from threading import Lock
from uuid import uuid4

from flask import Flask, Response, jsonify, request, send_from_directory

from .edgar import create_edgar_loader, facts_to_releases, normalize_ticker
from .facts import research_summary
from .sources import fetch_anthropic, fetch_nvidia, fetch_release
from .watchlist import Watchlist
from .workflow import Workflow

ROOT = Path(__file__).resolve().parents[1]
ARCHIVED = json.loads((ROOT/"data/releases.json").read_text(encoding="utf-8"))
ANT_ARCHIVE = json.loads((ROOT/"data/anthropic-prospectus.json").read_text(encoding="utf-8"))
CATALOG = [{**release["period"],"ticker":release["period"].get("ticker","MSFT"),
            "company":release["period"].get("company","Microsoft")} for release in ARCHIVED]


def report_date(value):
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        return datetime.strptime(value,"%B %d, %Y")


def watch_summary(item):
    releases = item["releases"]
    return {**{key:value for key,value in item.items() if key!="releases"},
            "latest":releases[0]["end"] if releases else None,
            "periods":[release["period"] for release in releases]}


def format_brief(state):
    source = state["source"]
    period = source["period"]
    sections = [f'# {period.get("company","Microsoft")} · {period["label"]} earnings brief',
                f'Quarter ended {source["end"]}. {source["tableHeader"]}.']
    for fact in state["final"]:
        number = f'{fact["value"]:,.6f}'.rstrip("0").rstrip(".")
        sections.extend([f'### {fact["label"]}',f'**{number} {fact["unit"]}**'])
        if fact.get("calculation"):
            sections.append(f'Calculation: {fact["calculation"]}')
        sections.extend([f'> {fact["quote"]}',f'[Issuer source]({fact["sourceUrl"]})'])
    sections.append("Review: Verified values accepted and corrections applied." if state["decision"]=="correct" else "Review: Approved.")
    return "\n\n".join(sections)+"\n"


def review_payload(id_,state):
    source = state["source"]
    return {"id":id_,**state,"source":{**source,"research":research_summary(source["rows"])}}


def create_app(workflow=None, watchlist=None, get_release=fetch_release, get_edgar=None,
               get_nvidia=fetch_nvidia,get_anthropic=fetch_anthropic):
    workflow = workflow or Workflow()
    watchlist = watchlist or Watchlist()
    get_edgar = get_edgar or create_edgar_loader()
    app = Flask(__name__,static_folder=None)
    app.config["MAX_CONTENT_LENGTH"] = 16*1024*1024
    app.config["TRUSTED_HOSTS"] = ["127.0.0.1","localhost"]
    locks = defaultdict(Lock)
    lock_guard = Lock()

    def ticker_lock(ticker):
        with lock_guard:
            return locks[ticker]

    def load_ticker(ticker):
        with ticker_lock(ticker):
            try:
                existing = watchlist.get(ticker) or {}
                if ticker == "NVDA":
                    issuer = get_nvidia()
                elif ticker == "ANT":
                    try:
                        baseline = get_anthropic()
                    except Exception:
                        baseline = {**ANT_ARCHIVE,"releases":[{**release,"snapshot":True} for release in ANT_ARCHIVE["releases"]]}
                    try:
                        recent = get_edgar(ticker,baseline["cik"])["releases"]
                    except Exception:
                        recent = existing.get("releases",[])
                    indexed = {report_date(release["end"]):release for release in recent}
                    indexed.update({report_date(release["end"]):release for release in baseline["releases"]})
                    issuer = {**baseline,"releases":[indexed[day] for day in sorted(indexed,reverse=True)]}
                else:
                    issuer = get_edgar(ticker,existing.get("cik"))
                return watchlist.save(issuer)
            except Exception as error:
                return watchlist.fail(ticker,str(error))

    def watched_releases():
        return [release for item in watchlist.list() for release in item["releases"]]

    def body():
        data = request.get_json(silent=True)
        return data if isinstance(data,dict) else {}

    def review_state(id_):
        return workflow.read(id_) if re.fullmatch(r"[0-9a-f-]{36}",id_) else None

    @app.before_request
    def content_type():
        if request.method != "POST":
            return None
        importing = re.fullmatch(r"/api/watchlist/[^/]+/import",request.path)
        if not request.is_json and not (importing and request.mimetype == "application/octet-stream"):
            return {"error":"Unexpected request format."},415

    @app.errorhandler(413)
    def request_too_large(_error):
        return {"error":"The request exceeded the upload limit."},413

    @app.after_request
    def headers(response):
        response.headers["X-Content-Type-Options"]="nosniff"
        response.headers["Referrer-Policy"]="no-referrer"
        response.headers["Content-Security-Policy"]="default-src 'self'; frame-src https://www.tradingview-widget.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
        if request.path.startswith("/api/"):
            response.headers["Cache-Control"]="no-store"
        return response

    @app.get("/api/watchlist")
    def get_watchlist():
        return jsonify([watch_summary(item) for item in watchlist.list()])

    @app.post("/api/watchlist")
    def add():
        try:
            ticker = normalize_ticker(body().get("ticker"))
        except ValueError as error:
            return {"error":str(error)},400
        if ticker in {period["ticker"] for period in CATALOG}:
            return {"error":"This company is already available in the company picker."},409
        return watch_summary(load_ticker(ticker)),201

    @app.post("/api/watchlist/<ticker>/refresh")
    def refresh(ticker):
        if not watchlist.get(ticker):
            return {"error":"Company is not on the watchlist."},404
        return watch_summary(load_ticker(ticker))

    @app.post("/api/watchlist/<ticker>/import")
    def import_facts(ticker):
        if request.mimetype != "application/octet-stream":
            return {"error":"Upload SEC Company Facts JSON."},415
        with ticker_lock(ticker):
            entry = watchlist.get(ticker)
            if not entry:
                return {"error":"Add this ticker to the watchlist first."},404
            try:
                payload = json.loads(request.get_data())
                return watch_summary(watchlist.save(facts_to_releases(ticker,payload,entry["cik"])))
            except (TypeError,ValueError,AttributeError) as error:
                return {"error":"Could not import SEC Company Facts. "+str(error)},400

    @app.delete("/api/watchlist/<ticker>")
    def remove(ticker):
        with ticker_lock(ticker):
            return {"removed":watchlist.remove(ticker)}

    @app.get("/api/periods")
    def periods():
        return jsonify([*CATALOG,*(release["period"] for release in watched_releases())])

    @app.post("/api/reviews")
    def create():
        data = body()
        period,mode,source = data.get("period"),data.get("mode"),data.get("source")
        watched = next((release for release in watched_releases() if release["period"]["id"]==period),None)
        selection = next((entry for entry in CATALOG if entry["id"]==period),watched["period"] if watched else None)
        if (not selection or mode not in ("reference","ollama","example") or source not in ("archive","live")
                or (mode=="example" and (period!="2026-Q2" or source!="archive"))):
            return {"error":"Choose a supported quarter, source and draft mode."},400
        try:
            if watched and source=="live":
                item = load_ticker(selection["ticker"])
                if item["error"]:
                    raise ValueError(item["error"])
                release = next((row for row in item["releases"] if row["period"]["id"]==period),None)
            elif watched:
                release = watched
            elif source=="live":
                release = get_release(selection)
            else:
                release = next(row for row in ARCHIVED if row["period"]["id"]==period)
            if not release:
                raise ValueError("The selected release is unavailable.")
        except Exception as error:
            return {"error":f"{error} Try the saved release."},502
        id_ = str(uuid4())
        state = workflow.start(id_,{**release,"period":selection,"origin":"archive" if release.get("snapshot") else source},mode)
        return review_payload(id_,state),201

    @app.get("/api/reviews/<id_>")
    def read(id_):
        state = review_state(id_)
        return review_payload(id_,state) if state else ({"error":"Review not found."},404)

    @app.post("/api/reviews/<id_>/decision")
    def decide(id_):
        if not review_state(id_):
            return {"error":"Review not found."},404
        try:
            return review_payload(id_,workflow.decide(id_,body().get("decision")))
        except ValueError as error:
            return {"error":str(error)},409

    @app.get("/api/reviews/<id_>/export")
    def export(id_):
        state = review_state(id_)
        if not state:
            return {"error":"Review not found."},404
        if not state.get("final"):
            return {"error":"Approve this brief to export it."},409
        period = state["source"]["period"]
        name = period["id"]
        if not period.get("watched"):
            name = "apple-"+name[5:] if period.get("ticker")=="AAPL" else "microsoft-"+name
        return Response(format_brief(state),mimetype="text/markdown",
                        headers={"Content-Disposition":f'attachment; filename="{name.lower()}.md"'})

    @app.get("/")
    def home():
        return send_from_directory(ROOT/"dist","index.html")

    @app.get("/assets/<path:name>")
    def assets(name):
        return send_from_directory(ROOT/"dist/assets",name)

    return app


if __name__ == "__main__":
    from waitress import serve
    directory = Path(os.environ.get("EARNINGS_DATA_DIR",ROOT/".local")).resolve()
    directory.mkdir(parents=True,exist_ok=True)
    flow = Workflow(directory/"reviews-python.sqlite")
    imported = flow.import_legacy(directory/"reviews.sqlite")
    port = int(os.environ.get("PORT","4175"))
    print(f"Earnings Desk at http://127.0.0.1:{port} ({imported} existing reviews imported)",flush=True)
    serve(create_app(workflow=flow,watchlist=Watchlist(directory/"watchlist.sqlite")),host="127.0.0.1",port=port)
