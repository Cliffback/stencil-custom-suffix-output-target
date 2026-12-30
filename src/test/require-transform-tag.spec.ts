import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as tsParser from '@typescript-eslint/parser';
import { Linter, RuleTester } from 'eslint';
import plugin from '../eslint/index.ts';
import {
  readTagList,
  requireTransformTag,
} from '../eslint/require-transform-tag.ts';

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
map.get('my-g'); registry.get('my-h');`,
    },
    {
      name: 'define/whenDefined on receivers that do not look like a registry',
      options: [prefix],
      code: `routes.define('my-a', A); events.whenDefined('my-b'); this.store.define('my-c');`,
    },
    {
      name: 'calls to an aliased transformTag are skipped',
      options: [{ ...prefix, helpers: ['tt'] }],
      code: `import { transformTag as tt } from '@stencil/core';
tt('my-a');`,
    },
    {
      name: 'templates outside tag positions (ids etc.)',
      options: [prefix],
      code: 'const id = `my-listbox-${n}`; el.id = "my-" + n; el.setAttribute("aria-controls", `my-x-${n}`);',
    },
    {
      name: 'namespace import member calls are skipped',
      options: [{ ...prefix, helpers: ['transformTag'] }],
      code: `import * as S from '@stencil/core';
S.transformTag('my-a');`,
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
'MY-A' != el?.nodeName;`,
      output: `import { h, transformTag } from '@stencil/core';
transformTag('my-a').toUpperCase() != el?.nodeName;`,
      errors: [{ messageId: 'comparison' }],
    },
    {
      name: 'missing import goes after the last import; every fix carries it (one pass applies the first)',
      options: [prefix],
      code: `import { Foo } from './foo';
// eslint-disable-next-line no-restricted-imports
import { Bar } from './bar';
el?.localName !== 'MY-A' && el.matches('my-b') && el.webkitMatchesSelector(\`my-c\`);`,
      output: `import { Foo } from './foo';
// eslint-disable-next-line no-restricted-imports
import { Bar } from './bar';
import { transformTag } from '@stencil/core';
el?.localName !== transformTag('my-a') && el.matches('my-b') && el.webkitMatchesSelector(\`my-c\`);`,
      errors: 3,
    },
    {
      name: 'no imports at all',
      options: [prefix],
      code: `el.tagName == 'MY-A';`,
      output: `import { transformTag } from '@stencil/core';

el.tagName == transformTag('my-a').toUpperCase();`,
      errors: 1,
    },
    {
      name: 'import goes after the directive prologue',
      options: [prefix],
      code: `'use strict';
'use client';
el.matches('my-a');`,
      output: `'use strict';
'use client';
import { transformTag } from '@stencil/core';
el.matches(transformTag('my-a'));`,
      errors: 1,
    },
    {
      name: 'import goes after a leading license comment',
      options: [prefix],
      code: `/**
 * @license MIT
 */

el.matches('my-a');`,
      output: `/**
 * @license MIT
 */
import { transformTag } from '@stencil/core';

el.matches(transformTag('my-a'));`,
      errors: 1,
    },
    {
      name: 'import goes before a leading disable comment, not between it and its line',
      options: [prefix],
      code: `/*! License */
// eslint-disable-next-line no-console
console.log(el.matches('my-a'));`,
      output: `/*! License */
import { transformTag } from '@stencil/core';
// eslint-disable-next-line no-console
console.log(el.matches(transformTag('my-a')));`,
      errors: 1,
    },
    {
      name: 'a JSDoc directly attached to the first statement stays attached',
      options: [prefix],
      code: `/** Does things. */
export const f = () => el.matches('my-a');`,
      output: `import { transformTag } from '@stencil/core';

/** Does things. */
export const f = () => el.matches(transformTag('my-a'));`,
      errors: 1,
    },
    {
      name: 'a block comment followed by a blank line is a header',
      options: [prefix],
      code: `/* File header */

export const f = () => el.matches('my-a');`,
      output: `/* File header */
import { transformTag } from '@stencil/core';

export const f = () => el.matches(transformTag('my-a'));`,
      errors: 1,
    },
    {
      name: 'shadowed transformTag bindings are reported without a fix',
      options: [prefix],
      code: `import { transformTag as tt } from '@stencil/core';
import * as S from '@stencil/core';
function f(tt: unknown) { return el.matches('my-a'); }`,
      output: null,
      errors: [{ messageId: 'selector' }],
    },
    {
      name: 'shadowed namespace binding is reported without a fix',
      options: [prefix],
      code: `import * as S from '@stencil/core';
function f(S: unknown) { return el.matches('my-a'); }`,
      output: null,
      errors: [{ messageId: 'selector' }],
    },
    {
      name: 'a local transformTag blocks adding the import',
      options: [prefix],
      code: `const transformTag = (t: string) => t;
el.matches('my-a');`,
      output: null,
      errors: [{ messageId: 'selector' }],
    },
    {
      name: 'lowercase tagName/nodeName literal never matches and is reported without a fix',
      options: [prefix],
      code: `el.tagName === 'my-a'; el.nodeName !== 'My-B'; switch (el.tagName) { case 'my-c': break; }`,
      output: null,
      errors: Array.from({ length: 3 }, () => ({ messageId: 'neverMatches' })),
    },
    {
      name: 'namespace import is used and no import is added',
      options: [prefix],
      code: `import * as S from '@stencil/core';
el.tagName === 'MY-A' || el.matches('my-b');`,
      output: `import * as S from '@stencil/core';
el.tagName === S.transformTag('my-a').toUpperCase() || el.matches(S.transformTag('my-b'));`,
      errors: 2,
    },
    {
      name: 'a local function named transformTag is not skipped',
      options: [{ ...prefix, helpers: ['transformTag'] }],
      code: `import { h } from '@stencil/core';
function transformTag(tag: string) { return tag; }
transformTag('my-a');`,
      output: null,
      errors: [{ messageId: 'helper' }],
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
      output: `import type { EventEmitter } from '@stencil/core';
import { transformTag } from '@stencil/core';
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
      code: `import { h, transformTag } from '@stencil/core';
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
      code: `import { h, transformTag } from '@stencil/core';
el.ownerDocument.createElement('my-a');
window.customElements.get('my-b');
window.document.createElement('my-c');`,
      output: `import { h, transformTag } from '@stencil/core';
el.ownerDocument.createElement(transformTag('my-a'));
window.customElements.get(transformTag('my-b'));
window.document.createElement(transformTag('my-c'));`,
      errors: 3,
    },
    {
      name: 'define/whenDefined on custom registries',
      options: [prefix],
      code: `import { h, transformTag } from '@stencil/core';
registry.define('my-a', A);
this.registry?.whenDefined('my-b');
shadowRoot.customElements.define('my-c', C);`,
      output: `import { h, transformTag } from '@stencil/core';
registry.define(transformTag('my-a'), A);
this.registry?.whenDefined(transformTag('my-b'));
shadowRoot.customElements.define(transformTag('my-c'), C);`,
      errors: 3,
    },
    {
      name: 'mixed-case helper literal uses the lowercase form',
      options: [{ ...prefix, helpers: ['isInside'] }],
      code: `import { h, transformTag } from '@stencil/core';
isInside(e, 'My-A', ['My-B']);`,
      output: `import { h, transformTag } from '@stencil/core';
isInside(e, transformTag('my-a'), [transformTag('my-b')]);`,
      errors: [{ messageId: 'helper' }, { messageId: 'helper' }],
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

el.localName === transformTag('my-a') || el.localName === 'other-b';`,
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
    {
      name: 'define on a non-registry receiver with a tag outside the list',
      options: [tagList],
      code: `routes.define('my-unknown', A);`,
    },
  ],
  invalid: [
    {
      name: 'define on any receiver when the tag is in the list',
      options: [tagList],
      code: `import { transformTag } from '@stencil/core';
routes.define('my-button', A);`,
      output: `import { transformTag } from '@stencil/core';
routes.define(transformTag('my-button'), A);`,
      errors: [{ messageId: 'selector' }],
    },
    {
      options: [tagList],
      code: `el.tagName === 'MY-BUTTON' || el.localName === 'my-card';`,
      output: `import { transformTag } from '@stencil/core';

el.tagName === transformTag('my-button').toUpperCase() || el.localName === 'my-card';`,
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

describe('readTagList cache', () => {
  it('re-parses when the file mtime changes', () => {
    const file = path.join(workDir, 'changing.d.ts');
    fs.writeFileSync(file, 'interface HTMLElementTagNameMap { "my-one": X; }');
    fs.utimesSync(file, 1000, 1000);
    expect([...(readTagList(file) ?? [])]).toEqual(['my-one']);
    fs.writeFileSync(file, 'interface HTMLElementTagNameMap { "my-two": X; }');
    fs.utimesSync(file, 2000, 2000);
    expect([...(readTagList(file) ?? [])]).toEqual(['my-two']);
    fs.rmSync(file);
    expect(readTagList(file)).toBeNull();
  });
});

describe('componentsDts parsing', () => {
  it('handles braces inside the interface body', () => {
    const file = path.join(workDir, 'braces.d.ts');
    fs.writeFileSync(
      file,
      `interface HTMLElementTagNameMap {
    "my-one": { nested: { deep: "}" } };
    // a } in a comment
    'my-two': HTMLMyTwoElement;
}
interface Other { "my-other": X; }`,
    );
    expect([...(readTagList(file) ?? [])].sort()).toEqual(['my-one', 'my-two']);
  });
});

describe('multipass autofix', () => {
  const linter = new Linter({ configType: 'flat' });
  const config: Linter.Config = {
    files: ['**/*.ts'],
    languageOptions: { parser: tsParser, sourceType: 'module' },
    plugins: { suffix: plugin },
    rules: { 'suffix/require-transform-tag': ['error', prefix] },
  };

  it('applies every fix and adds the import once', () => {
    const { output, messages } = linter.verifyAndFix(
      `el.matches('my-a'); el.localName === 'my-b'; el.tagName === 'MY-C';`,
      config,
      { filename: 'a.ts' },
    );
    expect(messages).toEqual([]);
    expect(output).toBe(`import { transformTag } from '@stencil/core';

el.matches(transformTag('my-a')); el.localName === transformTag('my-b'); el.tagName === transformTag('my-c').toUpperCase();`);
  });

  it('still adds the import when the first report is suppressed', () => {
    const { output } = linter.verifyAndFix(
      `// eslint-disable-next-line suffix/require-transform-tag
el.matches('my-a');
el.matches('my-b'); el.matches('my-c');`,
      config,
      { filename: 'a.ts' },
    );
    expect(output).toBe(`import { transformTag } from '@stencil/core';

// eslint-disable-next-line suffix/require-transform-tag
el.matches('my-a');
el.matches(transformTag('my-b')); el.matches(transformTag('my-c'));`);
  });
});
