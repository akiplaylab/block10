import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const base = '/block10/';
const previewBase = base + 'test/pr-110/';
const localBase = base + 'local/';
const requestErrors = new WeakMap();
const types = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript',
  css: 'text/css',
  png: 'image/png',
  ico: 'image/x-icon',
  webmanifest: 'application/manifest+json',
};
let browser;
let directory;
let production;
let preview;
let local;
let update;

async function build(name, path, mode) {
  const output = join(directory, name);
  const result = spawnSync(process.execPath, [
    'node_modules/vite/bin/vite.js', 'build', '--base', path, '--mode', mode, '--outDir', output,
  ], {
    encoding: 'utf8',
    env: {
      ...process.env,
      VITE_BUILD_SHA: name === 'production' ? 'abcdef0123456789' : '',
      VITE_TEST_PR: '110',
      VITE_TEST_SHA: '123456789abcdef0',
    },
  });
  assert.equal(result.status, 0, result.error?.message ?? result.stdout + result.stderr);
  const files = new Map();
  for (const file of await readdir(output, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    const location = join(file.parentPath, file.name);
    files.set(location.slice(output.length + 1).replaceAll('\\', '/'), await readFile(location));
  }
  return files;
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'block10-offline-'));
  production = await build('production', base, 'production');
  preview = await build('preview', previewBase, 'pages-test');
  local = await build('local', localBase, 'production');
  const worker = production.get('service-worker.js').toString();
  const originalHtml = production.get('index.html');
  const nextHtml = Buffer.from(originalHtml.toString().replace('</head>', '<meta name="test-revision" content="2"></head>'));
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const nextWorker = worker.replace(hash(originalHtml), hash(nextHtml))
    .replace(/const revision = "[a-f0-9]+";/, `const revision = "${hash(nextHtml)}";`);
  update = new Map(production);
  update.set('index.html', nextHtml);
  update.set('service-worker.js', Buffer.from(nextWorker));
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL });
});

