import path from 'node:path';
import { SUFFIX_LINE_PATTERN, suffixLine } from '../constants.ts';
import {
  customSuffixOutputTarget,
  findRuntimeExport,
} from '../custom-suffix-output-target';
import {
  standaloneTestData,
  syntheticImportExportIndex,
  typesTestData,
} from './custom-suffix-output-target.data';
import {
  mockSetup,
  TestComponentSetup,
} from './custom-suffix-output-target.spec-utils.ts';

const SUFFIX_IMPORT = 'import "./custom-suffix.js";';

interface SuffixModuleExports {
  transformCustomTag: (tag: string) => string;
  tagName: (tag: string) => string;
  isTag: (el: unknown, tag: string) => boolean;
}

/** Runs the generated module with its imports replaced by stubs. */
function evaluateSuffixModule(
  source: string,
  suffix: string,
): SuffixModuleExports {
  if (!SUFFIX_LINE_PATTERN.test(source)) throw new Error('no suffix line');
  const body = source
    .replace(SUFFIX_LINE_PATTERN, suffixLine(suffix))
    .split('\n')
    .filter((line) => !line.startsWith('import '))
    .join('\n')
    .replace(/^export const /gm, 'const ');
  return new Function(
    'setTagTransformer',
    `${body}\nreturn { transformCustomTag, tagName, isTag };`,
  )(() => {}) as SuffixModuleExports;
}

