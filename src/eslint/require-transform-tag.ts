/**
 * ESLint / oxlint rule: require-transform-tag
 *
 * The output target applies the tag suffix at runtime through Stencil's `setTagTransformer`. Stencil only rewrites
 * tag names in h()/JSX, bare `document.createElement(...)`, bare `customElements.get|define|whenDefined(...)` and
 * plain string-literal selectors in `querySelector|querySelectorAll|closest(...)`. Every other hand-written tag name
 * must go through `transformTag()` from `@stencil/core`:
 *
 *   el.tagName === 'MY-X'                -> el.tagName === transformTag('my-x').toUpperCase()   (also nodeName;
 *                                           a lowercase literal never matches and is reported without a fix)
 *   el.localName === 'my-x'              -> el.localName === transformTag('my-x')
 *   switch (el.tagName) { case 'MY-X' }  -> case transformTag('my-x').toUpperCase()
 *   el.matches('my-x')                   -> el.matches(transformTag('my-x'))
 *   helper('my-x') / helper(e, ['MY-X']) for configured helpers
 *
 * Tag names built at runtime (`` `my-${x}` ``, `'my-' + x`) in those positions are reported without a fix.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Rule, Scope, SourceCode } from 'eslint';
import type {
  CallExpression,
  Comment,
  Expression,
  Identifier,
  ImportDeclaration,
  MemberExpression,
  Node,
  Program,
  SpreadElement,
} from 'estree';

type ArgumentNode = Expression | SpreadElement;

export interface RequireTransformTagOptions {
  /** Case-insensitive tag prefixes, e.g. `'my-'`. */
  prefix?: string | string[];
  /** Path to Stencil's `components.d.ts`, resolved from the lint working directory. */
  componentsDts?: string;
  /** Functions whose string (or string array) arguments are tag names. */
  helpers?: string[];
}

const PLAIN_TAG = /^[a-z][a-z0-9]*-[a-z0-9-]*$/i;
const LEADING_TAG = /^[a-z][a-z0-9-]*/i;
const NAME_PROPERTIES = new Set(['tagName', 'nodeName', 'localName']);
const UPPERCASE_PROPERTIES = new Set(['tagName', 'nodeName']);
const COMPARISON_OPERATORS = new Set(['===', '!==', '==', '!=']);
/** Selector methods Stencil never rewrites. */
const SELECTOR_METHODS = new Set(['matches', 'webkitMatchesSelector']);
/** Selector methods Stencil rewrites for plain string literals only. */
const LITERAL_ONLY_SELECTOR_METHODS = new Set([
  'querySelector',
  'querySelectorAll',
  'closest',
]);
/** Methods Stencil only rewrites when called on the bare `document` / `customElements` globals. */
const GLOBAL_ONLY_METHODS = new Map([
  ['createElement', 'document'],
  ['get', 'customElements'],
  ['define', 'customElements'],
  ['whenDefined', 'customElements'],
]);
const STENCIL_CORE = '@stencil/core';
const DISABLE_NEXT_LINE = /^\s*(?:eslint|oxlint)-disable-next-line\b/;
const TRANSFORM_TAG = 'transformTag';

const tagListCache = new Map<string, { mtimeMs: number; tags: Set<string> }>();

