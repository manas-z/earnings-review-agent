const day = 86_400_000;
const tags = {
  revenue: ['RevenueFromContractWithCustomerExcludingAssessedTax','Revenues','SalesRevenueNet','RevenueFromContractWithCustomerIncludingAssessedTax'],
  'operating-income': ['OperatingIncomeLoss'],
  'net-income': ['NetIncomeLoss','ProfitLoss'],
};
const names = {revenue:'Revenue','operating-income':'Operating income','net-income':'Net income'};
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const accession = /^\d{10}-\d{2}-\d{6}$/;

const date = value => typeof value === 'string' && datePattern.test(value) ? Date.parse(value) : NaN;
const length = fact => (date(fact.end) - date(fact.start)) / day;

export function normalizeTicker(input) {
  const ticker = typeof input === 'string' ? input.trim().toUpperCase().replace('-', '.') : '';
  if (!/^[A-Z][A-Z0-9]{0,5}(?:\.[A-Z])?$/.test(ticker)) throw new Error('Enter a U.S. stock ticker, such as NVDA or BRK.B.');
  return ticker;
}

export function companyFactsToReleases(ticker, payload, expectedCik) {
  const cik = Number(payload?.cik);
  if (!Number.isSafeInteger(cik) || cik <= 0 || cik > 9999999999 ||
      (expectedCik && Number(expectedCik) !== cik) ||
      typeof payload.entityName !== 'string' || !payload.entityName.trim() || !payload.facts?.['us-gaap']) {
    throw new Error('The file is not valid SEC Company Facts for this company.');
  }
  const taxonomy = payload.facts['us-gaap'];
  const verified = new Map();
  for (const [key, concepts] of Object.entries(tags)) {
    verified.set(key, concepts.map(concept => ({
      concept,
      entries: (Array.isArray(taxonomy[concept]?.units?.USD) ? taxonomy[concept].units.USD : [])
        .filter(fact => fact && ['10-Q','10-K','10-Q/A','10-K/A'].includes(fact.form) &&
          accession.test(fact.accn) && Number.isSafeInteger(fact.val) &&
          date(fact.filed) >= date(fact.end) && length(fact) >= 75 && length(fact) <= 110),
    })));
  }

  const quarters = [...new Set([...verified.values()].flatMap(concepts => concepts.flatMap(({entries}) =>
    entries.map(fact => fact.end))))].sort().reverse().slice(0, 12);
  const result = [];
  const lookupUrl = 'https://data.sec.gov/api/xbrl/companyfacts/CIK' + String(cik).padStart(10,'0') + '.json';
  for (const end of quarters) {
    const rows = [];
    for (const [key, concepts] of verified) {
      for (const {concept, entries} of concepts) {
        const current = entries.filter(fact => fact.end === end).sort((a,b) => b.filed.localeCompare(a.filed))[0];
        if (!current) continue;
        const prior = entries.find(fact => {
          const gap = (date(current.end) - date(fact.end)) / day;
          return fact.accn === current.accn && gap >= 350 && gap <= 380 && Math.abs(length(fact) - length(current)) <= 14;
        });
        const sourceUrl = 'https://www.sec.gov/Archives/edgar/data/' + cik + '/' + current.accn.replaceAll('-','') + '/' + current.accn + '-index.html';
        rows.push({key, label:names[key], current:current.val / 1e6, prior:prior ? prior.val / 1e6 : null, sourceUrl,
          quote: concept + ' | ' + current.start + ' to ' + end + ' | USD ' + current.val.toLocaleString('en-US') +
            (prior ? ' | ' + prior.start + ' to ' + prior.end + ' | USD ' + prior.val.toLocaleString('en-US') : '')});
        break;
      }
    }
    if (!rows.length) continue;
    const period = {id:ticker.toLowerCase() + '-' + end, label:'Ended ' + end, ticker, company:payload.entityName.trim(),
      url:lookupUrl, sourceName:'SEC EDGAR Company Facts', watched:true};
    result.push({period,end,tableHeader:'Quarter ended ' + end + ' (USD millions)',rows,highlights:[]});
  }
  if (!result.length) throw new Error('No supported quarterly US-GAAP income statement data was found.');
  return {ticker,cik,company:payload.entityName.trim(),releases:result};
}

export function createEdgarLoader(fetcher = fetch) {
  let directory;
  let loadedAt = 0;
  const headers = {'User-Agent':process.env.SEC_USER_AGENT || 'Earnings Desk github.com/manas-z/earnings-review-agent', Accept:'application/json'};
  async function json(url) {
    const response = await fetcher(url,{headers,signal:AbortSignal.timeout(9000),redirect:'error'});
    if (!response.ok) throw new Error('SEC EDGAR returned HTTP ' + response.status + '. You can import its Company Facts JSON instead.');
    return response.json();
  }
  return async (ticker, knownCik) => {
    let cik = knownCik;
    if (!cik) {
      if (!directory || Date.now() - loadedAt > day) {
        directory = Object.values(await json('https://www.sec.gov/files/company_tickers.json'));
        loadedAt = Date.now();
      }
      const match = directory.find(item => item.ticker?.replace('-','.') === ticker);
      if (!match) throw new Error('This ticker was not found in the SEC company directory.');
      cik = match.cik_str;
    }
    const key = String(cik).padStart(10,'0');
    const payload = await json('https://data.sec.gov/api/xbrl/companyfacts/CIK' + key + '.json');
    return companyFactsToReleases(ticker,payload,cik);
  };
}
