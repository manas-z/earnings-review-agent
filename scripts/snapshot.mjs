import {mkdir, writeFile} from 'node:fs/promises';
import {periods, fetchRelease} from '../lib/sources.mjs';
import {applePeriods, fetchAppleRelease} from '../lib/apple.mjs';

await mkdir('data', {recursive: true});
const snapshots = [];
for (const period of [...periods, ...applePeriods]) {
  try {
    const source = await (period.ticker === 'AAPL' ? fetchAppleRelease(period) : fetchRelease(period));
    snapshots.push(source);
    console.log(period.label, source.end, source.rows.map(row => row.current).join(', '), source.highlights.length);
  } catch (error) {
    console.error(period.label, error.message);
    process.exitCode = 1;
  }
}
if (!process.exitCode) await writeFile('data/releases.json', JSON.stringify(snapshots, null, 2) + '\n');
