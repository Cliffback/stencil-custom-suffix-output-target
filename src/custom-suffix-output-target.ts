import path from 'node:path';
import ts from 'typescript';
import {
  SUFFIX_JS,
  SUFFIX_LINE_PATTERN,
  SUFFIX_PREFIX,
  SUFFIX_VALUE_PATTERN,
  suffixLine,
  tagNamesLine,
} from './constants.ts';
import { getSuffixPaths } from './custom-suffix-utils.ts';
import type {
  BuildCtxLike,
  CompilerFsLike as CompilerFs,
  ConfigLike,
  CustomOutputTarget,
} from './stencil-types.ts';
import {
  findUntransformedTagLiterals,
  formatTagLiteralWarning,
  type ScannedFile,
} from './tag-literal-check.ts';

export interface CustomSuffixOutputTargetOptions {
  /**
   * Check the built output for tag name literals that do not go through
   * `transformTag`, such as `el.tagName === 'MY-TAG'`.
   * - `'warn'`: report build warnings.
   * - `'error'`: report build errors, so `stencil build` fails (use in CI).
   * - `'off'`: skip the check.
   *
   * `true` and `false` are deprecated aliases of `'warn'` and `'off'`.
   * @default 'warn'
   */
  checkTagLiterals?: CheckTagLiteralsMode | boolean;
}

export type CheckTagLiteralsMode = 'warn' | 'error' | 'off';

const CHECK_TAG_LITERALS_MODES: readonly CheckTagLiteralsMode[] = [
  'warn',
  'error',
  'off',
];

function isCheckTagLiteralsMode(value: unknown): value is CheckTagLiteralsMode {
  return CHECK_TAG_LITERALS_MODES.some((mode) => mode === value);
}

/** Normalizes `checkTagLiterals`; throws on an unknown value. */
export function resolveCheckTagLiterals(value: unknown): CheckTagLiteralsMode {
  if (value === undefined || value === true) return 'warn';
  if (value === false) return 'off';
  if (isCheckTagLiteralsMode(value)) return value;
  throw new Error(
    `[${HEADER}] Invalid checkTagLiterals option ${JSON.stringify(value)}. Expected 'warn', 'error' or 'off'.`,
  );
}

const SET_TAG_TRANSFORMER = 'setTagTransformer';
const TRANSFORM_TAG = 'transformTag';
/** The v4 external runtime, which exports `transformTag` but index.js does not re-export it. */
const V4_CLIENT = '@stencil/core/internal/client';
/**
 * `Symbol.for` key of the registry shared by every library built with this
 * plugin. FROZEN CONTRACT: never bump it. Libraries on different keys would
 * each install their own transformer, and the last one would override the
 * others again (F18). The registry shape (documented in the generated module)
 * is append-only: add optional fields, never rename or change existing ones.
 */
export const REGISTRY_KEY = 'stencil-custom-suffix-output-target/registry@1';
const INDEX_FILE = 'index.js';
const LOADER_FILE = 'loader.js';

const HEADER = 'custom-suffix-output-target';

/** Whether Stencil keeps the tag transformer (v5 `compat`, v4 `extras`). */
export function isTagTransformEnabled(config: ConfigLike): boolean {
  // `compat` wins whenever it sets the flag (even to false); otherwise
  // fall back to `extras`. Any truthy value (e.g. 'prod') counts as enabled.
  return Boolean(
    config.compat?.additionalTagTransformers ??
      config.extras?.additionalTagTransformers,
  );
}

function warn(buildCtx: BuildCtxLike, messageText: string): void {
  report(buildCtx, 'warn', messageText);
}

function report(
  buildCtx: BuildCtxLike,
  level: 'warn' | 'error' | 'info',
  messageText: string,
): void {
  buildCtx.diagnostics.push({
    level,
    type: 'build',
    header: HEADER,
    messageText,
    lines: [],
  });
}

