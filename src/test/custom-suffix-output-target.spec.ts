import path from 'node:path';
import { findRuntimeExport } from '../custom-suffix-output-target';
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
    ).toBe(`import suffix from "../custom-suffix.json" with { type: "json" };
import { c as setTagTransformer } from "./runtime.js";
const tagNames = new Set(["my-component","my-button"]);
export const customSuffix = suffix;
export const transformCustomTag = (tag) => (suffix && tagNames.has(tag) ? tag + suffix : tag);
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
