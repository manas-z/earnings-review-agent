const $ = id => document.getElementById(id);
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const fmt = (value, unit) => typeof value !== 'number' ? '—' : unit === '% YoY' ? value + '%' : '$' + value.toLocaleString('en-US') + 'M';
const statusCopy = {verified: 'Verified', mismatch: 'Mismatch', missing: 'Missing', unavailable: 'Unavailable'};
let state;
let selection;
let busy = false;
let catalog = [];

function setPeriod(ticker, selected) {
  const available = catalog.filter(period => period.ticker === ticker);
  $('period').replaceChildren(...available.map(period => new Option(period.label, period.id)));
  if (available.some(period => period.id === selected)) $('period').value = selected;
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
  $('evidence-body').innerHTML = `
    <div class="source-name">${apple ? 'Apple consolidated financial statements' : 'Microsoft Investor Relations'}</div>
    <div class="source-date">${escape(state.source.tableHeader)}</div>
    <blockquote>${escape(fact.quote)}</blockquote>
    ${fact.calculation ? '<p class="calculation">' + escape(fact.calculation) + '</p>' : ''}
    <a href="${escape(href)}" target="_blank" rel="noopener noreferrer">${apple ? 'Open statement PDF ↗' : 'Open original release ↗'}</a>`;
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
  $('company').value = ticker;
  setPeriod(ticker, source.period.id);
  $('review-meta').textContent = 'Quarter ended ' + source.end + '  ·  ' + (source.origin === 'live' ? 'Live release' : 'Saved release');
  $('review-status').textContent = reviewStatus;
  $('review-status').className = 'badge ' + (waiting && needsCorrection ? 'warn' : final ? 'verified' : '');
  $('count').textContent = verified + ' / ' + checks.length + ' draft claims verified';
  $('metrics').innerHTML = checks.filter(fact => fact.id.endsWith('-usd')).map(fact => {
    const change = checks.find(item => item.id === fact.id.replace('-usd', '-yoy'));
    return `<div class="metric"><span>${escape(fact.label)}</span><strong>${fact.value === null ? '—' : '$' + (fact.value / 1000).toFixed(2) + 'B'}</strong><small>${escape(fmt(change?.value, '% YoY'))} year over year</small></div>`;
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

try {
  catalog = await request('/api/periods');
  setPeriod('MSFT', '2026-Q2');
  const reviewId = new URLSearchParams(location.search).get('review');
  if (reviewId) await run(() => request('/api/reviews/' + encodeURIComponent(reviewId)));
} catch (error) {
  notice(error.message, 'error');
}
