import path from 'node:path';
import { SUFFIX_JSON } from './constants.ts';
import type { ConfigLike, OutputTargetLike } from './stencil-types.ts';

const outputTargets = ['standalone', 'dist-custom-elements'];
const typesOutputTarget = 'types';
const relativePath = '../';
const componentTypesFile = 'components.d.ts';
const fallbackTypesDir = 'types';

function outputDirsOfType(
  stencilConfig: ConfigLike,
  types: readonly string[],
): string[] {
  return (stencilConfig.outputTargets ?? []).flatMap(
    (target: OutputTargetLike) =>
      types.includes(String(target.type)) && typeof target.dir === 'string'
        ? [target.dir]
        : [],
  );
}

export interface SuffixPaths {
  /** `standalone` / `dist-custom-elements` dirs, each gets a suffix module. */
  outputDirs: string[];
  /** Shared `custom-suffix.json`, in the parent of the first output dir. */
  configPath: string;
  /** `components.d.ts` of the `types` target (or `<parent>/types`). */
  typesPath: string;
}

export function getSuffixPaths(stencilConfig: ConfigLike): SuffixPaths {
  const outputDirs = outputDirsOfType(stencilConfig, outputTargets);
  const primaryDir = outputDirs[0] ?? '';
  const typesDir =
    outputDirsOfType(stencilConfig, [typesOutputTarget])[0] ??
    path.join(primaryDir, relativePath, fallbackTypesDir);
  return {
    outputDirs,
    configPath: path.join(primaryDir, relativePath, SUFFIX_JSON),
    typesPath: path.join(typesDir, componentTypesFile),
  };
}
