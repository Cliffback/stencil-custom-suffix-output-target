#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';

const argv = yargs(hideBin(process.argv))
  .usage(
    'Usage: $0 --set <value> (--target <package> | --target-dir <path>) [--angular <package> | --angular-dir <path>]',
  )
  .option('set', {
    alias: 's',
    type: 'string',
    demandOption: true,
    description: 'The suffix to add to the config',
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
  .parseSync();

const suffix = `--${String(argv.set)}`;

function getPackageDir(packageName) {
  const pkgJsonUrl = import.meta.resolve(`${packageName}/package.json`);
  return path.dirname(fileURLToPath(new URL(pkgJsonUrl)));
}

function resolveDistDir(packageName, packageDir) {
  const baseDir = packageDir
    ? path.resolve(packageDir)
    : getPackageDir(packageName);
  return path.join(baseDir, 'dist');
}

// Package managers such as pnpm and bun hardlink node_modules files to a global store
// shared by every project on the machine. Writing to a temp file and renaming it over the
// original replaces the link instead of editing the shared inode.
function writeFileUnlinked(filePath, content) {
  const tempPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, content, 'utf8');
  fs.renameSync(tempPath, filePath);
}

const target = argv.target ?? argv.targetDir;
const targetDistDir = resolveDistDir(argv.target, argv.targetDir);
if (!fs.existsSync(targetDistDir)) {
  throw new Error(`Dist folder not found: ${targetDistDir}`);
}

const configFilePath = path.join(targetDistDir, 'custom-suffix.json');
writeFileUnlinked(configFilePath, JSON.stringify(suffix, null, 2));
console.log(
  `custom-suffix config updated successfully for "${target}"\n` +
    `new suffix set: "${suffix}"\n` +
    `file written to: ${configFilePath}`,
);

const angular = argv.angular || argv.angularDir;
if (!angular) {
  process.exit(0);
}

const angularDistDir = resolveDistDir(argv.angular, argv.angularDir);

// Angular selectors are compiled statically into the wrapper, so they are
// patched as text. The helpers below are pure so they can be tested and ported.

// Stores the original tag next to a patched selector, so a re-run with another
// suffix starts from the original tag instead of producing `tag--a--b`.
const ORIGINAL_TAG_COMMENT = 'original-tag: ';

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Positions where Angular puts a component selector:
// - `selector: 'my-button'` (ɵsetClassMetadata / ɵɵngDeclareComponent)
// - `selectors: [['my-button']]` (ɵɵdefineComponent)
// - `ɵɵComponentDeclaration<MyButton, "my-button", ...>` (proxies.d.ts)
const SELECTOR_PREFIXES = [
  String.raw`\bselector\s*:\s*`,
  String.raw`\bselectors\s*:\s*\[\s*\[\s*`,
  String.raw`ɵɵComponentDeclaration<[^,]+,\s*`,
];

/**
 * Reads this library's tag names from every `custom-suffix.js` the output
 * target wrote (`const tagNames = new Set([...]);`).
 * @param {string[]} sources contents of the custom-suffix.js files
 * @returns {string[]}
 */
export function parseTagNames(sources) {
  const tags = new Set();
  for (const src of sources) {
    const match = /const tagNames = new Set\((\[[^\]]*\])\);/.exec(src);
    if (match) {
      for (const tag of JSON.parse(match[1])) tags.add(tag);
    }
  }
  return [...tags];
}

/**
 * Suffixes the selectors of `tags` in `src`. Idempotent for the same suffix,
 * and a changed suffix replaces the previous one.
 * @param {string} src file content
 * @param {string[]} tags this library's (unsuffixed) tag names
 * @param {string} suffix e.g. `--app`
 * @returns {{ out: string, patched: number, unpatched: string[] }}
 */
