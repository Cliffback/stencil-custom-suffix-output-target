import path from 'node:path';
import { suffixLine } from '../constants.ts';
import {
  findRuntimeExport,
  isTagTransformEnabled,
} from '../custom-suffix-output-target.ts';
import type { ConfigLike } from '../stencil-types.ts';
import {
  standaloneTestData,
  syntheticImportExportIndex,
  typesTestData,
  v4TestData,
} from './custom-suffix-output-target.data.ts';
import {
  mockSetup,
  TestComponentSetup,
} from './custom-suffix-output-target.spec-utils.ts';

const SUFFIX_IMPORT = 'import "./custom-suffix.js";';

interface Major {
  name: string;
  target: 'dist-custom-elements' | 'standalone';
  flag: 'extras' | 'compat';
  index: string;
  missingIndex: string;
  component: string;
  runtimeImport: string;
}

const majors: Major[] = [
  {
    name: 'v4',
    target: 'dist-custom-elements',
    flag: 'extras',
    index: v4TestData.externalRuntime,
    missingIndex: v4TestData.missing,
    component: v4TestData.component,
    runtimeImport:
      'import { setTagTransformer, transformTag } from "@stencil/core/internal/client";',
  },
  {
    name: 'v5',
    target: 'standalone',
    flag: 'compat',
    index: standaloneTestData.index,
    missingIndex: standaloneTestData.missingSetTagTransformer,
    component: standaloneTestData.component,
    runtimeImport:
      'import { c as setTagTransformer, l as transformTag } from "./runtime.js";',
  },
];

describe.each(majors)('customSuffixOutputTarget - Stencil $name', (major) => {
  const setup = new TestComponentSetup({
    tagName: 'my-component',
    dependencies: ['my-button'],
    outputPath: '/mock/dist/components',
  });

  beforeEach(() => {
    mockSetup(setup);
    setup.config = {
      [major.flag]: { additionalTagTransformers: true },
      outputTargets: [{ type: major.target, dir: setup.outputPath }],
    } as ConfigLike;
    setup.fileSystem[setup.indexPath] = major.index;
    setup.fileSystem[setup.fullPath] = major.component;
  });

  it(`${major.name}: imports setTagTransformer from the runtime`, async () => {
    await setup.runGenerator();

    expect(setup.fileSystem[setup.suffixModulePath]).toContain(
      major.runtimeImport,
    );
    expect(setup.build.diagnostics).toEqual([]);
  });

  it(`${major.name}: prepends the suffix import to index and entries`, async () => {
    await setup.runGenerator();

    expect(setup.fileSystem[setup.indexPath]).toBe(
      `${SUFFIX_IMPORT}\n${major.index}`,
    );
    expect(setup.fileSystem[setup.fullPath]).toBe(
      `${SUFFIX_IMPORT}\n${major.component}`,
    );
  });

  it(`${major.name}: is idempotent across rebuilds`, async () => {
    await setup.runGenerator();
    await setup.runGenerator();

    expect(setup.fileSystem[setup.fullPath]).toBe(
      `${SUFFIX_IMPORT}\n${major.component}`,
    );
  });

  it(`${major.name}: writes the shared suffix config`, async () => {
    await setup.runGenerator();

    expect(setup.fileSystem['/mock/dist/custom-suffix.json']).toBe('""');
  });

  // typesTestData covers my-component-one/two, so build those tags.
  const useTypesTags = () => {
    setup.build.components = [
      { tagName: 'my-component-one' },
      { tagName: 'my-component-two' },
    ];
  };

  const expectSharedOutput = () => {
    expect(setup.fileSystem['/mock/dist/custom-suffix.json']).toBe('""');
    expect(setup.fileSystem[setup.typesPath]).toBe(
      typesTestData.expectedOutput,
    );
  };

  it(`${major.name}: reports an error and skips shared output when setTagTransformer is not exported`, async () => {
    useTypesTags();
    setup.fileSystem[setup.indexPath] = major.missingIndex;

    await setup.runGenerator();

    expect(setup.build.diagnostics).toEqual([
      expect.objectContaining({
        level: 'error',
        messageText: expect.stringContaining('setTagTransformer'),
      }),
    ]);
    expect(setup.fileSystem[setup.suffixModulePath]).toBeUndefined();
    expect(setup.fileSystem['/mock/dist/custom-suffix.json']).toBeUndefined();
    expect(setup.fileSystem[setup.typesPath]).toBeUndefined();
  });

  it(`${major.name}: warns and skips the dir when index.js is missing`, async () => {
    useTypesTags();
    delete setup.fileSystem[setup.indexPath];

    await setup.runGenerator();

    expect(setup.build.diagnostics).toEqual([
      expect.objectContaining({
        level: 'warn',
        messageText: expect.stringContaining(setup.indexPath),
      }),
    ]);
    expect(setup.fileSystem[setup.suffixModulePath]).toBeUndefined();
    expectSharedOutput();
  });

  it(`${major.name}: warns with ${major.flag}.additionalTagTransformers when disabled`, async () => {
    setup.config = { ...setup.config, [major.flag]: {} } as ConfigLike;
    await setup.runGenerator();

    expect(setup.build.diagnostics).toEqual([
      expect.objectContaining({
        level: 'warn',
        messageText: expect.stringContaining(
          `\`${major.flag}.additionalTagTransformers\``,
        ),
      }),
    ]);
    expect(setup.compiler.fs.writeFile).not.toHaveBeenCalled();
  });

  describe('checkTagLiterals', () => {
    const addLiteral = () => {
      setup.fileSystem[setup.fullPath] =
        `${major.component}\nexport const f=(e)=>e.tagName==="MY-BUTTON";`;
    };
    const literalDiagnostics = () =>
      (setup.build.diagnostics as { level: string; messageText: string }[])
        .filter((d) => d.messageText.includes("'MY-BUTTON'"))
        .map((d) => d.level);

    it.each([
      [undefined, ['warn']],
      ['warn', ['warn']],
      [true, ['warn']],
      ['error', ['error']],
      ['off', []],
      [false, []],
    ] as const)(`${major.name}: %p reports %p`, async (mode, levels) => {
      addLiteral();
      await setup.runGenerator({ checkTagLiterals: mode });
      expect(literalDiagnostics()).toEqual(levels);
    });

    it(`${major.name}: 'error' still writes the suffix module`, async () => {
      addLiteral();
      await setup.runGenerator({ checkTagLiterals: 'error' });
      expect(setup.fileSystem[setup.suffixModulePath]).toBeDefined();
    });
  });
});

