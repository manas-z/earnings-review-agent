import {readFile, writeFile} from 'node:fs/promises';
import {factsFrom, ollamaDraft, verify} from '../lib/facts.mjs';
import {createWorkflow} from '../lib/workflow.mjs';

const read = async name => JSON.parse(await readFile(new URL('../data/' + name, import.meta.url)));
const expected = await read('expected.json');
const releases = await read('releases.json');
const runModel = process.argv.includes('--ollama');
const ids = ['revenue-usd', 'revenue-yoy', 'operating-income-usd', 'operating-income-yoy', 'net-income-usd', 'net-income-yoy', 'revenue-cc', 'operating-income-cc'];
const graph = createWorkflow();

const cases = [];
for (const release of releases) {
  const id = release.period.id;
  const labels = Object.fromEntries(ids.map((key, i) => [key, expected[id][i]]).filter(([,value]) => value != null));
  const facts = factsFrom(release);
  const state = await graph.start(id, release, 'reference');
  const result = await graph.decide(id, 'approve');
  const referenceCorrect = result.final.filter(fact => labels[fact.id] === fact.value).length;
  if (referenceCorrect !== Object.keys(labels).length || result.final.length !== referenceCorrect) process.exitCode = 1;
  const row = {period: id, fields: Object.keys(labels).length, referenceCorrect, referenceVerified: state.verification.checks.filter(f => f.status === 'verified').length};
  if (runModel) {
    const start = performance.now();
    try {
      const claims = await ollamaDraft(release, facts);
      const review = verify(claims, facts);
      row.modelValueCorrect = facts.filter(f => claims.filter(c => c?.id === f.id).length === 1
        && claims.some(c => c?.id === f.id && c.value === labels[f.id] && c.unit === f.unit)).length;
      row.modelCitationCorrect = review.checks.filter(f => f.status === 'verified' && f.value === labels[f.id]).length;
      row.modelNeedsReview = review.needsCorrection;
      row.modelUnexpected = review.unexpected.length;
    } catch (error) {
      row.modelError = error.message;
      row.modelNeedsReview = true;
      row.modelValueCorrect = 0;
      row.modelCitationCorrect = 0;
    }
    row.modelSeconds = Number(((performance.now() - start) / 1000).toFixed(2));
  }
  console.log(JSON.stringify(row));
  cases.push(row);
}
const total = key => cases.reduce((sum, row) => sum + (row[key] ?? 0), 0);
const report = {releases: cases.length, fields: total('fields'), referenceCorrect: total('referenceCorrect'), cases};
if (runModel) Object.assign(report, {
  model: process.env.OLLAMA_MODEL || 'qwen3.5:4b',
  modelValueCorrect: total('modelValueCorrect'),
  modelCitationCorrect: total('modelCitationCorrect'),
  modelReviewCases: cases.filter(row => row.modelNeedsReview).length,
  modelErrors: cases.filter(row => row.modelError).length,
});
console.log(JSON.stringify(Object.fromEntries(Object.entries(report).filter(([key]) => key !== 'cases'))));
if (runModel) await writeFile(new URL('../data/evaluation.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