const TAG_MAP_START =
  /interface\s+HTMLElementTagNameMap\s*(?:extends[^{]*)?\{/g;
const QUOTED_KEY = /^(["'])([^"']+)\1\s*:/;

/** End index of a quoted string starting at `start`, or of a comment; `start` itself when it starts neither. */
function skipTrivia(source: string, start: number): number {
  const char = source[start];
  if (char === '"' || char === "'" || char === '`') {
    let i = start + 1;
    while (i < source.length && source[i] !== char)
      i += source[i] === '\\' ? 2 : 1;
    return i + 1;
  }
  if (source.startsWith('//', start)) {
    const end = source.indexOf('\n', start);
    return end === -1 ? source.length : end;
  }
  if (source.startsWith('/*', start)) {
    const end = source.indexOf('*/', start + 2);
    return end === -1 ? source.length : end + 2;
  }
  return start;
}

/** Collects the quoted top-level keys of the interface body that starts after the `{` at `open`. */
function collectKeys(source: string, open: number, tags: Set<string>): void {
  let depth = 1;
  let i = open + 1;
  while (i < source.length && depth > 0) {
    const char = source[i];
    if (depth === 1 && (char === '"' || char === "'")) {
      const key = source.slice(i).match(QUOTED_KEY);
      if (key) tags.add(key[2].toLowerCase());
    }
    const skipped = skipTrivia(source, i);
    if (skipped !== i) {
      i = skipped;
      continue;
    }
    if (char === '{') depth++;
    if (char === '}') depth--;
    i++;
  }
}

function parseTagList(source: string): Set<string> {
  const tags = new Set<string>();
  for (const match of source.matchAll(TAG_MAP_START))
    collectKeys(source, match.index + match[0].length - 1, tags);
  return tags;
}

/**
 * Reads the quoted keys of `interface HTMLElementTagNameMap` blocks. Returns null when the file is missing.
 * Cached per absolute path and re-parsed when the file's mtime changes (long-running lint servers).
 */
export function readTagList(file: string): Set<string> | null {
  const key = path.resolve(file);
  let mtimeMs: number;
  try {
    mtimeMs = fs.statSync(key).mtimeMs;
  } catch {
    tagListCache.delete(key);
    return null;
  }
  const cached = tagListCache.get(key);
  if (cached && cached.mtimeMs === mtimeMs) return cached.tags;
  const tags = parseTagList(fs.readFileSync(key, 'utf8'));
  tagListCache.set(key, { mtimeMs, tags });
  return tags;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readOptions(raw: unknown): RequireTransformTagOptions {
  if (!isRecord(raw)) return {};
  const options: RequireTransformTagOptions = {};
  if (typeof raw.prefix === 'string') options.prefix = raw.prefix;
  if (Array.isArray(raw.prefix))
    options.prefix = raw.prefix.filter((p) => typeof p === 'string');
  if (typeof raw.componentsDts === 'string')
    options.componentsDts = raw.componentsDts;
  if (Array.isArray(raw.helpers))
    options.helpers = raw.helpers.filter((h) => typeof h === 'string');
  return options;
}

function toArray(value: string | string[] | undefined): string[] {
  if (value === undefined) return [];
  return (Array.isArray(value) ? value : [value])
    .map((p) => p.toLowerCase())
    .filter((p) => p.length > 0);
}

/** `my-x` -> `my-`, used to derive dynamic-name prefixes from the tag list. */
function prefixesFromTags(tags: Set<string>): string[] {
  const prefixes = new Set<string>();
  for (const tag of tags) {
    const dash = tag.indexOf('-');
    if (dash > 0) prefixes.add(tag.slice(0, dash + 1));
  }
  return [...prefixes];
}

function unwrapChain(node: Node): Node {
  return node.type === 'ChainExpression' ? node.expression : node;
}

function propertyName(member: MemberExpression): string | null {
  if (member.property.type === 'Identifier' && !member.computed)
    return member.property.name;
  if (
    member.property.type === 'Literal' &&
    typeof member.property.value === 'string'
  )
    return member.property.value;
  return null;
}

function tagNameProperty(node: Node): string | null {
  const member = unwrapChain(node);
  if (member.type !== 'MemberExpression') return null;
  const name = propertyName(member);
  return name && NAME_PROPERTIES.has(name) ? name : null;
}

/** String value of a string literal or expression-less template literal. */
function plainStringValue(node: Node): string | null {
  if (node.type === 'Literal' && typeof node.value === 'string')
    return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    const cooked = node.quasis[0].value.cooked;
    return typeof cooked === 'string' ? cooked : null;
  }
  return null;
}

/** Static leading text of a runtime-built string (template with expressions or `+` concatenation). */
function dynamicLeadingText(node: Node): string | null {
  if (node.type === 'TemplateLiteral' && node.expressions.length > 0)
    return node.quasis[0].value.cooked ?? null;
  if (node.type !== 'BinaryExpression' || node.operator !== '+') return null;
  if (node.left.type === 'PrivateIdentifier') return null;
  const plain = plainStringValue(node.left);
  if (plain !== null) return plain;
  return dynamicLeadingText(node.left);
}

function calleeName(callee: Node): string | null {
  const target = unwrapChain(callee);
  if (target.type === 'Identifier') return target.name;
  if (target.type === 'MemberExpression') return propertyName(target);
  return null;
}

/** Registry methods flagged on any receiver other than the bare `customElements` global. `get` is excluded: `Map#get` is too common. */
const REGISTRY_WRITE_METHODS = new Set(['define', 'whenDefined']);

const REGISTRY_NAME = /registry/i;

function receiverName(object: Node): string | null {
  if (object.type === 'Identifier') return object.name;
  if (object.type === 'MemberExpression') return propertyName(object);
  return null;
}

/** `registry`, `this.myRegistry`, `window.customElements`: receivers that look like a custom element registry. */
function looksLikeRegistry(object: Node): boolean {
  const name = receiverName(object);
  return (
    name !== null && (name === 'customElements' || REGISTRY_NAME.test(name))
  );
}

function isUncoveredGlobalCall(
  callee: MemberExpression,
  method: string,
  isKnownTagArgument: boolean,
): boolean {
  const owner = GLOBAL_ONLY_METHODS.get(method);
  if (!owner) return false;
  const object = unwrapChain(callee.object);
  if (REGISTRY_WRITE_METHODS.has(method)) {
    if (object.type === 'Identifier' && object.name === owner) return false;
    return isKnownTagArgument || looksLikeRegistry(object);
  }
  if (object.type === 'Identifier')
    return object.name !== owner && owner === 'document';
  if (owner === 'document') return true;
  return object.type === 'MemberExpression' && propertyName(object) === owner;
}

function isTypeOnly(node: object): boolean {
  return 'importKind' in node && node.importKind === 'type';
}

function isValueStencilImport(statement: Node): statement is ImportDeclaration {
  return (
    statement.type === 'ImportDeclaration' &&
    statement.source.value === STENCIL_CORE &&
    !isTypeOnly(statement)
  );
}

/** Local names under which `transformTag` from `@stencil/core` is in scope. */
interface StencilBindings {
  /** `import { transformTag } / { transformTag as tt }` */
  named: string | null;
  /** `import * as S` */
  namespace: string | null;
}

function importedName(specifier: ImportDeclaration['specifiers'][number]) {
  if (specifier.type !== 'ImportSpecifier') return null;
  return specifier.imported.type === 'Identifier'
    ? specifier.imported.name
    : specifier.imported.value;
}

function stencilBindings(program: Program): StencilBindings {
  const bindings: StencilBindings = { named: null, namespace: null };
  for (const statement of program.body) {
    if (!isValueStencilImport(statement)) continue;
    for (const specifier of statement.specifiers) {
      if (isTypeOnly(specifier)) continue;
      if (specifier.type === 'ImportNamespaceSpecifier')
        bindings.namespace ??= specifier.local.name;
      if (importedName(specifier) === TRANSFORM_TAG)
        bindings.named ??= specifier.local.name;
    }
  }
  return bindings;
}

function transformTagCallee(bindings: StencilBindings): string | null {
  if (bindings.named) return bindings.named;
  if (bindings.namespace) return `${bindings.namespace}.${TRANSFORM_TAG}`;
  return null;
}

function isDirective(statement: Node): boolean {
  return (
    statement.type === 'ExpressionStatement' &&
    'directive' in statement &&
    typeof statement.directive === 'string'
  );
}

const LICENSE_COMMENT = /^!|@license\b/;
const BLANK_LINE_AFTER = /^[^\S\n]*\n[^\S\n]*(?:\n|$)/;

/**
 * A file-top block comment: a license (`/*!`, `@license`) or a block comment followed by a blank line.
 * A block comment directly above the first statement (its JSDoc) stays attached to it; line comments may be
 * directives for the next line.
 */
function isHeaderComment(comment: Comment, sourceCode: SourceCode): boolean {
  if (comment.type !== 'Block' || DISABLE_NEXT_LINE.test(comment.value))
    return false;
  if (LICENSE_COMMENT.test(comment.value)) return true;
  const end = comment.range?.[1];
  return end !== undefined && BLANK_LINE_AFTER.test(sourceCode.text.slice(end));
}

/** End of the leading block comments before the first statement, or undefined when there are none. */
function headerCommentEnd(
  program: Program,
  sourceCode: SourceCode,
): number | undefined {
  const [first] = program.body;
  if (!first) return undefined;
  let end: number | undefined;
  for (const comment of sourceCode.getCommentsBefore(first)) {
    if (!isHeaderComment(comment, sourceCode)) break;
    end = comment.range?.[1];
  }
  return end;
}

function newImportFix(
  program: Program,
  sourceCode: SourceCode,
  fixer: Rule.RuleFixer,
): Rule.Fix {
  const statement = `import { ${TRANSFORM_TAG} } from '${STENCIL_CORE}';`;
  const lastImport = program.body
    .filter((s) => s.type === 'ImportDeclaration')
    .pop();
  if (lastImport) return fixer.insertTextAfter(lastImport, `\n${statement}`);
  const firstNonDirective = program.body.findIndex((s) => !isDirective(s));
  const prologueLength =
    firstNonDirective === -1 ? program.body.length : firstNonDirective;
  const lastDirective = program.body[prologueLength - 1];
  if (lastDirective)
    return fixer.insertTextAfter(lastDirective, `\n${statement}`);
  const headerEnd = headerCommentEnd(program, sourceCode);
  if (headerEnd !== undefined)
    return fixer.insertTextAfterRange([headerEnd, headerEnd], `\n${statement}`);
  return fixer.insertTextBeforeRange([0, 0], `${statement}\n\n`);
}

function addImportFix(
  program: Program,
  sourceCode: SourceCode,
  fixer: Rule.RuleFixer,
): Rule.Fix {
  const valueImport = program.body
    .filter(isValueStencilImport)
    .find((statement) =>
      statement.specifiers.some((s) => s.type === 'ImportSpecifier'),
    );
  if (!valueImport) return newImportFix(program, sourceCode, fixer);
  const named = valueImport.specifiers.filter(
    (s) => s.type === 'ImportSpecifier',
  );
  return fixer.insertTextAfter(named[named.length - 1], `, ${TRANSFORM_TAG}`);
}

function findVariable(
  scope: Scope.Scope | null,
  name: string,
): Scope.Variable | null {
  for (let current = scope; current; current = current.upper) {
    const variable = current.set.get(name);
    if (variable) return variable;
  }
  return null;
}

/** True only for an all-uppercase literal (`'MY-X'`); mixed case (`'My-X'`) is treated as lowercase. */
function isUpperCase(value: string): boolean {
  return value === value.toUpperCase() && value !== value.toLowerCase();
}

export const requireTransformTag: Rule.RuleModule = {
  meta: {
    type: 'problem',
    fixable: 'code',
    docs: {
      description:
        'Require transformTag() for hand-written custom element tag names that Stencil does not rewrite.',
      recommended: false,
    },
    schema: [
      {
        type: 'object',
        properties: {
          prefix: {
            anyOf: [
              { type: 'string', minLength: 1 },
              {
                type: 'array',
                items: { type: 'string', minLength: 1 },
                minItems: 1,
              },
            ],
          },
          componentsDts: { type: 'string', minLength: 1 },
          helpers: { type: 'array', items: { type: 'string' } },
        },
        anyOf: [{ required: ['prefix'] }, { required: ['componentsDts'] }],
        additionalProperties: false,
      },
    ],
    messages: {
      neverMatches:
        "{{property}} is uppercase for HTML elements, so comparing it with '{{tag}}' never matches. Compare with {{replacement}} instead.",
      comparison:
        "Compare {{property}} with {{replacement}}, not '{{tag}}'. Stencil does not add the tag suffix to hand-written comparisons.",
      selector:
        "Wrap '{{tag}}' in transformTag() when calling {{method}}(). Stencil does not add the tag suffix here.",
      helper:
        "Wrap '{{tag}}' in transformTag() when passing it to {{method}}(). Stencil does not add the tag suffix here.",
      dynamic:
        "Tag name built at runtime from '{{prefix}}…' is used in {{place}} without transformTag(). Stencil does not add the tag suffix here; wrap the full tag name in transformTag().",
      config:
        'require-transform-tag is not configured: {{reason}}. Set the `prefix` option, or `componentsDts` pointing at an existing components.d.ts.',
    },
  },

  create(context) {
    const options = readOptions(context.options[0]);
    const prefixes = toArray(options.prefix);
    const helpers = new Set(options.helpers ?? []);
    const program = context.sourceCode.ast;
    const cwd = context.cwd ?? process.cwd();

    let tags: Set<string> | null = null;
    let configError: string | null = null;
    if (options.componentsDts) {
      const file = path.resolve(cwd, options.componentsDts);
      tags = readTagList(file);
      if (!tags && prefixes.length === 0)
        configError = `componentsDts file '${file}' was not found and no prefix fallback is set`;
    } else if (prefixes.length === 0) {
      configError = 'neither `prefix` nor `componentsDts` is set';
    }
    if (configError) {
      const reason = configError;
      return {
        Program(node) {
          context.report({ node, messageId: 'config', data: { reason } });
        },
      };
    }

    const dynamicPrefixes =
      prefixes.length > 0 ? prefixes : tags ? prefixesFromTags(tags) : [];

    function isOurTag(value: string): boolean {
      const leading = value.match(LEADING_TAG)?.[0]?.toLowerCase();
      if (!leading) return false;
      if (tags) return tags.has(leading);
      return prefixes.some((prefix) => leading.startsWith(prefix));
    }

    /** True when the argument is a literal listed in componentsDts. */
    function isKnownTag(argument: Node): boolean {
      const value = plainStringValue(argument);
      return value !== null && tags !== null && tags.has(value.toLowerCase());
    }

    function matchingDynamicPrefix(node: Node): string | null {
      const lead = dynamicLeadingText(node)?.toLowerCase();
      if (lead === undefined) return null;
      return dynamicPrefixes.find((prefix) => lead.startsWith(prefix)) ?? null;
    }

    const sourceCode = context.sourceCode;
    const bindings = stencilBindings(program);
    const existingCallee = transformTagCallee(bindings);

    /** True when the identifier `transformTag` would be emitted as resolves to the right binding at `node`. */
    function calleeResolves(node: Node): boolean {
      const scope = sourceCode.getScope(node);
      if (!existingCallee) return findVariable(scope, TRANSFORM_TAG) === null;
      const local = bindings.named ?? bindings.namespace;
      if (local === null) return false;
      const variable = findVariable(scope, local);
      return (
        variable?.defs.some((def) => def.type === 'ImportBinding') ?? false
      );
    }

    function replacementFor(tag: string, uppercase: boolean): string {
      const call = `${existingCallee ?? TRANSFORM_TAG}('${tag.toLowerCase()}')`;
      return uppercase ? `${call}.toUpperCase()` : call;
    }

    // Every fix carries the import, so a suppressed or dropped first fix never leaves the others without it.
    // ESLint merges each report's fixes and defers overlapping ones to its next pass; oxlint applies the first.
    function reportLiteral(
      node: Node,
      tag: string,
      uppercase: boolean,
      messageId: string,
      data: Record<string, string>,
    ) {
      const canFix = PLAIN_TAG.test(tag) && calleeResolves(node);
      const replacement = replacementFor(tag, uppercase);
      context.report({
        node,
        messageId,
        data: { tag, replacement, ...data },
        fix: canFix
          ? (fixer) => {
              const fix = fixer.replaceText(node, replacement);
              if (existingCallee) return fix;
              return [addImportFix(program, sourceCode, fixer), fix];
            }
          : null,
      });
    }

    /** Reports a dynamic tag name. Returns true when it did. */
    function reportDynamic(node: Node, place: string): boolean {
      const prefix = matchingDynamicPrefix(node);
      if (!prefix) return false;
      context.report({ node, messageId: 'dynamic', data: { prefix, place } });
      return true;
    }

    function checkComparison(property: string, node: Node) {
      if (reportDynamic(node, `a ${property} comparison`)) return;
      const tag = plainStringValue(node);
      if (tag === null || !isOurTag(tag)) return;
      const uppercase = UPPERCASE_PROPERTIES.has(property);
      if (uppercase && !isUpperCase(tag)) {
        const replacement = replacementFor(tag, true);
        context.report({
          node,
          messageId: 'neverMatches',
          data: { tag, property, replacement },
        });
        return;
      }
      reportLiteral(node, tag, uppercase, 'comparison', { property });
    }

    function checkHelperArgument(argument: ArgumentNode, method: string) {
      if (argument.type === 'ArrayExpression') {
        for (const element of argument.elements)
          if (element) checkHelperArgument(element, method);
        return;
      }
      if (reportDynamic(argument, `${method}()`)) return;
      const tag = plainStringValue(argument);
      if (tag === null || !isOurTag(tag)) return;
      reportLiteral(argument, tag, isUpperCase(tag), 'helper', { method });
    }

    function checkSelectorArgument(
      argument: ArgumentNode,
      method: string,
      literalsCovered: boolean,
    ) {
      if (reportDynamic(argument, `${method}()`)) return;
      if (literalsCovered) return;
      const tag = plainStringValue(argument);
      if (tag === null || !isOurTag(tag)) return;
      reportLiteral(argument, tag, false, 'selector', { method });
    }

    function isStencilImport(id: Identifier, local: string | null): boolean {
      if (local === null || id.name !== local) return false;
      const variable = findVariable(sourceCode.getScope(id), id.name);
      return (
        variable?.defs.some((def) => def.type === 'ImportBinding') ?? false
      );
    }

    /** True for calls that resolve to the imported transformTag (named, aliased or namespace member). */
    function isTransformTagCall(node: CallExpression): boolean {
      const callee = unwrapChain(node.callee);
      if (callee.type === 'Identifier')
        return isStencilImport(callee, bindings.named);
      if (callee.type !== 'MemberExpression') return false;
      const object = unwrapChain(callee.object);
      return (
        propertyName(callee) === TRANSFORM_TAG &&
        object.type === 'Identifier' &&
        isStencilImport(object, bindings.namespace)
      );
    }

    function checkCall(node: CallExpression) {
      const method = calleeName(node.callee);
      const [first] = node.arguments;
      if (!method || !first) return;
      if (helpers.has(method)) {
        for (const argument of node.arguments)
          checkHelperArgument(argument, method);
        return;
      }
      const callee = unwrapChain(node.callee);
      if (callee.type !== 'MemberExpression') return;
      if (LITERAL_ONLY_SELECTOR_METHODS.has(method)) {
        checkSelectorArgument(first, method, true);
        return;
      }
      if (
        SELECTOR_METHODS.has(method) ||
        isUncoveredGlobalCall(callee, method, isKnownTag(first))
      )
        checkSelectorArgument(first, method, false);
    }

    return {
      BinaryExpression(node) {
        if (!COMPARISON_OPERATORS.has(node.operator)) return;
        const leftProperty = tagNameProperty(node.left);
        if (leftProperty) checkComparison(leftProperty, node.right);
        const rightProperty = tagNameProperty(node.right);
        if (rightProperty) checkComparison(rightProperty, node.left);
      },

      SwitchStatement(node) {
        const property = tagNameProperty(node.discriminant);
        if (!property) return;
        for (const switchCase of node.cases)
          if (switchCase.test) checkComparison(property, switchCase.test);
      },

      CallExpression(node) {
        if (isTransformTagCall(node)) return;
        checkCall(node);
      },
    };
  },
};
