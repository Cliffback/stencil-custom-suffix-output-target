import {
  createSuffixModule,
  REGISTRY_KEY,
  type RuntimeExport,
} from '../custom-suffix-output-target';
import {
  evaluateSuffixModule,
  FakeRuntime,
  resetSuffixRegistry,
} from './custom-suffix-output-target.spec-utils.ts';

const runtime: RuntimeExport = {
  moduleSpecifier: './runtime.js',
  exportName: 'c',
};
const transformTag: RuntimeExport = {
  moduleSpecifier: './runtime.js',
  exportName: 'l',
};
const libA = createSuffixModule(runtime, ['a-one', 'a-two'], '', transformTag);
const libB = createSuffixModule(runtime, ['b-one'], '', transformTag);

const registry = () =>
  (globalThis as unknown as Record<symbol, { libs: Map<string, unknown> }>)[
    Symbol.for(REGISTRY_KEY)
  ];

/**
 * A minimal module written against the frozen `@1` registry contract only, with
 * its own transform implementation: stands in for another 3.x release.
 */
function otherVersionModule(
  tags: string[],
  suffix: string,
  runtime: FakeRuntime,
): void {
  const root = globalThis as unknown as Record<
    symbol,
    {
      libs: Map<string, { tags: Map<string, string> }>;
      transform: (tag: string) => string;
    }
  >;
  const key = Symbol.for(REGISTRY_KEY);
  root[key] ??= {
    libs: new Map(),
    transform: (tag) => {
      const entry = [...root[key].libs.values()].find((lib) =>
        lib.tags.has(tag.toLowerCase()),
      );
      return entry?.tags.get(tag.toLowerCase()) ?? tag;
    },
  };
  root[key].libs.set(JSON.stringify(tags), {
    tags: new Map(tags.map((t) => [t, t + suffix])),
  });
  runtime.setTagTransformer(root[key].transform);
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('custom-suffix.js - shared runtime registry', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    resetSuffixRegistry();
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
    resetSuffixRegistry();
  });

  it.each([
    ['A then B', [libA, libB]],
    ['B then A', [libB, libA]],
  ])('suffixes the tags of both libraries when loaded %s', async (_, order) => {
    const shared = new FakeRuntime();
    for (const source of order) evaluateSuffixModule(source, '--x', shared);
    await flush();

    expect(shared.transformTag('A-ONE')).toBe('a-one--x');
    expect(shared.transformTag('a-two')).toBe('a-two--x');
    expect(shared.transformTag('b-one')).toBe('b-one--x');
    expect(shared.transformTag('div')).toBe('div');
    expect(shared.transformTag('foreignObject')).toBe('foreignObject');
    // The second library finds the shared transformer already installed, so
    // it does not trigger Stencil v4's overwrite warning.
    expect(shared.setCalls).toBe(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps the suffix of each library', () => {
    const shared = new FakeRuntime();
    evaluateSuffixModule(libA, '--a', shared);
    evaluateSuffixModule(libB, '--b', shared);

    expect(shared.transformTag('a-one')).toBe('a-one--a');
    expect(shared.transformTag('b-one')).toBe('b-one--b');
  });

  it('keeps library exports scoped to their own tags', () => {
    const shared = new FakeRuntime();
    const a = evaluateSuffixModule(libA, '--x', shared);
    evaluateSuffixModule(libB, '--x', shared);

    expect(a.tagName('b-one')).toBe('b-one');
    expect(a.isTag({ nodeType: 1, localName: 'a-one--x' }, 'A-ONE')).toBe(true);
  });

  it('lets the first library win when two register the same tag', () => {
    const shared = new FakeRuntime();
    const other = createSuffixModule(runtime, ['a-one', 'c-one'], '');
    evaluateSuffixModule(libA, '--a', shared);
    const c = evaluateSuffixModule(other, '--c', shared);

    expect(shared.transformTag('a-one')).toBe('a-one--a');
    expect(shared.transformTag('c-one')).toBe('c-one--c');
    // The losing library reports what is actually rendered.
    expect(c.tagName('A-ONE')).toBe('a-one--a');
    expect(c.isTag({ nodeType: 1, localName: 'a-one--a' }, 'a-one')).toBe(true);
    expect(c.tagName('c-one')).toBe('c-one--c');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('"a-one" is registered by two');
    expect(warn.mock.calls[0][0]).toContain('"a-one--a" is rendered');
  });

  it('loads without a console when two libraries register the same tag', async () => {
    const shared = new FakeRuntime();
    evaluateSuffixModule(libA, '--a', shared);
    const original = globalThis.console;
    delete (globalThis as { console?: Console }).console;
    try {
      expect(() =>
        evaluateSuffixModule(
          createSuffixModule(runtime, ['a-one', 'c-one'], ''),
          '--c',
          shared,
        ),
      ).not.toThrow();
      shared.setTagTransformer((tag) => tag);
      await flush();
    } finally {
      globalThis.console = original;
    }
    expect(shared.transformTag('c-one')).toBe('c-one');
  });

  it('does not warn when two libraries register the same tag with the same suffix', () => {
    const shared = new FakeRuntime();
    evaluateSuffixModule(libA, '--x', shared);
    evaluateSuffixModule(
      createSuffixModule(runtime, ['a-one', 'c-one'], ''),
      '--x',
      shared,
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it('replaces the entry of a library that registers again', async () => {
    const shared = new FakeRuntime();
    evaluateSuffixModule(libA, '--x', shared);
    evaluateSuffixModule(libB, '--x', shared);
    evaluateSuffixModule(libA, '--x', shared);
    // Same library, new suffix (e.g. a dev reload after set-custom-suffix).
    evaluateSuffixModule(libA, '--y', shared);
    await flush();

    expect(shared.transformTag('a-one')).toBe('a-one--y');
    expect(shared.transformTag('b-one')).toBe('b-one--x');
    expect(registry().libs.size).toBe(2);
    expect(shared.setCalls).toBe(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['other version first', true],
    ['this version first', false],
  ])(
    'interoperates with another release on the same registry (%s)',
    async (_, otherFirst) => {
      const shared = new FakeRuntime();
      if (otherFirst) otherVersionModule(['b-one'], '--b', shared);
      const a = evaluateSuffixModule(libA, '--a', shared);
      if (!otherFirst) otherVersionModule(['b-one'], '--b', shared);
      await flush();
      a.tagName('a-one');

      expect(shared.transformTag('a-one')).toBe('a-one--a');
      expect(shared.transformTag('b-one')).toBe('b-one--b');
      expect(shared.transformTag('div')).toBe('div');
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it('stops checking after three passing checks', async () => {
    const shared = new FakeRuntime();
    const transformTag = jest.spyOn(shared, 'transformTag');
    const a = evaluateSuffixModule(libA, '--x', shared);
    await flush();
    transformTag.mockClear();
    for (let i = 0; i < 10; i++) a.tagName('a-one');

    expect(transformTag).toHaveBeenCalledTimes(2);
  });

  it('re-checks every library once when another library registers', async () => {
    const shared = new FakeRuntime();
    const a = evaluateSuffixModule(libA, '--x', shared);
    await flush();
    for (let i = 0; i < 5; i++) a.tagName('a-one');
    shared.setTagTransformer((tag) => tag);
    a.tagName('a-one');
    expect(warn).not.toHaveBeenCalled();

    evaluateSuffixModule(libB, '--x', shared);
    shared.setTagTransformer((tag) => tag);
    await flush();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('works with separate runtimes', () => {
    const runtimeA = new FakeRuntime();
    const runtimeB = new FakeRuntime();
    evaluateSuffixModule(libA, '--x', runtimeA);
    evaluateSuffixModule(libB, '--x', runtimeB);

    expect(runtimeA.transformTag('a-one')).toBe('a-one--x');
    expect(runtimeB.transformTag('b-one')).toBe('b-one--x');
  });

  it('warns once when a foreign transformer replaces the shared one', async () => {
    const shared = new FakeRuntime();
    const a = evaluateSuffixModule(libA, '--x', shared);
    shared.setTagTransformer((tag) => tag);
    await flush();
    a.tagName('a-one');
    a.isTag({ nodeType: 1, localName: 'a-one' }, 'a-one');

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('a-one--x');
    expect(warn.mock.calls[0][0]).toContain('externalRuntime: false');
  });

  it('warns on the first call when the foreign transformer comes later', async () => {
    const shared = new FakeRuntime();
    const a = evaluateSuffixModule(libA, '--x', shared);
    await flush();
    expect(warn).not.toHaveBeenCalled();

    shared.setTagTransformer((tag) => tag);
    a.tagName('a-two');
    a.tagName('a-two');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('does not warn or install a transformer with an empty suffix', async () => {
    const shared = new FakeRuntime();
    const a = evaluateSuffixModule(libA, '', shared);
    shared.setTagTransformer((tag) => `${tag}-foreign`);
    await flush();
    a.tagName('a-one');

    expect(shared.setCalls).toBe(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('never throws when the runtime transformTag throws', async () => {
    const shared = new FakeRuntime();
    const a = evaluateSuffixModule(libA, '--x', shared);
    shared.setTagTransformer(() => {
      throw new Error('boom');
    });
    await flush();

    expect(a.tagName('a-one')).toBe('a-one--x');
    expect(warn).not.toHaveBeenCalled();
  });

  it('loads when a throwing foreign transformer is already set', () => {
    const shared = new FakeRuntime();
    shared.setTagTransformer(() => {
      throw new Error('boom');
    });
    expect(() => evaluateSuffixModule(libA, '--x', shared)).not.toThrow();
    expect(shared.transformTag('a-one')).toBe('a-one--x');
  });

  it('installs without detection when the runtime does not export transformTag', async () => {
    const inline = createSuffixModule(runtime, ['a-one'], '');
    expect(inline).not.toContain('transformTag }');
    const shared = new FakeRuntime();
    const a = evaluateSuffixModule(inline, '--x', shared);
    shared.setTagTransformer((tag) => tag);
    await flush();
    a.tagName('a-one');

    expect(warn).not.toHaveBeenCalled();
  });

  it('imports transformTag from its own module when it differs', () => {
    const source = createSuffixModule(runtime, ['a-one'], '', {
      moduleSpecifier: './other.js',
      exportName: 'transformTag',
    });
    expect(source.split('\n').slice(0, 2)).toEqual([
      'import { c as setTagTransformer } from "./runtime.js";',
      'import { transformTag } from "./other.js";',
    ]);
  });
});
