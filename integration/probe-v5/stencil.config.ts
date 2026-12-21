import type { Config } from '@stencil/core';
import { customSuffixOutputTarget } from 'stencil-custom-suffix-output-target';

export const config: Config = {
  namespace: 'probe',
  compat: { additionalTagTransformers: true },
  outputTargets: [
    { type: 'standalone', dir: 'dist/a' },
    { type: 'standalone', dir: 'dist/b', minify: true },
    { type: 'standalone', dir: 'dist/ext', externalRuntime: true },
    customSuffixOutputTarget(),
  ],
  // biome-ignore lint/suspicious/noExplicitAny: v5 Config type is absent when typechecked against v4
} as any;