describe('customSuffixOutputTarget - tag transformer module', () => {
  const setup = new TestComponentSetup({
    tagName: 'my-component',
    dependencies: ['my-button'],
    outputPath: '/mock/dist/components',
  });

  beforeEach(() => {
    mockSetup(setup);
  });

  it('writes a module that sets a suffixing tag transformer', async () => {
    await setup.runGenerator();

    expect(
      setup.fileSystem[setup.suffixModulePath],
    ).toBe(`import { c as setTagTransformer } from "./runtime.js";
const suffix = ""; // set by set-custom-suffix
const tagNames = new Set(["my-component","my-button"]);
export const customSuffix = suffix;
export const transformCustomTag = (tag) => {
  if (!suffix) return tag;
  const lower = String(tag).toLowerCase();
  return tagNames.has(lower) ? lower + suffix : tag;
};
export const tagName = transformCustomTag;
export const isTag = (el, tag) => !!el && el.nodeType === 1 && el.localName === transformCustomTag(String(tag).toLowerCase());
if (suffix) {
  setTagTransformer(transformCustomTag);
}
`);
  });

  it('writes types for the exported suffix and transformer', async () => {
    await setup.runGenerator();

    const types =
      setup.fileSystem[setup.suffixModulePath.replace(/\.js$/, '.d.ts')];
    expect(types).toContain('export declare const customSuffix: string;');
    expect(types).toContain(
      'export declare const transformCustomTag: (tag: string) => string;',
    );
  });

  it('exports isTag and tagName types', async () => {
    await setup.runGenerator();

    const types =
      setup.fileSystem[setup.suffixModulePath.replace(/\.js$/, '.d.ts')];
    expect(types).toContain(
      'export declare const tagName: (tag: string) => string;',
    );
    expect(types).toContain(
      'export declare const isTag: (el: unknown, tag: string) => el is Element;',
    );
  });

  it('transformCustomTag suffixes library tags in any case and leaves other tags untouched', async () => {
    await setup.runGenerator();
    const source = setup.fileSystem[setup.suffixModulePath];

    const { transformCustomTag } = evaluateSuffixModule(source, '--v2');
    expect(transformCustomTag('MY-BUTTON')).toBe('my-button--v2');
    expect(transformCustomTag('foreignObject')).toBe('foreignObject');
    expect(transformCustomTag('DIV')).toBe('DIV');

    const unsuffixed = evaluateSuffixModule(source, '').transformCustomTag;
    expect(unsuffixed('MY-BUTTON')).toBe('MY-BUTTON');
    expect(unsuffixed('foreignObject')).toBe('foreignObject');
  });

  it('exports an isTag that compares against the suffixed tag', async () => {
    await setup.runGenerator();

    const { isTag, tagName } = evaluateSuffixModule(
      setup.fileSystem[setup.suffixModulePath],
      '--v2',
    );
    const el = (localName: string) => ({ nodeType: 1, localName });
    expect(tagName('my-button')).toBe('my-button--v2');
    expect(tagName('MY-BUTTON')).toBe('my-button--v2');
    expect(tagName('other-tag')).toBe('other-tag');
    expect(tagName('DIV')).toBe('DIV');
    expect(tagName('foreignObject')).toBe('foreignObject');
    expect(isTag(el('my-button--v2'), 'my-button')).toBe(true);
    expect(isTag(el('my-button--v2'), 'MY-BUTTON')).toBe(true);
    expect(isTag(el('my-button'), 'my-button')).toBe(false);
    expect(isTag(el('other-tag'), 'other-tag')).toBe(true);
    expect(
      isTag({ nodeType: 3, localName: 'my-button--v2' }, 'my-button'),
    ).toBe(false);
    expect(isTag(null, 'my-button')).toBe(false);
    expect(
      evaluateSuffixModule(setup.fileSystem[setup.suffixModulePath], '').isTag(
        el('my-button'),
        'my-button',
      ),
    ).toBe(true);
  });

  it('warns once per file about tag literals not passed through transformTag', async () => {
    setup.fileSystem[setup.fullPath] =
      `${standaloneTestData.component}\nexport const f=(e)=>e.tagName==="MY-BUTTON"||e.matches("my-button");`;

    await setup.runGenerator();

    const warnings = (setup.build.diagnostics as { messageText: string }[])
      .map((d) => d.messageText)
      .filter((m) => m.includes('transformTag'));
    expect(warnings).toEqual([
      `${setup.fullPath}: tag name literals 'MY-BUTTON', 'my-button' are not passed through transformTag; comparisons will fail when a suffix is set. Use transformTag('my-button') from @stencil/core, or isTag(el, 'my-button') from custom-suffix.js outside component source. If it is passed to your own helper, pass transformTag('my-button') at the call site instead; if the helper applies transformTag itself, turn the check off with checkTagLiterals: false.`,
    ]);
  });

  it('prints the warning path relative to rootDir', async () => {
    setup.config.rootDir = '/mock';
    setup.fileSystem[setup.fullPath] =
      `${standaloneTestData.component}\nexport const f=(e)=>e.tagName==="MY-BUTTON";`;

    await setup.runGenerator();

    const messages = (setup.build.diagnostics as { messageText: string }[]).map(
      (d) => d.messageText,
    );
    expect(messages).toEqual([
      expect.stringMatching(
        /^dist\/components\/my-component\.js: tag name literal 'MY-BUTTON'/,
      ),
    ]);
  });

  it('does not warn about tag literals in clean output', async () => {
    await setup.runGenerator();

    expect(setup.build.diagnostics).toEqual([]);
  });

  it('does not check tag literals with checkTagLiterals: false', async () => {
    setup.fileSystem[setup.fullPath] =
      `${standaloneTestData.component}\nexport const f=(e)=>e.tagName==="MY-BUTTON";`;

    await setup.runGenerator({ checkTagLiterals: false });

    expect(setup.build.diagnostics).toEqual([]);
  });

  it('scans every .js file from readdir except custom-suffix.js and loader.js', async () => {
    const dir = setup.outputPath;
    const bad = 'export const f=(e)=>e.localName==="my-button";';
    Object.assign(setup.fileSystem, {
      [path.join(dir, 'chunk.js')]: bad,
      [path.join(dir, 'loader.js')]: bad,
      [path.join(dir, 'notes.txt')]: bad,
    });
    const fs = setup.compiler.fs as typeof setup.compiler.fs & {
      readdir: (d: string) => Promise<{ absPath: string; isFile: boolean }[]>;
    };
    fs.readdir = async (d: string) =>
      Object.keys(setup.fileSystem)
        .filter((f) => path.dirname(f) === d)
        .map((absPath) => ({ absPath, isFile: true }));

    await setup.runGenerator();

    const messages = (setup.build.diagnostics as { messageText: string }[]).map(
      (d) => d.messageText,
    );
    expect(messages).toEqual([
      expect.stringContaining(
        `${path.join(dir, 'chunk.js')}: tag name literal 'my-button'`,
      ),
    ]);
  });

  it('imports the module from the index and component entries', async () => {
    await setup.runGenerator();

    expect(setup.fileSystem[setup.indexPath]).toBe(
      `${SUFFIX_IMPORT}\n${standaloneTestData.index}`,
    );
    expect(setup.fileSystem[setup.fullPath]).toBe(
      `${SUFFIX_IMPORT}\n${standaloneTestData.component}`,
    );
  });

  it('does not import the module twice when rebuilt', async () => {
    await setup.runGenerator();
    await setup.runGenerator();

    expect(setup.fileSystem[setup.fullPath]).toBe(
      `${SUFFIX_IMPORT}\n${standaloneTestData.component}`,
    );
  });

  it('does not import the module twice behind a banner or "use strict"', async () => {
    const existing = `/*! banner */\n"use strict";\n${SUFFIX_IMPORT}\n${standaloneTestData.component}`;
    setup.fileSystem[setup.fullPath] = existing;

    await setup.runGenerator();

    expect(setup.fileSystem[setup.fullPath]).toBe(existing);
  });

  it('imports the module from loader.js when present', async () => {
    const loaderPath = path.join(setup.outputPath, 'loader.js');
    setup.fileSystem[loaderPath] = standaloneTestData.loader;

    await setup.runGenerator();

    expect(setup.fileSystem[loaderPath]).toBe(
      `${SUFFIX_IMPORT}\n${standaloneTestData.loader}`,
    );
  });

  it('does not warn or write loader.js when absent', async () => {
    await setup.runGenerator();

    expect(
      setup.fileSystem[path.join(setup.outputPath, 'loader.js')],
    ).toBeUndefined();
    expect(setup.build.diagnostics).toEqual([]);
  });

  it('does not import the module from <tag>2.js chunks', async () => {
    const chunkPath = path.join(setup.outputPath, 'my-button2.js');
    setup.fileSystem[chunkPath] = 'export const x=1;';

    await setup.runGenerator();

    expect(setup.fileSystem[chunkPath]).toBe('export const x=1;');
  });

  it('warns and skips when index.js is missing', async () => {
    (setup.compiler.fs.readFile as jest.Mock).mockImplementation(
      async (filePath: string) => {
        if (filePath === setup.indexPath) throw new Error('ENOENT');
        return setup.fileSystem[filePath];
      },
    );

    await setup.runGenerator();

    expect(setup.build.diagnostics).toEqual([
      expect.objectContaining({
        level: 'warn',
        messageText: expect.stringContaining(setup.indexPath),
      }),
    ]);
    expect(setup.fileSystem[setup.suffixModulePath]).toBeUndefined();
  });

  it('leaves Stencil output otherwise untouched', async () => {
    await setup.runGenerator();

    expect(setup.fileSystem[setup.fullPath]).not.toContain('+ suffix');
    // biome-ignore lint/suspicious/noTemplateCurlyInString: literal minified output
    expect(setup.fileSystem[setup.fullPath]).toContain('${t(`p-child`)}');
  });

  it('writes an empty suffix config next to the output', async () => {
    await setup.runGenerator();

    expect(setup.fileSystem['/mock/dist/custom-suffix.json']).toBe('""');
  });

  it('warns and skips when additionalTagTransformers is disabled', async () => {
    setup.config.compat = { additionalTagTransformers: false };

    await setup.runGenerator();

    expect(setup.build.diagnostics).toEqual([
      expect.objectContaining({ level: 'warn' }),
    ]);
    expect(setup.compiler.fs.writeFile).not.toHaveBeenCalled();
  });
});

