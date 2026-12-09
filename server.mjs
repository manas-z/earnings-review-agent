import express from 'express';
import {mkdirSync, readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createWorkflow} from './lib/workflow.mjs';
import {fetchRelease, periods} from './lib/sources.mjs';
import {applePeriods, fetchAppleRelease} from './lib/apple.mjs';

const archived = JSON.parse(readFileSync(new URL('./data/releases.json', import.meta.url)));
const catalog = [...periods.map(period => ({...period, ticker: 'MSFT', company: 'Microsoft'})), ...applePeriods];
const idPattern = /^[0-9a-f-]{36}$/;

export function formatBrief(state) {
  const {period, end, tableHeader} = state.source;
  const items = state.final.map(fact => [
    `### ${fact.label}`,
    `**${fact.value.toLocaleString('en-US')} ${fact.unit}**`,
    fact.calculation ? `Calculation: ${fact.calculation}` : '',
    `> ${fact.quote}`,
    `[Issuer source](${fact.sourceUrl})`,
  ].filter(Boolean).join('\n\n'));
  return [
    `# ${period.company ?? 'Microsoft'} · ${period.label} earnings brief`,
    `Quarter ended ${end}. ${tableHeader}.`,
    ...items,
    `Review: ${state.decision === 'correct' ? 'Verified values accepted and corrections applied' : 'Approved'}.`,
  ].join('\n\n') + '\n';
}

const liveRelease = period => period.ticker === 'AAPL' ? fetchAppleRelease(period) : fetchRelease(period);

export function createApp({graph = createWorkflow(), getRelease = liveRelease} = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({limit: '8kb'}));
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'Referrer-Policy': 'no-referrer',
    });
    if (req.method === 'POST' && !req.is('application/json')) return res.status(415).json({error: 'Expected JSON.'});
    return next();
  });
  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  const busy = new Set();
  app.get('/api/periods', (_req, res) => res.json(catalog));
  app.post('/api/reviews', async (req, res) => {
    const {period, mode, source} = req.body ?? {};
    const selection = catalog.find(p => p.id === period);
    if (!selection || !['reference', 'ollama', 'example'].includes(mode) || !['live', 'archive'].includes(source)
      || (mode === 'example' && (period !== '2026-Q2' || source !== 'archive'))) {
      return res.status(400).json({error: 'Choose a supported quarter, source and draft mode.'});
    }
    let release;
    try {
      release = source === 'live' ? await getRelease(selection) : archived.find(item => item.period.id === period);
      if (!release) throw new Error('The selected release is unavailable.');
    } catch (error) {
      return res.status(502).json({error: `${error.message} Try the saved release.`});
    }
    const id = randomUUID();
    const state = await graph.start(id, {...release, period: selection, origin: source}, mode);
    return res.status(201).json({id, ...state});
  });
  app.get('/api/reviews/:id', async (req, res) => {
    const state = idPattern.test(req.params.id) && await graph.read(req.params.id);
    return state ? res.json({id: req.params.id, ...state}) : res.status(404).json({error: 'Review not found.'});
  });
  app.post('/api/reviews/:id/decision', async (req, res) => {
    const {id} = req.params;
    if (!idPattern.test(id) || !await graph.read(id)) return res.status(404).json({error: 'Review not found.'});
    if (busy.has(id)) return res.status(409).json({error: 'This review is already being updated.'});
    busy.add(id);
    try {
      const state = await graph.decide(id, req.body.decision);
      return res.json({id, ...state});
    } catch (error) {
      return res.status(409).json({error: error.message});
    } finally {
      busy.delete(id);
    }
  });
  app.get('/api/reviews/:id/export', async (req, res) => {
    const state = idPattern.test(req.params.id) && await graph.read(req.params.id);
    if (!state) return res.status(404).json({error: 'Review not found.'});
    if (!state.final) return res.status(409).json({error: 'Approve this brief to export it.'});
    const {id, ticker} = state.source.period;
    const filename = ticker === 'AAPL' ? 'apple-' + id.slice(5) : 'microsoft-' + id;
    return res.attachment(filename.toLowerCase() + '.md').type('text/markdown').send(formatBrief(state));
  });
  app.use(express.static(fileURLToPath(new URL('./public', import.meta.url))));
  app.use((error, _req, res, _next) => {
    if (error.type === 'entity.parse.failed') return res.status(400).json({error: 'Invalid JSON.'});
    console.error(error);
    return res.status(error.status ?? 500).json({error: 'The request could not be completed.'});
  });
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT || 4175);
  const dir = resolve(process.env.EARNINGS_DATA_DIR || '.local');
  mkdirSync(dir, {recursive: true});
  const server = createApp({graph: createWorkflow(resolve(dir, 'reviews.sqlite'))}).listen(port, '127.0.0.1');
  server.on('listening', () => console.log(`Earnings Desk at http://127.0.0.1:${port}`));
  server.on('error', error => { console.error(error.message); process.exitCode = 1; });
}