after(async () => {
  await browser?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function start(t) {
  const site = { production, offline: false, corrupt: false, stalled: undefined };
  const server = createServer((request, response) => {
    if (site.offline) return response.destroy();
    const path = new URL(request.url, 'http://localhost').pathname;
    const isPreview = path.startsWith(previewBase);
    const isLocal = path.startsWith(localBase);
    const name = path.slice((isPreview ? previewBase : isLocal ? localBase : base).length) || 'index.html';
    const file = path.startsWith(base) && (isPreview ? preview : isLocal ? local : site.production).get(name);
    if (!file) return response.writeHead(404).end();
    if (site.stall && !isPreview && name === 'pwa-512.png') {
      site.stalled = response;
      return;
    }
    const corrupt = site.corrupt && name === 'pwa-512.png';
    if (corrupt) site.sentCorrupt = true;
    response.writeHead(200, {
      'Content-Type': types[name.split('.').pop()] ?? 'application/octet-stream',
      'Cache-Control': 'public, max-age=3600',
    }).end(corrupt ? 'incomplete' : file);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });
  const context = await browser.newContext();
  t.after(() => context.close());
  await context.addInitScript(() => {
    window.playedNotes = [];
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...args) {
      const result = start.apply(this, args);
      window.playedNotes.push(this.frequency.value);
      return result;
    };
  });
  const page = await context.newPage();
  const session = await context.newCDPSession(page);
  await session.send('Network.enable');
  await session.send('Network.setCacheDisabled', { cacheDisabled: true });
  const errors = [];
  requestErrors.set(page, errors);
  page.on('pageerror', error => errors.push(error.message));
  page.on('requestfailed', request => {
    if (request.resourceType() === 'fetch' && new URL(request.url()).pathname === previewBase) return;
    errors.push(`${request.url()} ${request.failure().errorText}`);
  });
  page.on('response', response => {
    if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function setOffline(offline) {
    site.offline = offline;
    await context.setOffline(offline);
  }
  page.setDefaultTimeout(10000);
  return { site, page, origin, setOffline };
}

async function ready(page) {
  await page.locator('#settings-open').click();
  await page.locator('#offline-ready').waitFor({ state: 'visible' });
  await page.locator('#settings-close').click();
}

async function reloadOffline(page, url, files, isPreview = false) {
  const errors = requestErrors.get(page);
  errors.length = 0;
  const response = await page.goto(url);
  assert.ok(response?.fromServiceWorker());
  await page.locator('#play-ten').waitFor();
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  if (isPreview) {
    await page.locator('#settings-open').click();
    await page.locator('#settings #offline-test').waitFor({ state: 'visible' });
    await page.locator('#settings-close').click();
  }
  for (const [name, bytes] of files) {
    if (name === 'service-worker.js' || name === 'index.html') continue;
    const assetUrl = new URL(name, url).href;
    const digest = await page.evaluate(async url => {
      const asset = await fetch(url, { cache: 'no-store' });
      if (!asset.ok) throw new Error(`${asset.status} ${url}`);
      const hash = await crypto.subtle.digest('SHA-256', await asset.arrayBuffer());
      return Array.from(new Uint8Array(hash));
    }, assetUrl);
    assert.deepEqual(Buffer.from(digest), createHash('sha256').update(bytes).digest(), name);
  }
  assert.deepEqual(errors, []);
}

async function chooseSetting(page, name, value) {
  await page.locator(`input[name="${name}"][value="${value}"]`).check();
}

async function waitForRequest(received) {
  for (let attempt = 0; attempt < 200 && !received(); attempt += 1) await delay(50);
  assert.ok(received(), 'expected the server to receive the asset request');
}

async function answerRound(page, method, retry = false) {
  const first = Number(await page.locator('#first').textContent());
  const result = Number(await page.locator('#answer').textContent());
  const answer = Math.abs(first - result);
  const button = number => method === 'blocks'
    ? page.getByRole('button', { name: number + 'こ', exact: true })
    : page.locator('#supply').getByRole('button', { name: String(number), exact: true });
  if (retry) {
    const correctName = method === 'blocks' ? answer + 'こ' : String(answer);
    const wrong = method === 'input' ? button(0) : page.locator('#supply')
      .getByRole('button', { name: new RegExp(`^(?!${correctName}$).`) }).first();
    await wrong.click();
    await page.locator('#feedback').filter({ hasText: /おおい|たりない/ }).waitFor();
    await page.locator('#supply .shake').waitFor();
  }
  if (method === 'input') {
    for (const digit of String(answer)) await button(digit).click();
  } else {
    await button(answer).click();
  }
  await page.locator('#result').waitFor();
  assert.equal(await page.locator('#second').textContent(), String(answer));
  if (method === 'blocks') {
    await page.locator('#board.merged').waitFor();
  } else {
    await page.locator('#equation.celebrate').waitFor();
    assert.ok(await page.locator('#board').isHidden());
  }
  await page.locator('#effects > *').first().waitFor();
}

const scenario = { timeout: 90000 };

test('a fresh install supports all learning modes on its first offline launch', scenario, async t => {
  const { page, origin, setOffline } = await start(t);
  const url = origin + base;
  await page.goto(url);
  assert.deepEqual(await page.evaluate(() => Object.keys(localStorage)), []);
  const legacy = {
    'block10.favoriteTotals': '[5,20]',
    'block10.randomTotals': '[5,10]',
    'block10.random.history': '[{"total":5,"first":2}]',
  };
  await page.evaluate(entries => {
    for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
  }, legacy);
  await ready(page);
  await setOffline(true);
  await reloadOffline(page, url, production);

  const openPicker = () => page.locator('#select-total').click();
  const number = total => page.locator('#total-numbers').getByRole('button', { name: String(total), exact: true });
  const startSelected = () => page.locator('#play-selected').click();
  const assertTotal = async (operation, total) => {
    const term = operation === 'addition' ? '#answer' : '#first';
    assert.equal(await page.locator(term).textContent(), String(total));
  };

  await openPicker();
  assert.equal(await number(10).getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Escape');

  for (const operation of ['addition', 'subtraction']) {
    for (const method of ['blocks', 'choices', 'input']) {
      await page.locator('#settings-open').click();
      await chooseSetting(page, 'operation', operation);
      await chooseSetting(page, 'answer-method', method);
      await page.locator('#settings-close').click();
      for (const total of [10, 7]) {
        if (total === 10) {
          await page.locator('#play-ten').click();
        } else {
          await openPicker();
          await number(total).click();
          assert.ok(await page.locator('#game').isHidden());
          await startSelected();
        }
        await assertTotal(operation, total);
        assert.equal(await page.locator('body').getAttribute('data-operation'), operation);
        assert.equal(await page.locator('#game').getAttribute('data-method'), method);
        await answerRound(page, method, true);
        await page.locator('#next').click();
        await page.locator('#second').filter({ hasText: '?' }).waitFor();
        await assertTotal(operation, total);
        await page.locator('#home').click();
      }
    }
  }
  const played = await page.evaluate(() => window.playedNotes);
  for (const frequency of [329.63, 659.25, 1046.5]) {
    assert.ok(played.some(note => Math.abs(note - frequency) < 0.01), `missing note ${frequency}`);
  }

  await openPicker();
  assert.equal(await number(7).getAttribute('aria-pressed'), 'true');
  await number(8).click();
  await page.locator('#total-picker').getByRole('button', { name: 'とじる' }).click();
  await openPicker();
  assert.equal(await number(7).getAttribute('aria-pressed'), 'true');
  await reloadOffline(page, url, production);
  await openPicker();
  assert.equal(await number(7).getAttribute('aria-pressed'), 'true');
  await number(8).click();
  await startSelected();
  await assertTotal('subtraction', 8);
  await page.locator('#home').click();
  await page.locator('#play-ten').click();
  await assertTotal('subtraction', 10);
  await page.locator('#home').click();
  await page.locator('#settings-open').click();
  await page.locator('#sound').click();
  await page.locator('#settings-close').click();

  const saved = await page.evaluate(() => ({ ...localStorage }));
  for (const [key, value] of Object.entries(legacy)) assert.equal(saved[key], value);
  const history = Object.entries(saved).filter(([key]) => key.endsWith('.history') && !Object.hasOwn(legacy, key));
  assert.equal(history.length, 4);
  for (const [, value] of history) {
    const rounds = JSON.parse(value);
    assert.equal(rounds.length, 3);
    for (const round of rounds) assert.deepEqual(round.attempts.map(attempt => attempt.correct), [false, true]);
  }
  assert.deepEqual(requestErrors.get(page), []);
  await reloadOffline(page, url, production);
  assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), saved);
  await openPicker();
  assert.equal(await number(8).getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Escape');
  await page.locator('#settings-open').click();
  assert.ok(await page.locator('input[name="answer-method"][value="input"]').isChecked());
  assert.ok(await page.locator('input[name="operation"][value="subtraction"]').isChecked());
  assert.equal(await page.locator('#sound').getAttribute('aria-pressed'), 'false');
  await page.locator('#offline-ready').waitFor();
});

test('an incomplete first install stays unready and retries when connectivity returns', scenario, async t => {
  const { page, site, origin, setOffline } = await start(t);
  site.corrupt = true;
  await page.goto(origin + base);
  await waitForRequest(() => site.sentCorrupt);
  await page.waitForFunction(async () => !(await navigator.serviceWorker.getRegistration()) && !(await caches.keys()).length);
  await page.locator('#settings-open').click();
  assert.ok(await page.locator('#offline-ready').isHidden());
  await setOffline(true);
  site.corrupt = false;
  await setOffline(false);
  await page.locator('#offline-ready').waitFor({ state: 'visible' });
  await setOffline(true);
  await reloadOffline(page, origin + base, production);
});

test('a disconnected update preserves the old build and activates at the title after retry', scenario, async t => {
  const { page, site, origin, setOffline } = await start(t);
  const url = origin + base;
  await page.goto(url);
  await ready(page);
  await page.reload();
  await page.locator('#play-ten').click();
  await answerRound(page, 'blocks');
  const saved = await page.evaluate(() => ({ ...localStorage }));
  const originalCaches = await page.evaluate(() => caches.keys());
  site.production = update;
  site.stall = true;
  await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration()).update(); });
  await waitForRequest(() => site.stalled);
  await setOffline(true);
  site.stalled.destroy();
  await page.waitForFunction(async () => !(await navigator.serviceWorker.getRegistration()).installing);
  assert.deepEqual(await page.evaluate(() => caches.keys()), originalCaches);
  await page.locator('#next').click();
  await page.locator('#supply button').first().waitFor();
  await reloadOffline(page, url, production);
  assert.equal(await page.locator('meta[name="test-revision"]').count(), 0);
  await page.locator('#play-ten').click();
  site.stall = false;
  await setOffline(false);
  await page.waitForFunction(async () => Boolean((await navigator.serviceWorker.getRegistration()).waiting));
  assert.ok(await page.locator('#game').isVisible());
  assert.equal(await page.locator('meta[name="test-revision"]').count(), 0);
  await page.locator('#home').click();
  await page.locator('meta[name="test-revision"]').waitFor({ state: 'attached' });
  assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), saved);
  const updatedCaches = await page.evaluate(() => caches.keys());
  assert.equal(updatedCaches.length, 1);
  assert.notDeepEqual(updatedCaches, originalCaches);
});

