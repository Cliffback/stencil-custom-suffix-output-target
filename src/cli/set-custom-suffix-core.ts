import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import yargs from 'yargs';
import {
  DEFAULT_DIST_DIR,
  LEGACY_JSON_IMPORT_PATTERN,
  SUFFIX_JS,
  SUFFIX_JSON,
  SUFFIX_LINE_PATTERN,
  SUFFIX_PREFIX,
  SUFFIX_VALUE_PATTERN,
  suffixLine,
  TAG_NAMES_PATTERN,
} from '../constants.ts';

export interface CliOptions {
  set: string;
  target?: string;
  targetDir?: string;
  angular?: string;
  angularDir?: string;
}

/** Thrown for user-facing failures; the bin prints the message and exits 1. */
export class CliError extends Error {}

export function parseArgs(argv: readonly string[]): CliOptions {
  const args = yargs([...argv])
    .scriptName('set-custom-suffix')
    .usage(
      'Usage: $0 --set <value> (--target <package> | --target-dir <path>) [--angular <package> | --angular-dir <path>]',
    )
    .option('set', {
      alias: 's',
      type: 'string',
      demandOption: true,
      description:
        'The suffix, without leading dashes (`--set app` gives tags like my-button--app)',
    })
    .option('target', {
      alias: 't',
      type: 'string',
      description: 'Target library package name',
    })
    .option('target-dir', {
      type: 'string',
      description:
        'Path to the target library package directory, e.g. a `pnpm patch` edit dir',
    })
    .option('angular', {
      alias: 'a',
      type: 'string',
      description: 'Angular component wrapper package name',
    })
    .option('angular-dir', {
      type: 'string',
      description: 'Path to the angular component wrapper package directory',
    })
    .conflicts('target', 'target-dir')
    .conflicts('angular', 'angular-dir')
    .check((args) => {
      if (!args.target && !args.targetDir) {
        throw new Error('One of --target or --target-dir is required');
      }
      return true;
    })
    .strict()
    .help()
    .fail((msg, err) => {
      throw new CliError(msg || err?.message);
    })
    .parseSync();
  return {
    set: String(args.set),
    target: args.target,
    targetDir: args.targetDir,
    angular: args.angular,
    angularDir: args.angularDir,
  };
}

/** Validates a `--set` value and returns the full suffix (`--<value>`). */
export function toSuffix(value: string): string {
  if (!SUFFIX_VALUE_PATTERN.test(value)) {
    const hint = value.startsWith('-')
      ? ` Leave out the leading "-": the CLI adds "${SUFFIX_PREFIX}" itself.`
      : '';
    throw new CliError(
      `Invalid suffix ${JSON.stringify(value)}: use lowercase letters, digits and underscores, optionally separated by single hyphens (e.g. "app", "my-app" or "my_app").${hint}`,
    );
  }
  return `${SUFFIX_PREFIX}${value}`;
}

// Angular selectors are compiled statically into the wrapper, so they are
// patched as text.

// Stores the original tag next to a patched selector, so a re-run with another
// suffix starts from the original tag instead of producing `tag--a--b`.
const ORIGINAL_TAG_COMMENT = 'original-tag: ';

const escapeRegex = (s: string): string =>
  s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Positions where Angular puts a component selector:
// - `selector: 'my-button'` (ɵsetClassMetadata / ɵɵngDeclareComponent)
// - `selectors: [['my-button']]` (ɵɵdefineComponent)
// - `ɵɵComponentDeclaration<MyButton, "my-button", ...>` (proxies.d.ts)
const SELECTOR_PREFIXES = [
  String.raw`\bselector\s*:\s*`,
  String.raw`\bselectors\s*:\s*\[\s*\[\s*`,
  String.raw`ɵɵComponentDeclaration<[^,]+,\s*`,
];

// Quote characters of a selector literal. The patch pattern and the leftover
// check use the same set, so a backtick selector is patched, not reported.
const QUOTES = `"'\``;

/** Reads this library's tag names from the contents of `custom-suffix.js` files. */
export function parseTagNames(sources: readonly string[]): string[] {
  const tags = new Set<string>();
  for (const src of sources) {
    const match = TAG_NAMES_PATTERN.exec(src);
    if (match) {
      for (const tag of JSON.parse(match[1]) as string[]) tags.add(tag);
    }
  }
  return [...tags];
}

/**
 * Rewrites the suffix literal of a `custom-suffix.js` module. Returns
 * `undefined` for a 3.0.0 module that imports `custom-suffix.json` (that file
 * carries the suffix), and throws for a module in neither format.
 */
export function setModuleSuffix(
  src: string,
  suffix: string,
  filePath: string,
): string | undefined {
  if (SUFFIX_LINE_PATTERN.test(src)) {
    return src.replace(SUFFIX_LINE_PATTERN, () => suffixLine(suffix));
  }
  if (LEGACY_JSON_IMPORT_PATTERN.test(src)) return undefined;
  throw new CliError(
    `${filePath} has no suffix line. Rebuild the library with customSuffixOutputTarget.`,
  );
}

