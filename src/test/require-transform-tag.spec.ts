import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as tsParser from '@typescript-eslint/parser';
import { RuleTester } from 'eslint';
import plugin from '../eslint/index.ts';
import { requireTransformTag } from '../eslint/require-transform-tag.ts';

const workDir = fs.mkdtempSync(
  path.join(os.tmpdir(), 'require-transform-tag-'),
);
const componentsDts = path.join(workDir, 'components.d.ts');
fs.writeFileSync(
  componentsDts,
  `declare global {
    interface HTMLElementTagNameMap {
        "my-button": HTMLMyButtonElement;
        'my-card': HTMLMyCardElement;
    }
}
declare namespace LocalJSX {
    interface IntrinsicElements {
        "my-ignored": unknown;
    }
}
`,
);
const missingDts = path.join(workDir, 'missing.d.ts');

afterAll(() => fs.rmSync(workDir, { recursive: true, force: true }));

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2022,
    sourceType: 'module',
  },
});

const prefix = { prefix: 'my-' };
const tagList = { componentsDts };

it('exposes the rule on the plugin object', () => {
  expect(plugin.meta.name).toBe('stencil-custom-suffix-output-target');
  expect(plugin.rules['require-transform-tag']).toBe(requireTransformTag);
});

ruleTester.run('require-transform-tag (prefix)', requireTransformTag, {
  valid: [
    {
      options: [prefix],
      code: `import { transformTag } from '@stencil/core';
el.tagName === transformTag('my-a').toUpperCase();
el?.localName === transformTag('my-c');
el.matches(transformTag('my-d'));
el.matches(transformTag(\`my-\${x}\`));`,
    },
    {
      options: [prefix],
      code: `el.tagName === 'INPUT' || el.localName === 'p' || el.matches(':popover-open');
el.id === 'my-a' || el.className === 'my-b';
switch (el.id) { case 'my-a': break; }`,
    },
    {
      name: 'plain literal selectors and bare globals are rewritten by Stencil',
      options: [prefix],
      code: `el.querySelector('my-a'); el.querySelectorAll('my-b > div'); el.closest('my-c');
document.createElement('my-d'); customElements.get('my-e'); customElements.whenDefined('my-f');
map.get('my-g');`,
    },
    {
      name: 'templates outside tag positions (ids etc.)',
      options: [prefix],
      code: 'const id = `my-listbox-${n}`; el.id = "my-" + n; el.setAttribute("aria-controls", `my-x-${n}`);',
    },
    {
      name: 'helpers are not checked unless configured',
      options: [prefix],
      code: `other('my-b');`,
    },
  ],
  invalid: [
    {
      options: [prefix],
      code: `import { h } from '@stencil/core';
el.tagName === 'MY-A';`,
      output: `import { h, transformTag } from '@stencil/core';
el.tagName === transformTag('my-a').toUpperCase();`,
      errors: [{ messageId: 'comparison' }],
    },
    {
      name: 'reversed, optional chaining, nodeName',
      options: [prefix],
      code: `import { h } from '@stencil/core';
'my-a' != el?.nodeName;`,
      output: `import { h, transformTag } from '@stencil/core';
transformTag('my-a').toUpperCase() != el?.nodeName;`,
      errors: [{ messageId: 'comparison' }],
    },
    {
      name: 'missing import is added once, before the first import',
      options: [prefix],
      code: `import { Foo } from './foo';
el?.localName !== 'MY-A' && el.matches('my-b') && el.webkitMatchesSelector(\`my-c\`);`,
      output: `import { transformTag } from '@stencil/core';
import { Foo } from './foo';
el?.localName !== transformTag('my-a') && el.matches(transformTag('my-b')) && el.webkitMatchesSelector(transformTag('my-c'));`,
      errors: 3,
    },
    {
      name: 'no imports at all',
      options: [prefix],
      code: `el.tagName == 'my-a';`,
      output: `import { transformTag } from '@stencil/core';

el.tagName == transformTag('my-a').toUpperCase();`,
      errors: 1,
    },
    {
      name: 'existing import is reused',
      options: [prefix],
      code: `import { h, transformTag } from '@stencil/core';
el.tagName === 'MY-A' || el.localName === 'my-b';`,
      output: `import { h, transformTag } from '@stencil/core';
el.tagName === transformTag('my-a').toUpperCase() || el.localName === transformTag('my-b');`,
      errors: 2,
    },
    {
      name: 'aliased import is reused',
      options: [prefix],
      code: `import { transformTag as tt } from '@stencil/core';
el.tagName === 'MY-A';`,
      output: `import { transformTag as tt } from '@stencil/core';
el.tagName === tt('my-a').toUpperCase();`,
      errors: 1,
    },
    {
      name: 'type-only import is not merged into',
      options: [prefix],
      code: `import type { EventEmitter } from '@stencil/core';
el.tagName === 'MY-A';`,
      output: `import { transformTag } from '@stencil/core';
import type { EventEmitter } from '@stencil/core';
el.tagName === transformTag('my-a').toUpperCase();`,
      errors: 1,
    },
    {
      name: 'switch case',
      options: [prefix],
      code: `import { h } from '@stencil/core';
switch (el?.tagName) { case 'MY-A': break; case 'INPUT': break; }`,
      output: `import { h, transformTag } from '@stencil/core';
switch (el?.tagName) { case transformTag('my-a').toUpperCase(): break; case 'INPUT': break; }`,
      errors: 1,
    },
    {
      name: 'configured helpers, including array arguments',
      options: [
        { ...prefix, helpers: ['fetchElementFromComposedPath', 'isInside'] },
      ],
      code: `import { h } from '@stencil/core';
fetchElementFromComposedPath(e, ['MY-A']);
this.isInside(e, 'my-c');`,
      output: `import { h, transformTag } from '@stencil/core';
fetchElementFromComposedPath(e, [transformTag('my-a').toUpperCase()]);
this.isInside(e, transformTag('my-c'));`,
      errors: [{ messageId: 'helper' }, { messageId: 'helper' }],
    },
    {
      name: 'uncovered receivers',
      options: [prefix],
      code: `import { h } from '@stencil/core';
el.ownerDocument.createElement('my-a');
window.customElements.get('my-b');`,
      output: `import { h, transformTag } from '@stencil/core';
el.ownerDocument.createElement(transformTag('my-a'));
window.customElements.get(transformTag('my-b'));`,
      errors: 2,
    },
    {
      name: 'complex selector is reported without fix',
      options: [prefix],
      code: `el.matches('my-a > div');`,
      output: null,
      errors: [{ messageId: 'selector' }],
    },
    {
      name: 'dynamic template and concatenation are report-only',
      options: [prefix],
      code: `el.tagName === \`MY-\${kind}\`;
el.matches('my-' + kind);
el.localName === 'my-' + a + '-' + b;
el.querySelector(\`my-\${kind}\`);
el.closest('my-' + kind);
switch (el.tagName) { case \`MY-\${kind}\`: break; }`,
      output: null,
      errors: Array.from({ length: 6 }, () => ({ messageId: 'dynamic' })),
    },
  ],
});

