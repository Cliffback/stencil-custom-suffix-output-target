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
   * Warn about tag name literals in the built output that do not go
   * through `transformTag`, such as `el.tagName === 'MY-TAG'`.
   * @default true
   */
  checkTagLiterals?: boolean;
}

const SET_TAG_TRANSFORMER = 'setTagTransformer';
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
): CustomOutputTarget => ({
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
      if (options.checkTagLiterals !== false) {
        await checkTagLiterals(
          compilerCtx.fs,
          buildCtx,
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
});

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
    warn(buildCtx, formatTagLiteralWarning({ ...finding, filePath }));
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

  const suffixModule = createSuffixModule(runtimeImport, tagNames, suffix);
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

export function createSuffixModule(
  runtimeImport: RuntimeExport,
  tagNames: string[],
  suffix = '',
): string {
  const binding =
    runtimeImport.exportName === SET_TAG_TRANSFORMER
      ? SET_TAG_TRANSFORMER
      : `${runtimeImport.exportName} as ${SET_TAG_TRANSFORMER}`;
  return [
    `import { ${binding} } from ${JSON.stringify(runtimeImport.moduleSpecifier)};`,
    suffixLine(suffix),
    tagNamesLine(tagNames),
    'export const customSuffix = suffix;',
    'export const transformCustomTag = (tag) => {',
    '  if (!suffix) return tag;',
    '  const lower = String(tag).toLowerCase();',
    '  return tagNames.has(lower) ? lower + suffix : tag;',
    '};',
    'export const tagName = transformCustomTag;',
    'export const isTag = (el, tag) => !!el && el.nodeType === 1 && el.localName === transformCustomTag(String(tag).toLowerCase());',
    'if (suffix) {',
    `  ${SET_TAG_TRANSFORMER}(transformCustomTag);`,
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
