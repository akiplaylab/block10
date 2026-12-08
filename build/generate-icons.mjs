import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const root = new URL('../', import.meta.url);
const master = await readFile(new URL('build/icon.svg', root));
const source = 'data:image/svg+xml;base64,' + master.toString('base64');
const faviconSizes = [16, 32, 48];
const comparisonSizes = [16, 32, 64, 180, 192, 512];
const pngFiles = new Map([
  [180, 'apple-touch-icon.png'],
  [192, 'pwa-192.png'],
  [512, 'pwa-512.png'],
]);

const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL });
try {
  const page = await browser.newPage({ viewport: { width: 1112, height: 640 } });
  const sizes = [...new Set([...faviconSizes, ...comparisonSizes])];
  const images = await page.evaluate(async ({ source, sizes }) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    return Object.fromEntries(sizes.map(size => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      canvas.getContext('2d').drawImage(image, 0, 0, size, size);
      return [size, canvas.toDataURL('image/png')];
    }));
  }, { source, sizes });

  const png = size => Buffer.from(images[size].split(',')[1], 'base64');
  for (const [size, name] of pngFiles) {
    await writeFile(new URL('public/' + name, root), png(size));
  }

  const header = Buffer.alloc(6 + faviconSizes.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(faviconSizes.length, 4);
  let offset = header.length;
  const frames = faviconSizes.map((size, index) => {
    const frame = png(size);
    const entry = 6 + index * 16;
    header[entry] = header[entry + 1] = size;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(frame.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += frame.length;
    return frame;
  });
  await writeFile(new URL('public/favicon.ico', root), Buffer.concat([header, ...frames]));

  const smallIcons = comparisonSizes.slice(0, 3).map(size =>
    `<figure><img src="${images[size]}" width="${size}" height="${size}"><figcaption>${size} px</figcaption></figure>`
  ).join('');
  await page.setContent(`<!doctype html><meta charset="utf-8">
    <style>
      body { margin: 0; padding: 24px; background: #e6ebf1; color: #202c3e; font: 16px Arial, sans-serif; }
      main { display: flex; gap: 24px; align-items: flex-start; }
      aside { width: 528px; display: grid; gap: 16px; }
      section { display: flex; justify-content: space-evenly; align-items: end; padding: 16px; }
      figure { margin: 0; text-align: center; }
      figcaption { margin-top: 8px; }
      img { display: block; margin: auto; }
      .light { background: #fafafa; color: #202c3e; }
      .dark { background: #202124; color: #fff; }
      .ios { border-radius: 22%; }
      h1 { margin: 0 0 16px; font-size: 24px; }
    </style>
    <h1>Block10 icon · actual pixel sizes</h1>
    <main>
      <aside>
        <section class="light" aria-label="Light background">${smallIcons}</section>
        <section class="dark" aria-label="Dark background">${smallIcons}</section>
        <section class="light">
          <figure><img class="ios" src="${images[180]}"><figcaption>180 px · iOS mask approximation</figcaption></figure>
          <figure><img src="${images[192]}"><figcaption>192 px · PWA</figcaption></figure>
        </section>
      </aside>
      <figure><img src="${images[512]}"><figcaption>512 px · PWA</figcaption></figure>
    </main>`, { waitUntil: 'load' });
  const comparison = new URL('docs/screenshots/issue-147/', root);
  await mkdir(comparison, { recursive: true });
  await writeFile(new URL('icon-comparison.png', comparison), await page.screenshot({ animations: 'disabled' }));
} finally {
  await browser.close();
}
