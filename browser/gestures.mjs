import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { createServer } from 'vite';

let server;
let browser;
let url;

before(async () => {
  server = await createServer({ server: { host: '127.0.0.1', port: 0 } });
  await server.listen();
  [url] = server.resolvedUrls.local;
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL });
});

after(async () => {
  await browser?.close();
  await server?.close();
});

async function defaults(page, selector, allowed) {
  for (const type of ['contextmenu', 'dragstart']) {
    const result = await page.locator(selector).first().evaluate((element, type) =>
      element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true })), type);
    assert.equal(result, allowed, `${selector}: ${type}`);
  }
}

async function setMotionTestPreferences(page, operation, method, drawsBeforeKnown) {
  await page.addInitScript(({ operation, method, drawsBeforeKnown }) => {
    localStorage.setItem('block10.operation', operation);
    localStorage.setItem('block10.answerMethod', method);
    localStorage.setItem('block10.sound', 'off');
    let draws = 0;
    Math.random = () => draws++ === drawsBeforeKnown ? 0 : 0.99;
  }, { operation, method, drawsBeforeKnown });
}

async function assertBlockRows(tiles, quantity) {
  const bounds = await tiles.evaluateAll(elements => elements.map(element => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  }));
  assert.equal(bounds.length, quantity);
  for (const [index, tile] of bounds.entries()) {
    const column = index % 10;
    const rowStart = bounds[index - column];
    assert.equal(tile.y, rowStart.y);
    assert.equal(tile.x, bounds[column].x);
    assert.equal(tile.width, bounds[0].width);
    assert.equal(tile.height, bounds[0].height);
    if (column === 5) assert.ok(tile.x - bounds[index - 1].x > bounds[1].x - bounds[0].x);
    if (index === 10) assert.ok(tile.y > bounds[0].y + bounds[0].height);
  }
  return bounds[0].width;
}

for (const viewport of [
  { width: 375, height: 667 },
  { width: 667, height: 375 },
  { width: 768, height: 1024 },
  { width: 1366, height: 768 },
]) {
  test(`blocks group by five and wrap at ten on ${viewport.width} × ${viewport.height}`, async t => {
    const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
    t.after(() => context.close());
    const page = await context.newPage();
    await setMotionTestPreferences(page, 'addition', 'blocks', -1);
    await page.goto(url);
    const tiles = page.locator('#board .slot');
    let firstWidth;
    for (const total of [7, 10, 11, 13, 17, 20]) {
      if (total === 11) await page.locator('[data-range="upper"]').click();
      await page.locator(`button[data-total="${total}"]`).click();
      const width = await assertBlockRows(tiles, total);
      firstWidth ??= width;
      assert.equal(width, firstWidth);
      for (const choice of await page.locator('#supply .choice').all()) {
        const quantity = Number(await choice.innerText());
        await assertBlockRows(choice.locator('.slot'), quantity);
        const box = await choice.boundingBox();
        const pieces = await choice.locator('.choice-pieces').boundingBox();
        assert.ok(pieces.x + pieces.width <= box.x + box.width);
        assert.ok(box.x >= 0 && box.x + box.width <= viewport.width);
        assert.ok(box.y >= 0 && box.y + box.height <= viewport.height);
      }
      const boardBounds = await page.locator('#board').boundingBox();
      assert.ok(boardBounds.x >= 0 && boardBounds.x + boardBounds.width <= viewport.width);
      await page.locator('#home').click();
    }
  });
}