describe('customSuffixOutputTarget - Stencil v4 with two dist-custom-elements dirs', () => {
  const reactDir = '/mock/dist/react-components';
  const react = (file: string) => path.join(reactDir, file);
  const setup = new TestComponentSetup({
    tagName: 'my-component',
    dependencies: ['my-button'],
    outputPath: '/mock/dist/components',
  });

  beforeEach(() => {
    mockSetup(setup);
    setup.config = {
      extras: { additionalTagTransformers: true },
      outputTargets: [
        { type: 'dist-custom-elements', dir: setup.outputPath },
        {
          type: 'dist-custom-elements',
          dir: reactDir,
          externalRuntime: false,
        },
      ],
    } as ConfigLike;
    Object.assign(setup.fileSystem, {
      [setup.indexPath]: v4TestData.externalRuntime,
      [setup.fullPath]: v4TestData.component,
      [react('index.js')]: v4TestData.inline,
      [react('my-component.js')]: v4TestData.component,
      [react('my-button.js')]: v4TestData.component,
    });
  });

  it('v4: resolves each dir against its own runtime', async () => {
    await setup.runGenerator();

    expect(setup.fileSystem[setup.suffixModulePath]).toContain(
      'from "@stencil/core/internal/client";',
    );
    expect(setup.fileSystem[react('custom-suffix.js')]).toContain(
      'import { setTagTransformer } from "./index.js";',
    );
    expect(setup.fileSystem[react('custom-suffix.js')]).toContain(
      suffixLine(''),
    );
  });

  it('v4: skips index.js only in the externalRuntime:false dir', async () => {
    await setup.runGenerator();

    expect(setup.fileSystem[setup.indexPath]).toBe(
      `${SUFFIX_IMPORT}\n${v4TestData.externalRuntime}`,
    );
    expect(setup.fileSystem[react('index.js')]).toBe(v4TestData.inline);
    expect(setup.fileSystem[react('my-component.js')]).toBe(
      `${SUFFIX_IMPORT}\n${v4TestData.component}`,
    );
    expect(setup.fileSystem[react('my-button.js')]).toBe(
      `${SUFFIX_IMPORT}\n${v4TestData.component}`,
    );
  });
});

describe('findRuntimeExport - inline detection', () => {
  // Any local export without a matching import is treated as an inline
  // runtime, including a malformed v5 index. Pinned so a change is deliberate.
  it('treats a local export without an import as inline', () => {
    const malformedV5 =
      'const f=(e)=>{};export{f as setTagTransformer};import{MyComponent}from"./my-component.js";';
    expect(findRuntimeExport(malformedV5, 'setTagTransformer')).toEqual({
      moduleSpecifier: './index.js',
      exportName: 'setTagTransformer',
      inline: true,
    });
  });

  it('prefers the import when the local is imported', () => {
    expect(
      findRuntimeExport(
        syntheticImportExportIndex.readable,
        'setTagTransformer',
      ),
    ).not.toHaveProperty('inline');
  });
});

describe('isTagTransformEnabled', () => {
  it('treats a truthy non-boolean compat value as enabled', () => {
    expect(
      isTagTransformEnabled({ compat: { additionalTagTransformers: 'prod' } }),
    ).toBe(true);
  });

  it('lets compat win over extras when set', () => {
    expect(
      isTagTransformEnabled({
        compat: { additionalTagTransformers: false },
        extras: { additionalTagTransformers: true },
      }),
    ).toBe(false);
  });
});

describe('customSuffixOutputTarget - no components', () => {
  const setup = new TestComponentSetup({
    tagName: 'my-component',
    dependencies: [],
    outputPath: '/mock/dist/components',
  });

  beforeEach(() => {
    mockSetup(setup);
    setup.build.components = [];
  });

  it('writes a suffix module with an empty tag set', async () => {
    await setup.runGenerator();

    expect(setup.build.diagnostics).not.toContainEqual(
      expect.objectContaining({ level: 'error' }),
    );
    expect(setup.fileSystem[setup.suffixModulePath]).toContain(
      'const tagNames = new Set([]);',
    );
  });
});
