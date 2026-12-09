import {load} from 'cheerio';
import {clean} from './sources.mjs';

const months = ['2026/01','2026/04','2026/07'];
const ordinals = ['first','second','third'];
export const applePeriods = ordinals.map((word,index) => ({
  id: 'aapl-2026-Q' + (index + 1),
  year: 2026, quarter: index + 1, label: 'FY2026 Q' + (index + 1),
  ticker: 'AAPL', company: 'Apple',
  url: 'https://www.apple.com/newsroom/' + months[index] + '/apple-reports-' + word + '-quarter-results/',
}));

function pdfLines(items) {
  const rows = new Map();
  for (const item of items) {
    if (!item.str?.trim()) continue;
    const y = Math.round(item.transform[5]);
    const key = rows.has(y) ? y : rows.has(y - 1) ? y - 1 : rows.has(y + 1) ? y + 1 : y;
    const row = rows.get(key) ?? [];
    row.push({x: item.transform[4], text: item.str.trim()});
    rows.set(key, row);
  }
  return [...rows].sort(([a],[b]) => b-a).map(([,items]) =>
    items.sort((a,b) => a.x-b.x).map(item => item.text).join(' '));
}

async function statementFromPdf(bytes, end) {
  const {getDocument} = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = getDocument({data: bytes, useSystemFonts: true, isEvalSupported: false});
  try {
    const pdf = await document.promise;
    const page = await pdf.getPage(1);
    const lines = pdfLines((await page.getTextContent()).items);
    const [dateWithoutYear,year] = end.split(', ');
    const header = lines.slice(0, 12).join(' ');
    if (!/STATEMENTS OF OPERATIONS/i.test(header) || !/Three Months Ended/i.test(header)
      || !header.includes(dateWithoutYear) || !header.includes(year)
      || !header.includes(String(Number(year) - 1))) {
      throw new Error('The Apple financial statement does not match the selected quarter.');
    }
    return ['Total net sales','Operating income','Net income'].map(label => {
      const at = lines.findIndex(line => line.startsWith(label));
      if (at < 0) throw new Error('Missing Apple statement row: ' + label);
      let quote = lines[at];
      let numberCells = quote.match(/\b\d{1,3}(?:,\d{3})+\b/g);
      // Superscript footnote markers and PDF line breaks can separate the sales label.
      if (!numberCells?.length && /^[$\s\d,]+$/.test(lines[at+1] ?? '')) {
        quote += ' ' + lines[at+1];
        numberCells = quote.match(/\b\d{1,3}(?:,\d{3})+\b/g);
      }
      if (!numberCells || numberCells.length < 2) throw new Error('Missing Apple quarterly numbers for ' + label);
      const [current,prior] = numberCells.slice(0,2).map(value => Number(value.replace(/,/g,'')));
      return {label, current, prior, quote};
    });
  } finally {
    await document.destroy();
  }
}

export async function fetchAppleRelease(period, fetcher = fetch) {
  const release = await fetcher(period.url, {signal: AbortSignal.timeout(12000)});
  if (!release.ok) throw new Error('Apple Newsroom returned HTTP ' + release.status);
  const $ = load(await release.text());
  const intro = $('p,div').toArray().map(el => clean($(el).text())).find(text =>
    text.length < 700 && text.includes(`fiscal ${period.year} ${ordinals[period.quarter-1]} quarter ended`));
  const end = intro?.match(/quarter ended ([A-Za-z]+ \d{1,2}, \d{4})/i)?.[1];
  if (!end) throw new Error('The Apple release does not match the selected quarter.');
  const href = $('a').toArray().map(el => $(el).attr('href')).find(link =>
    link?.startsWith('/newsroom/pdfs/') && /Financial_Statements\.pdf$/i.test(link));
  if (!href) throw new Error('The consolidated financial statements PDF is missing.');
  const statementUrl = new URL(href, period.url).href;
  const response = await fetcher(statementUrl, {signal: AbortSignal.timeout(15000), redirect: 'error'});
  if (!response.ok) throw new Error('Apple financial statement returned HTTP ' + response.status);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > 8_000_000) throw new Error('The Apple PDF exceeded the size limit.');
  return {period, end, statementUrl, tableHeader: 'Three months ended ' + end + ' and prior-year quarter (USD millions)',
    highlights: [intro], rows: await statementFromPdf(bytes,end)};
}
