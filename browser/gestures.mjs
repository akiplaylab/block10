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

test('answer audio survives page return and stays silent when switched off', async t => {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  t.after(() => context.close());
  const page = await context.newPage();
  await page.addInitScript(() => {
    localStorage.setItem('block10.answerMethod', 'input');
    localStorage.setItem('block10.sound', 'on');
    const NativeAudioContext = window.AudioContext;
    window.audioProbe = { contexts: [], frequencies: [] };
    window.AudioContext = class extends NativeAudioContext {
      constructor() {
        super();
        window.audioProbe.contexts.push(this);
      }

      createOscillator() {
        const oscillator = super.createOscillator();
        const start = oscillator.start.bind(oscillator);
        oscillator.start = time => {
          window.audioProbe.frequencies.push(oscillator.frequency.value);
          start(time);
        };
        return oscillator;
      }
    };
  });
  await page.goto(url);
  await page.locator('#play-ten').click();

  const answer = async (correct = true) => {
    const missing = 10 - Number(await page.locator('#first').textContent());
    const digit = correct ? missing : missing === 1 ? 2 : 1;
    await page.locator('.keypad').getByRole('button', { name: String(digit), exact: true }).click();
    if (correct) await page.locator('#next').waitFor();
    else await page.waitForFunction(() => document.querySelector('#feedback').textContent.length > 0);
  };
  const expectTones = async expected => {
    await page.waitForFunction(count => window.audioProbe.frequencies.length >= count, expected.length);
    const frequencies = await page.evaluate(() => window.audioProbe.frequencies.splice(0).map(Math.round));
    assert.deepEqual(frequencies, expected);
  };
  const leaveAndReturn = () => page.evaluate(async () => {
    window.dispatchEvent(new PageTransitionEvent('pagehide'));
    await window.audioProbe.contexts[0].suspend();
    window.dispatchEvent(new PageTransitionEvent('pageshow'));
  });

  await answer(false);
  await expectTones([440, 330]);
  await answer();
  await expectTones([523, 659, 523, 659, 784, 1047]);
  await page.locator('#next').click();

  await leaveAndReturn();
  await answer();
  await expectTones([523, 659, 523, 659, 784, 1047]);
  assert.equal(await page.evaluate(() => window.audioProbe.contexts.length), 1);
  await page.locator('#next').click();

  await page.locator('#settings-open').click();
  await page.locator('#sound').click();
  await page.locator('#settings-close').click();
  await leaveAndReturn();
  await answer();
  assert.deepEqual(await page.evaluate(() => window.audioProbe.frequencies), []);
  assert.equal(await page.evaluate(() => window.audioProbe.contexts[0].state), 'suspended');

  await page.locator('#next').click();
  await page.locator('#settings-open').click();
  await page.locator('#sound').click();
  await page.locator('#settings-close').click();
  await answer();
  await expectTones([523, 659, 523, 659, 784, 1047]);
});

async function setMotionTestPreferences(page, operation, method, drawsBeforeKnown) {
  await page.addInitScript(({ operation, method, drawsBeforeKnown }) => {
    localStorage.setItem('block10.operation', operation);
    localStorage.setItem('block10.answerMethod', method);
    localStorage.setItem('block10.sound', 'off');
    let draws = 0;
    Math.random = () => draws++ === drawsBeforeKnown ? 0 : 0.99;
  }, { operation, method, drawsBeforeKnown });
}

for (const [width, height] of [[375, 667], [667, 375], [820, 1180], [1366, 768]]) {
  test(`${width}×${height}: home blocks follow the saved operation`, async t => {
    const context = await browser.newContext({ viewport: { width, height } });
    t.after(() => context.close());
    const page = await context.newPage();
    await page.goto(url);
    const blocks = page.locator('#ten-blocks');

    async function checkHome(operation) {
      const addition = operation === 'addition';
      assert.equal(await blocks.locator('.block.blue').count(), 8);
      assert.equal(await blocks.locator('.block.orange').count(), addition ? 0 : 2);
      assert.equal(await blocks.locator('.slot:not(.block)').count(), addition ? 2 : 0);
      assert.equal(await blocks.getAttribute('aria-label'), addition
        ? 'あお 8こ、あき 2マス'
        : 'あお 8こを のこす、オレンジ 2こを とる');
      assert.deepEqual(await page.locator('#preview-first, #preview-result').allTextContents(),
        addition ? ['8', '10'] : ['10', '8']);
      const layout = await blocks.evaluate(grid => {
        const cells = Array.from(grid.children, cell => cell.getBoundingClientRect());
        return {
          columns: new Set(cells.map(cell => cell.x)).size,
          rows: new Set(cells.map(cell => cell.y)).size,
          squares: cells.every(cell => Math.abs(cell.width - cell.height) < 1),
          fits: cells.every(cell => cell.left >= 0 && cell.right <= innerWidth),
        };
      });
      assert.deepEqual(layout, { columns: 5, rows: 2, squares: true, fits: true });
      if (addition) {
        assert.equal(await blocks.locator('.slot:not(.block)').first().evaluate(cell =>
          getComputedStyle(cell).borderTopStyle), 'dashed');
      }
    }

    await checkHome('addition');
    for (const operation of ['subtraction', 'addition']) {
      await page.locator('#settings-open').click();
      await page.locator(`input[name="operation"][value="${operation}"] + span`).click();
      await page.locator('#settings-close').click();
      await checkHome(operation);
      await page.reload();
      await checkHome(operation);
    }
  });
}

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
      await page.locator('#play-ten').tap();
      for (const target of ['body', '.equation', '#supply button', '#home']) {
        await defaults(page, target, false);
      }
      if (method === 'blocks') await defaults(page, '#board .block', false);
      assert.equal(await page.locator('body').evaluate(body => getComputedStyle(body).touchAction), 'pan-y');
      assert.equal(await page.locator('.equation').evaluate(node => getComputedStyle(node).userSelect), 'none');

      await page.locator('#settings-open').tap();
      await defaults(page, '#settings h2', true);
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
      await page.locator('#play-ten').waitFor();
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
        await page.locator('#play-ten').click();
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
  await page.locator('#select-total').click();
  await page.locator('#total-numbers').getByRole('button', { name: '20', exact: true }).click();
  await page.locator('#play-selected').click();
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
  await page.locator('#play-ten').click();
  const correct = page.locator('#supply button').filter({ hasText: /^\s*3\s*$/ });
  await correct.evaluate(button => {
    button.click();
    document.querySelector('#home').click();
  });
  await page.locator('#play-ten').click();
  assert.equal(await page.locator('#effects .flyer').count(), 0);
  assert.equal(await page.locator('#second').textContent(), '?');
  assert.equal(await page.evaluate(() => localStorage.getItem('block10.makeTen.history')), null);
  const answer = 10 - Number(await page.locator('#first').textContent());
  await page.locator('#supply button').filter({ hasText: new RegExp(`^\\s*${answer}\\s*$`) }).click();
  await page.locator('#next').waitFor();
});

