import {load} from 'cheerio';
import {clean} from './sources.mjs';

const prospectus = 'https://www.sec.gov/Archives/edgar/data/2130357/000162828026074944/anthropicpbc-424b4.htm?output=1';
const months = {March:1,June:2,September:3,December:4};

function money(value) {
  const normalized = value?.replace(/[$,\s]/g,'') ?? '';
  if (!/^\d+$|^\(\d+\)$/.test(normalized)) throw new Error('Anthropic prospectus contains an unexpected financial cell.');
  const number = Number(normalized.replace('(','-').replace(')',''));
  if (!Number.isSafeInteger(number)) throw new Error('Anthropic prospectus contains an invalid financial amount.');
  return number;
}

export function parseAnthropicProspectus(html) {
  const $ = load(html);
  if (!/Anthropic.*424\(b\)\(4\)/i.test($('title').text())) throw new Error('The source is not Anthropic’s final IPO prospectus.');
  const tables = $('table').toArray().map(table => $(table).find('tr').toArray().map(tr =>
    $(tr).children('td,th').map((_,cell) => clean($(cell).text())).get().filter(Boolean)));
  const metrics = [
    ['revenue','Revenue'],
    ['operating-income','Operating income (loss)'],
    ['net-income','Net loss'],
  ];
  const table = tables.find(rows => rows.some(row => row[0] === 'Three Months Ended')
    && rows.some(row => row[0] === '(in millions)')
    && metrics.every(([,label]) => rows.some(row => row[0] === label)));
  if (!table) throw new Error('Could not locate the quarterly statements in Anthropic’s prospectus.');
  const dates = table.find(row => row[0] === '(in millions)').slice(1).map(value => {
    const match = value.match(/^(March|June|September|December)\s+(\d{1,2}),\s*(\d{4})$/);
    if (!match) throw new Error('Unexpected fiscal period in Anthropic’s prospectus.');
    return {month:match[1],day:Number(match[2]),year:Number(match[3]),quarter:months[match[1]],label:match[1]+' '+match[2]+', '+match[3]};
  });
  const releases = dates.map((date,index) => {
    const previous = dates.findIndex(other => other.quarter === date.quarter && other.year === date.year - 1);
    const rows = metrics.map(([key,label]) => {
      const cells = table.find(row => row[0] === label);
      const current = money(cells[index+1]);
      const prior = previous >= 0 ? money(cells[previous+1]) : null;
      const quote = label + ' | ' + date.label + ' ' + cells[index+1] +
        (previous >= 0 ? ' | ' + dates[previous].label + ' ' + cells[previous+1] : '');
      return {key,label,current,prior,quote};
    });
    const charge = table.find(row => row[0]?.startsWith('Change in fair value of convertible notes'));
    const items = charge ? [{title:charge[0],amount:money(charge[index+1]),sourceUrl:prospectus}] : [];
    const period = {id:'ant-' + date.year + '-Q' + date.quarter,label:'FY' + date.year + ' Q' + date.quarter,
      ticker:'ANT',company:'Anthropic',exchange:'NASDAQ',sourceName:'Anthropic final IPO prospectus',url:prospectus,watched:true};
    return {period,end:date.label,rows,tableHeader:'Quarterly results (USD millions)',highlights:[],items};
  }).reverse();
  return {ticker:'ANT',company:'Anthropic',cik:2130357,releases};
}

export async function fetchAnthropic(fetcher = fetch) {
  const response = await fetcher(prospectus,{signal:AbortSignal.timeout(15000),redirect:'error'});
  if (!response.ok) throw new Error('Anthropic’s SEC prospectus returned HTTP ' + response.status + '.');
  return parseAnthropicProspectus(await response.text());
}