const createTarget = (
  options: CustomSuffixOutputTargetOptions = {},
): CustomOutputTarget => {
  const checkMode = resolveCheckTagLiterals(options.checkTagLiterals);
  return {
    type: 'custom',
    name: HEADER,
    // Stencil v5 defaults custom targets to `skipInDev: true`. Without this
    // module dev builds can't be suffixed at all. v4 ignores the flag.
    skipInDev: false,
    generator: async (config, compilerCtx, buildCtx) => {
      if (config.extras?.tagNameTransform) {
        warn(
          buildCtx,
          '`extras.tagNameTransform` is superseded by `additionalTagTransformers` and this output target since 3.0. Remove `extras.tagNameTransform`.',
        );
      }

      if (!isTagTransformEnabled(config)) {
        warn(
          buildCtx,
          '`additionalTagTransformers` is not enabled, so tag names will not be suffixed. Set `compat.additionalTagTransformers` (Stencil v5) or `extras.additionalTagTransformers` (Stencil v4).',
        );
        return;
      }

      // Stencil v4 skips dist-custom-elements in `--dev` builds unless `--esm`
      // is passed (`buildDist = !devMode || buildEs5`), so there is nothing to
      // suffix. v5 has no `buildDist` and builds standalone output in dev.
      if (config.buildDist === false) {
        report(
          buildCtx,
          'info',
          "dist-custom-elements isn't built (buildDist is false), so nothing was suffixed. For dev builds, run `stencil build --dev --esm` or set `buildDist: true`.",
        );
        return;
      }

      const { outputDirs, configPath, typesPath } = getSuffixPaths(config);
      const tagNames = buildCtx.components.map((cmp) => cmp.tagName);

      const suffix = isPublishBuild(config)
        ? ''
        : await readExistingSuffix(compilerCtx.fs, buildCtx, outputDirs);

      let missingExport = false;
      for (const outputDir of outputDirs) {
        const result = await writeSuffixModule(
          compilerCtx.fs,
          buildCtx,
          outputDir,
          tagNames,
          suffix,
        );
        if (result === 'missing-export') missingExport = true;
        if (checkMode !== 'off') {
          await checkTagLiterals(
            compilerCtx.fs,
            buildCtx,
            checkMode,
            outputDir,
            tagNames,
            config.rootDir,
          );
        }
      }
      // The build is broken without setTagTransformer, so do not write
      // shared output that would suggest it succeeded.
      if (missingExport) return;

      await transformComponentTypes(compilerCtx.fs, typesPath, tagNames);

      // Kept for backwards compatibility within 3.x: the CLI finds packages by
      // it, and consumers may read it. The modules no longer import it.
      await compilerCtx.fs.writeFile(configPath, JSON.stringify(suffix));
      buildCtx.debug('Generated custom suffix config file');
    },
  };
};

/**
 * A build that may be published: neither `--dev` nor `--watch`. Stencil uses
 * the same test (e.g. for its package.json checks). Such builds always ship
 * an empty suffix, so a suffix set while developing can't leak into a
 * package, even when the output target has `empty: false`.
 */
export function isPublishBuild(config: ConfigLike): boolean {
  return !config.devMode && !config.watch;
}

/** Whether `suffix` is a value the CLI could have written. */
function isValidSuffix(suffix: string): boolean {
  return (
    suffix === '' ||
    (suffix.startsWith(SUFFIX_PREFIX) &&
      SUFFIX_VALUE_PATTERN.test(suffix.slice(SUFFIX_PREFIX.length)))
  );
}

/**
 * Reads the suffix a developer set with the CLI from the existing
 * `custom-suffix.js` files, so dev and watch rebuilds keep it. Reads from
 * disk, because the CLI writes there while Stencil's in-memory cache still
 * holds the module of the previous build. Missing files give `''`. A file
 * without a valid suffix line, or dirs that disagree, give `''` and a warning.
 */
async function readExistingSuffix(
  fs: CompilerFs,
  buildCtx: BuildCtxLike,
  outputDirs: readonly string[],
): Promise<string> {
  const found = new Set<string>();
  for (const outputDir of outputDirs) {
    const filePath = path.join(outputDir, SUFFIX_JS);
    const content = await fs
      .readFile(filePath, { useCache: false })
      .catch(() => undefined);
    if (typeof content !== 'string') continue;
    const value = SUFFIX_LINE_PATTERN.exec(content)?.groups?.value;
    if (value === undefined || !isValidSuffix(value)) {
      warn(
        buildCtx,
        `${filePath} has no valid suffix line, so the suffix was reset to "". This is expected once after upgrading from 3.0.0; run set-custom-suffix again.`,
      );
      return '';
    }
    found.add(value);
  }
  if (found.size > 1) {
    warn(
      buildCtx,
      `The custom-suffix.js files have different suffixes (${[...found].map((v) => JSON.stringify(v)).join(', ')}), so they are reset to an empty suffix.`,
    );
    return '';
  }
  return [...found][0] ?? '';
}