test('touch zoom is suppressed at home, in settings, and during play after rotation', async t => {
  const context = await browser.newContext({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(url);
  const session = await context.newCDPSession(page);
  async function checkZoom(x, y, screen) {
    const initialScale = await page.evaluate(() => visualViewport.scale);
    const points = distance => [-distance, distance].map((offset, id) => ({ x: x + offset, y, id }));
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(20) });
    for (const distance of [35, 50, 65, 80]) {
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(distance) });
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    assert.equal(await page.evaluate(() => visualViewport.scale), initialScale, `${screen}: pinch`);
    await page.touchscreen.tap(x, y);
    await page.touchscreen.tap(x, y);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(() => visualViewport.scale), initialScale, `${screen}: double tap`);
  }

  await checkZoom(186, 300, 'home');
  await page.locator('#settings-open').tap();
  await page.setViewportSize({ width: 667, height: 375 });
  const heading = await page.locator('#settings h2').boundingBox();
  await checkZoom(heading.x + heading.width / 2, heading.y + heading.height / 2, 'settings');
  await page.locator('#settings-close').tap();
  await page.locator('#play-ten').tap();
  await page.setViewportSize({ width: 375, height: 667 });
  await checkZoom(186, 300, 'play');
  await page.locator('#home').tap();
  await page.locator('#play-ten').waitFor();
});

test('a short landscape viewport can scroll to the settings and total picker controls', async t => {
  const context = await browser.newContext({ viewport: { width: 568, height: 240 }, hasTouch: true, isMobile: true });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(url);
  await page.locator('#settings-open').tap();
  const settings = page.locator('#settings');
  const { x, y, width, height } = await settings.boundingBox();
  const session = await context.newCDPSession(page);
  const scrollTop = await settings.evaluate(dialog => dialog.scrollTop);
  const touchPoints = fraction => [{ x: x + width / 2, y: y + height * fraction }];
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touchPoints(.8) });
  for (const fraction of [.7, .6, .5, .4, .3, .2]) {
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touchPoints(fraction) });
  }
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForFunction(initial => document.querySelector('#settings').scrollTop > initial, scrollTop);
  await page.locator('#reset-open').click();
  await page.locator('#reset-settings[open]').waitFor();
  await defaults(page, '#reset-settings h2', true);
  await page.keyboard.press('Escape');
  await page.locator('#reset-settings').waitFor({ state: 'hidden' });
  await page.locator('#settings-close').click();
  await page.locator('#select-total').tap();
  await defaults(page, '#total-picker h2', true);
  await page.locator('#total-picker button[type=submit]').tap();
  await page.locator('#total-picker').waitFor({ state: 'hidden' });
});

for (const [width, height] of [[320, 568], [568, 240], [768, 1024], [1280, 800]]) {
  test(`total selection is usable at ${width} × ${height}`, async t => {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: width <= 768 });
    t.after(() => context.close());
    const page = await context.newPage();
    await page.goto(url);
    await page.evaluate(() => localStorage.setItem('block10.lastSelectedTotal', '21'));
    const open = page.locator('#select-total');
    const trigger = await open.boundingBox();
    assert.ok(trigger.y >= 0 && trigger.y + trigger.height <= height);
    await open.click();
    const numbers = page.locator('#total-numbers button');
    assert.deepEqual(await numbers.allTextContents(), Array.from({ length: 19 }, (_, index) => String(index + 2)));
    assert.equal(await page.locator('#total-numbers [aria-pressed=true]').textContent(), '10');
    const dialog = page.locator('#total-picker');
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight));
    await numbers.last().click();
    assert.equal(await page.locator('#total-numbers [aria-pressed=true]').textContent(), '20');
    assert.ok(await page.locator('#game').isHidden());
    await page.locator('#play-selected').click();
    assert.equal(await page.locator('#answer').textContent(), '20');
  });
}

test('a short play viewport can scroll to the full keypad', async t => {
  const context = await browser.newContext({ viewport: { width: 270, height: 275 }, hasTouch: true, isMobile: true });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => localStorage.setItem('block10.answerMethod', 'input'));
  await page.goto(url);
  await page.locator('#play-ten').tap();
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
