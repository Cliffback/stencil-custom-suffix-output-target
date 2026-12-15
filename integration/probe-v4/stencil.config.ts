import type { Config } from '@stencil/core';
import { customSuffixOutputTarget } from 'stencil-custom-suffix-output-target';

export const config: Config = {
  namespace: 'probe',
  extras: { additionalTagTransformers: true },
  outputTargets: [
    { type: 'dist-custom-elements', dir: 'dist/ext', externalRuntime: true },
    { type: 'dist-custom-elements', dir: 'dist/inl', externalRuntime: false },
    {
      type: 'dist-custom-elements',
      dir: 'dist/single',
      externalRuntime: false,
      customElementsExportBehavior: 'single-export-module',
    },
    {
      type: 'dist-custom-elements',
      dir: 'dist/auto',
      customElementsExportBehavior: 'auto-define-custom-elements',
    },
    customSuffixOutputTarget(),
  ],
};
