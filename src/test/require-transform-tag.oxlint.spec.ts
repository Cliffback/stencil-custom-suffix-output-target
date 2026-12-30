import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(__dirname, '..', '..');
const oxlint = path.join(root, 'node_modules', '.bin', 'oxlint');
// oxlint loads the plugin with Node, so the .ts source needs Node's built-in type stripping.
const canStripTypes =
  'typescript' in process.features && Boolean(process.features.typescript);

(canStripTypes ? describe : describe.skip)('oxlint smoke test', () => {
  let dir = '';

  beforeAll(() => {
    dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'require-transform-tag-oxlint-'),
    );
    fs.writeFileSync(
      path.join(dir, '.oxlintrc.json'),
      JSON.stringify({
        jsPlugins: [path.join(root, 'src', 'eslint', 'index.ts')],
        categories: { correctness: 'off' },
        rules: {
          'stencil-custom-suffix-output-target/require-transform-tag': [
            'error',
            { prefix: 'my-' },
          ],
        },
      }),
    );
  });

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  function write(file: string, source: string) {
    fs.writeFileSync(path.join(dir, file), source);
  }

  function fix(file: string): string {
    spawnSync(oxlint, ['--fix', file], { cwd: dir, encoding: 'utf8' });
    return fs.readFileSync(path.join(dir, file), 'utf8');
  }

  it('reports, and each single-pass fix run applies one import-adding fix', () => {
    write(
      'a.ts',
      `import { h } from '@stencil/core';
export const a = (el: Element) => el.tagName === 'MY-A' && el.matches('my-b') && el.matches(\`my-\${h}\`);
`,
    );
    const report = spawnSync(oxlint, ['-f', 'json', 'a.ts'], {
      cwd: dir,
      encoding: 'utf8',
    });
    const codes = JSON.parse(report.stdout).diagnostics.map(
      (d: { code: string }) => d.code,
    );
    expect(codes).toEqual(
      Array(3).fill(
        'stencil-custom-suffix-output-target(require-transform-tag)',
      ),
    );

    // Every fix carries the import, so overlapping fixes are dropped and the first one applies with its import.
    expect(fix('a.ts')).toBe(
      `import { h, transformTag } from '@stencil/core';
export const a = (el: Element) => el.tagName === transformTag('my-a').toUpperCase() && el.matches('my-b') && el.matches(\`my-\${h}\`);
`,
    );
    expect(fix('a.ts')).toBe(
      `import { h, transformTag } from '@stencil/core';
export const a = (el: Element) => el.tagName === transformTag('my-a').toUpperCase() && el.matches(transformTag('my-b')) && el.matches(\`my-\${h}\`);
`,
    );
  });

  it('applies all fixes at once when the import exists', () => {
    write(
      'b.ts',
      `import { transformTag } from '@stencil/core';
el.matches('my-a'); el.localName === 'my-b';
`,
    );
    expect(fix('b.ts')).toBe(
      `import { transformTag } from '@stencil/core';
el.matches(transformTag('my-a')); el.localName === transformTag('my-b');
`,
    );
  });

  it('adds the import with the first unsuppressed fix', () => {
    write(
      'c.ts',
      `// eslint-disable-next-line stencil-custom-suffix-output-target/require-transform-tag
el.matches('my-a');
el.matches('my-b');
el.matches('my-c');
`,
    );
    expect(fix('c.ts')).toBe(
      `import { transformTag } from '@stencil/core';

// eslint-disable-next-line stencil-custom-suffix-output-target/require-transform-tag
el.matches('my-a');
el.matches(transformTag('my-b'));
el.matches('my-c');
`,
    );
  });
});