ruleTester.run(
  'require-transform-tag (multiple prefixes)',
  requireTransformTag,
  {
    valid: [
      {
        options: [{ prefix: ['my-', 'Other-'] }],
        code: `el.tagName === 'THIRD-A';`,
      },
    ],
    invalid: [
      {
        options: [{ prefix: ['my-', 'Other-'] }],
        code: `el.localName === 'my-a' || el.localName === 'other-b';`,
        output: `import { transformTag } from '@stencil/core';

el.localName === transformTag('my-a') || el.localName === transformTag('other-b');`,
        errors: 2,
      },
    ],
  },
);

ruleTester.run('require-transform-tag (componentsDts)', requireTransformTag, {
  valid: [
    {
      name: 'tags not in the list are ignored, even with a matching prefix',
      options: [tagList],
      code: `el.tagName === 'MY-UNKNOWN'; el.localName === 'my-ignored';`,
    },
    {
      name: 'the tag list takes precedence over prefix',
      options: [{ ...tagList, prefix: 'my-' }],
      code: `el.tagName === 'MY-UNKNOWN';`,
    },
  ],
  invalid: [
    {
      options: [tagList],
      code: `el.tagName === 'MY-BUTTON' || el.localName === 'my-card';`,
      output: `import { transformTag } from '@stencil/core';

el.tagName === transformTag('my-button').toUpperCase() || el.localName === transformTag('my-card');`,
      errors: 2,
    },
    {
      name: 'relative path resolved from cwd',
      options: [{ componentsDts: path.relative(process.cwd(), componentsDts) }],
      code: `el.matches('my-card > div');`,
      output: null,
      errors: [{ messageId: 'selector' }],
    },
    {
      name: 'dynamic prefixes derived from the tag list',
      options: [tagList],
      code: 'el.matches(`my-${kind}`);',
      output: null,
      errors: [{ messageId: 'dynamic' }],
    },
    {
      name: 'missing file falls back to prefix',
      options: [{ componentsDts: missingDts, prefix: 'my-' }],
      code: `el.localName === 'my-anything';`,
      output: `import { transformTag } from '@stencil/core';

el.localName === transformTag('my-anything');`,
      errors: 1,
    },
    {
      name: 'missing file without prefix is a config error',
      options: [{ componentsDts: missingDts }],
      code: `el.localName === 'my-a';`,
      output: null,
      errors: [{ messageId: 'config' }],
    },
    {
      name: 'no options is a config error',
      code: `el.localName === 'my-a';`,
      output: null,
      errors: [{ messageId: 'config' }],
    },
  ],
});
