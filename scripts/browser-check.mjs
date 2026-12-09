import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createApp } from '../server.mjs';
import { readFile } from 'node:fs/promises';

const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? {channel: process.env.PLAYWRIGHT_CHANNEL} : {});
const archived = JSON.parse(await readFile(new URL('../data/releases.json',import.meta.url)));
const antArchive = JSON.parse(await readFile(new URL('../data/anthropic-prospectus.json',import.meta.url)));
const fakeRelease = {...archived[0],period:{id:'nvda-browser-fixture',label:'Browser fixture',watched:true,
  ticker:'NVDA',company:'NVIDIA',sourceName:'NVIDIA Newsroom',url:'https://nvidianews.nvidia.com/'}};
const getNvidia = async () => ({ticker:'NVDA',company:'NVIDIA',releases:[fakeRelease]});
const offlineSources = {getNvidia,getAnthropic:async () => antArchive,getEdgar:async () => {throw new Error('Offline fixture');}};
const server = createApp(process.env.EARNINGS_BROWSER_LIVE ? {} : offlineSources).listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;

try {
  const page = await browser.newPage({viewport: {width: 1440, height: 960}, acceptDownloads: true});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base);
  await page.getByRole('button', {name: 'Load review example'}).click();
  await page.getByRole('button', {name: 'Apply corrections and approve'}).waitFor();
  assert.match(await page.getByTitle('MSFT share-price chart').getAttribute('src'), /tradingview-widget\.com/);
  await page.getByText('Draft 15%', {exact: true}).waitFor();
  assert.match(await page.locator('#evidence-body').innerText(), /81,273/);
  await mkdir('docs', {recursive: true});
  await page.screenshot({path: 'docs/earnings-review.png', fullPage: true});
  await page.reload();
  await page.getByRole('button', {name: 'Apply corrections and approve'}).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', {name: 'Download Markdown'}).click()]);
  assert.equal(download.suggestedFilename(), 'microsoft-2026-q2.md');
  await page.getByLabel('Company', {exact: true}).selectOption('AAPL');
  await page.getByRole('button', {name: 'Run review'}).click();
  await page.getByRole('heading', {name: 'Apple · FY2026 Q1'}).waitFor();
  assert.match(await page.getByRole('link', {name: 'Open statement PDF'}).getAttribute('href'), /Financial_Statements\.pdf#page=1$/i);
  await page.getByLabel('Stock ticker').fill('NVDA');
  await page.getByRole('button',{name:'Add company'}).click();
  await page.getByRole('button',{name:'Review latest'}).click();
  await page.getByRole('heading',{name:/^NVIDIA ·/}).waitFor();
  assert.match(await page.getByRole('link',{name:'Open original release'}).getAttribute('href'), /^https:\/\/nvidianews\.nvidia\.com\//);
  await page.reload();
  await page.getByRole('heading',{name:/^NVIDIA ·/}).waitFor();
  await page.getByRole('button',{name:'Remove NVDA'}).click();
  await page.getByText('NVDA removed from your watchlist.').waitFor();
  await page.getByLabel('Stock ticker').fill('ANT');
  await page.getByRole('button',{name:'Add company'}).click();
  await page.getByRole('button',{name:'Review latest'}).click();
  await page.getByRole('heading',{name:/^Anthropic ·/}).waitFor();
  await page.getByText(/Reported net loss was/).waitFor();
  assert.match(await page.getByTitle('ANT share-price chart').getAttribute('src'), /NASDAQ%3AANT/);
  if (process.env.EARNINGS_BROWSER_LIVE) {
    const chart = page.frameLocator('#chart-host iframe');
    await chart.getByText(/Anthropic, PBC Class A/).first().waitFor({timeout:20000});
  }
  const mobile = await browser.newPage({viewport: {width: 390, height: 844}, isMobile: true, deviceScaleFactor: 1, hasTouch: true});
  await mobile.goto(base);
  await mobile.getByRole('button', {name: 'Run review'}).click();
  await mobile.getByRole('button', {name: 'Approve brief'}).waitFor();
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth), 390);
  await mobile.getByRole('button', {name: 'Reject', exact: true}).click();
  await mobile.getByText('Review rejected').waitFor();
  assert.deepEqual(errors, []);
  console.log('Browser checks passed: correction, export, Apple, NVIDIA, Anthropic, chart, reload and mobile rejection.');
} finally {
  await browser.close();
  server.close();
}
