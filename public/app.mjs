const $ = id => document.getElementById(id);
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const fmt = (value, unit) => typeof value !== 'number' ? '—' : unit === '% YoY' ? value + '%' : '$' + value.toLocaleString('en-US') + 'M';
const statusCopy = {verified: 'Verified', mismatch: 'Mismatch', missing: 'Missing', unavailable: 'Unavailable'};
let state;
let selection;
let busy = false;
let catalog = [];
let watchlist = [];

function setPeriod(ticker, selected) {
  const available = catalog.filter(period => period.ticker === ticker);
  $('period').replaceChildren(...available.map(period => new Option(period.label, period.id)));
  if (available.some(period => period.id === selected)) $('period').value = selected;
}

function setCompanies(selected, period) {
  const companies = new Map(catalog.map(({ticker,company}) => [ticker,company]));
  $('company').replaceChildren(...[...companies].map(([ticker,company]) => new Option(company,ticker)));
  if (companies.has(selected)) $('company').value = selected;
  setPeriod($('company').value,period);
}

function renderWatchlist() {
  $('watch-items').innerHTML = watchlist.map(item => {
    const ticker = escape(item.ticker);
    const period = item.periods[0];
    return `<article class="watch-row"><div><strong>${ticker}</strong> <span>${escape(item.company ?? 'Waiting for source')}</span>
      <p>${item.latest ? 'Latest available quarter · ' + escape(item.latest) : 'No quarterly data saved'}${item.error ? ' · ' + escape(item.error) : ''}</p></div>
      <div class="watch-actions">${period ? '<button class="secondary" data-watch="review" data-ticker="' + ticker + '">Review latest</button>' : ''}
      <button class="secondary" data-watch="refresh" data-ticker="${ticker}">Refresh</button>
      <button class="secondary" data-watch="import" data-ticker="${ticker}">Import SEC JSON</button>
      <button class="secondary" data-watch="remove" data-ticker="${ticker}" aria-label="Remove ${ticker}">Remove</button></div></article>`;
  }).join('');
}

async function refreshCatalog(selected = $('company').value, period = $('period').value) {
  [catalog,watchlist] = await Promise.all([request('/api/periods'),request('/api/watchlist')]);
  setCompanies(selected,period);
  renderWatchlist();
}

async function watchRequest(url, options) {
  const response = await fetch(url,options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'Could not update the watchlist.');
  return result;
}

