import {once} from 'node:events';
import {mkdtemp, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createApp} from '../server.mjs';
import {createWorkflow} from '../lib/workflow.mjs';
import {verify, factsFrom, asClaim} from '../lib/facts.mjs';
import {parseRelease, fetchRelease} from '../lib/sources.mjs';
import {companyFactsToReleases, createEdgarLoader} from '../lib/edgar.mjs';
import {createWatchlist} from '../lib/watchlist.mjs';
import {parseAnthropicProspectus} from '../lib/anthropic.mjs';
import {buildResearch, financeMoney} from '../public/research.mjs';

const releases = JSON.parse(await readFile(new URL('../data/releases.json', import.meta.url)));
const sample = releases.find(release => release.period.id === '2026-Q2');
const accession = '0000001234-26-000010';
const recent = {start:'2026-07-01',end:'2026-09-30',form:'10-Q',accn:accession,filed:'2026-10-20'};
const compare = {...recent,start:'2025-07-01',end:'2025-09-30'};
const secFacts = {cik:1234,entityName:'Fixture Company',facts:{'us-gaap':{
  Revenues:{units:{USD:[{...recent,val:20000000},{...compare,val:16000000},
    {...recent,start:'2026-01-01',val:55000000}]}},
  NetIncomeLoss:{units:{USD:[{...recent,val:3000000},
    {...compare,accn:'0000001234-25-000010',filed:'2025-10-20',val:2000000}]}},
}}};

test('parses quarterly values, rejects the same release under a different quarter', () => {
  const html = `<p>Microsoft Corp. today announced the following results for the quarter ended December 31, 2025</p>
  <p>Revenue was $81.3 billion and increased 17% (up 15% in constant currency)</p>
  <table><tr><td>Three Months Ended December 31,</td><td>Six Months Ended December 31,</td></tr>
  <tr><td>2025</td><td>2024</td><td>2025</td><td>2024</td></tr>
  <tr><td>Total revenue</td><td>81,273</td><td>69,632</td><td>158,946</td></tr>
  <tr><td>Operating income</td><td>38,275</td><td>31,653</td></tr>
  <tr><td>Net income</td><td>38,458</td><td>24,108</td></tr></table>`;
  const parsed = parseRelease(html, sample.period);
  const facts = factsFrom(parsed);
  assert.equal(facts.find(fact => fact.id === 'revenue-yoy').value, 17);
  assert.equal(facts.find(fact => fact.id === 'revenue-cc').value, 15);
  assert.throws(() => parseRelease(html, releases[0].period), /requested fiscal quarter/);
  assert.throws(() => parseRelease(html.replace('81,273', '---'), sample.period), /USD millions/);
});

test('fails closed on upstream non-success', async () => {
  await assert.rejects(fetchRelease(sample.period, async () => ({ok: false, status: 403})), /403/);
});

test('detects missing claims, incorrect units, duplicate claims, wrong evidence and unsupported IDs', () => {
  const facts = factsFrom(sample);
  const draft = facts.slice(0, -1).map(asClaim);
  draft[0].unit = 'USD billions';
  draft[1].sourceUrl = 'https://example.com';
  draft[2].evidence = 'unrelated evidence';
  draft.push(asClaim(facts[3]), {id: 'stock-price', value: 200});
  const report = verify(draft, facts);
  assert.deepEqual(report.checks.slice(0, 4).map(fact => fact.status), Array(4).fill('mismatch'));
  assert.equal(report.checks.at(-1).status, 'missing');
  assert.deepEqual(report.unexpected, ['stock-price']);
});

test('resumes a pending review from SQLite after recreating the workflow', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'earnings-review-'));
  const db = join(dir, 'checkpoints.sqlite');
  const first = await createWorkflow(db).start('restart', sample, 'example');
  assert.equal(first.waiting, true);
  assert.equal(first.verification.needsCorrection, true);
  const restarted = createWorkflow(db);
  await assert.rejects(restarted.decide('restart', 'approve'), /cannot/);
  const state = await restarted.decide('restart', 'correct');
  assert.equal(state.waiting, false);
  assert.equal(state.final.find(fact => fact.id === 'revenue-yoy').value, 17);
  await assert.rejects(restarted.decide('restart', 'reject'), /cannot/);
});

test('model downtime produces a reviewable draft without verified claims', async () => {
  const workflow = createWorkflow(':memory:', async () => { throw new Error('Offline'); });
  const state = await workflow.start('model', sample, 'ollama');
  assert.equal(state.modelError, 'Offline');
  assert.ok(state.verification.checks.every(fact => fact.status === 'missing'));
  const rejected = await workflow.decide('model', 'reject');
  assert.equal(rejected.final, null);
});