/** Files Stencil generates that legitimately hold raw tag names. */
const UNSCANNED_FILES = new Set([SUFFIX_JS, LOADER_FILE]);

/**
 * Lists the files of `outputDir`. Stencil's fs `readdir` reads the disk by
 * default; files of the current build may still be in memory only, so both
 * are merged. Without `readdir`, falls back to the known entry files.
 */
async function listFiles(
  fs: CompilerFs,
  outputDir: string,
  tagNames: string[],
): Promise<string[]> {
  const { readdir } = fs;
  if (!readdir) {
    return [INDEX_FILE, ...tagNames.map((tag) => `${tag}.js`)].map((file) =>
      path.join(outputDir, file),
    );
  }
  const listings = await Promise.all(
    [{}, { inMemoryOnly: true }].map((opts) =>
      readdir.call(fs, outputDir, opts).catch(() => []),
    ),
  );
  const filePaths = new Set<string>();
  for (const item of listings.flat()) {
    if (item.isFile) filePaths.add(path.normalize(item.absPath));
  }
  return [...filePaths].sort();
}

async function checkTagLiterals(
  fs: CompilerFs,
  buildCtx: BuildCtxLike,
  level: 'warn' | 'error',
  outputDir: string,
  tagNames: string[],
  rootDir: string | undefined,
): Promise<void> {
  const filePaths = await listFiles(fs, outputDir, tagNames);

  const files: ScannedFile[] = [];
  for (const filePath of filePaths) {
    const name = path.basename(filePath);
    if (!name.endsWith('.js') || UNSCANNED_FILES.has(name)) continue;
    const content = await readOptional(fs, filePath);
    if (content !== undefined) files.push({ filePath, content });
  }

  for (const finding of findUntransformedTagLiterals(files, tagNames)) {
    const filePath = rootDir
      ? path.relative(rootDir, finding.filePath)
      : finding.filePath;
    report(buildCtx, level, formatTagLiteralWarning({ ...finding, filePath }));
  }
}

/**
 * Writes a module that registers a Stencil tag transformer appending the
 * runtime suffix, and imports it from every entry so it runs before any
 * component is defined or rendered.
 */
async function writeSuffixModule(
  fs: CompilerFs,
  buildCtx: BuildCtxLike,
  outputDir: string,
  tagNames: string[],
  suffix: string,
): Promise<'missing-export' | undefined> {
  const indexPath = path.join(outputDir, INDEX_FILE);
  const indexContent = await readOptional(fs, indexPath);
  if (indexContent === undefined) {
    warn(buildCtx, `${indexPath} was not found, so it is not suffixed.`);
    return undefined;
  }

  const runtimeImport = findRuntimeExport(indexContent, SET_TAG_TRANSFORMER);
  if (runtimeImport === undefined) {
    report(
      buildCtx,
      'error',
      `\`${SET_TAG_TRANSFORMER}\` is not exported from ${indexPath}. On Stencil v4 add \`export { ${SET_TAG_TRANSFORMER} } from '@stencil/core';\` to src/index.ts.`,
    );
    return 'missing-export';
  }

  const transformTagImport =
    findRuntimeExport(indexContent, TRANSFORM_TAG) ??
    (runtimeImport.moduleSpecifier === V4_CLIENT
      ? { moduleSpecifier: V4_CLIENT, exportName: TRANSFORM_TAG }
      : undefined);
  const suffixModule = createSuffixModule(
    runtimeImport,
    tagNames,
    suffix,
    transformTagImport,
  );
  await fs.writeFile(path.join(outputDir, SUFFIX_JS), suffixModule);
  await fs.writeFile(
    path.join(outputDir, SUFFIX_JS.replace(/\.js$/, '.d.ts')),
    suffixModuleTypes,
  );

  // When the runtime is declared inline in index.js, the suffix module
  // imports from index.js, so prepending it there would create a cycle.
  // The v5 standalone `loader.js` starts itself and transforms every tag,
  // so it must import the suffix module first.
  const entryFiles = [
    ...(runtimeImport.inline ? [] : [INDEX_FILE]),
    LOADER_FILE,
    ...tagNames.map((tag) => `${tag}.js`),
  ];
  for (const entryFile of entryFiles) {
    await prependSuffixImport(fs, path.join(outputDir, entryFile));
  }
  return undefined;
}

