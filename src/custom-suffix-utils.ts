import path from 'node:path';
import type { ConfigLike, OutputTargetLike } from './stencil-types.ts';

export const outputTargets = ['standalone', 'dist-custom-elements'];
export const typesOutputTarget = 'types';
export const relativePath = '../';
export const fileName = 'custom-suffix.json';
export const suffixModuleFileName = 'custom-suffix.js';
export const componentTypesFile = 'components.d.ts';
export const fallbackTypesDir = 'types';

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

export class CustomSuffixHelper {
  constructor(stencilConfig: ConfigLike) {
    this.outputDirs = outputDirsOfType(stencilConfig, outputTargets);
    const primaryDir = this.outputDirs[0] ?? '';
    this.configPath = path.join(primaryDir, relativePath, fileName);

    const typesDir =
      outputDirsOfType(stencilConfig, [typesOutputTarget])[0] ??
      path.join(primaryDir, relativePath, fallbackTypesDir);
    this.typesPath = path.join(typesDir, componentTypesFile);
  }
  outputDirs: string[];
  configPath: string;
  typesPath: string;
}
