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

const releases = JSON.parse(await readFile(new URL('../data/releases.json', import.meta.url)));
const sample = releases.find(release => release.period.id === '2026-Q2');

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
