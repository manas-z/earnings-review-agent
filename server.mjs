import express from 'express';
import {mkdirSync, readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createWorkflow} from './lib/workflow.mjs';
import {fetchRelease, periods} from './lib/sources.mjs';
import {applePeriods, fetchAppleRelease} from './lib/apple.mjs';
import {createWatchlist} from './lib/watchlist.mjs';
import {companyFactsToReleases, createEdgarLoader, normalizeTicker} from './lib/edgar.mjs';
import {fetchNvidia} from './lib/nvidia.mjs';
import {fetchAnthropic} from './lib/anthropic.mjs';

const archived = JSON.parse(readFileSync(new URL('./data/releases.json', import.meta.url)));
const antArchive = JSON.parse(readFileSync(new URL('./data/anthropic-prospectus.json', import.meta.url)));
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

function watchSummary(item) {
  const {releases, ...summary} = item;
  return {...summary, latest:releases[0]?.end ?? null, periods:releases.map(release => release.period)};
}

export function createApp({graph = createWorkflow(), getRelease = liveRelease, watchlist = createWatchlist(),
  getEdgar = createEdgarLoader(), getNvidia = fetchNvidia, getAnthropic = fetchAnthropic} = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({limit: '8kb'}));
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; frame-src https://www.tradingview-widget.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'Referrer-Policy': 'no-referrer',
    });
    const importing = /^\/api\/watchlist\/[^/]+\/import$/.test(req.path) && req.is('application/octet-stream');
    if (req.method === 'POST' && !req.is('application/json') && !importing) return res.status(415).json({error: 'Unexpected request format.'});
    return next();
  });
  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  const busy = new Set();
  const updateInFlight = new Map();
  async function updateTicker(ticker) {
    if (updateInFlight.has(ticker)) return updateInFlight.get(ticker);
    const update = (async () => {
      try {
        const existing = watchlist.get(ticker);
        let issuer;
        if (ticker === 'NVDA') issuer = await getNvidia();
        else if (ticker === 'ANT') {
          // Preserve the prospectus coverage while adding later SEC quarters when they become available.
          const baseline = await getAnthropic().catch(() => ({...antArchive,releases:antArchive.releases.map(release => ({...release,snapshot:true}))}));
          let recent;
          try {recent = await getEdgar(ticker,baseline.cik);} catch { /* The prospectus is still usable. */ }
          const prospective = new Set(baseline.releases.map(release => Date.parse(release.end)));
          const extra = recent?.releases.filter(release => !prospective.has(Date.parse(release.end))) ?? [];
          issuer = {...baseline,releases:[...baseline.releases,...extra].sort((a,b) => Date.parse(b.end) - Date.parse(a.end))};
        }
        else issuer = await getEdgar(ticker,existing?.cik);
        return watchlist.save(issuer);
      } catch (error) {
        return watchlist.fail(ticker,error.message);
      }
    })().finally(() => updateInFlight.delete(ticker));
    updateInFlight.set(ticker,update);
    return update;
  }

  app.get('/api/watchlist', (_req,res) => res.json(watchlist.list().map(watchSummary)));
  app.post('/api/watchlist', async (req,res) => {
    let ticker;
    try {ticker = normalizeTicker(req.body?.ticker);} catch (error) {return res.status(400).json({error:error.message});}
    if (catalog.some(period => period.ticker === ticker)) return res.status(409).json({error:'This company is already available in the company picker.'});
    return res.status(201).json(watchSummary(await updateTicker(ticker)));
  });
  app.post('/api/watchlist/:ticker/refresh', async (req,res) => {
    const entry = watchlist.get(req.params.ticker);
    if (!entry) return res.status(404).json({error:'Company is not on the watchlist.'});
    return res.json(watchSummary(await updateTicker(entry.ticker)));
  });
  app.post('/api/watchlist/:ticker/import', express.raw({type:'application/octet-stream',limit:'16mb'}), (req,res) => {
    const entry = watchlist.get(req.params.ticker);
    if (!entry) return res.status(404).json({error:'Add this ticker to the watchlist first.'});
    if (updateInFlight.has(entry.ticker)) return res.status(409).json({error:'Wait for the current refresh to finish.'});
    try {
      const payload = JSON.parse(req.body.toString('utf8'));
      return res.json(watchSummary(watchlist.save(companyFactsToReleases(entry.ticker,payload,entry.cik))));
    } catch (error) {
      return res.status(400).json({error:'Could not import SEC Company Facts. ' + error.message});
    }
  });
  app.delete('/api/watchlist/:ticker', (req,res) => {
    if (updateInFlight.has(req.params.ticker)) return res.status(409).json({error:'Wait for the current refresh to finish.'});
    return res.json({removed:watchlist.remove(req.params.ticker)});
  });
  app.get('/api/periods', (_req, res) => res.json([...catalog, ...watchlist.list().flatMap(item => item.releases.map(release => release.period))]));
  app.post('/api/reviews', async (req, res) => {
    const {period, mode, source} = req.body ?? {};
    const watched = watchlist.list().flatMap(item => item.releases).find(release => release.period.id === period);
    const selection = catalog.find(p => p.id === period) ?? watched?.period;
    if (!selection || !['reference', 'ollama', 'example'].includes(mode) || !['live', 'archive'].includes(source)
      || (mode === 'example' && (period !== '2026-Q2' || source !== 'archive'))) {
      return res.status(400).json({error: 'Choose a supported quarter, source and draft mode.'});
    }
    let release;
    try {
      if (watched) {
        const item = source === 'live' ? await updateTicker(selection.ticker) : watchlist.get(selection.ticker);
        if (source === 'live' && item.error) throw new Error(item.error);
        release = item.releases.find(candidate => candidate.period.id === period);
      } else {
        release = source === 'live' ? await getRelease(selection) : archived.find(item => item.period.id === period);
      }
      if (!release) throw new Error('The selected release is unavailable.');
    } catch (error) {
      return res.status(502).json({error: `${error.message} Try the saved release.`});
    }
    const id = randomUUID();
    const state = await graph.start(id, {...release, period: selection, origin: release.snapshot ? 'archive' : source}, mode);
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
    const filename = state.source.period.watched ? id : ticker === 'AAPL' ? 'apple-' + id.slice(5) : 'microsoft-' + id;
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
  const server = createApp({graph: createWorkflow(resolve(dir, 'reviews.sqlite')),watchlist:createWatchlist(resolve(dir,'watchlist.sqlite'))})
    .listen(port, '127.0.0.1');
  server.on('listening', () => console.log(`Earnings Desk at http://127.0.0.1:${port}`));
  server.on('error', error => { console.error(error.message); process.exitCode = 1; });
}
