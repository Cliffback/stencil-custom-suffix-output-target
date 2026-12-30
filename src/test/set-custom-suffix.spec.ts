import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CliError,
  findUnpatchedSelectors,
  parseArgs,
  patchAngularSelectors,
  run as runCli,
  toSuffix,
} from '../cli/set-custom-suffix-core.ts';
import { SUFFIX_LINE_PATTERN, suffixLine } from '../constants.ts';

const ANGULAR_SOURCE = `selectors: [['my-button']],`;
const ANGULAR_EXPECTED = `selectors: [['my-button--app'/*original-tag: 'my-button'*/]],`;
const SUFFIX_MODULE = `${suffixLine('')}\nconst tagNames = new Set(["my-button","my-card"]);\n`;
// custom-suffix.js as built by 3.0.0, which read the suffix from the JSON.
const LEGACY_SUFFIX_MODULE = `import suffix from "../custom-suffix.json" with { type: "json" };\nconst tagNames = new Set(["my-button","my-card"]);\n`;
const LIB_FILES = {
  'components/custom-suffix.js': SUFFIX_MODULE,
  'custom-suffix.json': '""',
};

/** Runs the CLI in-process, like the bin: CliError → stderr + status 1. */
function run(args: string[], packages: Record<string, string> = {}) {
  const stdout: string[] = [];
  try {
    runCli(parseArgs(args), {
      resolvePackageDir: (name) => {
        if (!packages[name]) throw new CliError(`Cannot find ${name}`);
        return packages[name];
      },
      log: (message) => stdout.push(message),
    });
    return { status: 0, stdout: stdout.join('\n'), stderr: '' };
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return { status: 1, stdout: stdout.join('\n'), stderr: error.message };
  }
}