for (const operation of ['addition', 'subtraction']) {
  test(`${operation}: block flights cross the row boundary on wrong and correct answers`, async t => {
    const context = await browser.newContext({ viewport: { width: 375, height: 667 } });
    t.after(() => context.close());
    const page = await context.newPage();
    await setMotionTestPreferences(page, operation, 'blocks', 12);
    await page.goto(url);
    await page.locator('[data-range="upper"]').click();
    await page.locator('button[data-total="17"]').click();
    const board = page.locator('#board');
    const choices = page.locator('#supply .choice');
    const wrong = choices.filter({ hasText: /^14$/ });
    const correct = choices.filter({ hasText: /^13$/ });
    await wrong.click();
    await page.locator('#board .trial, #supply .trial').first().waitFor();
    assert.equal(await page.locator('#overflow .block').count(), operation === 'addition' ? 1 : 0);
    await correct.click();
    await page.locator('#next').waitFor();
    await assertBlockRows(board.locator('.slot'), 17);
    assert.equal(await board.locator('.slot.block').count(), operation === 'addition' ? 17 : 4);
    assert.equal(await page.locator('#second').textContent(), '13');
    await page.locator('#next').click();
    assert.equal(await page.locator('#second').textContent(), '?');
  });
}

test('the home picker keeps the selected range and opens every fixed total', async t => {
  const context = await browser.newContext({ viewport: { width: 375, height: 667 }, hasTouch: true });
  t.after(() => context.close());
  const page = await context.newPage();
  await page.addInitScript(() => {
    localStorage.setItem('block10.favoriteTotals', '[5,20]');
    localStorage.setItem('block10.makeTen.history', '[{"first":7}]');
    localStorage.setItem('block10.subtraction.make20.history', '[{"first":8}]');
  });
  await page.goto(url);
  const lower = page.locator('[data-range="lower"]');
  const upper = page.locator('[data-range="upper"]');
  const visibleTotals = page.locator('#fixed-totals button:visible');
  assert.equal(await lower.getAttribute('aria-pressed'), 'true');
  assert.equal(await visibleTotals.count(), 9);
  for (const operation of ['addition', 'subtraction']) {
    await page.locator('#settings-open').tap();
    await page.locator(`input[name="operation"][value="${operation}"] + span`).tap();
    await page.locator('#settings-close').tap();
    await lower.tap();
    for (let total = 2; total <= 20; total += 1) {
      if (total === 11) {
        await upper.tap();
        assert.equal(await visibleTotals.count(), 10);
      }
      const button = visibleTotals.filter({ hasText: new RegExp(`^${total}$`) });
      await button.tap();
      const term = operation === 'addition' ? '#answer' : '#first';
      assert.equal(await page.locator(term).textContent(), String(total));
      await page.locator('#home').tap();
      assert.equal(await button.evaluate(element => document.activeElement === element), true);
    }
  }
  const saved = await page.evaluate(() => ({ ...localStorage }));
  assert.equal(saved['block10.favoriteTotals'], '[5,20]');
  assert.equal(saved['block10.makeTen.history'], '[{"first":7}]');
  assert.equal(saved['block10.subtraction.make20.history'], '[{"first":8}]');
});

for (const operation of ['addition', 'subtraction']) {
  for (const method of ['blocks', 'choices', 'input']) {
    test(`${operation} / ${method}: gestures and answer flow`, async t => {
      const context = await browser.newContext({
        viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce',
      });
      t.after(() => context.close());
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await page.addInitScript(({ operation, method }) => {
        localStorage.setItem('block10.operation', operation);
        localStorage.setItem('block10.answerMethod', method);
        localStorage.setItem('block10.sound', 'false');
      }, { operation, method });
      await page.goto(url);
      await defaults(page, '#title .logo', true);
      await page.locator('button[data-total="10"]').tap();
      for (const target of ['body', '.equation', '#supply button', '#home']) {
        await defaults(page, target, false);
      }
      if (method === 'blocks') await defaults(page, '#board .block', false);
      assert.equal(await page.locator('body').evaluate(body => getComputedStyle(body).touchAction), 'pan-y');
      assert.equal(await page.locator('.equation').evaluate(node => getComputedStyle(node).userSelect), 'none');

      await page.locator('#settings-open').tap();
      await defaults(page, '#settings h2', true);
      assert.equal(await page.locator('body').evaluate(body => getComputedStyle(body).touchAction), 'auto');
      await page.locator('#settings-close').tap();
      await defaults(page, '.equation', false);

      const first = Number(await page.locator('#first').textContent());
      const answer = operation === 'addition' ? 10 - first : first - Number(await page.locator('#answer').textContent());
      const buttons = page.locator('#supply button');
      const answerText = new RegExp(`^\\s*${answer}\\s*$`);
      const correct = buttons.filter({ hasText: answerText });
      if (method === 'input') {
        await page.locator('.keypad').focus();
        await page.keyboard.press(answer === 1 ? '2' : '1');
      } else {
        await buttons.filter({ hasNotText: answerText }).first().tap();
      }
      await page.waitForFunction(() => document.querySelector('#feedback').textContent.length > 0);
      await correct.tap();
      await page.locator('#next').waitFor();
      assert.equal(await page.locator('#effects .particle').count(), 0);
      assert.equal(await page.locator('#equation').evaluate(node => node.getAnimations().length), 0);
      await page.keyboard.press('Enter');
      await page.locator('#next').waitFor({ state: 'hidden' });
      await page.locator('#home').tap();
      await page.locator('button[data-total="10"]').waitFor();
      await defaults(page, '#title .logo', true);
    });
  }
}

