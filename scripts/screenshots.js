// Captures the interface with generated sample data only.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launch, sleep } from './lib/cdp.js';
import { start } from '../server/index.js';

const out = path.resolve(import.meta.dirname, '../docs/screenshots');
await mkdir(out, { recursive: true });
const [browser, app] = await Promise.all([launch(), start({ sample: true })]);
try {
  const page = await browser.newPage({ width: 1440, height: 920, scale: 1.5 });
  const shot = async (name) => {
    await page.evaluate('document.fonts.ready.then(() => true)');
    await sleep(400);
    await writeFile(path.join(out, `${name}.png`), await page.screenshot());
  };
  await page.goto(app.url);
  await page.waitFor("document.body.dataset.ready === 'true'");
  await page.click('#toggle');
  await sleep(1500);
  const r = await page.evaluate(() => {
    const b = document.querySelectorAll('.target .chart')[2].getBoundingClientRect();
    return { x: b.x + b.width * 0.73, y: b.y + 70 };
  });
  await page.hover(r.x, r.y);
  await shot('latency');
  await page.click('#nav [data-value="trace"]');
  await page.fill('#trace-host', 'game.example.com');
  await page.click('#trace-names');
  await page.click('#trace-go');
  await page.waitFor("document.querySelector('.hop.end')");
  await sleep(3800);
  await shot('trace');
} finally {
  await browser.close();
  await app.close();
}
