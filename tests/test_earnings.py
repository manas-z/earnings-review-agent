import json
import sqlite3

import pytest

from earnings.app import ARCHIVED, ANT_ARCHIVE, create_app
from earnings.edgar import facts_to_releases
from earnings.facts import as_claim,facts_from,verify
from earnings.sources import parse_anthropic,parse_microsoft
from earnings.watchlist import Watchlist
from earnings.workflow import Workflow

SAMPLE=next(release for release in ARCHIVED if release["period"]["id"]=="2026-Q2")
ID="6dc87625-942d-4e16-a298-228832488ad1"
RECENT={"start":"2026-07-01","end":"2026-09-30","filed":"2026-10-20","accn":"0000001234-26-000010","form":"10-Q"}
PRIOR={**RECENT,"start":"2025-07-01","end":"2025-09-30"}
FILING={"cik":1234,"entityName":"Fixture Company","facts":{"us-gaap":{"Revenues":{"units":{"USD":[
    {**RECENT,"val":20_000_000},{**PRIOR,"val":16_000_000},{**RECENT,"start":"2026-01-01","val":55_000_000}
]}}}}}


def test_source_dates_and_negative_values():
    html="""<p>Microsoft today announced results for the quarter ended December 31, 2025.</p>
    <table><tr><td>Three Months Ended December 31,</td></tr><tr><td>2025</td><td>2024</td></tr>
    <tr><td>Total revenue</td><td>81,273</td><td>69,632</td></tr>
    <tr><td>Operating income</td><td>38,275</td><td>31,653</td></tr>
    <tr><td>Net income</td><td>38,458</td><td>24,108</td></tr></table>"""
    assert parse_microsoft(html,SAMPLE["period"])["rows"][0]["current"]==81273
    with pytest.raises(ValueError):
        parse_microsoft(html.replace("2025.","2024."),SAMPLE["period"])
    ant="""<title>Anthropic, PBC - 424(b)(4)</title><table><tr><td>Three Months Ended</td></tr>
    <tr><td>(in millions)</td><td>September 30,2025</td><td>September 30,2026</td></tr>
    <tr><td>Revenue</td><td>$1,382</td><td>$16,956</td></tr>
    <tr><td>Operating income (loss)</td><td>(3,089)</td><td>(567)</td></tr>
    <tr><td>Net loss</td><td>$(12,138)</td><td>$(23,291)</td></tr></table>"""
    assert parse_anthropic(ant)["releases"][0]["rows"][2]["current"]==-23291


def test_draft_verification_and_persistent_approval(tmp_path):
    db=tmp_path/"reviews.sqlite"
    first=Workflow(db).start(ID,SAMPLE,"example")
    assert first["waiting"] and first["verification"]["needsCorrection"]
    flow=Workflow(db)
    with pytest.raises(ValueError):
        flow.decide(ID,"approve")
    result=flow.decide(ID,"correct")
    assert next(fact["value"] for fact in result["final"] if fact["id"]=="revenue-yoy")==17
    assert not result["waiting"]
    with pytest.raises(ValueError):
        flow.decide(ID,"reject")
    facts=facts_from(SAMPLE)
    wrong=as_claim(facts[0])
    wrong["sourceUrl"]="https://example.com"
    result=verify([wrong,{"id":"unsupported"}],facts)
    assert result["checks"][0]["status"]=="mismatch" and result["unexpected"]==["unsupported"]


def test_legacy_pending_checkpoint_keeps_link_and_draft(tmp_path):
    old=tmp_path/"legacy.sqlite"
    payload=Workflow().start(ID,SAMPLE,"example")
    with sqlite3.connect(old) as db:
        db.execute("CREATE TABLE checkpoints(thread_id,checkpoint_ns,checkpoint_id,checkpoint)")
        db.execute("INSERT INTO checkpoints VALUES (?,?,?,?)",(ID,"","x",json.dumps({"channel_values":payload})))
    flow=Workflow(tmp_path/"new.sqlite")
    assert flow.import_legacy(old)==1 and flow.import_legacy(old)==0
    state=flow.read(ID)
    assert state["draft"]==payload["draft"] and state["waiting"]
    assert flow.decide(ID,"correct")["final"]


def test_report_export_and_watchlist_import(tmp_path):
    def offline(*_):
        raise ValueError("Forbidden")
    database=tmp_path/"watchlist.sqlite"
    app=create_app(watchlist=Watchlist(database),get_edgar=offline,get_anthropic=offline).test_client()
    start=app.post("/api/reviews",json={"period":"2026-Q2","source":"archive","mode":"example"})
    assert start.status_code==201
    review_id=start.json["id"]
    route=f"/api/reviews/{review_id}"
    assert app.get(route+"/export").status_code==409
    assert app.post(route+"/decision",json={"decision":"correct"}).status_code==200
    assert b"17 % YoY" in app.get(route+"/export").data
    ant=app.post("/api/watchlist",json={"ticker":"ANT"})
    assert ant.json["periods"][0]["id"]==ANT_ARCHIVE["releases"][0]["period"]["id"]
    assert app.post("/api/watchlist",json={"ticker":"exmp"}).status_code==201
    uploaded=app.post("/api/watchlist/EXMP/import",data=json.dumps(FILING),content_type="application/octet-stream")
    assert uploaded.status_code==200 and uploaded.json["latest"]=="2026-09-30"
    assert app.post("/api/watchlist/EXMP/refresh",json={}).json["error"]
    assert Watchlist(database).get("EXMP")["releases"][0]["rows"][0]["current"]==20
    facts=facts_from(facts_to_releases("EXMP",FILING)["releases"][0])
    assert facts[1]["value"]==25
