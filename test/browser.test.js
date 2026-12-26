import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, findBrowser } from '../scripts/lib/cdp.js';
import { start } from '../server/index.js';

const skip = findBrowser() ? false : 'no Chromium based browser';
/** @type {any} */ let browser;
/** @type {any} */ let app;
/** @type {any} */ let page;
before(async () => {
  if (skip) return;
  [browser, app] = await Promise.all([launch(), start({ sample: true })]);
  page = await browser.newPage();
  await page.goto(app.url);
  await page.waitFor("document.body.dataset.ready === 'true'");
});
after(async () => {
  await browser?.close();
  await app?.close();
});
const text = (/** @type {string} */ s) =>
  page.evaluate((/** @type {string} */ q) => document.querySelector(q)?.textContent, s);

test('sample data is labelled and the key leaves the address bar', { skip }, async () => {
  assert.equal(await text('.sample'), 'Sample data');
  assert.equal(await page.evaluate('location.hash'), '');
});
test('measures several targets and rates them', { skip }, async () => {
  await page.click('#toggle');
  await page.waitFor(
    "document.querySelectorAll('.target .tagline:not([hidden])').length === 3 && document.querySelector('.facts dd').textContent.includes('of 20')",
  );
  assert.match(await text('.target .tagline'), /Stable/);
  assert.match(await text('#verdict'), /router/i);
  await page.click('#toggle');
  assert.match(await text('#toggle'), /Start/);
});
test('refuses duplicate targets and shows server errors', { skip }, async () => {
  await page.fill('#host', '192.0.2.1');
  await page.click('#add button');
  assert.equal(await page.evaluate("document.querySelectorAll('.target').length"), 3);
  await page.fill('#host', 'bad host;x');
  await page.click('#add button');
  await page.click('#toggle');
  await page.waitFor("[...document.querySelectorAll('.toast.bad')].some((e) => e.textContent.includes('host name'))");
  await page.click('.target:last-child .who .btn');
});
test('traces a route and looks up DNS', { skip }, async () => {
  await page.click('#nav [data-value="trace"]');
  await page.fill('#trace-host', 'game.example.com');
  await page.click('#trace-go');
  await page.waitFor("document.querySelector('.hop.end')");
  assert.equal(await page.evaluate("document.querySelectorAll('.hop').length"), 7);
  await page.click('#nav [data-value="dns"]');
  await page.click('#dns-form button');
  await page.waitFor("document.querySelectorAll('.dns-row code').length === 4");
});
test('no errors and no request leaves the local server', { skip }, () => {
  assert.deepEqual(
    page.errors.filter((/** @type {string} */ e) => !e.includes('400')),
    [],
  );
  assert.deepEqual(
    page.requests.filter((/** @type {string} */ u) => !u.startsWith(app.origin) && !/^(data|blob):/.test(u)),
    [],
  );
});
