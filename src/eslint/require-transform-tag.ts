/**
 * ESLint / oxlint rule: require-transform-tag
 *
 * The output target applies the tag suffix at runtime through Stencil's `setTagTransformer`. Stencil only rewrites
 * tag names in h()/JSX, bare `document.createElement(...)`, bare `customElements.get|define|whenDefined(...)` and
 * plain string-literal selectors in `querySelector|querySelectorAll|closest(...)`. Every other hand-written tag name
 * must go through `transformTag()` from `@stencil/core`:
 *
 *   el.tagName === 'MY-X'                -> el.tagName === transformTag('my-x').toUpperCase()   (also nodeName)
 *   el.localName === 'my-x'              -> el.localName === transformTag('my-x')
 *   switch (el.tagName) { case 'MY-X' }  -> case transformTag('my-x').toUpperCase()
 *   el.matches('my-x')                   -> el.matches(transformTag('my-x'))
 *   helper('my-x') / helper(e, ['MY-X']) for configured helpers
 *
 * Tag names built at runtime (`` `my-${x}` ``, `'my-' + x`) in those positions are reported without a fix.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Rule } from 'eslint';
import type {
  CallExpression,
  Expression,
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
const TRANSFORM_TAG = 'transformTag';

const tagListCache = new Map<string, Set<string> | null>();

/** Reads the quoted keys of `interface HTMLElementTagNameMap` blocks. Returns null when the file is missing. */
export function readTagList(file: string): Set<string> | null {
  const cached = tagListCache.get(file);
  if (cached !== undefined) return cached;
  let tags: Set<string> | null = null;
  if (fs.existsSync(file)) {
    tags = new Set();
    const source = fs.readFileSync(file, 'utf8');
    const blocks = source.matchAll(
      /interface\s+HTMLElementTagNameMap\s*\{([^}]*)\}/g,
    );
    for (const [, body] of blocks) {
      for (const [, , tag] of body.matchAll(/(["'])([^"']+)\1\s*:/g)) {
        tags.add(tag.toLowerCase());
      }
    }
  }
  tagListCache.set(file, tags);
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

function isUncoveredGlobalCall(
  callee: MemberExpression,
  method: string,
): boolean {
  const owner = GLOBAL_ONLY_METHODS.get(method);
  if (!owner) return false;
  const object = unwrapChain(callee.object);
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

/** Local name of an existing value import of `transformTag` from `@stencil/core`. */
function importedTransformTag(program: Program): string | null {
  for (const statement of program.body) {
    if (!isValueStencilImport(statement)) continue;
    for (const specifier of statement.specifiers) {
      if (specifier.type !== 'ImportSpecifier' || isTypeOnly(specifier))
        continue;
      const imported =
        specifier.imported.type === 'Identifier'
          ? specifier.imported.name
          : specifier.imported.value;
      if (imported === TRANSFORM_TAG) return specifier.local.name;
    }
  }
  return null;
}

function addImportFix(program: Program, fixer: Rule.RuleFixer): Rule.Fix {
  const valueImport = program.body
    .filter(isValueStencilImport)
    .find((statement) =>
      statement.specifiers.some((s) => s.type === 'ImportSpecifier'),
    );
  if (valueImport) {
    const named = valueImport.specifiers.filter(
      (s) => s.type === 'ImportSpecifier',
    );
    return fixer.insertTextAfter(named[named.length - 1], `, ${TRANSFORM_TAG}`);
  }
  const statement = `import { ${TRANSFORM_TAG} } from '${STENCIL_CORE}';`;
  const firstImport = program.body.find((s) => s.type === 'ImportDeclaration');
  if (firstImport) return fixer.insertTextBefore(firstImport, `${statement}\n`);
  return fixer.insertTextBeforeRange([0, 0], `${statement}\n\n`);
}

function isUpperCase(value: string): boolean {
  return value !== value.toLowerCase();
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

    function matchingDynamicPrefix(node: Node): string | null {
      const lead = dynamicLeadingText(node)?.toLowerCase();
      if (lead === undefined) return null;
      return dynamicPrefixes.find((prefix) => lead.startsWith(prefix)) ?? null;
    }

    function replacementFor(tag: string, uppercase: boolean): string {
      const call = `${importedTransformTag(program) ?? TRANSFORM_TAG}('${tag.toLowerCase()}')`;
      return uppercase ? `${call}.toUpperCase()` : call;
    }

    // oxlint applies fixes in a single pass and drops overlapping ones, so only the first fix adds the import.
    let importFixAttached = false;

    function reportLiteral(
      node: Node,
      tag: string,
      uppercase: boolean,
      messageId: string,
      data: Record<string, string>,
    ) {
      const canFix = PLAIN_TAG.test(tag);
      const replacement = replacementFor(tag, uppercase);
      const needsImport =
        canFix && !importFixAttached && !importedTransformTag(program);
      if (needsImport) importFixAttached = true;
      context.report({
        node,
        messageId,
        data: { tag, replacement, ...data },
        fix: canFix
          ? (fixer) => {
              const fixes = [fixer.replaceText(node, replacement)];
              if (needsImport) fixes.unshift(addImportFix(program, fixer));
              return fixes;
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
      reportLiteral(
        node,
        tag,
        UPPERCASE_PROPERTIES.has(property),
        'comparison',
        {
          property,
        },
      );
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
      if (SELECTOR_METHODS.has(method) || isUncoveredGlobalCall(callee, method))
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
        if (calleeName(node.callee) === TRANSFORM_TAG) return;
        checkCall(node);
      },
    };
  },
};
