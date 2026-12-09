# Earnings Desk

A local review desk for earnings and SEC filings. Pick a company and quarter, draft a short brief, and see the evidence beside each figure. Approve the brief to export it as Markdown.

The app catches mistakes that a plausible summary can hide. For fiscal Q2 2026, Microsoft reported **17% revenue growth** and **15% growth in constant currency**. **Load review example** starts with a draft that mixes up the two. Select the highlighted claim to see the correct calculation and its source. [Original Microsoft release](https://www.microsoft.com/en-us/Investor/earnings/FY-2026-Q2/press-release-webcast)

![Earnings Desk showing a revenue growth discrepancy beside its source](docs/earnings-review.png)

## Run it

Use Python 3.13 for the backend and Node.js 24 with npm to build React. The default workflow uses bundled excerpts and needs no model, API key, or account.

```powershell
py -3.13 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
npm ci
npm run build
.\.venv\Scripts\python.exe -m earnings.app
```

On macOS or Linux, use `python3.13 -m venv .venv` and `.venv/bin/python` in the Python commands.

Open [localhost:4175](http://127.0.0.1:4175). Select a company and quarter and click **Run review**, or load the example. Click a claim to inspect the evidence. On the example, **Apply corrections and approve** replaces unsupported draft content with values backed by the statement. The Markdown download contains each figure and its source.

- **Saved release** works offline after installation. **Investor relations · live** checks the requested fiscal period before accepting Microsoft’s official HTML tables or Apple’s linked consolidated statement PDF.
- **Statement extraction** drafts from the financial table and release highlights. **Local AI · Ollama** asks a local model to draft the same claims and routes omissions or mismatches to review.
- For local AI, start [Ollama](https://ollama.com/) and run `ollama pull qwen3.5:4b`. Set `OLLAMA_MODEL` to select another installed model. Statement extraction stays available if Ollama is down.

## Follow a company

Enter a U.S. ticker in **Company watchlist**, then click **Add company**. Try `NVDA` for live NVIDIA Newsroom results. Click **Review latest** to open the newest saved quarter, or choose an earlier available quarter from the company picker. **Refresh** checks that ticker for newly published data. The watchlist and saved figures persist across restarts, including when an upstream refresh fails.

For `ANT`, the desk reads seven quarterly periods from Anthropic’s final IPO prospectus and can use a bundled extract if SEC access fails. The watchlist can also pick up newer quarters through SEC Company Facts when available. [SEC prospectus](https://www.sec.gov/Archives/edgar/data/2130357/000162828026074944/anthropicpbc-424b4.htm?output=1)

## Read the report alongside the price

Open **Price & earnings** to see the company’s share-price history, revenue growth, operating margin, and reported profit or loss. Use the chart to check how shares traded around the report. Then ask what drove growth or losses, whether the business is generating cash, and what future growth the market price already assumes. Anthropic’s report also surfaces the disclosed financing valuation charge alongside its operating and net losses.

The chart is an internet-connected TradingView widget with an external chart link. Quotes may be delayed. A saved statement review remains available offline. [TradingView widget](https://www.tradingview.com/widget-docs/widgets/charts/symbol-overview/)

![Anthropic’s share-price chart beside its earnings changes and financing valuation charge](docs/anthropic-market-review.png)

Other supported SEC filers use the public EDGAR Company Facts API. If your network returns a 403 from EDGAR, the ticker is still saved. Use **Import SEC JSON** to attach a downloaded Company Facts file. Find the issuer’s CIK in [EDGAR Company Search](https://www.sec.gov/edgar/searchedgar/companysearch) and load the Company Facts JSON for its ten-digit CIK using the [SEC API documentation](https://www.sec.gov/search-filings/edgar-application-programming-interfaces). On an SEC-enabled network, set `SEC_USER_AGENT` to your app name and contact email. Automated fetching is on demand.

SEC reviews select quarterly USD facts from U.S. GAAP filings and link to the filing accession. The app leaves a metric or comparison unavailable when the relevant facts are absent. Filing coverage varies by company and format. The watchlist is for checking reported results and sources.

## What happens during a review

1. Fetch or load the release and identify the three-month income statement. Keep reported growth and constant-currency growth as distinct fields.
2. Draft claims from the selected method. Check each field’s value, unit, source URL and exact evidence. Code calculates reported year-over-year growth from the two quarterly columns.
3. Pause using a LangGraph interrupt saved in SQLite. The review URL can resume the same review after restarting the server.
4. Approve, apply the verified corrections and approve, or reject. The export endpoint checks the saved decision. The review history records each step.

The app binds to loopback and stores its data under `.local/`. The built-in archive contains ten Microsoft releases and three Apple releases. The statement review focuses on revenue, operating income, net income, and related growth. Apple numbers link directly to the financial statement PDF. [Microsoft Investor Relations example](https://www.microsoft.com/en-us/Investor/earnings/FY-2026-Q2/press-release-webcast) · [Apple Newsroom example](https://www.apple.com/newsroom/2026/01/apple-reports-first-quarter-results/)

## Evaluation

Thirteen Microsoft and Apple earnings releases with 92 reference fields. Both paths get the same saved statement rows and press-release excerpts. The LLM baseline is a single prompt to Qwen 3.5 4B through Ollama. An evidence match requires the supporting statement row or highlight and its source URL, as well as the correct number and unit.

| Path | Correct value and unit | Correct value, unit and evidence | Drafts with omissions or mismatches |
|---|---:|---:|---:|
| Single local LLM prompt | 86 / 92 | 67 / 92 | 11 / 13 |
| Statement extraction and arithmetic | 92 / 92 | 92 / 92 | 0 / 13 |

The dataset is deliberately small and covers two known issuer layouts. The result measures extraction against saved reference numbers for those reports. The exact-evidence metric marks a numerically correct paraphrase as a failed citation. Review is still required before exporting either path.

```sh
python -m pip install -r requirements-dev.txt
python -m pytest
python -m earnings.experiment eval
python -m earnings.experiment eval --ollama
```

Use the virtual environment’s Python for these commands. See [per-quarter results](data/evaluation.json) and [reference values](data/expected.json). Rebuild issuer excerpts with `python -m earnings.experiment snapshot`. To run the browser check, build React, install Chromium with `python -m playwright install chromium`, and set `RUN_BROWSER_TESTS=1` before running pytest. Set `EARNINGS_BROWSER_LIVE=1` to include live issuer sources and the TradingView widget.

## Stack

Python, Flask, LangGraph, LangChain’s Ollama integration, SQLite, Beautiful Soup, and pypdf power the backend. Vite builds the React interface. [Python graph](earnings/workflow.py)

The watchlist uses the existing `.local/watchlist.sqlite` file. The Python version imports existing review IDs, drafts, and decisions from `.local/reviews.sqlite` into `.local/reviews-python.sqlite` on startup. Pending reviews resume using a Python LangGraph interrupt.
