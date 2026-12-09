import os
from threading import Thread

import pytest
from waitress import create_server

pytestmark = pytest.mark.skipif(not os.getenv("RUN_BROWSER_TESTS"), reason="Opt-in browser test")

def run_browser(app, steps):
    from playwright.sync_api import sync_playwright
    server = create_server(app,host="127.0.0.1",port=0)
    thread = Thread(target=server.run,daemon=True)
    thread.start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(channel=os.environ.get("PLAYWRIGHT_CHANNEL"))
            try:
                steps(browser,"http://127.0.0.1:"+str(server.effective_port))
            finally:
                browser.close()
    finally:
        server.close()
        server.task_dispatcher.shutdown()
        thread.join(timeout=2)

import re

from earnings.app import ANT_ARCHIVE,create_app
from earnings.watchlist import Watchlist
from earnings.workflow import Workflow


def test_react_review_approval_watchlist_and_market_chart(tmp_path):
    def offline(*_):
        raise ValueError("Offline browser fixture")
    live = bool(os.getenv("EARNINGS_BROWSER_LIVE"))
    kwargs = {} if live else {"get_edgar":offline,"get_anthropic":lambda:ANT_ARCHIVE}
    app = create_app(workflow=Workflow(tmp_path/"reviews.sqlite"),watchlist=Watchlist(tmp_path/"watchlist.sqlite"),**kwargs)
    def steps(browser,url):
        from playwright.sync_api import expect
        page=browser.new_page(viewport={"width":1440,"height":960},accept_downloads=True)
        errors=[]
        page.on("pageerror",lambda error:errors.append(str(error)))
        page.goto(url)
        page.get_by_role("button",name="Load review example").click()
        expect(page.get_by_text("Draft 15%",exact=True)).to_be_visible()
        expect(page.locator("#evidence-body")).to_contain_text("81,273")
        page.screenshot(path=str(tmp_path/"earnings.png"),full_page=True)
        page.reload()
        page.get_by_role("button",name="Apply corrections and approve").click()
        with page.expect_download() as download:
            page.get_by_role("link",name="Download Markdown").click()
        assert download.value.suggested_filename=="microsoft-2026-q2.md"
        page.get_by_label("Company",exact=True).select_option("AAPL")
        page.get_by_role("button",name="Run review").click()
        expect(page.get_by_role("heading",name="Apple · FY2026 Q1")).to_be_visible()
        expect(page.get_by_role("link",name="Open statement PDF")).to_have_attribute("href",re.compile(r"\.pdf#page=1$"))
        if live:
            page.get_by_label("Stock ticker").fill("NVDA")
            page.get_by_role("button",name="Add company").click()
            page.get_by_role("button",name="Review latest").click()
            expect(page.get_by_role("heading",name=re.compile("^NVIDIA ·"))).to_be_visible()
            page.get_by_role("button",name="Remove NVDA").click()
            expect(page.get_by_text("NVDA removed from your watchlist.")).to_be_visible()
        page.get_by_label("Stock ticker").fill("ANT")
        page.get_by_role("button",name="Add company").click()
        page.get_by_role("button",name="Review latest").click()
        expect(page.get_by_role("heading",name=re.compile("^Anthropic ·"))).to_be_visible()
        expect(page.get_by_text(re.compile("Reported net loss was"))).to_be_visible()
        expect(page.get_by_title("ANT share-price chart")).to_have_attribute("src",re.compile("NASDAQ%3AANT"))
        if live:
            expect(page.frame_locator("#chart-host iframe").get_by_text(re.compile("Anthropic, PBC Class A")).first).to_be_visible(timeout=20000)
        mobile=browser.new_page(viewport={"width":390,"height":844},is_mobile=True,has_touch=True)
        mobile.goto(url)
        mobile.get_by_role("button",name="Run review").click()
        mobile.get_by_role("button",name="Reject",exact=True).click()
        expect(mobile.get_by_text("Review rejected")).to_be_visible()
        assert mobile.evaluate("document.documentElement.scrollWidth")==390
        assert not errors
    run_browser(app,steps)
