import {load} from 'cheerio';
import {clean} from './sources.mjs';

const company = 'NVIDIA';
const ticker = 'NVDA';
const words = {1:'first',2:'second',3:'third',4:'fourth'};

export function parseNvidiaRelease(html,period) {
  const $ = load(html);
  const title = clean($('h1').first().text());
  if (!title.toLowerCase().includes(words[period.quarter] + ' quarter') || !title.includes(String(period.year))) {
    throw new Error('NVIDIA release did not match this fiscal quarter.');
  }
  const intro = $('p').toArray().map(el => clean($(el).text())).find(line =>
    /quarter ended [A-Za-z]+ \d{1,2}, \d{4}/i.test(line));
  const end = intro?.match(/quarter ended ([A-Za-z]+ \d{1,2}, \d{4})/i)?.[1];
  const candidates = $('table').toArray().map(table => $(table).find('tr').toArray().map(tr =>
    $(tr).children('td,th').toArray().map(cell => clean($(cell).text())).filter(value => value && value !== '$')));
  const table = candidates.find(rows => rows.some(row => /^Three Months Ended$/i.test(row[0] ?? ''))
    && ['Revenue','Operating income','Net income'].every(label => rows.some(row => row[0] === label)));
  if (!table || !end || !table.some(row => row[0] === end.split(',')[0] + ',')) {
    throw new Error('Could not locate the matching NVIDIA three-month income statement.');
  }
  const rows = ['Revenue','Operating income','Net income'].map((label,index) => {
    const row = table.find(row => row[0] === label);
    if (!row[1] || !row[2] || !row.slice(1,3).every(value => /^\(?[\d,]+\)?$/.test(value))) {
      throw new Error('Missing NVIDIA USD millions for ' + label);
    }
    const [current,prior] = row.slice(1,3).map(value => Number(value.replaceAll(',','').replace('(','-').replace(')','')));
    return {key:['revenue','operating-income','net-income'][index],label,current,prior,quote:row.join(' | ')};
  });
  return {period,end,rows,highlights:[],tableHeader:'Three months ended ' + end + ' and prior-year quarter (USD millions)'};
}

export async function fetchNvidia(fetcher = fetch, now = new Date()) {
  const month = now.getUTCMonth() + 1;
  const year = now.getUTCFullYear();
  const quarterly = [
    ...[year,year-1].flatMap(calendar => [[calendar+1,3,11],[calendar+1,2,8],[calendar+1,1,5],[calendar,4,2]]
      .filter(([, , releaseMonth]) => calendar !== year || releaseMonth <= month)),
  ].slice(0,4);
  const releases = [];
  for (const [fiscalYear,quarter] of quarterly) {
    const suffix = quarter === 4 ? 'fourth-quarter-and-fiscal-' : words[quarter] + '-quarter-fiscal-';
    const url = 'https://nvidianews.nvidia.com/news/nvidia-announces-financial-results-for-' + suffix + fiscalYear;
    const response = await fetcher(url,{signal:AbortSignal.timeout(6500)});
    if (response.status === 404) continue;
    if (!response.ok) throw new Error('NVIDIA Newsroom returned HTTP ' + response.status + '.');
    const period = {id:'nvda-' + fiscalYear + '-Q' + quarter,year:fiscalYear,quarter,label:'FY' + fiscalYear + ' Q' + quarter,company,ticker,url,
      sourceName:'NVIDIA Newsroom',watched:true};
    releases.push(parseNvidiaRelease(await response.text(),period));
  }
  if (!releases.length) throw new Error('No NVIDIA releases were available.');
  return {ticker,company,cik:1045810,releases};
}