const ORIGINAL_TAG_MARKER = new RegExp(
  String.raw`^\/\*${ORIGINAL_TAG_COMMENT}["'][^"'*]*["']\*\/$`,
);

/**
 * Returns the [start, end) ranges of comments in `src`, except the
 * original-tag markers of a previous run. Uses the TypeScript parser, so `//`
 * or `/*` inside strings, template literals and regexes is not a comment.
 */
export function commentRanges(
  src: string,
  fileName = 'file.js',
): [number, number][] {
  const kind = fileName.endsWith('.d.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const sf = ts.createSourceFile(
    fileName,
    src,
    ts.ScriptTarget.Latest,
    false,
    kind,
  );
  const seen = new Set<number>();
  const ranges: [number, number][] = [];
  const add = (list: readonly ts.CommentRange[] | undefined) => {
    for (const r of list ?? []) {
      if (seen.has(r.pos)) continue;
      seen.add(r.pos);
      if (ORIGINAL_TAG_MARKER.test(src.slice(r.pos, r.end))) continue;
      ranges.push([r.pos, r.end]);
    }
  };
  const visit = (node: ts.Node) => {
    add(ts.getLeadingCommentRanges(src, node.pos));
    add(ts.getTrailingCommentRanges(src, node.end));
    node.getChildren(sf).forEach(visit);
  };
  visit(sf);
  return ranges.sort((a, b) => a[0] - b[0]);
}

const inRanges = (pos: number, ranges: readonly [number, number][]) =>
  ranges.some(([start, end]) => pos >= start && pos < end);

/** Replaces comments (not original-tag markers) with spaces. */
function blankComments(src: string, fileName?: string): string {
  let out = '';
  let last = 0;
  for (const [start, end] of commentRanges(src, fileName)) {
    out +=
      src.slice(last, start) + src.slice(start, end).replace(/[^\n]/g, ' ');
    last = end;
  }
  return out + src.slice(last);
}

export interface PatchResult {
  out: string;
  patched: number;
  unpatched: string[];
}

/**
 * Suffixes the selectors of `tags` in `src`. Idempotent for the same suffix,
 * and a changed suffix replaces the previous one.
 */
export function patchAngularSelectors(
  src: string,
  tags: readonly string[],
  suffix: string,
  fileName?: string,
): PatchResult {
  if (tags.length === 0) return { out: src, patched: 0, unpatched: [] };
  const tagAlt = tags.map(escapeRegex).join('|');
  // A quoted selector, optionally followed by the original-tag comment of a
  // previous run: 'my-button--x'/*original-tag: 'my-button'*/
  const literal = String.raw`(?<q>[${QUOTES}])(?<value>[^${QUOTES}\[\]]+)\k<q>(?<comment>\/\*${ORIGINAL_TAG_COMMENT}(?<q2>["'])(?<original>${tagAlt})\k<q2>\*\/)?`;
  const re = new RegExp(
    `(?<prefix>${SELECTOR_PREFIXES.join('|')})${literal}`,
    'g',
  );
  let patched = 0;
  const comments = commentRanges(src, fileName);
  const out = src.replace(re, (...args) => {
    const groups = args.at(-1) as Record<string, string | undefined>;
    const offset = args.at(-3) as number;
    const original = groups.comment ? groups.original : groups.value;
    if (
      original === undefined ||
      !tags.includes(original) ||
      inRanges(offset, comments)
    ) {
      return args[0] as string;
    }
    patched++;
    return `${groups.prefix}'${original}${suffix}'/*${ORIGINAL_TAG_COMMENT}'${original}'*/`;
  });
  return {
    out,
    patched,
    unpatched: findUnpatchedSelectors(out, tags, fileName),
  };
}

/**
 * Lists own tags still present as a bare string literal (not inside a
 * comment or an original-tag marker), i.e. selectors the patterns above did
 * not reach.
 */
export function findUnpatchedSelectors(
  src: string,
  tags: readonly string[],
  fileName?: string,
): string[] {
  const withoutComments = blankComments(src, fileName).replace(
    new RegExp(String.raw`\/\*${ORIGINAL_TAG_COMMENT}[^*]*\*\/`, 'g'),
    '',
  );
  return tags.filter((tag) =>
    new RegExp(String.raw`([${QUOTES}])${escapeRegex(tag)}\1`).test(
      withoutComments,
    ),
  );
}

/**
 * Finds files named `names` under `root`, skipping `node_modules` and dot
 * directories. Output dirs can be nested anywhere (`dist/x/y`, `www/build`).
 */
export function findFiles(root: string, names: readonly string[]): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) {
          walk(full);
        }
      } else if (entry.isFile() && names.includes(entry.name)) {
        found.push(full);
      }
    }
  };
  walk(root);
  return found.sort();
}

