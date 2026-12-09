import { load } from 'cheerio';

export const periods = [2026, 2025, 2024].flatMap(year =>
  [4, 3, 2, 1].map(quarter => ({
    id: `${year}-Q${quarter}`, year, quarter,
    label: `FY${year} Q${quarter}`,
    url: `https://www.microsoft.com/en-us/Investor/earnings/FY-${year}-Q${quarter}/press-release-webcast`,
  }))).slice(0, 10);

export const clean = text => text.replace(/\s+/g, ' ').trim();

export function parseRelease(html, period) {
  const $ = load(html);
  const cells = tr => $(tr).children('td,th').toArray().map(el => clean($(el).text())).filter(Boolean);
  const candidates = $('tr').toArray().filter(tr => /^Total revenue$/i.test(cells(tr)[0] ?? ''));
  const tables = candidates.map(tr => $(tr).closest('table').find('tr').toArray().map(cells));
  const income = tables.find(rows => rows.some(row => /^Three Months Ended/i.test(row[0] ?? ''))
    && rows.some(row => row[0] === 'Net income')
    && rows.some(row => row[0] === 'Operating income'));
  const header = income?.find(row => /^Three Months Ended/i.test(row[0] ?? ''));
  const years = income?.find(row => row.length >= 2 && row.every(cell => /^20\d{2}$/.test(cell)));
  const lines = [...new Set($('p,li,div').toArray().map(el => clean($(el).text())).filter(line => line.length < 800))];
  const intro = lines.find(line => /today announced (?:the following |its )?results for the quarter ended/i.test(line));
  const end = intro?.match(/quarter ended ([A-Za-z]+ \d{1,2}, \d{4})/i)?.[1];
  const parsed = new Date(end ?? '');
  const expectedMonth = {1: 8, 2: 11, 3: 2, 4: 5}[period.quarter];
  const expectedYear = period.year - Number(period.quarter < 3);
  if (!income || !end || parsed.getMonth() !== expectedMonth || parsed.getFullYear() !== expectedYear
      || Number(years?.[0]) !== expectedYear || Number(years?.[1]) !== expectedYear - 1) {
    throw new Error('The release could not be matched to the requested fiscal quarter.');
  }

  const highlights = lines.filter(line => /^(?:[·•]\s*)?(?:Revenue|Operating income|Net income)\s+(?:was|on a GAAP basis)/i.test(line))
    .slice(0, 8);
  const rows = ['Total revenue', 'Operating income', 'Net income'].map(label => {
    const row = income.find(row => row[0] === label);
    const numbers = row.slice(1, 3).map(value => /^[$]?[\d,]+$/.test(value) ? Number(value.replace(/[$,]/g, '')) : NaN);
    if (numbers.length !== 2 || numbers.some(value => !Number.isSafeInteger(value))) {
      throw new Error(`Could not read the quarterly USD millions columns for ${label}.`);
    }
    return {label, current: numbers[0], prior: numbers[1], quote: row.join(' | ')};
  });

  return {period, end, tableHeader: `${header[0]} ${years[0]} and ${years[1]} (USD millions)`, highlights, rows};
}

export async function fetchRelease(period, fetcher = fetch) {
  const response = await fetcher(period.url, {signal: AbortSignal.timeout(12000)});
  if (!response.ok) throw new Error(`Investor relations returned HTTP ${response.status}.`);
  return parseRelease(await response.text(), period);
}
