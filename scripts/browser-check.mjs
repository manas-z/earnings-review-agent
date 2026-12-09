import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createApp } from '../server.mjs';

const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? {channel: process.env.PLAYWRIGHT_CHANNEL} : {});
const server = createApp().listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;

try {
  const page = await browser.newPage({viewport: {width: 1440, height: 960}, acceptDownloads: true});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base);
  await page.getByRole('button', {name: 'Load review example'}).click();
  await page.getByRole('button', {name: 'Apply corrections and approve'}).waitFor();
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
  const mobile = await browser.newPage({viewport: {width: 390, height: 844}, isMobile: true, deviceScaleFactor: 1, hasTouch: true});
  await mobile.goto(base);
  await mobile.getByRole('button', {name: 'Run review'}).click();
  await mobile.getByRole('button', {name: 'Approve brief'}).waitFor();
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth), 390);
  await mobile.getByRole('button', {name: 'Reject', exact: true}).click();
  await mobile.getByText('Review rejected').waitFor();
  assert.deepEqual(errors, []);
  console.log('Browser checks passed: correction, reload, export, mobile layout and rejection.');
} finally {
  await browser.close();
  server.close();
}