for (const [width, height] of [[375, 667], [667, 375], [820, 1180], [1366, 768]]) {
  for (const operation of ['addition', 'subtraction']) {
    for (const method of ['blocks', 'choices', 'input']) {
      test(`${width}×${height} / ${operation} / ${method}: only the answer representation moves`, async t => {
        const context = await browser.newContext({
          viewport: { width, height }, hasTouch: width < 1366, reducedMotion: 'no-preference',
        });
        t.after(() => context.close());
        const page = await context.newPage();
        page.setDefaultTimeout(5000);
        await setMotionTestPreferences(page, operation, method, 2);
        await page.goto(url);
        await page.locator('button[data-total="10"]').click();
        assert.equal(await page.locator(operation === 'addition' ? '#first' : '#answer').textContent(), '7');
        const correct = page.locator('#supply button').filter({ hasText: /^\s*3\s*$/ });
        const flight = await correct.evaluate(button => {
          button.click();
          button.click();
          const effects = document.querySelector('#effects');
          return [effects.querySelectorAll('.flyer').length, effects.querySelectorAll('.number-flyer').length];
        });
        assert.deepEqual(flight, method === 'blocks' ? [3, 0] : [0, 1]);
        await page.locator('#next').waitFor();
        assert.equal(await page.locator('#second').textContent(), '3');
        assert.equal(await page.locator('#board').isVisible(), method === 'blocks');
        assert.equal(await page.locator('#board.merged').isVisible(), method === 'blocks');
        const celebration = await page.locator('#equation').evaluate(equation => {
          const particles = [...document.querySelectorAll('#effects .particle')];
          return {
            animation: equation.getAnimations().map(animation => animation.animationName),
            count: particles.length,
            withinViewport: particles.every(({ style }) => {
              const x = parseFloat(style.left) + parseFloat(style.getPropertyValue('--x'));
              const y = parseFloat(style.top) + parseFloat(style.getPropertyValue('--y'));
              return x >= 0 && x <= innerWidth && y >= 0 && y <= innerHeight;
            }),
          };
        });
        assert.deepEqual(celebration.animation, method === 'blocks' ? [] : ['pop']);
        assert.equal(celebration.count, 12);
        if (method !== 'blocks') assert.ok(celebration.withinViewport);
        assert.ok(await page.locator('#result').isVisible());
        const historyKey = operation === 'addition' ? 'block10.makeTen.history' : 'block10.subtraction.makeTen.history';
        const history = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), historyKey);
        assert.equal(history.length, 1);
        assert.deepEqual(history[0].attempts, [{ selected: 3, correct: true }]);
        await page.locator('#next').click();
        assert.equal(await page.locator('#second').textContent(), '?');
        assert.equal(await page.locator('#equation.celebrate, #effects .particle').count(), 0);
      });
    }
  }
}

