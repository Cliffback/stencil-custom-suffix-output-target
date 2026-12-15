import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';

// Set by integration/run.sh.
const probeDir = process.env.PROBE_DIR ?? '';
const major = process.env.STENCIL_MAJOR ?? '';
const suffix = process.env.TAG_SUFFIX ?? '';
if (!probeDir || !major || !suffix) {
  throw new Error(
    'Run via integration/run.sh (PROBE_DIR, STENCIL_MAJOR, TAG_SUFFIX)',
  );
}

const ORIGIN = 'http://probe.test';
const PARENT = 'p-parent';
const CHILD = 'p-child';

const contentTypes: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.css': 'text/css',
};

// Serves the probe directory (dist and node_modules) from a fake origin.
async function serveProbe(page: Page, html: string): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.route(`${ORIGIN}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: html });
    }
    const file = path.join(probeDir, decodeURIComponent(pathname));
    if (!file.startsWith(probeDir)) return route.fulfill({ status: 403 });
    try {
      return route.fulfill({
        contentType: contentTypes[path.extname(file)] ?? 'text/plain',
        body: await readFile(file),
      });
    } catch {
      return route.fulfill({ status: 404 });
    }
  });
  return errors;
}

// The v4 external runtime imports bare `@stencil/core/internal/*` specifiers.
const importMap = `<script type="importmap">${JSON.stringify({
  imports: {
    '@stencil/core/internal/client':
      '/node_modules/@stencil/core/internal/client/index.js',
    '@stencil/core/internal/app-data':
      '/node_modules/@stencil/core/internal/app-data/index.js',
    '@stencil/core/internal/app-globals':
      '/node_modules/@stencil/core/internal/app-globals/index.js',
  },
})}</script>`;

// Imports an entry, defines its components the way a consumer would, then adds the parent.
function entryPage(entry: string): string {
  return `<!doctype html>${importMap}<body><script type="module">
const m = await import('${entry}');
if (typeof m.defineCustomElements === 'function') m.defineCustomElements();
else if (typeof m.defineCustomElement === 'function') m.defineCustomElement();
else for (const k in m) if (k.startsWith('defineCustomElement')) m[k]();
document.body.append(document.createElement('${PARENT}${suffix}'));
</script></body>`;
}

// v5 standalone loader.js on its own: no index.js, no component file, no define call.
function loaderOnlyPage(entry: string): string {
  return `<!doctype html>${importMap}<body><${PARENT}${suffix}></${PARENT}${suffix}>
<script type="module" src="${entry}"></script></body>`;
}

async function expectSuffixed(page: Page, errors: string[]) {
  await page
    .waitForFunction(
      ({ parent, child }) =>
        !!customElements.get(parent) &&
        !!customElements.get(child) &&
        !!document.querySelector(parent)?.shadowRoot?.querySelector(child),
      { parent: PARENT + suffix, child: CHILD + suffix },
      { timeout: 5000 },
    )
    .catch(() => {});

  const state = await page.evaluate(
    ({ parent, child, suffix }) => {
      const root = document.querySelector(parent + suffix)?.shadowRoot;
      const nested = [...(root?.querySelectorAll('*') ?? [])]
        .map((e) => e.localName)
        .filter((n) => n.includes('-'));
      return {
        parentDefined: !!customElements.get(parent + suffix),
        childDefined: !!customElements.get(child + suffix),
        unsuffixedParentDefined: !!customElements.get(parent),
        unsuffixedChildDefined: !!customElements.get(child),
        nested,
      };
    },
    { parent: PARENT, child: CHILD, suffix },
  );

  expect(errors).toEqual([]);
  expect(state).toEqual({
    parentDefined: true,
    childDefined: true,
    unsuffixedParentDefined: false,
    unsuffixedChildDefined: false,
    nested: [CHILD + suffix],
  });
}

const cases: { name: string; html: string }[] =
  major === '4'
    ? [
        // Component files import custom-suffix.js in every v4 mode.
        ...['ext', 'inl', 'single', 'auto'].map((dir) => ({
          name: `v4 ${dir}/p-parent.js`,
          html: entryPage(`/dist/${dir}/p-parent.js`),
        })),
        // Only single-export-module re-exports components from index.js.
        {
          name: 'v4 single/index.js',
          html: entryPage('/dist/single/index.js'),
        },
      ]
    : // v5 standalone index.js only re-exports runtime helpers, so components come
      // from their own file or from loader.js.
      ['a', 'b'].flatMap((dir) => [
        {
          name: `v5 ${dir}/p-parent.js`,
          html: entryPage(`/dist/${dir}/p-parent.js`),
        },
        {
          name: `v5 ${dir}/loader.js standalone`,
          html: loaderOnlyPage(`/dist/${dir}/loader.js`),
        },
      ]);

for (const { name, html } of cases) {
  test(name, async ({ page }) => {
    const errors = await serveProbe(page, html);
    await page.goto(`${ORIGIN}/`);
    await expectSuffixed(page, errors);
  });
}
