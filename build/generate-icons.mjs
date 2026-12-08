import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const root = new URL('../', import.meta.url);
const master = await readFile(new URL('build/icon.svg', root), 'utf8');
const faviconSizes = [16, 32, 48];
const faviconOnly = process.argv.includes('--favicon-only');
const pngFiles = new Map([
  [180, 'apple-touch-icon.png'],
  [192, 'pwa-192.png'],
  [512, 'pwa-512.png'],
]);

const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL });
try {
  const page = await browser.newPage({ viewport: { width: 520, height: 280 }, deviceScaleFactor: 1 });
  const { app, favicon } = await page.evaluate(async ({ master, faviconSizes, appSizes }) => {
    async function render(svg, sizes) {
      const image = new Image();
      image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      await image.decode();
      return Object.fromEntries(sizes.map(size => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        canvas.getContext('2d').drawImage(image, 0, 0, size, size);
        return [size, canvas.toDataURL('image/png')];
      }));
    }

    const svg = new DOMParser().parseFromString(master, 'image/svg+xml').documentElement;
    svg.querySelector('#background').remove();
    svg.querySelectorAll('use[fill="url(#gloss)"], #gloss').forEach(element => element.remove());
    const scale = 1.17;
    const motif = svg.ownerDocument.createElementNS(svg.namespaceURI, 'g');
    motif.setAttribute('transform', `translate(60 60) scale(${scale}) translate(-60 -60)`);
    motif.setAttribute('stroke', '#202C3E');
    motif.setAttribute('stroke-width', String(0.5 * 120 / 16 / scale));
    motif.setAttribute('paint-order', 'stroke fill');
    motif.append(...svg.querySelectorAll(':scope > use, :scope > g'));
    svg.append(motif);

    return {
      app: await render(master, [...faviconSizes, ...appSizes]),
      favicon: await render(new XMLSerializer().serializeToString(svg), faviconSizes),
    };
  }, { master, faviconSizes, appSizes: faviconOnly ? [] : [...pngFiles.keys()] });

  const png = image => Buffer.from(image.split(',')[1], 'base64');
  if (!faviconOnly) {
    for (const [size, name] of pngFiles) {
      await writeFile(new URL('public/' + name, root), png(app[size]));
    }
  }

  const header = Buffer.alloc(6 + faviconSizes.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(faviconSizes.length, 4);
  let offset = header.length;
  const frames = faviconSizes.map((size, index) => {
    const frame = png(favicon[size]);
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

  const pairs = faviconSizes.map(size =>
    `<figure><img src="${app[size]}" width="${size}" height="${size}" alt="Before"><img src="${favicon[size]}" width="${size}" height="${size}" alt="After"></figure>`
  ).join('');
  await page.setContent(`<!doctype html><meta charset="utf-8">
    <style>
      body { margin: 0; padding: 16px; background: #e6ebf1; color: #202c3e; font: 14px Arial, sans-serif; }
      h1 { margin: 0 0 12px; font-size: 18px; }
      section, header { display: grid; grid-template-columns: repeat(3, 1fr); text-align: center; }
      section { min-height: 64px; align-items: center; }
      header { padding-bottom: 6px; }
      figure { margin: 0; display: flex; justify-content: center; gap: 16px; }
      img { display: block; }
    </style>
    <h1>Block10 favicon · before / after at actual size</h1>
    <header>${faviconSizes.map(size => `<span>${size} px</span>`).join('')}</header>
    <section style="background: #fafafa" aria-label="Light background">${pairs}</section>
    <section style="background: #202124" aria-label="Dark background">${pairs}</section>
    <section style="background: #52383E" aria-label="Red-brown background">${pairs}</section>`, { waitUntil: 'load' });
  const comparison = new URL('docs/screenshots/issue-156/', root);
  await mkdir(comparison, { recursive: true });
  await writeFile(new URL('favicon-comparison.png', comparison), await page.screenshot({ animations: 'disabled' }));
} finally {
  await browser.close();
}