/**
 * Builds `custom-suffix.js`. Libraries built with this plugin can share one
 * Stencil runtime, which keeps only the last transformer set. So each module
 * registers its tags in a global registry and installs one shared transformer
 * that knows the tags of every registered library. If the runtime exports
 * `transformTag`, the module also warns once when a foreign transformer has
 * replaced the shared one.
 *
 * The suffix and tag-name lines must stay byte-compatible with
 * `SUFFIX_LINE_PATTERN` and `TAG_NAMES_PATTERN`, which the CLI parses.
 */
export function createSuffixModule(
  runtimeImport: RuntimeExport,
  tagNames: string[],
  suffix = '',
  transformTagImport?: RuntimeExport,
): string {
  const as = (exportName: string, local: string) =>
    exportName === local ? local : `${exportName} as ${local}`;
  const bindings = new Map([
    [
      runtimeImport.moduleSpecifier,
      [as(runtimeImport.exportName, SET_TAG_TRANSFORMER)],
    ],
  ]);
  if (transformTagImport) {
    const binding = as(transformTagImport.exportName, TRANSFORM_TAG);
    const existing = bindings.get(transformTagImport.moduleSpecifier);
    if (existing) existing.push(binding);
    else bindings.set(transformTagImport.moduleSpecifier, [binding]);
  }
  const imports = [...bindings].map(
    ([specifier, names]) =>
      `import { ${names.join(', ')} } from ${JSON.stringify(specifier)};`,
  );
  return [
    ...imports,
    suffixLine(suffix),
    tagNamesLine(tagNames),
    'export const customSuffix = suffix;',
    'export const transformCustomTag = (tag) => {',
    '  if (!suffix) return tag;',
    '  check();',
    '  const lower = String(tag).toLowerCase();',
    '  // Resolved through the registry, so a tag another library registered first',
    '  // gives what is actually rendered.',
    '  return tagNames.has(lower) ? registry.transform(lower) : tag;',
    '};',
    'export const tagName = transformCustomTag;',
    'export const isTag = (el, tag) => !!el && el.nodeType === 1 && el.localName === transformCustomTag(String(tag).toLowerCase());',
    '// Libraries built with this plugin may share one runtime, which keeps only the last',
    '// transformer set. They share this registry and all install its transformer.',
    '// Frozen contract shared by every 3.x library. Only add optional fields; never',
    '// change these or the key, or libraries split up and override each other again:',
    '//   libs: Map<id, { tags: Map<tag, suffixedTag>, check?: (force) => void }>',
    '//     id is the JSON tag list: a reload replaces its entry, another version of',
    '//     a library with a different tag list is a separate entry.',
    '//   transform: (tag) => string, a pure lookup over libs (first entry with the',
    '//     lowercase tag wins, unknown tags unchanged), so any version behaves the same.',
    `const key = Symbol.for(${JSON.stringify(REGISTRY_KEY)});`,
    'const root = typeof globalThis === "object" ? globalThis : self;',
    'const registry = root[key] || (root[key] = { libs: new Map(), transform: (tag) => {',
    '  const lower = String(tag).toLowerCase();',
    '  for (const lib of root[key].libs.values()) if (lib.tags.has(lower)) return lib.tags.get(lower);',
    '  return tag;',
    '} });',
    'const probe = [...tagNames][0];',
    transformTagImport
      ? `const runtimeTransform = () => { try { return ${TRANSFORM_TAG}(probe); } catch (e) {} };`
      : 'const runtimeTransform = () => undefined;',
    '// Detects a foreign transformer. Bounded: stops after one warning or three passing',
    '// checks; every new registration re-runs it once (force).',
    'let warned = false;',
    'let passes = 0;',
    'function check(force) {',
    '  try {',
    '    if (warned || !suffix || !probe || (!force && passes >= 3)) return;',
    '    const actual = runtimeTransform();',
    '    if (actual === undefined || actual === registry.transform(probe)) { passes++; return; }',
    '    warned = true;',
    '    console.warn("[custom-suffix] Another tag transformer replaced the one for \\"" + probe + suffix + "\\" in a shared Stencil runtime, so the tags of this library are not suffixed. Build it with externalRuntime: false to give it its own runtime.");',
    '  } catch (e) {}',
    '}',
    'if (suffix && probe) {',
    '  const id = JSON.stringify([...tagNames]);',
    '  const tags = new Map([...tagNames].map((t) => [t, t + suffix]));',
    '  for (const [other, lib] of registry.libs) {',
    '    const dup = other !== id && [...tagNames].find((t) => lib.tags.has(t) && lib.tags.get(t) !== tags.get(t));',
    '    try { if (dup) console.warn("[custom-suffix] \\"" + dup + "\\" is registered by two libraries with different suffixes. The first one wins: \\"" + lib.tags.get(dup) + "\\" is rendered and returned by tagName() and isTag() of both."); } catch (e) {}',
    '  }',
    '  registry.libs.set(id, { tags, check });',
    '  // Skip if another plugin library already installed the shared transformer (v4 warns on every call).',
    `  if (runtimeTransform() !== registry.transform(probe)) ${SET_TAG_TRANSFORMER}(registry.transform);`,
    '  Promise.resolve().then(() => { for (const lib of registry.libs.values()) if (lib.check) lib.check(true); });',
    '}',
    '',
  ].join('\n');
}

