import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium, webkit } from 'playwright';
import { preview } from 'vite';

const artifacts = process.env.ROTATION_ARTIFACTS;
const devices = [
  { name: 'ipad', width: 820, height: 1180, mobile: true },
  { name: 'iphone', width: 375, height: 667, mobile: true },
  { name: 'pc', width: 768, height: 1366, mobile: false },
];
let server;
let url;

before(async () => {
  server = await preview({ preview: { host: '127.0.0.1', port: 0 } });
  url = new URL('/block10/', server.resolvedUrls.local[0]).href;
  if (artifacts) await mkdir(artifacts, { recursive: true });
});

after(() => server?.close());

async function measure(page, name, selectors, fullHeight) {
  const data = await page.evaluate(selectors => {
    const { scale, width, height, offsetLeft, offsetTop } = visualViewport;
    const elements = Object.fromEntries(selectors.map(selector => [
      selector,
      [...document.querySelectorAll(selector)].map(element => {
        const style = getComputedStyle(element);
        return {
          rect: element.getBoundingClientRect().toJSON(),
          position: style.position,
          height: style.height,
          overflowY: style.overflowY,
          scrollTop: element.scrollTop,
          scrollLeft: element.scrollLeft,
        };
      }),
    ]));
    return {
      scale, width, height, offsetLeft, offsetTop, innerWidth, innerHeight,
      clientWidth: document.documentElement.clientWidth,
      clientHeight: document.documentElement.clientHeight,
      landscape: matchMedia('(orientation: landscape)').matches,
      elements,
    };
  }, ['html', 'body', 'main', '#game', 'header', ...selectors]);
  if (artifacts) {
    await writeFile(join(artifacts, name + '.json'), JSON.stringify(data, null, 2));
    await page.screenshot({ path: join(artifacts, name + '.png') });
  }
  assert.ok(Math.abs(data.scale - 1) < 0.01, JSON.stringify(data));
  assert.ok(Math.abs(data.width - data.clientWidth) < 2, JSON.stringify(data));
  assert.equal(data.landscape, page.viewportSize().width > page.viewportSize().height);
  for (const selector of selectors) {
    assert.ok(data.elements[selector].length, selector);
    for (const { rect } of data.elements[selector]) {
      assert.ok(rect.width > 0 && rect.height > 0, selector);
      assert.ok(rect.left >= data.offsetLeft - 1 && rect.right <= data.offsetLeft + data.width + 1, selector);
      if (fullHeight) assert.ok(rect.top >= data.offsetTop - 1 && rect.bottom <= data.offsetTop + data.height + 1, selector);
    }
  }
}

for (const [engine, launcher] of Object.entries({ chromium, webkit })) {
  if (process.env.ROTATION_ENGINE && engine !== process.env.ROTATION_ENGINE) continue;
  test(engine, async t => {
    const browser = await launcher.launch(engine === 'chromium' ? { channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL } : {});
    t.after(() => browser.close());
    for (const { name, width, height, mobile } of devices) {
      for (const operation of ['addition', 'subtraction']) {
        for (const method of ['blocks', 'choices', 'input']) {
          const label = [engine, name, operation, method].join('-');
          await t.test(label, async scenario => {
            const portrait = { width, height };
            const landscape = { width: height, height: width };
            const start = operation === 'addition' ? landscape : portrait;
            const turn = start === landscape ? portrait : landscape;
            const context = await browser.newContext({
              viewport: start, isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce',
            });
            scenario.after(() => context.close());
            const page = await context.newPage();
            page.setDefaultTimeout(5000);
            await page.addInitScript(({ operation, method }) => {
              localStorage.setItem('block10.operation', operation);
              localStorage.setItem('block10.answerMethod', method);
              localStorage.setItem('block10.sound', 'off');
            }, { operation, method });
            await page.goto(url);
            await page.setViewportSize(turn);
            await page.locator('#settings-open').click();
            await page.setViewportSize(start);
            await page.locator('#settings-close').click();
            await page.locator('#play-ten').click();

            const answer = async () => {
              const first = Number(await page.locator('#first').textContent());
              const missing = operation === 'addition' ? 10 - first : first - Number(await page.locator('#answer').textContent());
              await page.locator('#supply button').filter({ hasText: new RegExp(`^\\s*${missing}\\s*$`) }).click();
              await page.locator('#next').waitFor();
            };
            await answer();
            await page.locator('#next').click();
            const state = () => page.locator('#equation, #score').allTextContents();
            const initial = await state();

            for (const [step, viewport] of [start, turn, start, turn, start].entries()) {
              await page.setViewportSize(viewport);
              await measure(page, `${label}-${step}`, ['#equation', '#supply button', '#home', '#settings-open'], name === 'ipad');
              assert.deepEqual(await state(), initial);
            }
            assert.equal(await page.evaluate(() => localStorage.getItem('block10.answerMethod')), method);
            await answer();
            assert.notDeepEqual(await state(), initial);
            await page.locator('#next').click();
            await page.locator('#home').click();
            await page.locator('#play-ten').waitFor();
          });
        }
      }
    }
  });
}
