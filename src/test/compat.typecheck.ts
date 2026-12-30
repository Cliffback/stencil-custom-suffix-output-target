// Type-only check: the output target is assignable to Stencil's config.
import type { Config } from '@stencil/core';
import { customSuffixOutputTarget } from '../index.ts';

export const config: Config = {
  outputTargets: [
    customSuffixOutputTarget(),
    customSuffixOutputTarget({ checkTagLiterals: 'error' }),
    customSuffixOutputTarget({ checkTagLiterals: 'off' }),
  ],
};
