/** Shared between the output target and the `set-custom-suffix` CLI. */

/** Suffix config the target writes and the CLI overwrites. */
export const SUFFIX_JSON = 'custom-suffix.json';
/** Suffix module the target writes into every output dir. */
export const SUFFIX_JS = 'custom-suffix.js';
/** Directory the CLI searches when a package has no explicit one. */
export const DEFAULT_DIST_DIR = 'dist';
/** Prefix the CLI puts in front of the user's suffix value. */
export const SUFFIX_PREFIX = '--';
/**
 * Allowed `--set` value: lowercase letters, digits, underscores and single
 * inner hyphens. `_` is valid in custom element names (PCENChar) and in CSS
 * identifiers; `.` and uppercase stay rejected (`.` would break CSS selectors,
 * uppercase is invalid in custom element names).
 * The CLI adds `--` itself, so a leading `-` is rejected.
 */
export const SUFFIX_VALUE_PATTERN = /^[a-z0-9_]+(?:-[a-z0-9_]+)*$/;
/**
 * The line in `custom-suffix.js` that lists the library's tag names. The CLI
 * parses it back, so the target and the CLI must agree on it.
 */
export const tagNamesLine = (tagNames: readonly string[]): string =>
  `const tagNames = new Set(${JSON.stringify(tagNames)});`;
export const TAG_NAMES_PATTERN = /const tagNames = new Set\((\[[^\]]*\])\);/;
/**
 * The line in `custom-suffix.js` that holds the suffix. The target writes it
 * with an empty suffix and the CLI rewrites it in place. The value is always a
 * JSON string literal of a validated suffix (no quotes or backslashes).
 */
export const SUFFIX_LINE_COMMENT = '// set by set-custom-suffix';
export const suffixLine = (suffix: string): string =>
  `const suffix = ${JSON.stringify(suffix)}; ${SUFFIX_LINE_COMMENT}`;
export const SUFFIX_LINE_PATTERN =
  /^const suffix = "(?<value>[a-z0-9_-]*)"; \/\/ set by set-custom-suffix$/m;
/**
 * The JSON import of `custom-suffix.js` files built by 3.0.0. The CLI leaves
 * those modules alone, since they read the suffix from `custom-suffix.json`.
 */
export const LEGACY_JSON_IMPORT_PATTERN =
  /^import suffix from "[^"\n]*custom-suffix\.json" with \{ type: "json" \};$/m;