describe('customSuffixOutputTarget - existing suffix on rebuild', () => {
  const setup = new TestComponentSetup({
    tagName: 'my-component',
    dependencies: ['my-button'],
    outputPath: '/mock/dist/components',
  });
  const configPath = '/mock/dist/custom-suffix.json';

  const suffixOf = (source: string | undefined) =>
    source === undefined
      ? undefined
      : SUFFIX_LINE_PATTERN.exec(source)?.groups?.value;

  /** Builds once, then sets the suffix like the CLI does. */
  async function buildAndSetSuffix(suffix: string) {
    await setup.runGenerator();
    const source = setup.fileSystem[setup.suffixModulePath];
    setup.fileSystem[setup.suffixModulePath] = source.replace(
      SUFFIX_LINE_PATTERN,
      suffixLine(suffix),
    );
    setup.fileSystem[configPath] = JSON.stringify(suffix);
    setup.build.diagnostics = [];
  }

  beforeEach(() => {
    mockSetup(setup);
  });

  it.each([
    ['watch', { watch: true }],
    ['dev', { devMode: true }],
  ])('keeps a suffix set by the CLI in a %s rebuild', async (_, flags) => {
    Object.assign(setup.config, flags);
    await buildAndSetSuffix('--x');

    await setup.runGenerator();

    expect(suffixOf(setup.fileSystem[setup.suffixModulePath])).toBe('--x');
    expect(setup.fileSystem[configPath]).toBe('"--x"');
    expect(setup.build.diagnostics).toEqual([]);
  });

  it('reads the existing module from disk, not the in-memory cache', async () => {
    setup.config.watch = true;

    await setup.runGenerator();

    expect(setup.compiler.fs.readFile).toHaveBeenCalledWith(
      setup.suffixModulePath,
      { useCache: false },
    );
  });

  it('runs in Stencil v5 dev builds', () => {
    expect(customSuffixOutputTarget().skipInDev).toBe(false);
  });

  it('writes an empty suffix in a clean dev build', async () => {
    setup.config.devMode = true;

    await setup.runGenerator();

    expect(suffixOf(setup.fileSystem[setup.suffixModulePath])).toBe('');
    expect(setup.fileSystem[configPath]).toBe('""');
    expect(setup.build.diagnostics).toEqual([]);
  });

  it('resets the suffix in a production build', async () => {
    await buildAndSetSuffix('--x');

    await setup.runGenerator();

    expect(suffixOf(setup.fileSystem[setup.suffixModulePath])).toBe('');
    expect(setup.fileSystem[configPath]).toBe('""');
  });

  it.each([
    ['no suffix line', 'garbage'],
    ['an invalid suffix value', suffixLine('x')],
  ])('regenerates a module with %s and warns', async (_, content) => {
    setup.config.devMode = true;
    setup.fileSystem[setup.suffixModulePath] = content;

    await setup.runGenerator();

    expect(suffixOf(setup.fileSystem[setup.suffixModulePath])).toBe('');
    expect(setup.fileSystem[configPath]).toBe('""');
    expect(setup.build.diagnostics).toEqual([
      expect.objectContaining({
        level: 'warn',
        messageText: expect.stringContaining(
          'reset to "". This is expected once after upgrading from 3.0.0',
        ),
      }),
    ]);
  });
  it('resets output dirs with different suffixes and warns', async () => {
    const otherDir = '/mock/dist/other';
    const otherModule = path.join(otherDir, 'custom-suffix.js');
    setup.config.devMode = true;
    setup.config.outputTargets = [
      { type: 'standalone', dir: setup.outputPath },
      { type: 'standalone', dir: otherDir },
    ];
    setup.fileSystem[path.join(otherDir, 'index.js')] =
      setup.fileSystem[setup.indexPath];
    setup.fileSystem[setup.suffixModulePath] = suffixLine('--a');
    setup.fileSystem[otherModule] = suffixLine('--b');

    await setup.runGenerator();

    expect(suffixOf(setup.fileSystem[setup.suffixModulePath])).toBe('');
    expect(suffixOf(setup.fileSystem[otherModule])).toBe('');
    expect(setup.fileSystem[configPath]).toBe('""');
    expect(setup.build.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'warn',
          messageText: expect.stringContaining('different suffixes'),
        }),
      ]),
    );
  });
});

