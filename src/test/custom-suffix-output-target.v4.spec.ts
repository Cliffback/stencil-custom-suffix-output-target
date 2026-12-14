import path from 'node:path';
import { findRuntimeExport } from '../custom-suffix-output-target.ts';
import { CustomSuffixHelper } from '../custom-suffix-utils.ts';
import type { ConfigLike } from '../stencil-types.ts';
import {
  mockSetup,
  TestComponentSetup,
} from './custom-suffix-output-target.spec-utils.ts';

const SUFFIX_IMPORT = 'import "./custom-suffix.js";';

// Captured from Stencil 4.45 dist-custom-elements with
// `export { setTagTransformer } from '@stencil/core';` in src/index.ts.
const v4Index = {
  externalRuntime:
    'export{getAssetPath,render,setAssetPath,setNonce,setPlatformOptions,setTagTransformer,transformTag}from"@stencil/core/internal/client";',
  singleExportChunk:
    'export{g as getAssetPath,r as render,s as setAssetPath,a as setNonce,b as setPlatformOptions,c as setTagTransformer,t as transformTag}from"./p-BuGLDOrk.js";export{PChild,defineCustomElement as defineCustomElementPChild}from"./p-child.js";',
  inline:
    'var B=void 0;function J(e){B=e}function G(e){return B?B(e):e}export{J as setTagTransformer,G as transformTag};',
  missing:
    'export{getAssetPath,render,setAssetPath,setNonce,setPlatformOptions}from"@stencil/core/internal/client";',
};

describe('findRuntimeExport - Stencil v4', () => {
  it('resolves a re-export from the external runtime', () => {
    expect(
      findRuntimeExport(v4Index.externalRuntime, 'setTagTransformer'),
    ).toEqual({
      moduleSpecifier: '@stencil/core/internal/client',
      exportName: 'setTagTransformer',
    });
  });

  it('resolves a re-export from a runtime chunk', () => {
    expect(
      findRuntimeExport(v4Index.singleExportChunk, 'setTagTransformer'),
    ).toEqual({ moduleSpecifier: './p-BuGLDOrk.js', exportName: 'c' });
  });

  it('resolves an inline runtime to index.js', () => {
    expect(findRuntimeExport(v4Index.inline, 'setTagTransformer')).toEqual({
      moduleSpecifier: './index.js',
      exportName: 'setTagTransformer',
      inline: true,
    });
  });

  it('returns undefined when not exported', () => {
    expect(
      findRuntimeExport(v4Index.missing, 'setTagTransformer'),
    ).toBeUndefined();
  });
});

describe('customSuffixOutputTarget - Stencil v4', () => {
  const setup = new TestComponentSetup({
    tagName: 'my-component',
    dependencies: ['my-button'],
    outputPath: '/mock/dist/components',
  });

  const useIndex = (content: string) => {
    setup.fileSystem[setup.indexPath] = content;
  };

  beforeEach(() => {
    mockSetup(setup);
    setup.config = {
      extras: { additionalTagTransformers: true },
      outputTargets: [{ type: 'dist-custom-elements', dir: setup.outputPath }],
    } as typeof setup.config;
  });

  it('runs with only extras.additionalTagTransformers', async () => {
    useIndex(v4Index.externalRuntime);
    await setup.runGenerator();

    expect(setup.fileSystem[setup.suffixModulePath]).toContain(
      'import { setTagTransformer } from "@stencil/core/internal/client";',
    );
    expect(setup.fileSystem[setup.indexPath]).toBe(
      `${SUFFIX_IMPORT}\n${v4Index.externalRuntime}`,
    );
    expect(setup.build.diagnostics).toEqual([]);
  });

  it('does not prepend to index.js when the runtime is inline', async () => {
    useIndex(v4Index.inline);
    await setup.runGenerator();

    expect(setup.fileSystem[setup.suffixModulePath]).toContain(
      'import { setTagTransformer } from "./index.js";',
    );
    expect(setup.fileSystem[setup.indexPath]).toBe(v4Index.inline);
    expect(setup.fileSystem[setup.fullPath]?.startsWith(SUFFIX_IMPORT)).toBe(
      true,
    );
  });

  it('throws with a src/index.ts hint when not exported', async () => {
    useIndex(v4Index.missing);
    await expect(setup.runGenerator()).rejects.toThrow(
      "add `export { setTagTransformer } from '@stencil/core';` to src/index.ts",
    );
  });

  it('warns with the v4 flag name when disabled', async () => {
    setup.config.extras = {};
    await setup.runGenerator();

    expect(setup.build.diagnostics).toEqual([
      expect.objectContaining({
        level: 'warn',
        messageText: expect.stringContaining(
          '`extras.additionalTagTransformers`',
        ),
      }),
    ]);
    expect(setup.compiler.fs.writeFile).not.toHaveBeenCalled();
  });

  it('warns that extras.tagNameTransform is superseded', async () => {
    useIndex(v4Index.externalRuntime);
    (setup.config as ConfigLike).extras = {
      additionalTagTransformers: true,
      tagNameTransform: true,
    };
    await setup.runGenerator();

    expect(setup.build.diagnostics).toEqual([
      expect.objectContaining({
        level: 'warn',
        messageText: expect.stringContaining('`extras.tagNameTransform`'),
      }),
    ]);
  });
});

describe('customSuffixOutputTarget - Stencil v5 config', () => {
  const setup = new TestComponentSetup({
    tagName: 'my-component',
    dependencies: [],
    outputPath: '/mock/dist/components',
  });

  beforeEach(() => mockSetup(setup));

  it('warns with the v5 flag name when disabled', async () => {
    setup.config.compat = {};
    await setup.runGenerator();

    expect(setup.build.diagnostics).toEqual([
      expect.objectContaining({
        messageText: expect.stringContaining(
          '`compat.additionalTagTransformers`',
        ),
      }),
    ]);
  });

  it('does not warn about tagNameTransform when unset', async () => {
    await setup.runGenerator();
    expect(setup.build.diagnostics).toEqual([]);
  });
});

describe('CustomSuffixHelper', () => {
  it('collects dist-custom-elements dirs and the v4 types path', () => {
    const helper = new CustomSuffixHelper({
      outputTargets: [
        { type: 'dist-custom-elements', dir: 'dist/components' },
        { type: 'dist-custom-elements', dir: 'dist/react-components' },
        { type: 'www' },
      ],
    });

    expect(helper.outputDirs).toEqual([
      'dist/components',
      'dist/react-components',
    ]);
    expect(helper.configPath).toBe(path.join('dist', 'custom-suffix.json'));
    expect(helper.typesPath).toBe(
      path.join('dist', 'types', 'components.d.ts'),
    );
  });

  it('uses standalone dirs and the types target dir on v5', () => {
    const helper = new CustomSuffixHelper({
      outputTargets: [
        { type: 'standalone', dir: 'dist/components' },
        { type: 'types', dir: 'dist/typings' },
      ],
    });

    expect(helper.outputDirs).toEqual(['dist/components']);
    expect(helper.configPath).toBe(path.join('dist', 'custom-suffix.json'));
    expect(helper.typesPath).toBe(
      path.join('dist', 'typings', 'components.d.ts'),
    );
  });
});