/** Types for the generated suffix module. */
export const suffixModuleTypes = [
  '/** The runtime tag suffix set by `set-custom-suffix`, or an empty string. */',
  'export declare const customSuffix: string;',
  '/** Appends the runtime suffix to tag names of this library (matched case-insensitively, returned lowercase); other tags are returned unchanged. */',
  'export declare const transformCustomTag: (tag: string) => string;',
  '/** Alias of `transformCustomTag`: the tag name as defined at runtime, e.g. for `matches`. */',
  'export declare const tagName: (tag: string) => string;',
  '/**',
  ' * Whether `el` is an element of this (possibly suffixed) tag. Use instead of',
  " * `el.tagName === 'MY-TAG'`. `tag` is the unsuffixed name, in any case.",
  ' */',
  'export declare const isTag: (el: unknown, tag: string) => el is Element;',
  '',
].join('\n');

async function prependSuffixImport(
  fs: CompilerFs,
  filePath: string,
): Promise<void> {
  const content = await readOptional(fs, filePath);
  if (content === undefined) return;

  const suffixImport = `import "./${SUFFIX_JS}";`;
  // A banner or "use strict" may precede an earlier import.
  if (content.split('\n').some((line) => line.trim() === suffixImport)) {
    return;
  }

  await fs.writeFile(filePath, `${suffixImport}\n${content}`);
}

export interface RuntimeExport {
  moduleSpecifier: string;
  exportName: string;
  /** The runtime is declared in index.js itself (v4, externalRuntime: false). */
  inline?: boolean;
}

/**
 * Resolves where `publicName` comes from in the generated `index.js`.
 * Handles:
 * - v5: `import { f as x } from "./chunk.js"; export { x as publicName };`
 * - v4: `export { c as publicName } from "spec";`
 * - v4 inline runtime: `function x() {}; export { x as publicName };`,
 *   resolved to `./index.js` itself.
 * Works on minified output, where runtime export names are mangled.
 */
export function findRuntimeExport(
  indexContent: string,
  publicName: string,
): RuntimeExport | undefined {
  const sourceFile = ts.createSourceFile(
    INDEX_FILE,
    indexContent,
    ts.ScriptTarget.Latest,
  );

  for (const statement of sourceFile.statements) {
    if (
      !ts.isExportDeclaration(statement) ||
      statement.isTypeOnly ||
      !statement.exportClause ||
      !ts.isNamedExports(statement.exportClause)
    ) {
      continue;
    }

    for (const specifier of statement.exportClause.elements) {
      if (specifier.name.text !== publicName) continue;
      const localName = (specifier.propertyName ?? specifier.name).text;

      if (statement.moduleSpecifier !== undefined) {
        if (!ts.isStringLiteral(statement.moduleSpecifier)) return undefined;
        return {
          moduleSpecifier: statement.moduleSpecifier.text,
          exportName: localName,
        };
      }

      return (
        findImportOfLocal(sourceFile, localName) ?? {
          moduleSpecifier: `./${INDEX_FILE}`,
          exportName: publicName,
          inline: true,
        }
      );
    }
  }
  return undefined;
}

function findImportOfLocal(
  sourceFile: ts.SourceFile,
  localName: string,
): RuntimeExport | undefined {
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;

    const namedBindings = statement.importClause?.namedBindings;
    if (!namedBindings || !ts.isNamedImports(namedBindings)) continue;

    for (const specifier of namedBindings.elements) {
      if (specifier.name.text !== localName) continue;
      return {
        moduleSpecifier: statement.moduleSpecifier.text,
        exportName: (specifier.propertyName ?? specifier.name).text,
      };
    }
  }
  return undefined;
}