describe('findRuntimeExport', () => {
  it('resolves the runtime re-export from v5 standalone output', () => {
    expect(
      findRuntimeExport(standaloneTestData.index, 'setTagTransformer'),
    ).toEqual({ moduleSpecifier: './runtime.js', exportName: 'c' });
  });

  it('resolves a synthetic import plus local export (readable)', () => {
    expect(
      findRuntimeExport(
        syntheticImportExportIndex.readable,
        'setTagTransformer',
      ),
    ).toEqual({ moduleSpecifier: './runtime.js', exportName: 'f' });
  });

  it('resolves a synthetic import plus local export (minified)', () => {
    expect(
      findRuntimeExport(
        syntheticImportExportIndex.minified,
        'setTagTransformer',
      ),
    ).toEqual({ moduleSpecifier: './runtime.js', exportName: 'f' });
  });

  it('returns undefined when the name is not exported', () => {
    expect(
      findRuntimeExport(standaloneTestData.index, 'notExported'),
    ).toBeUndefined();
  });
});

describe('customSuffixOutputTarget - components.d.ts transformation', () => {
  const setup = new TestComponentSetup({
    tagName: 'my-component-one',
    dependencies: ['my-component-two'],
    outputPath: '/mock-output-dir',
  });

  beforeEach(() => {
    mockSetup(setup);
  });

  it('should transform components.d.ts with suffixed interface entries', async () => {
    await setup.runGenerator();

    const transformedTypes = await setup.compiler.fs.readFile(setup.typesPath);
    expect(transformedTypes).toBe(typesTestData.expectedOutput);
  });

  it('should not write components.d.ts if file does not exist', async () => {
    setup.fileSystem[setup.typesPath] = '';

    await setup.runGenerator();

    const typesWriteCalls = (
      setup.compiler.fs.writeFile as jest.Mock
    ).mock.calls.filter((call) => call[0] === setup.typesPath);
    expect(typesWriteCalls.length).toBe(0);
  });
});
