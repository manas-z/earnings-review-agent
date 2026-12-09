# Earnings Desk

A local review desk for Microsoft earnings. Pick a fiscal quarter, draft a short brief, and see the source evidence beside each figure. Approve the brief to export it as Markdown.

The app catches mistakes that a plausible summary can hide. For fiscal Q2 2026, Microsoft reported **17% revenue growth** and **15% growth in constant currency**. **Load review example** starts with a draft that mixes up the two. Select the highlighted claim to see the correct calculation and its source. [Original Microsoft release](https://www.microsoft.com/en-us/Investor/earnings/FY-2026-Q2/press-release-webcast)

![Earnings Desk showing a revenue growth discrepancy beside its source](docs/earnings-review.png)

## Run it

Requirements: Node.js 24 and npm. The default workflow uses bundled excerpts and needs no model, API key, or account.

```sh
npm ci
npm start
```

Open [localhost:4173](http://127.0.0.1:4173). Select a quarter and click **Run review**, or load the example. Click a claim to inspect the evidence. On the example, **Apply corrections and approve** replaces unsupported draft content with values backed by the statement. The Markdown download contains each figure and its source.

- **Saved release** works offline after installation. **Investor relations · live** fetches the company’s official HTML and checks the requested fiscal period before accepting it.
- **Statement extraction** drafts from the financial table and release highlights. **Local AI · Ollama** asks a local model to draft the same claims and routes omissions or mismatches to review.
- For local AI, start [Ollama](https://ollama.com/) and run `ollama pull qwen3.5:4b`. Set `OLLAMA_MODEL` to select another installed model. Statement extraction stays available if Ollama is down.

## What happens during a review

1. Fetch or load the release and identify the three-month income statement. Keep reported growth and constant-currency growth as distinct fields.
2. Draft claims from the selected method. Check each field’s value, unit, source URL and exact evidence. Code calculates reported year-over-year growth from the two quarterly columns.
3. Pause using a LangGraph interrupt saved in SQLite. The review URL can resume the same review after restarting the server.
4. Approve, apply the verified corrections and approve, or reject. The export endpoint checks the saved decision. The review history records each step.

The app binds to loopback and stores its data under `.local/`. It is designed as a single-user research tool. It covers ten Microsoft releases available in the quarter picker and focuses on revenue, operating income, net income, and related growth. The independent input is Microsoft Investor Relations. The app does not compare figures to a second publisher’s filing or make trade recommendations.

## Evaluation

Ten Microsoft fiscal quarters with 74 reference fields. Both paths get the same saved statement rows and press-release excerpts. The LLM baseline is a single prompt to Qwen 3.5 4B through Ollama. An evidence match requires the supporting statement row or highlight and its source URL, as well as the correct number and unit.

| Path | Correct value and unit | Correct value, unit and evidence | Drafts with omissions or mismatches |
|---|---:|---:|---:|
| Single local LLM prompt | 71 / 74 | 55 / 74 | 8 / 10 |
| Statement extraction and arithmetic | 74 / 74 | 74 / 74 | 0 / 10 |

The dataset is deliberately small and limited to one issuer’s layout. The statement extraction result checks this supported layout against saved reference numbers. It does not estimate performance on unseen issuers. The exact-evidence metric can mark a numerically correct paraphrase as a failed citation. Review is still required before exporting either path.

```sh
npm test
npm run eval
npm run eval -- --ollama
```

See [per-quarter results](data/evaluation.json) and [reference values](data/expected.json). Rebuild the local excerpts against the supported Microsoft URLs with `npm run snapshot`. To run the browser check, install Chromium with `npx playwright install chromium` and run `npm run test:browser`.

## Stack

Node.js, Express, Cheerio, LangGraph, SQLite, Ollama, and a plain HTML/CSS/JavaScript frontend.