export function patchAngularSelectors(src, tags, suffix) {
  if (tags.length === 0) return { out: src, patched: 0, unpatched: [] };
  const tagAlt = tags.map(escapeRegex).join('|');
  // A quoted selector, optionally followed by the original-tag comment of a
  // previous run: 'my-button--x'/*original-tag: 'my-button'*/
  const literal = String.raw`(?<q>["'])(?<value>[^"'\[\]]+)\k<q>(?<comment>\/\*${ORIGINAL_TAG_COMMENT}(?<q2>["'])(?<original>${tagAlt})\k<q2>\*\/)?`;
  const re = new RegExp(
    `(?<prefix>${SELECTOR_PREFIXES.join('|')})${literal}`,
    'g',
  );
  let patched = 0;
  const out = src.replace(re, (...args) => {
    const { prefix, value, comment, original: commented } = args.at(-1);
    const original = comment ? commented : value;
    if (!tags.includes(original)) return args[0];
    patched++;
    return `${prefix}'${original}${suffix}'/*${ORIGINAL_TAG_COMMENT}'${original}'*/`;
  });
  return { out, patched, unpatched: findUnpatchedSelectors(out, tags) };
}

/**
 * Lists own tags still present as a bare string literal (not inside an
 * original-tag comment), i.e. selectors the patterns above did not reach.
 * @param {string} src
 * @param {string[]} tags
 * @returns {string[]}
 */
export function findUnpatchedSelectors(src, tags) {
  const withoutComments = src.replace(
    new RegExp(String.raw`\/\*${ORIGINAL_TAG_COMMENT}[^*]*\*\/`, 'g'),
    '',
  );
  return tags.filter((tag) =>
    new RegExp(String.raw`(["'\x60])${escapeRegex(tag)}\1`).test(
      withoutComments,
    ),
  );
}

function findFiles(dir, name) {
  return fs
    .readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((d) => d.isFile() && d.name === name)
    .map((d) => path.join(d.parentPath ?? d.path, d.name));
}

const tags = parseTagNames(
  findFiles(targetDistDir, 'custom-suffix.js').map((f) =>
    fs.readFileSync(f, 'utf8'),
  ),
);
if (tags.length === 0) {
  console.error(
    `No tag names found in ${targetDistDir}/**/custom-suffix.js. Build the library with customSuffixOutputTarget first.`,
  );
  process.exit(1);
}

const dirEntries = fs.readdirSync(angularDistDir, { withFileTypes: true });
const fesmFiles = dirEntries
  .filter((d) => d.isFile() && /^fesm.*\.js$/i.test(d.name))
  .map((d) => d.name);

const proxiesPath = path.join(angularDistDir, 'directives', 'proxies.d.ts');
const extraFiles = fs.existsSync(proxiesPath)
  ? ['directives/proxies.d.ts']
  : [];

const filesToPatch = [...fesmFiles, ...extraFiles];

if (filesToPatch.length === 0) {
  console.error(`No files matched in ${angularDistDir}.`);
  process.exit(1);
}

let totalPatched = 0;
const failures = [];
const results = filesToPatch.map((f) => {
  const filePath = path.join(angularDistDir, f);
  const result = patchAngularSelectors(
    fs.readFileSync(filePath, 'utf8'),
    tags,
    suffix,
  );
  totalPatched += result.patched;
  for (const tag of result.unpatched) failures.push(`${filePath}: ${tag}`);
  return { filePath, ...result };
});

if (totalPatched === 0 || failures.length > 0) {
  console.error(
    totalPatched === 0
      ? `No Angular selectors for ${tags.join(', ')} found in ${filesToPatch.join(', ')} (${angularDistDir}).`
      : `Some Angular selectors could not be patched:\n  ${failures.join('\n  ')}`,
  );
  console.error('No files were changed.');
  process.exit(1);
}

for (const { filePath, out } of results) writeFileUnlinked(filePath, out);

console.log(`\nAngular wrapper patched successfully for "${angular}"`);
console.log(`Files patched: ${filesToPatch.join(', ')}\n`);
