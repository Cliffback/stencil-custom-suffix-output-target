import { requireTransformTag } from './require-transform-tag.ts';

const plugin = {
  meta: { name: 'stencil-custom-suffix-output-target' },
  rules: { 'require-transform-tag': requireTransformTag },
};

export default plugin;