test('Apple statement values cite the financial PDF and keep reported comparison periods', async () => {
  const apple = releases.find(release => release.period.id === 'aapl-2026-Q1');
  const graph = createWorkflow();
  const draft = await graph.start('apple-release', apple, 'reference');
  assert.equal(draft.waiting, true);
  const state = await graph.decide('apple-release', 'approve');
  assert.equal(state.final.find(fact => fact.id === 'revenue-yoy').value, 16);
  assert.match(state.final[0].sourceUrl, /^https:\/\/www\.apple\.com\/newsroom\/pdfs\/.*\.pdf#page=1$/i);
});

test('EDGAR resolves a ticker to its CIK and compares discrete quarters from the same filing', async () => {
  const urls = [];
  const loader = createEdgarLoader(async url => {
    urls.push(url);
    const data = urls.length === 1 ? {0:{ticker:'EXMP',cik_str:1234}} : secFacts;
    return {ok:true,json:async () => data};
  });
  const entry = await loader('EXMP');
  assert.match(urls[1], /CIK0000001234\.json$/);
  const facts = factsFrom(entry.releases[0]);
  assert.equal(facts.find(fact => fact.id === 'revenue-usd').value,20);
  assert.equal(facts.find(fact => fact.id === 'revenue-yoy').value,25);
  assert.equal(facts.find(fact => fact.id === 'net-income-yoy').value,null);
  assert.ok(!facts.some(fact => fact.id.startsWith('operating-income')));
  assert.match(facts[0].sourceUrl,/\/1234\/000000123426000010\/0000001234-26-000010-index\.html$/);
  assert.throws(() => companyFactsToReleases('EXMP',secFacts,777),/not valid SEC/);
});

test('Anthropic’s prospectus parses discrete quarter comparisons and negative earnings', () => {
  const html = `<title>Anthropic, PBC - 424(b)(4)</title><table>
    <tr><td>Three Months Ended</td></tr><tr><td>(in millions)</td><td>September 30,2025</td><td>September 30,2026</td></tr>
    <tr><td>Revenue</td><td>$1,382</td><td>$16,956</td></tr>
    <tr><td>Operating income (loss)</td><td>(3,089)</td><td>(567)</td></tr>
    <tr><td>Net loss</td><td>$(12,138)</td><td>$(23,291)</td></tr>
    <tr><td>Change in fair value of convertible notes, derivative liabilities, and SAFEs</td><td>(9,165)</td><td>(21,936)</td></tr></table>`;
  const {releases:[latest,older]} = parseAnthropicProspectus(html);
  assert.equal(latest.period.id,'ant-2026-Q3');
  assert.equal(latest.rows[0].prior,1382);
  assert.equal(latest.rows[2].current,-23291);
  assert.equal(older.rows[0].prior,null);
  assert.equal(latest.items[0].amount,-21936);
  const insight = buildResearch(latest.rows);
  assert.ok(insight.revenueGrowth > 1100);
  assert.equal(insight.margin.toFixed(1),'-3.3');
  assert.equal(financeMoney(insight.net.current,1000,2),'−$23.29B');
  assert.throws(() => parseAnthropicProspectus(html.replace('Three Months Ended','Nine Months Ended')),/quarterly statements/);
});

test('ANT can be reviewed from the prospectus snapshot when SEC access fails', async t => {
  const unavailable = async () => {throw new Error('Forbidden');};
  const server = createApp({getAnthropic:unavailable,getEdgar:unavailable}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (path,body) => fetch(base + path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const saved = await post('/api/watchlist',{ticker:'ANT'});
  assert.equal(saved.status,201);
  assert.equal((await saved.json()).periods[0].id,'ant-2026-Q3');
  const review = await post('/api/reviews',{period:'ant-2026-Q3',source:'live',mode:'reference'});
  assert.equal(review.status,201);
  const state = await review.json();
  assert.equal(state.source.origin,'archive');
  assert.equal(state.source.items[0].amount,-21936);
});

test('watchlist keeps data after a failed refresh, supports imports and survives a restart', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'earnings-watch-'));
  const db = join(dir, 'watchlist.sqlite');
  const watchlist = createWatchlist(db);
  const server = createApp({watchlist,getEdgar:async () => {throw new Error('SEC EDGAR returned HTTP 403.');}}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (url,body,type='application/json') => fetch(base + url,{method:'POST',headers:{'content-type':type},body:JSON.stringify(body)});
  const route = '/api/watchlist';
  assert.equal((await post(route,{ticker:'../../foo'})).status,400);
  const added = await post(route,{ticker:'exmp'});
  assert.equal(added.status,201);
  assert.match((await added.json()).error,/403/);
  const imported = await post(route+'/EXMP/import',secFacts,'application/octet-stream');
  assert.equal(imported.status,200);
  assert.equal((await imported.json()).latest,'2026-09-30');
  const refreshed = await post(route+'/EXMP/refresh',{});
  assert.match((await refreshed.json()).error,/403/);
  assert.equal(createWatchlist(db).get('EXMP').releases[0].rows[0].current,20);
  const review = await post('/api/reviews',{period:'exmp-2026-09-30',source:'archive',mode:'reference'});
  assert.equal(review.status,201);
  assert.equal((await review.json()).source.period.sourceName,'SEC EDGAR Company Facts');
  assert.equal((await fetch(base + route + '/EXMP',{method:'DELETE'})).status,200);
  assert.equal(createWatchlist(db).get('EXMP'),undefined);
});

test('normal HTTP flow respects approval, rejects unknown input and exports corrected evidence', async t => {
  const server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const endpoint = '/api/reviews';
  const json = (url, body) => fetch(base + url, {
    method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body),
  });
  assert.equal((await fetch(base)).status, 200);
  assert.equal((await json(endpoint, {period: 'bad'})).status, 400);
  const created = await json(endpoint, {period: '2026-Q2', mode: 'example', source: 'archive'});
  assert.equal(created.status, 201);
  const {id, verification} = await created.json();
  assert.equal(verification.checks.find(item => item.id === 'revenue-yoy').claim.value, 15);
  assert.equal((await fetch(base + endpoint + '/' + id + '/export')).status, 409);
  assert.equal((await json(endpoint + '/' + id + '/decision', {decision: 'approve'})).status, 409);
  assert.equal((await json(endpoint + '/' + id + '/decision', {decision: 'correct'})).status, 200);
  const exportResponse = await fetch(base + endpoint + '/' + id + '/export');
  assert.equal(exportResponse.status, 200);
  assert.match(exportResponse.headers.get('content-disposition'), /microsoft-2026-q2.md/);
  assert.match(await exportResponse.text(), /\*\*17 % YoY\*\*/);
});