test('two-digit keyboard input flies once and completes after a settings change', async t => {
  const context = await browser.newContext();
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await setMotionTestPreferences(page, 'addition', 'input', 11);
  await page.goto(url);
  await page.locator('[data-range="upper"]').click();
  await page.getByRole('button', { name: '20 を つくる', exact: true }).click();
  await page.keyboard.press('1');
  assert.equal(await page.locator('#second').textContent(), '1');
  assert.equal(await page.locator('#effects .number-flyer').count(), 0);
  const flight = await page.locator('.keypad').evaluate(keypad => {
    keypad.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }));
    document.querySelector('#settings-open').click();
    document.querySelector('input[name="answer-method"][value="blocks"]').click();
    return document.querySelector('#effects .number-flyer')?.textContent;
  });
  assert.equal(flight, '12');
  await page.locator('#settings-close').click();
  await page.locator('#next').waitFor();
  assert.equal(await page.locator('#second').textContent(), '12');
  assert.ok(await page.locator('#equation.celebrate').isVisible());
  assert.ok(!(await page.locator('#board').isVisible()));
  await page.locator('#next').click();
  assert.ok(await page.locator('#game[data-method="blocks"]').isVisible());
});

test('going home during a block flight discards the unfinished round', async t => {
  const context = await browser.newContext();
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await setMotionTestPreferences(page, 'addition', 'blocks', 2);
  await page.goto(url);
  await page.locator('button[data-total="10"]').click();
  const correct = page.locator('#supply button').filter({ hasText: /^\s*3\s*$/ });
  await correct.evaluate(button => {
    button.click();
    document.querySelector('#home').click();
  });
  await page.locator('button[data-total="10"]').click();
  assert.equal(await page.locator('#effects .flyer').count(), 0);
  assert.equal(await page.locator('#second').textContent(), '?');
  assert.equal(await page.evaluate(() => localStorage.getItem('block10.makeTen.history')), null);
  const answer = 10 - Number(await page.locator('#first').textContent());
  await page.locator('#supply button').filter({ hasText: new RegExp(`^\\s*${answer}\\s*$`) }).click();
  await page.locator('#next').waitFor();
});

test('touch zoom works at home and is suppressed during play', async t => {
  const context = await browser.newContext({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(url);
  const session = await context.newCDPSession(page);
  async function pinch() {
    const points = distance => [-distance, distance].map((offset, id) => ({ x: 186 + offset, y: 300, id }));
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(20) });
    for (const distance of [35, 50, 65, 80]) {
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(distance) });
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }

  await pinch();
  await page.waitForFunction(() => visualViewport.scale > 1);
  await session.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
  await page.locator('button[data-total="10"]').tap();

  const initialScale = await page.evaluate(() => visualViewport.scale);
  await pinch();
  await page.touchscreen.tap(186, 300);
  await page.touchscreen.tap(186, 300);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.evaluate(() => visualViewport.scale), initialScale);
});

test('a short landscape viewport can scroll to the settings and editor controls', async t => {
  const context = await browser.newContext({ viewport: { width: 568, height: 240 }, hasTouch: true, isMobile: true });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(url);
  await page.locator('#settings-open').tap();
  assert.ok(await page.locator('#settings').evaluate(dialog => dialog.scrollHeight > dialog.clientHeight));
  await page.locator('#reset-open').tap();
  await defaults(page, '#reset-settings h2', true);
  await page.keyboard.press('Escape');
  await page.locator('#settings-close').tap();
  await page.getByRole('button', { name: 'ランダムの かずを かえる' }).tap();
  await defaults(page, '#total-editor h2', true);
  await page.locator('#total-editor form button').tap();
  await page.locator('#total-editor').waitFor({ state: 'hidden' });
});

test('a short play viewport can scroll to the full keypad', async t => {
  const context = await browser.newContext({ viewport: { width: 270, height: 275 }, hasTouch: true, isMobile: true });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => localStorage.setItem('block10.answerMethod', 'input'));
  await page.goto(url);
  await page.locator('button[data-total="10"]').tap();
  const session = await context.newCDPSession(page);
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 135, y: 240 }] });
  for (const y of [220, 190, 150, 110]) {
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 135, y }] });
  }
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForFunction(() => document.body.scrollTop > 0);
  const lastKey = await page.locator('.keypad button').last().boundingBox();
  assert.ok(lastKey.y + lastKey.height <= 275);
});
