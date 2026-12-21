import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';

// Set by integration/run.sh.
const probeDir = process.env.PROBE_DIR ?? '';
// A second library with q-* tags, built against the same runtime.
const secondDir = process.env.SECOND_DIR ?? '';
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
    const [root, rel] =
      secondDir && pathname.startsWith('/second/')
        ? [secondDir, pathname.slice('/second'.length)]
        : [probeDir, pathname];
    const file = path.join(root, decodeURIComponent(rel));
    if (!file.startsWith(root)) return route.fulfill({ status: 403 });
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

// The external runtimes import bare specifiers: `@stencil/core/internal/*` on
// v4, `@stencil/core/runtime/client/standalone` and its deps on v5.
const importMap = `<script type="importmap">${JSON.stringify({
  imports: {
    '@stencil/core/runtime/client/standalone':
      '/node_modules/@stencil/core/dist/runtime/client/runtime.js',
    '@stencil/core/app-data':
      '/node_modules/@stencil/core/dist/app-data/index.js',
    '@stencil/core/app-globals':
      '/node_modules/@stencil/core/dist/app-globals/index.js',
    '@preact/signals-core':
      '/node_modules/@preact/signals-core/dist/signals-core.module.js',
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

// Two plugin libraries on one external runtime: whichever sets its transformer
// last, both keep their suffix, and nothing warns.
test.describe('shared external runtime', () => {
  test.skip(!secondDir, 'needs SECOND_DIR from integration/run.sh');
  const libs = [
    { entry: '/dist/ext/p-parent.js', parent: PARENT, child: CHILD, suffix },
    {
      entry: '/second/dist/ext/q-parent.js',
      parent: 'q-parent',
      child: 'q-child',
      suffix: `${suffix}q`,
    },
  ];
  for (const order of [libs, [...libs].reverse()]) {
    test(`${order[0].parent} first`, async ({ page }) => {
      const warnings: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'warning') warnings.push(m.text());
      });
      const html = `<!doctype html>${importMap}<body><script type="module">
const libs = ${JSON.stringify(order)};
// Load every library first, as one app bundle would, then use them.
const modules = [];
for (const lib of libs) modules.push(await import(lib.entry));
for (const m of modules) m.defineCustomElement();
for (const lib of libs) document.body.append(document.createElement(lib.parent + lib.suffix));
</script></body>`;
      const errors = await serveProbe(page, html);
      await page.goto(`${ORIGIN}/`);
      for (const lib of order) {
        await page
          .waitForFunction(
            ({ parent, child }) =>
              !!document
                .querySelector(parent)
                ?.shadowRoot?.querySelector(child),
            { parent: lib.parent + lib.suffix, child: lib.child + lib.suffix },
            { timeout: 5000 },
          )
          .catch(() => {});
      }
      const state = await page.evaluate(
        (libs) =>
          libs.map(({ parent, child, suffix }) => ({
            parent: !!customElements.get(parent + suffix),
            child: !!customElements.get(child + suffix),
            unsuffixed:
              !!customElements.get(parent) || !!customElements.get(child),
            nested: [
              ...(document
                .querySelector(parent + suffix)
                ?.shadowRoot?.querySelectorAll('*') ?? []),
            ]
              .map((e) => e.localName)
              .filter((n) => n.includes('-')),
          })),
        order,
      );
      expect(errors).toEqual([]);
      expect(state).toEqual(
        order.map((lib) => ({
          parent: true,
          child: true,
          unsuffixed: false,
          nested: [lib.child + lib.suffix],
        })),
      );
      expect(warnings).toEqual([]);
    });
  }
});

// Lazy loading: library 1 renders, library 2 is imported later, then library 1
// renders new elements. Both must stay suffixed.
test('shared external runtime › lazy second library', async ({ page }) => {
  test.skip(!secondDir, 'needs SECOND_DIR from integration/run.sh');
  const warnings: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'warning') warnings.push(m.text());
  });
  const p = { parent: PARENT + suffix, child: CHILD + suffix };
  const q = { parent: `q-parent${suffix}q`, child: `q-child${suffix}q` };
  const html = `<!doctype html>${importMap}<body><script type="module">
const settle = () => new Promise((r) => setTimeout(r, 100));
const a = await import('/dist/ext/p-parent.js');
a.defineCustomElement();
document.body.append(document.createElement('${p.parent}'));
await settle();
const b = await import('/second/dist/ext/q-parent.js');
b.defineCustomElement();
document.body.append(document.createElement('${q.parent}'));
const late = document.createElement('${p.parent}');
late.id = 'late';
document.body.append(late);
await settle();
window.done = true;
</script></body>`;
  const errors = await serveProbe(page, html);
  await page.goto(`${ORIGIN}/`);
  await page
    .waitForFunction(() => (window as { done?: boolean }).done, null, {
      timeout: 5000,
    })
    .catch(() => {});
  const nested = await page.evaluate(
    ({ p, q }) =>
      [`${p.parent}:not([id])`, `${p.parent}#late`, q.parent].map((sel) =>
        [
          ...(document.querySelector(sel)?.shadowRoot?.querySelectorAll('*') ??
            []),
        ]
          .map((e) => e.localName)
          .filter((n) => n.includes('-')),
      ),
    { p, q },
  );
  expect(errors).toEqual([]);
  expect(nested).toEqual([[p.child], [p.child], [q.child]]);
  expect(warnings).toEqual([]);
});