const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));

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
    const targetDir = createPackage(root, 'lib', LIB_FILES);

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
    const targetDir = createPackage(root, 'lib', LIB_FILES);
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
    const targetDir = createPackage(root, 'lib', LIB_FILES);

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

  it('resolves --target and --angular package names', () => {
    const targetDir = createPackage(root, 'lib', LIB_FILES);
    const angularDir = createPackage(root, 'ng', {
      'fesm2022.js': ANGULAR_SOURCE,
    });

    const result = run(
      ['--set', 'app', '--target', '@org/lib', '--angular', '@org/ng'],
      { '@org/lib': targetDir, '@org/ng': angularDir },
    );

    expect(result.status).toBe(0);
    expect(readJson(path.join(targetDir, 'dist', 'custom-suffix.json'))).toBe(
      '--app',
    );
    expect(
      fs.readFileSync(path.join(angularDir, 'dist', 'fesm2022.js'), 'utf8'),
    ).toBe(ANGULAR_EXPECTED);
  });

  describe('config discovery', () => {
    it.each([
      ['dist/x/y', 'dist/x/custom-suffix.json'],
      ['www/build', 'www/custom-suffix.json'],
    ])('updates the config of an output dir at %s', (outputDir, config) => {
      const dir = path.join(root, 'lib');
      for (const [file, content] of [
        [`${outputDir}/custom-suffix.js`, SUFFIX_MODULE],
        [config, '""'],
      ]) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), content);
      }

      const result = run(['--set', 'app', '--target-dir', dir]);

      expect(result.status).toBe(0);
      expect(readJson(path.join(dir, config))).toBe('--app');
      expect(fs.existsSync(path.join(dir, 'dist', 'custom-suffix.json'))).toBe(
        config.startsWith('dist/custom-suffix.json'),
      );
    });

    it('updates every config and skips node_modules', () => {
      const dir = createPackage(root, 'lib', {
        'custom-suffix.json': '""',
        'x/y/custom-suffix.json': '""',
      });
      const nested = path.join(
        dir,
        'node_modules',
        'dep',
        'custom-suffix.json',
      );
      fs.mkdirSync(path.dirname(nested), { recursive: true });
      fs.writeFileSync(nested, '""');

      const result = run(['--set', 'app', '--target-dir', dir]);

      expect(result.status).toBe(0);
      expect(readJson(path.join(dir, 'dist', 'custom-suffix.json'))).toBe(
        '--app',
      );
      expect(
        readJson(path.join(dir, 'dist', 'x', 'y', 'custom-suffix.json')),
      ).toBe('--app');
      expect(readJson(nested)).toBe('');
    });

    it('fails when the library has no custom-suffix.json', () => {
      const dir = createPackage(root, 'lib', {});

      const result = run(['--set', 'app', '--target-dir', dir]);

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('No custom-suffix.json found');
    });
  });

  describe('suffix module', () => {
    const modulePath = (dir: string, sub: string) =>
      path.join(dir, 'dist', sub, 'custom-suffix.js');

    it('rewrites the suffix literal in every output dir, idempotently', () => {
      const dir = createPackage(root, 'lib', {
        ...LIB_FILES,
        'react/custom-suffix.js': SUFFIX_MODULE,
      });

      expect(run(['--set', 'app', '--target-dir', dir]).status).toBe(0);
      const once = ['components', 'react'].map((sub) =>
        fs.readFileSync(modulePath(dir, sub), 'utf8'),
      );
      expect(run(['--set', 'app', '--target-dir', dir]).status).toBe(0);
      const twice = ['components', 'react'].map((sub) =>
        fs.readFileSync(modulePath(dir, sub), 'utf8'),
      );

      for (const content of once) {
        expect(content).toBe(
          SUFFIX_MODULE.replace(suffixLine(''), suffixLine('--app')),
        );
      }
      expect(twice).toEqual(once);
    });

    it('replaces a previous suffix', () => {
      const dir = createPackage(root, 'lib', LIB_FILES);

      run(['--set', 'app', '--target-dir', dir]);
      run(['--set', 'other', '--target-dir', dir]);

      const content = fs.readFileSync(modulePath(dir, 'components'), 'utf8');
      expect(content).toContain(suffixLine('--other'));
      expect(content).not.toContain('--app');
    });

    it('leaves a 3.0.0 module that imports custom-suffix.json unchanged', () => {
      const dir = createPackage(root, 'lib', {
        ...LIB_FILES,
        'components/custom-suffix.js': LEGACY_SUFFIX_MODULE,
      });

      const result = run(['--set', 'app', '--target-dir', dir]);

      expect(result.status).toBe(0);
      expect(fs.readFileSync(modulePath(dir, 'components'), 'utf8')).toBe(
        LEGACY_SUFFIX_MODULE,
      );
      expect(readJson(path.join(dir, 'dist', 'custom-suffix.json'))).toBe(
        '--app',
      );
    });

    it('fails without writing anything when a module has no suffix line', () => {
      const dir = createPackage(root, 'lib', {
        ...LIB_FILES,
        'react/custom-suffix.js': 'export const customSuffix = "";\n',
      });

      const result = run(['--set', 'app', '--target-dir', dir]);

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('has no suffix line');
      expect(readJson(path.join(dir, 'dist', 'custom-suffix.json'))).toBe('');
      expect(fs.readFileSync(modulePath(dir, 'components'), 'utf8')).toBe(
        SUFFIX_MODULE,
      );
    });

    it.each(['app', 'my-app', 'a1', 'my_app'])(
      'writes a suffix line for %j that the pattern reads back',
      (value) => {
        const line = suffixLine(toSuffix(value));
        expect(SUFFIX_LINE_PATTERN.exec(line)?.groups?.value).toBe(
          `--${value}`,
        );
      },
    );
  });

  describe('suffix validation', () => {
    it.each(['app', 'my-app', 'a1', '2', 'my_app', 'a_b-c'])(
      'accepts %j',
      (value) => {
        expect(toSuffix(value)).toBe(`--${value}`);
      },
    );

    it.each([
      '',
      '-x',
      'x-',
      'a--b',
      'App',
      'my app',
      'a"b',
      'a\\b',
      'my.app',
      'MyApp',
    ])('rejects %j', (value) => {
      expect(() => toSuffix(value)).toThrow(CliError);
    });

    it('explains a leading "-"', () => {
      expect(() => toSuffix('-x')).toThrow(/CLI adds "--" itself/);
    });

    it('fails without writing anything', () => {
      const dir = createPackage(root, 'lib', LIB_FILES);

      const result = run(['--set=-x', '--target-dir', dir]);

      expect(result.status).not.toBe(0);
      expect(readJson(path.join(dir, 'dist', 'custom-suffix.json'))).toBe('');
    });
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

    it('fails without changing any file when nothing matches', () => {
      const source = `selector: 'other-tag'`;
      const { result, out } = patch(source);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('No Angular selectors');
      expect(out).toBe(source);
      // The library config is not written either.
      expect(
        readJson(path.join(root, 'lib', 'dist', 'custom-suffix.json')),
      ).toBe('');
    });

    it('fails and names a selector it cannot patch', () => {
      const source = "selector: 'my-button', tag: `my-card`";
      const { result, out } = patch(source);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('fesm2022.js: my-card');
      expect(out).toBe(source);
      expect(
        readJson(path.join(root, 'lib', 'dist', 'custom-suffix.json')),
      ).toBe('');
    });

    it('patches backtick selectors', () => {
      const source = 'selector: `my-button`';
      const { result, out } = patch(source);
      expect(result.status).toBe(0);
      expect(out).toBe(
        "selector: 'my-button--app'/*original-tag: 'my-button'*/",
      );
    });

    it('uses the same quotes for patching and the leftover check', () => {
      for (const q of ["'", '"', '`']) {
        const src = `selector: ${q}my-button${q}`;
        expect(findUnpatchedSelectors(src, ['my-button'])).toEqual([
          'my-button',
        ]);
        expect(
          patchAngularSelectors(src, ['my-button'], '--x').unpatched,
        ).toEqual([]);
      }
    });

    it('fails when the library has no custom-suffix.js', () => {
      createPackage(root, 'lib', { 'custom-suffix.json': '""' });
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

    describe('comments', () => {
      const FESM = [
        '/**',
        ' * @deprecated Use the "size" attribute on "my-card" instead.',
        " * Old usage: selector: 'my-card'",
        ' */',
        "// see 'my-card' and selector: 'my-button'",
        "const url = 'https://example.com/my-card'; // 'my-card'",
        'const re = ///"my-card"/;',
        "selector: 'my-button'",
      ].join('\n');

      it('ignores own tags in comments of fesm files', () => {
        const { result, out } = patch(FESM);
        expect(result.status).toBe(0);
        expect(out).toBe(
          FESM.replace(
            /selector: 'my-button'$/,
            "selector: 'my-button--app'/*original-tag: 'my-button'*/",
          ),
        );
        // Re-runs still read the original-tag marker.
        const again = patch(FESM, 'other');
        expect(again.result.status).toBe(0);
        expect(again.out).toContain(
          "selector: 'my-button--other'/*original-tag: 'my-button'*/",
        );
        expect(again.out).toContain('on "my-card" instead');
      });

      it('ignores own tags in JSDoc of proxies.d.ts', () => {
        const source = [
          'export declare class MyButton {',
          '  /**',
          '   * @deprecated Use the "size" attribute on "my-card" instead.',
          '   */',
          '  size: string;',
          '  static ɵcmp: i0.ɵɵComponentDeclaration<MyButton, "my-button", never, {}, {}, never, ["*"], false, never>;',
          '}',
        ].join('\n');
        const { result, out } = patch(
          source,
          'app',
          path.join('directives', 'proxies.d.ts'),
        );
        expect(result.status).toBe(0);
        expect(out).toContain(
          `<MyButton, 'my-button--app'/*original-tag: 'my-button'*/, never`,
        );
        expect(out).toContain('on "my-card" instead');
      });

      it('still reports own tags in strings that contain //', () => {
        const src = "const a = 'https://x//'; tag('my-card');";
        expect(findUnpatchedSelectors(src, ['my-card'])).toEqual(['my-card']);
      });
    });
  });
});