async function transformComponentTypes(
  fs: CompilerFs,
  typesPath: string,
  tagNames: string[],
): Promise<void> {
  const componentTypes = await readOptional(fs, typesPath);
  if (!componentTypes) return;

  const transformed = transformDtsInterfaces(
    typesPath,
    componentTypes,
    tagNames,
  );
  if (transformed !== componentTypes) {
    await fs.writeFile(typesPath, transformed);
  }
}

/**
 * Transform .d.ts interfaces so that string-literal keys matching a known Stencil tag
 * are extended by template-literal index signatures as well.
 *
 * So instead of just:
 *   "stn-button": HTMLStnButtonElement;
 * we also get:
 *   [key: `stn-button--${string}`]: HTMLStnButtonElement;
 *
 * Works across all interfaces in the file. Keeps the original RHS type intact.
 */
function transformDtsInterfaces(
  fileName: string,
  content: string,
  tagNames: string[],
): string {
  const sourceFile = ts.createSourceFile(
    fileName,
    content,
    ts.ScriptTarget.Latest,
    /*setParentNodes*/ true,
    ts.ScriptKind.TS,
  );

  const transformer: ts.TransformerFactory<ts.SourceFile> =
    (context) => (root) => {
      const visit: ts.Visitor = (node) => {
        if (ts.isInterfaceDeclaration(node)) {
          return ts.factory.updateInterfaceDeclaration(
            node,
            node.modifiers,
            node.name,
            node.typeParameters,
            node.heritageClauses,
            addSuffixIndexSignatures(node.members, tagNames),
          );
        }
        return ts.visitEachChild(node, visit, context);
      };

      return ts.visitNode(root, visit, ts.isSourceFile);
    };

  const result = ts.transform(sourceFile, [transformer]);
  try {
    const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
    return printer.printFile(result.transformed[0]);
  } finally {
    result.dispose?.();
  }
}

function addSuffixIndexSignatures(
  members: ts.NodeArray<ts.TypeElement>,
  tagNames: string[],
): ts.TypeElement[] {
  const existingIndexKeys = new Set(
    members.flatMap((member) => {
      const head = suffixIndexSignatureHead(member);
      return head === undefined ? [] : [head];
    }),
  );

  return members.flatMap((member) => {
    if (
      !ts.isPropertySignature(member) ||
      !ts.isStringLiteral(member.name) ||
      !tagNames.includes(member.name.text) ||
      existingIndexKeys.has(`${member.name.text}--`)
    ) {
      return [member];
    }

    const type =
      member.type ?? ts.factory.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);
    return [member, createSuffixIndexSignature(member.name.text, type)];
  });
}

function suffixIndexSignatureHead(member: ts.TypeElement): string | undefined {
  if (!ts.isIndexSignatureDeclaration(member)) return undefined;

  const type = member.parameters[0]?.type;
  if (!type || !ts.isTemplateLiteralTypeNode(type)) return undefined;

  const [span] = type.templateSpans;
  const isStringSuffix =
    type.templateSpans.length === 1 &&
    span.type.kind === ts.SyntaxKind.StringKeyword &&
    span.literal.text === '';
  return isStringSuffix ? type.head.text : undefined;
}

function createSuffixIndexSignature(
  tag: string,
  type: ts.TypeNode,
): ts.IndexSignatureDeclaration {
  const parameter = ts.factory.createParameterDeclaration(
    undefined,
    undefined,
    ts.factory.createIdentifier('key'),
    undefined,
    ts.factory.createTemplateLiteralType(
      ts.factory.createTemplateHead(`${tag}--`),
      [
        ts.factory.createTemplateLiteralTypeSpan(
          ts.factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword),
          ts.factory.createTemplateTail(''),
        ),
      ],
    ),
    undefined,
  );
  return ts.factory.createIndexSignature(undefined, [parameter], type);
}

async function readOptional(
  fs: CompilerFs,
  filePath: string,
): Promise<string | undefined> {
  return fs.readFile(filePath).catch(() => undefined);
}

export const target = (
  options?: CustomSuffixOutputTargetOptions,
): CustomOutputTarget => createTarget(options);

export function customSuffixOutputTarget(
  options?: CustomSuffixOutputTargetOptions,
): CustomOutputTarget {
  return target(options);
}
