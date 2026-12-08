import { defineConfig } from 'vite';
import { pagesOffline } from './build/pages-offline';

const repositoryName = process.env.GITHUB_REPOSITORY?.split('/')[1] ?? 'block10';
const pagesBase = `/${repositoryName.toLowerCase()}/`;

export default defineConfig(({ mode }) => {
  const preview = mode === 'pages-test';
  const pr = process.env.VITE_TEST_PR ?? '';
  const sha = (preview ? process.env.VITE_TEST_SHA : process.env.VITE_BUILD_SHA) ?? '';
  const revision = /^[0-9a-f]{7,40}$/.test(sha) ? sha.slice(0, 7) : '';
  const version = revision ? `バージョン ${revision}` : 'ローカルビルド';
  const previewLabel = /^\d+$/.test(pr) ? `TEST · PR #${pr}` : 'TEST';
  const previewLine = `<p class="build-version" data-preview-revision="${previewLabel} · ${revision || version}">${previewLabel}<span id="offline-test" hidden> · オフライン保存版</span></p>`;

  return {
    base: preview ? `${pagesBase}test/` : mode === 'production' ? pagesBase : '/',
    build: { target: 'safari15' },
    plugins: [pagesOffline(preview), {
      name: 'build-version',
      transformIndexHtml(html: string) {
        return {
          html: html
            .replace('id="build-version">ローカルビルド<', `id="build-version">${version}<`)
            .replace('<!--preview-build-->', preview ? previewLine : ''),
          tags: preview
            ? [{ tag: 'meta', attrs: { name: 'robots', content: 'noindex' }, injectTo: 'head' }]
            : [],
        };
      },
    }],
  };
});