async function request(url, body) {
  const response = await fetch(url, body === undefined ? {} : {
    method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'The request failed.');
  return result;
}

function notice(message = '', kind = '') {
  $('notice').hidden = !message;
  $('notice').textContent = message;
  $('notice').className = kind;
}

function evidence(fact) {
  selection = fact.id;
  $('evidence-label').textContent = fact.label;
  const href = fact.sourceUrl;
  const apple = state.source.period.ticker === 'AAPL';
  const sourceName = state.source.period.sourceName ?? (apple ? 'Apple consolidated financial statements' : 'Microsoft Investor Relations');
  const sourceAction = apple ? 'Open statement PDF' : sourceName.startsWith('SEC') ? 'Open SEC filing' : 'Open original release';
  $('evidence-body').innerHTML = `
    <div class="source-name">${escape(sourceName)}</div>
    <div class="source-date">${escape(state.source.tableHeader)}</div>
    <blockquote>${escape(fact.quote)}</blockquote>
    ${fact.calculation ? '<p class="calculation">' + escape(fact.calculation) + '</p>' : ''}
    <a href="${escape(href)}" target="_blank" rel="noopener noreferrer">${sourceAction} ↗</a>`;
  document.querySelectorAll('[data-check]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.check === fact.id)));
}

function render(next) {
  state = next;
  const {source, verification, waiting, final} = state;
  const {checks, needsCorrection, unexpected} = verification;
  const verified = checks.filter(fact => fact.status === 'verified').length;
  const reviewStatus = waiting ? needsCorrection ? 'Needs review' : 'Ready for approval' : final ? 'Approved' : 'Rejected';
  $('empty').hidden = true;
  $('review').hidden = false;
  $('review-title').textContent = (source.period.company ?? 'Microsoft') + ' · ' + source.period.label;
  const ticker = source.period.ticker ?? 'MSFT';
  $('ticker').textContent = ticker;
  if (!Array.from($('company').options).some(option => option.value === ticker)) {
    $('company').add(new Option(source.period.company ?? ticker,ticker));
  }
  $('company').value = ticker;
  setPeriod(ticker, source.period.id);
  $('review-meta').textContent = 'Quarter ended ' + source.end + '  ·  ' + (source.origin === 'live' ? 'Live release' : 'Saved release');
  $('review-status').textContent = reviewStatus;
  $('review-status').className = 'badge ' + (waiting && needsCorrection ? 'warn' : final ? 'verified' : '');
  $('count').textContent = verified + ' / ' + checks.length + ' draft claims verified';
  $('metrics').innerHTML = checks.filter(fact => fact.id.endsWith('-usd')).map(fact => {
    const change = checks.find(item => item.id === fact.id.replace('-usd', '-yoy'));
    return `<div class="metric"><span>${escape(fact.label)}</span><strong>${fact.value === null ? '—' : '$' + (fact.value / 1000).toFixed(2) + 'B'}</strong><small>${change?.value == null ? 'Prior-year comparison unavailable' : escape(fmt(change.value, '% YoY')) + ' year over year'}</small></div>`;
  }).join('');
  $('checks').innerHTML = checks.map(fact => `
    <button class="check" data-check="${escape(fact.id)}" aria-pressed="false">
      <span class="check-name">${escape(fact.label)}${fact.status === 'mismatch' ? '<small>Draft ' + escape(fmt(fact.claim?.value, fact.unit)) + '</small>' : ''}</span>
      <span class="check-value">${escape(fmt(fact.value, fact.unit))}</span>
      <span class="badge ${escape(fact.status)}">${statusCopy[fact.status]}</span>
    </button>`).join('') + (unexpected.length ? '<p class="extra">Unsupported claims omitted: ' + escape(unexpected.join(', ')) + '</p>' : '');
  const first = checks.find(fact => fact.id === selection) ?? checks.find(fact => fact.status === 'mismatch') ?? checks[0];
  $('checks').querySelectorAll('button').forEach(button => button.addEventListener('click', () => {
    evidence(checks.find(fact => fact.id === button.dataset.check));
  }));
  evidence(first);
  $('events').innerHTML = state.events.map(event => '<li>' + escape(event) + '</li>').join('');
  const actions = $('actions');
  if (waiting) {
    const label = needsCorrection ? 'Apply corrections and approve' : 'Approve brief';
    actions.innerHTML = `<div><strong>Reviewer decision</strong><p>${needsCorrection ? 'Compare the highlighted draft claims with their sources.' : 'Confirm the sourced figures to unlock export.'}</p></div>
      <div class="action-buttons"><button class="secondary" data-decision="reject">Reject</button><button class="primary" data-decision="${needsCorrection ? 'correct' : 'approve'}">${label}</button></div>`;
    actions.querySelectorAll('button').forEach(button => button.addEventListener('click', () => run(
      () => request('/api/reviews/' + state.id + '/decision', {decision: button.dataset.decision})
    )));
  } else {
    actions.innerHTML = final
      ? `<div><strong>Approved brief</strong><p>The export includes the figures, calculations and source links.</p></div><a class="primary" href="/api/reviews/${escape(state.id)}/export">Download Markdown ↓</a>`
      : '<div><strong>Review rejected</strong><p>Choose a quarter to start another review.</p></div>';
  }
}

async function run(operation, loading = 'Updating review…') {
  if (busy) return;
  busy = true;
  document.querySelectorAll('form button, form select, #example, [data-decision]').forEach(el => { el.disabled = true; });
  notice(loading, 'loading');
  try {
    const next = await operation();
    if (next.id !== state?.id) selection = undefined;
    history.replaceState(null, '', '/?review=' + encodeURIComponent(next.id));
    render(next);
    if (next.modelError) {
      notice('The local model did not return a usable draft. You can still approve the source-backed figures.', 'error');
    } else if (next.mode === 'example' && next.waiting) {
      notice('Example draft · Reported revenue growth was deliberately entered as 15% to demonstrate the verification step.', 'info');
    } else {
      notice();
    }
  } catch (error) {
    notice(error.message, 'error');
  } finally {
    busy = false;
    document.querySelectorAll('form button, form select, #example, [data-decision]').forEach(el => { el.disabled = false; });
  }
}

$('review-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = Object.fromEntries(new FormData(event.currentTarget));
  run(() => request('/api/reviews', form), form.mode === 'ollama' ? 'Reading the release and drafting with Ollama…' : 'Checking the quarterly statement…');
});
$('example').addEventListener('click', () => {
  run(() => request('/api/reviews', {period: '2026-Q2', mode: 'example', source: 'archive'}), 'Loading example release…');
});
$('company').addEventListener('change', event => setPeriod(event.currentTarget.value));
$('watch-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = $('watch-form').querySelector('button');
  button.disabled = true;
  notice('Looking up quarterly statements…','loading');
  try {
    const item = await request('/api/watchlist',{ticker:$('watch-ticker').value});
    await refreshCatalog(item.ticker);
    $('watch-ticker').value = '';
    notice(item.error ? item.ticker + ' saved. ' + item.error : item.ticker + ' added to your watchlist.',item.error ? 'error' : 'info');
  } catch (error) {
    notice(error.message,'error');
  } finally {
    button.disabled = false;
  }
});
$('watch-items').addEventListener('click', async event => {
  const button = event.target.closest('[data-watch]');
  if (!button) return;
  const item = watchlist.find(entry => entry.ticker === button.dataset.ticker);
  if (!item) return;
  const url = '/api/watchlist/' + encodeURIComponent(item.ticker);
  if (button.dataset.watch === 'review') {
    return run(() => request('/api/reviews',{period:item.periods[0].id,source:'archive',mode:'reference'}),'Reviewing the saved quarter…');
  }
  if (button.dataset.watch === 'import') {
    const choice = document.createElement('input');
    choice.type = 'file';
    choice.accept = '.json,application/json';
    choice.addEventListener('change', async () => {
      if (!choice.files[0]) return;
      try {
        await watchRequest(url + '/import',{method:'POST',headers:{'content-type':'application/octet-stream'},body:choice.files[0]});
        await refreshCatalog(item.ticker);
        notice('SEC quarterly data imported for ' + item.ticker + '.','info');
      } catch (error) {notice(error.message,'error');}
    });
    choice.click();
    return;
  }
  button.disabled = true;
  try {
    if (button.dataset.watch === 'refresh') {
      const refreshed = await request(url + '/refresh',{});
      await refreshCatalog(item.ticker);
      notice(refreshed.error ?? 'Checked ' + item.ticker + ' for newer earnings.',refreshed.error ? 'error' : 'info');
    } else {
      await watchRequest(url,{method:'DELETE'});
      await refreshCatalog();
      notice(item.ticker + ' removed from your watchlist.','info');
    }
  } catch (error) {
    notice(error.message,'error');
  } finally {button.disabled = false;}
});

try {
  await refreshCatalog('MSFT', '2026-Q2');
  const reviewId = new URLSearchParams(location.search).get('review');
  if (reviewId) await run(() => request('/api/reviews/' + encodeURIComponent(reviewId)));
} catch (error) {
  notice(error.message, 'error');
}
