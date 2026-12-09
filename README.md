# Earnings Desk

A local review desk for Microsoft and Apple earnings. Pick a company and fiscal quarter, draft a short brief, and see the source evidence beside each figure. Approve the brief to export it as Markdown.

The app catches mistakes that a plausible summary can hide. For fiscal Q2 2026, Microsoft reported **17% revenue growth** and **15% growth in constant currency**. **Load review example** starts with a draft that mixes up the two. Select the highlighted claim to see the correct calculation and its source. [Original Microsoft release](https://www.microsoft.com/en-us/Investor/earnings/FY-2026-Q2/press-release-webcast)

![Earnings Desk showing a revenue growth discrepancy beside its source](docs/earnings-review.png)

## Run it

Requirements: Node.js 24 and npm. The default workflow uses bundled excerpts and needs no model, API key, or account.

```sh
npm ci
npm start
```

Open [localhost:4175](http://127.0.0.1:4175). Select a company and quarter and click **Run review**, or load the example. Click a claim to inspect the evidence. On the example, **Apply corrections and approve** replaces unsupported draft content with values backed by the statement. The Markdown download contains each figure and its source.

- **Saved release** works offline after installation. **Investor relations · live** checks the requested fiscal period before accepting Microsoft’s official HTML tables or Apple’s linked consolidated statement PDF.
- **Statement extraction** drafts from the financial table and release highlights. **Local AI · Ollama** asks a local model to draft the same claims and routes omissions or mismatches to review.
- For local AI, start [Ollama](https://ollama.com/) and run `ollama pull qwen3.5:4b`. Set `OLLAMA_MODEL` to select another installed model. Statement extraction stays available if Ollama is down.

## What happens during a review

1. Fetch or load the release and identify the three-month income statement. Keep reported growth and constant-currency growth as distinct fields.
2. Draft claims from the selected method. Check each field’s value, unit, source URL and exact evidence. Code calculates reported year-over-year growth from the two quarterly columns.
3. Pause using a LangGraph interrupt saved in SQLite. The review URL can resume the same review after restarting the server.
4. Approve, apply the verified corrections and approve, or reject. The export endpoint checks the saved decision. The review history records each step.

The app binds to loopback and stores its data under `.local/`. It is designed as a single-user research tool. The quarter picker covers ten Microsoft releases and three Apple releases. It focuses on revenue, operating income, net income, and related growth. Claims cite company-published evidence. Apple numbers link directly to the financial statement PDF. [Microsoft Investor Relations example](https://www.microsoft.com/en-us/Investor/earnings/FY-2026-Q2/press-release-webcast) · [Apple Newsroom example](https://www.apple.com/newsroom/2026/01/apple-reports-first-quarter-results/)

## Evaluation

Thirteen Microsoft and Apple earnings releases with 92 reference fields. Both paths get the same saved statement rows and press-release excerpts. The LLM baseline is a single prompt to Qwen 3.5 4B through Ollama. An evidence match requires the supporting statement row or highlight and its source URL, as well as the correct number and unit.

| Path | Correct value and unit | Correct value, unit and evidence | Drafts with omissions or mismatches |
|---|---:|---:|---:|
| Single local LLM prompt | 86 / 92 | 67 / 92 | 11 / 13 |
| Statement extraction and arithmetic | 92 / 92 | 92 / 92 | 0 / 13 |

The dataset is deliberately small and covers two known issuer layouts. The result measures extraction against saved reference numbers for those reports. The exact-evidence metric marks a numerically correct paraphrase as a failed citation. Review is still required before exporting either path.

```sh
npm test
npm run eval
npm run eval -- --ollama
```

See [per-quarter results](data/evaluation.json) and [reference values](data/expected.json). Rebuild the local excerpts against the supported issuer URLs with `npm run snapshot`. To run the browser check, install Chromium with `npx playwright install chromium` and run `npm run test:browser`.

## Stack

Node.js, Express, Cheerio, PDF.js, LangGraph, SQLite, Ollama, and a plain HTML/CSS/JavaScript frontend.
