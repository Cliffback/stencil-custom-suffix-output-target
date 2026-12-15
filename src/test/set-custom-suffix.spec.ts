import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve(__dirname, '../../scripts/set-custom-suffix.js');

const ANGULAR_SOURCE = `selectors: [['my-button']],`;
const ANGULAR_EXPECTED = `selectors: [['my-button--app'/*original-tag: 'my-button'*/]],`;
const SUFFIX_MODULE = `const tagNames = new Set(["my-button","my-card"]);\n`;
const LIB_FILES = { 'components/custom-suffix.js': SUFFIX_MODULE };

function run(args: string[]) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
}

function createPackage(
  root: string,
  name: string,
  files: Record<string, string>,
) {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, 'dist', file)), {
      recursive: true,
    });
    fs.writeFileSync(path.join(dir, 'dist', file), content);
  }
  return dir;
}

describe('set-custom-suffix', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'set-custom-suffix-'));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('writes the suffix into --target-dir', () => {
    const targetDir = createPackage(root, 'lib', {});

    const result = run(['--set', 'app', '--target-dir', targetDir]);

    expect(result.status).toBe(0);
    const config = fs.readFileSync(
      path.join(targetDir, 'dist', 'custom-suffix.json'),
      'utf8',
    );
    expect(JSON.parse(config)).toBe('--app');
  });

  it('patches the angular wrapper in --angular-dir', () => {
    const targetDir = createPackage(root, 'lib', LIB_FILES);
    const angularDir = createPackage(root, 'ng', {
      'fesm2022.js': ANGULAR_SOURCE,
    });

    const result = run([
      '--set',
      'app',
      '--target-dir',
      targetDir,
      '--angular-dir',
      angularDir,
    ]);

    expect(result.status).toBe(0);
    expect(
      fs.readFileSync(path.join(angularDir, 'dist', 'fesm2022.js'), 'utf8'),
    ).toBe(ANGULAR_EXPECTED);
  });

  it('does not modify hardlinked copies of patched files', () => {
    const targetDir = createPackage(root, 'lib', {
      ...LIB_FILES,
      'custom-suffix.json': '""',
    });
    const angularDir = createPackage(root, 'ng', {
      'fesm2022.js': ANGULAR_SOURCE,
    });
    const storeConfig = path.join(root, 'store-config.json');
    const storeFesm = path.join(root, 'store-fesm.js');
    fs.linkSync(
      path.join(targetDir, 'dist', 'custom-suffix.json'),
      storeConfig,
    );
    fs.linkSync(path.join(angularDir, 'dist', 'fesm2022.js'), storeFesm);

    const result = run([
      '--set',
      'app',
      '--target-dir',
      targetDir,
      '--angular-dir',
      angularDir,
    ]);

    expect(result.status).toBe(0);
    expect(fs.readFileSync(storeConfig, 'utf8')).toBe('""');
    expect(fs.readFileSync(storeFesm, 'utf8')).toBe(ANGULAR_SOURCE);
  });

  it('skips the angular wrapper when --angular is empty', () => {
    const targetDir = createPackage(root, 'lib', {});

    const result = run([
      '--set',
      'app',
      '--target-dir',
      targetDir,
      '--angular',
      '',
    ]);

    expect(result.status).toBe(0);
  });

  it('requires --target or --target-dir', () => {
    expect(run(['--set', 'app']).status).not.toBe(0);
  });

  it('rejects --target together with --target-dir', () => {
    const targetDir = createPackage(root, 'lib', {});

    expect(
      run(['--set', 'app', '--target', 'lib', '--target-dir', targetDir])
        .status,
    ).not.toBe(0);
  });

  describe('angular selectors', () => {
    function patch(source: string, suffix = 'app', file = 'fesm2022.js') {
      const targetDir = path.join(root, 'lib');
      if (!fs.existsSync(targetDir)) createPackage(root, 'lib', LIB_FILES);
      const angularDir = path.join(root, 'ng');
      if (!fs.existsSync(angularDir)) {
        createPackage(root, 'ng', { [file]: source });
      }
      const result = run([
        '--set',
        suffix,
        '--target-dir',
        targetDir,
        '--angular-dir',
        angularDir,
      ]);
      const out = fs.readFileSync(path.join(angularDir, 'dist', file), 'utf8');
      return { result, out };
    }

    it.each([
      ["selector:'my-button'"],
      ['selector:  "my-button"'],
      ["selector:\n      'my-button'"],
      ["selectors: [[\n  'my-button'\n]]"],
    ])('patches %j', (source) => {
      const { result, out } = patch(source);
      expect(result.status).toBe(0);
      expect(out).toContain("'my-button--app'/*original-tag: 'my-button'*/");
      expect(out).not.toMatch(/["']my-button["'](?!\*\/)/);
    });

    it('patches proxies.d.ts generics', () => {
      const source =
        'static ɵcmp: i0.ɵɵComponentDeclaration<MyButton,\n  "my-button", never, {}, {}, never, ["*"], false, never>;';
      const { result, out } = patch(
        source,
        'app',
        path.join('directives', 'proxies.d.ts'),
      );
      // proxies.d.ts alone is enough when no fesm file exists
      expect(result.status).toBe(0);
      expect(out).toContain(
        `<MyButton,\n  'my-button--app'/*original-tag: 'my-button'*/, never`,
      );
    });

    it('leaves selectors of other libraries and directives alone', () => {
      const source = `selector: 'other-tag', selector: '[myDirective]', selector: 'my-button'`;
      const { result, out } = patch(source);
      expect(result.status).toBe(0);
      expect(out).toBe(
        `selector: 'other-tag', selector: '[myDirective]', selector: 'my-button--app'/*original-tag: 'my-button'*/`,
      );
    });

    it('fails without changing files when nothing matches', () => {
      const source = `selector: 'other-tag'`;
      const { result, out } = patch(source);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('No Angular selectors');
      expect(out).toBe(source);
    });

    it('fails and names a selector it cannot patch', () => {
      const source = "selector: 'my-button', tag: `my-card`";
      const { result, out } = patch(source);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('fesm2022.js: my-card');
      expect(out).toBe(source);
    });

    it('fails when the library has no custom-suffix.js', () => {
      createPackage(root, 'lib', {});
      const { result } = patch(ANGULAR_SOURCE);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('No tag names found');
    });

    it('is idempotent and replaces a previous suffix', () => {
      const first = patch(ANGULAR_SOURCE);
      expect(first.out).toBe(ANGULAR_EXPECTED);
      expect(patch(ANGULAR_SOURCE).out).toBe(ANGULAR_EXPECTED);
      const changed = patch(ANGULAR_SOURCE, 'other');
      expect(changed.result.status).toBe(0);
      expect(changed.out).toBe(
        `selectors: [['my-button--other'/*original-tag: 'my-button'*/]],`,
      );
    });
  });
});