// Package managers such as pnpm and bun hardlink node_modules files to a global store
// shared by every project on the machine. Writing to a temp file and renaming it over the
// original replaces the link instead of editing the shared inode.
function writeFileUnlinked(filePath: string, content: string): void {
  const tempPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, content, 'utf8');
  fs.renameSync(tempPath, filePath);
}

export interface CliEnv {
  /** Resolves a package name to its directory. */
  resolvePackageDir: (packageName: string) => string;
  log: (message: string) => void;
}

interface FileWrite {
  filePath: string;
  content: string;
}

function packageDir(
  env: CliEnv,
  name: string | undefined,
  dir: string | undefined,
): string {
  const resolved = dir
    ? path.resolve(dir)
    : env.resolvePackageDir(String(name));
  if (!fs.existsSync(resolved)) {
    throw new CliError(`Package directory not found: ${resolved}`);
  }
  return resolved;
}

function planAngular(
  angularDir: string,
  tags: readonly string[],
  suffix: string,
): FileWrite[] {
  const distDir = path.join(angularDir, DEFAULT_DIST_DIR);
  if (!fs.existsSync(distDir)) {
    throw new CliError(`Dist folder not found: ${distDir}`);
  }
  const files = fs
    .readdirSync(distDir, { withFileTypes: true })
    .filter((d) => d.isFile() && /^fesm.*\.js$/i.test(d.name))
    .map((d) => path.join(distDir, d.name));
  const proxies = path.join(distDir, 'directives', 'proxies.d.ts');
  if (fs.existsSync(proxies)) files.push(proxies);
  if (files.length === 0) {
    throw new CliError(`No files matched in ${distDir}.`);
  }

  let totalPatched = 0;
  const failures: string[] = [];
  const writes = files.map((filePath) => {
    const result = patchAngularSelectors(
      fs.readFileSync(filePath, 'utf8'),
      tags,
      suffix,
      path.basename(filePath),
    );
    totalPatched += result.patched;
    for (const tag of result.unpatched) failures.push(`${filePath}: ${tag}`);
    return { filePath, content: result.out };
  });
  if (totalPatched === 0) {
    throw new CliError(
      `No Angular selectors for ${tags.join(', ')} found in ${files.join(', ')}.`,
    );
  }
  if (failures.length > 0) {
    throw new CliError(
      `Some Angular selectors could not be patched:\n  ${failures.join('\n  ')}`,
    );
  }
  return writes;
}

/**
 * Validates every input and computes every change first, then writes. On any
 * error nothing is written, so the library and its Angular wrapper never end
 * up with different suffixes.
 */
export function run(options: CliOptions, env: CliEnv): void {
  const suffix = toSuffix(options.set);
  const target = options.target ?? options.targetDir;
  const targetDir = packageDir(env, options.target, options.targetDir);

  const found = findFiles(targetDir, [SUFFIX_JSON, SUFFIX_JS]);
  const configs = found.filter((f) => path.basename(f) === SUFFIX_JSON);
  if (configs.length === 0) {
    throw new CliError(
      `No ${SUFFIX_JSON} found under ${targetDir}. Build the library with customSuffixOutputTarget first.`,
    );
  }
  const modules = found.filter((f) => path.basename(f) === SUFFIX_JS);
  // custom-suffix.json is still written for 3.0.0 modules that import it and
  // for consumers that read it.
  const writes: FileWrite[] = configs.map((filePath) => ({
    filePath,
    content: JSON.stringify(suffix, null, 2),
  }));
  for (const filePath of modules) {
    const content = setModuleSuffix(
      fs.readFileSync(filePath, 'utf8'),
      suffix,
      filePath,
    );
    if (content !== undefined) writes.push({ filePath, content });
  }
  const libraryWrites = writes.length;

  const angular = options.angular || options.angularDir;
  if (angular) {
    const tags = parseTagNames(modules.map((f) => fs.readFileSync(f, 'utf8')));
    if (tags.length === 0) {
      throw new CliError(
        `No tag names found in ${targetDir}/**/${SUFFIX_JS}. Build the library with customSuffixOutputTarget first.`,
      );
    }
    writes.push(
      ...planAngular(
        packageDir(env, options.angular, options.angularDir),
        tags,
        suffix,
      ),
    );
  }

  // All checks have passed at this point. The writes themselves are not
  // atomic as a group: a disk error partway through leaves earlier files
  // already changed.
  for (const { filePath, content } of writes) {
    writeFileUnlinked(filePath, content);
  }

  env.log(
    `custom-suffix config updated successfully for "${target}"\n` +
      `new suffix set: "${suffix}"\n` +
      `files written to:\n  ${writes
        .slice(0, libraryWrites)
        .map((w) => w.filePath)
        .join('\n  ')}`,
  );
  if (angular) {
    const angularFiles = writes.slice(libraryWrites).map((w) => w.filePath);
    env.log(
      `\nAngular wrapper patched successfully for "${angular}"\n` +
        `Files patched:\n  ${angularFiles.join('\n  ')}\n`,
    );
  }
}
