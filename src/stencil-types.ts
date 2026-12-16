/**
 * Minimal structural types for the parts of the Stencil compiler API this
 * output target uses. They are kept local so the package works with both
 * Stencil v4 and v5 without importing either major's types at runtime.
 */

export interface OutputTargetLike {
  type: string;
  dir?: string;
}

export interface ConfigLike {
  rootDir?: string;
  devMode?: boolean;
  watch?: boolean;
  /** Stencil v4: false in `--dev` builds without `--esm`. Absent on v5. */
  buildDist?: boolean;
  outputTargets?: readonly OutputTargetLike[];
  /** Stencil v5. */
  compat?: { additionalTagTransformers?: unknown };
  /** Stencil v4. */
  extras?: { additionalTagTransformers?: unknown; tagNameTransform?: unknown };
}

export interface DiagnosticLike {
  level: 'error' | 'warn' | 'info' | 'log' | 'debug';
  type: string;
  header?: string;
  messageText: string;
  lines: unknown[];
}

export interface BuildCtxLike {
  components: readonly { tagName: string }[];
  diagnostics: DiagnosticLike[];
  debug: (message: string) => void;
}

export interface CompilerFsLike {
  /** `useCache: false` reads the disk instead of Stencil's in-memory cache. */
  readFile: (
    filePath: string,
    opts?: { useCache?: boolean },
  ) => Promise<string>;
  writeFile: (filePath: string, content: string) => Promise<unknown>;
  /** Present on Stencil's in-memory fs (v4 and v5). */
  readdir?: (
    dirPath: string,
    opts?: { inMemoryOnly?: boolean },
  ) => Promise<readonly { absPath: string; isFile: boolean }[]>;
}

export interface CompilerCtxLike {
  fs: CompilerFsLike;
}

export interface CustomOutputTarget {
  type: 'custom';
  name: string;
  /** Stencil v5 skips custom output targets in `--dev` builds unless `false`. */
  skipInDev?: boolean;
  generator: (
    config: ConfigLike,
    compilerCtx: CompilerCtxLike,
    buildCtx: BuildCtxLike,
    docs?: unknown,
  ) => Promise<void>;
}
