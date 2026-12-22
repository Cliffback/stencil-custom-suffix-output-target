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
    fs.writeFileSync(
      path.join(dir, 'a.ts'),
      `import { h } from '@stencil/core';
export const a = (el: Element) => el.tagName === 'MY-A' && el.matches('my-b') && el.matches(\`my-\${h}\`);
`,
    );
  });

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('reports and fixes in a single pass', () => {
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

    spawnSync(oxlint, ['--fix', 'a.ts'], { cwd: dir, encoding: 'utf8' });
    expect(fs.readFileSync(path.join(dir, 'a.ts'), 'utf8')).toBe(
      `import { h, transformTag } from '@stencil/core';
export const a = (el: Element) => el.tagName === transformTag('my-a').toUpperCase() && el.matches(transformTag('my-b')) && el.matches(\`my-\${h}\`);
`,
    );
  });
});
