import path from 'node:path';
import { SUFFIX_LINE_PATTERN, suffixLine } from '../constants.ts';
import { REGISTRY_KEY, target } from '../custom-suffix-output-target';
import type { CustomSuffixOutputTargetOptions } from '../custom-suffix-output-target.ts';
import type { ConfigLike, CustomOutputTarget } from '../stencil-types.ts';
import {
  standaloneTestData,
  typesTestData,
} from './custom-suffix-output-target.data.ts';

type ValidatedConfig = ConfigLike;
type JsonDocs = unknown;

interface TestComponent {
  tagName: string;
}

interface TestCompilerContext {
  fs: {
    readFile: (filePath: string) => Promise<string | undefined>;
    writeFile: (filePath: string, content: string) => Promise<unknown>;
  };
}

interface TestBuildContext {
  components: TestComponent[];
  debug: jest.Mock;
  diagnostics: unknown[];
}

function invokeGenerator(
  generator: CustomOutputTarget['generator'],
  config: ValidatedConfig,
  compiler: TestCompilerContext,
  build: TestBuildContext,
  docs: JsonDocs,
) {
  // @ts-expect-error The mock readFile may resolve undefined.
  return generator(config, compiler, build, docs);
}

export class TestComponentSetup {
  tagName: string;
  dependencies: string[];
  outputPath: string;
  config: ValidatedConfig;
  compiler: TestCompilerContext;
  build: TestBuildContext;
  fileSystem: Record<string, string>;
  docs: JsonDocs;

  constructor({
    tagName,
    dependencies,
    outputPath,
  }: { tagName: string; dependencies: string[]; outputPath: string }) {
    this.tagName = tagName;
    this.dependencies = dependencies;
    this.outputPath = outputPath;
  }

  get fullPath(): string {
    return path.join(this.outputPath, `${this.tagName}.js`);
  }

  get indexPath(): string {
    return path.join(this.outputPath, 'index.js');
  }

  get suffixModulePath(): string {
    return path.join(this.outputPath, 'custom-suffix.js');
  }

  get typesPath(): string {
    return path.join(this.outputPath, '../', 'types/components.d.ts');
  }

  async runGenerator(options?: CustomSuffixOutputTargetOptions) {
    return invokeGenerator(
      target(options).generator,
      this.config,
      this.compiler,
      this.build,
      this.docs,
    );
  }
}

export const mockSetup = (setup: TestComponentSetup) => {
  if (setup === undefined) {
    throw new Error('Component is required');
  }

  setup.docs = {
    components: [],
    timestamp: '',
    compiler: {
      name: '',
      version: '',
      typescriptVersion: '',
    },
    typeLibrary: {},
  };
  setup.config = {
    compat: { additionalTagTransformers: true },
    outputTargets: [{ type: 'standalone', dir: setup.outputPath }],
  } as ValidatedConfig;

  // Seeded rather than a readFile fallback so tests can delete it.
  setup.fileSystem = { [setup.indexPath]: standaloneTestData.index };
  setup.compiler = {
    fs: {
      readFile: jest.fn(async (filePath: string) => {
        if (filePath in setup.fileSystem) return setup.fileSystem[filePath];
        if (filePath === setup.typesPath) return typesTestData.input;
        if (filePath === setup.fullPath) return standaloneTestData.component;
        throw new Error(`ENOENT: ${filePath}`);
      }),
      writeFile: jest.fn(async (filePath: string, content: string) => {
        setup.fileSystem[filePath] = content;
      }),
    },
  };
  setup.build = {
    components: [setup.tagName, ...setup.dependencies].map((tagName) => ({
      tagName,
    })),
    debug: jest.fn(),
    diagnostics: [],
  };
};

export interface SuffixModuleExports {
  transformCustomTag: (tag: string) => string;
  tagName: (tag: string) => string;
  isTag: (el: unknown, tag: string) => boolean;
}

/** A fake Stencil runtime: one transformer slot, like the real one. */
export class FakeRuntime {
  transformer: ((tag: string) => string) | undefined;
  setCalls = 0;
  setTagTransformer = (transformer: (tag: string) => string): void => {
    this.setCalls++;
    this.transformer = transformer;
  };
  transformTag = (tag: string): string =>
    this.transformer ? this.transformer(tag) : tag;
}

/**
 * Runs a generated `custom-suffix.js` with its imports replaced by the given
 * fake runtime. The suffix is rewritten the way the CLI does it.
 */
export function evaluateSuffixModule(
  source: string,
  suffix: string,
  runtime: FakeRuntime = new FakeRuntime(),
): SuffixModuleExports {
  if (!SUFFIX_LINE_PATTERN.test(source)) throw new Error('no suffix line');
  const body = source
    .replace(SUFFIX_LINE_PATTERN, () => suffixLine(suffix))
    .split('\n')
    .filter((line) => !line.startsWith('import '))
    .join('\n')
    .replace(/^export const /gm, 'const ');
  return new Function(
    'setTagTransformer',
    'transformTag',
    `${body}\nreturn { transformCustomTag, tagName, isTag };`,
  )(runtime.setTagTransformer, runtime.transformTag) as SuffixModuleExports;
}

/** Removes the registry the generated modules share on `globalThis`. */
export function resetSuffixRegistry(): void {
  delete (globalThis as Record<symbol, unknown>)[Symbol.for(REGISTRY_KEY)];
}