test('the production and PR preview have separate offline caches and learning history', scenario, async t => {
  const { page, origin, setOffline } = await start(t);
  await page.goto(origin + base);
  assert.equal(await page.locator('#settings #build-version').textContent(), 'バージョン abcdef0');
  assert.equal(await page.locator('[data-preview-revision], .test-banner').count(), 0);
  await ready(page);
  await page.locator('#play-ten').click();
  await answerRound(page, 'blocks');
  await page.goto(origin + previewBase);
  await page.setViewportSize({ width: 390, height: 400 });
  assert.equal(await page.locator('meta[name="robots"]').getAttribute('content'), 'noindex');
  assert.equal(await page.locator('.test-banner, :not(#settings *)[data-preview-revision]').count(), 0);
  const revision = page.locator('#settings > [data-preview-revision]:last-child');
  assert.equal(await revision.getAttribute('data-preview-revision'), 'TEST · PR #110 · 1234567');
  assert.equal(await page.locator('#settings #build-version').textContent(), 'バージョン 1234567');
  assert.equal(await revision.isVisible(), false);
  await page.locator('#settings-open').click();
  await revision.scrollIntoViewIfNeeded();
  assert.equal(await revision.innerText(), 'TEST · PR #110');
  assert.equal(await page.locator('#settings .build-version a').getAttribute('href'), 'https://akiplaylab.github.io/privacy/');
  assert.ok(await page.locator('#settings').evaluate(dialog => dialog.scrollTop > 0));
  await page.locator('#settings-close').click();
  await revision.waitFor({ state: 'hidden' });
  await ready(page);
  await setOffline(true);
  await reloadOffline(page, origin + previewBase, preview, true);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.locator('#play-ten').click();
  assert.equal(await revision.isVisible(), false);
  await answerRound(page, 'blocks');
  const saved = await page.evaluate(() => ({ ...localStorage }));
  assert.equal(JSON.parse(saved['block10.makeTen.history']).length, 1);
  assert.equal(JSON.parse(saved['block10.test.pr-110.makeTen.history']).length, 1);
  await reloadOffline(page, origin + base, production);
  assert.equal(await page.locator('.test-banner').count(), 0);
  assert.equal((await page.evaluate(() => caches.keys())).length, 2);
  await setOffline(false);
  await page.goto(origin + localBase);
  await page.locator('#settings-open').click();
  assert.equal(await page.locator('#settings #build-version').innerText(), 'ローカルビルド');
  assert.equal(await page.locator('[data-preview-revision], .test-banner').count(), 0);
  await page.locator('#settings-close').click();
});
