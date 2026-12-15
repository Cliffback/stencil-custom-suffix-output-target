import path from 'node:path';
import { target } from '../custom-suffix-output-target';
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
