/**
 * Detects hand-written tag name literals in built Stencil output.
 *
 * The generated shapes this relies on were verified against Stencil 4.39.0 and 4.45.x
 * (`dist-custom-elements`: externalRuntime true/false,
 * single-export-module, auto-define-custom-elements; prod and dev) and
 * 5.0.0-rc.23 (`standalone`, minified and unminified):
 * - runtime imports named `transformTag`, `h`, `proxyCustomElement`
 *   (possibly aliased, e.g. `import { l as t } from "./runtime.js"`);
 * - the meta call `proxyCustomElement(class ..., [flags, "tag", ...])`;
 * - `h("tag", { key: ... })` and `h("tag", null)` render calls;
 * - the defineCustomElement block `["tag", ...].forEach(...)`, including
 *   its `case "tag":` and `"tag" === e` checks, and its unminified 4.39
 *   form `const components = ["tag"]; components.forEach(...)`;
 * - v4 single-export-module chunks that hold both the runtime and
 *   component code;
 * - v5 `loader.js`, which is skipped entirely.
 * If a future Stencil version changes these shapes, the generated literals
 * are reported as false-positive warnings, not silently missed.
 */
import path from 'node:path';
import ts from 'typescript';

/** Runtime exports whose import reveals the module that holds the Stencil runtime. */
const RUNTIME_EXPORT_NAMES = new Set([
  'transformTag',
  'h',
  'proxyCustomElement',
]);

export interface ScannedFile {
  /** Absolute (or dir-relative) path; relative imports resolve against its dir. */
  filePath: string;
  content: string;
}

export interface TagLiteralFinding {
  filePath: string;
  /** Offending literals as written, e.g. `P-CHILD`, in source order, unique. */
  literals: string[];
}

/**
 * Finds string literals equal to one of the library's own tag names (lower-
 * or uppercase) that Stencil did not route through `transformTag`. Such
 * literals are typically hand-written comparisons like
 * `el.tagName === 'MY-TAG'` or `el.matches('my-tag')`, which stop matching
 * once a suffix is set.
 *
 * Not reported (Stencil handles these itself):
 * - any literal passed directly to a function imported from the Stencil
 *   runtime (`transformTag(...)`, `h(...)`), whatever its minified name;
 * - the component meta tuple passed to `proxyCustomElement(..., [1, "tag"])`;
 * - the generated `["tag", ...].forEach(...)` block of `defineCustomElement`,
 *   or its `const components = [...]; components.forEach(...)` form.
 *
 * The runtime module is found from imports named `transformTag`, `h` or
 * `proxyCustomElement`, and from the callee of `x(class ..., [n, "tag"])`
 * calls, then shared across all files of the same output dir.
 */
export function findUntransformedTagLiterals(
  files: readonly ScannedFile[],
  tagNames: readonly string[],
): TagLiteralFinding[] {
  const tags = new Set(tagNames);
  if (tags.size === 0) return [];

  // Parsing is the expensive part; files without any tag text cannot
  // produce findings or reveal the runtime module (component files always
  // contain their own tag), so skip them.
  const needles = [...tags].flatMap((tag) => [tag, tag.toUpperCase()]);
  const candidates = files.filter((file) =>
    needles.some((needle) => file.content.includes(needle)),
  );

  const parsed = candidates.map((file) => ({
    file,
    sourceFile: ts.createSourceFile(
      file.filePath,
      file.content,
      ts.ScriptTarget.Latest,
      /*setParentNodes*/ true,
      ts.ScriptKind.JS,
    ),
  }));

  const runtimeModules = new Set<string>();
  for (const { file, sourceFile } of parsed) {
    for (const key of findRuntimeModules(file.filePath, sourceFile, tags)) {
      runtimeModules.add(key);
    }
  }

  // Names other files import from the runtime modules, per module.
  const importedRuntimeNames = new Map<string, Set<string>>();
  for (const { file, sourceFile } of parsed) {
    forEachNamedImport(file.filePath, sourceFile, (key, imported) => {
      if (!runtimeModules.has(key)) return;
      const names = importedRuntimeNames.get(key) ?? new Set<string>();
      names.add(imported);
      importedRuntimeNames.set(key, names);
    });
  }

  const findings: TagLiteralFinding[] = [];
  for (const { file, sourceFile } of parsed) {
    const runtimeLocals = importedLocals(file.filePath, sourceFile, (key) =>
      runtimeModules.has(key),
    );
    // A chunk may hold both the runtime and component code (v4
    // `single-export-module`), so calls to its own runtime functions count.
    const ownKey = moduleKey(
      file.filePath,
      `./${path.basename(file.filePath)}`,
    );
    if (runtimeModules.has(ownKey)) {
      for (const local of exportedLocals(
        sourceFile,
        importedRuntimeNames.get(ownKey) ?? new Set(),
      )) {
        runtimeLocals.add(local);
      }
      for (const local of structuralRuntimeLocals(sourceFile, tags)) {
        runtimeLocals.add(local);
      }
    }
    const literals: string[] = [];
    const visit = (node: ts.Node): void => {
      if (
        isTagLiteral(node, tags) &&
        !isHandledByStencil(node, runtimeLocals, tags) &&
        !literals.includes(node.text)
      ) {
        literals.push(node.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    if (literals.length > 0) {
      findings.push({ filePath: file.filePath, literals });
    }
  }
  return findings;
}

/** Formats one warning per file. */
export function formatTagLiteralWarning(finding: TagLiteralFinding): string {
  const quoted = finding.literals.map((l) => `'${l}'`).join(', ');
  const example = finding.literals[0].toLowerCase();
  const noun =
    finding.literals.length === 1 ? 'tag name literal' : 'tag name literals';
  const verb = finding.literals.length === 1 ? 'is' : 'are';
  return `${finding.filePath}: ${noun} ${quoted} ${verb} not passed through transformTag; comparisons will fail when a suffix is set. Use transformTag('${example}') from @stencil/core, or isTag(el, '${example}') from custom-suffix.js outside component source. If it is passed to your own helper, pass transformTag('${example}') at the call site instead; if the helper applies transformTag itself, turn the check off with checkTagLiterals: false.`;
}

type TagLiteral = ts.StringLiteral | ts.NoSubstitutionTemplateLiteral;

function isTagLiteral(node: ts.Node, tags: Set<string>): node is TagLiteral {
  if (!ts.isStringLiteral(node) && !ts.isNoSubstitutionTemplateLiteral(node)) {
    return false;
  }
  const lower = node.text.toLowerCase();
  return (
    tags.has(lower) &&
    (node.text === lower || node.text === lower.toUpperCase())
  );
}

function isHandledByStencil(
  literal: TagLiteral,
  runtimeLocals: Set<string>,
  tags: Set<string>,
): boolean {
  const parent = literal.parent;
  // Import/export module specifiers are paths, not tags.
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) {
    return true;
  }
  // Object keys name properties, e.g. class maps `{ 'my-tag': true }`;
  // they are never compared against an element's tag.
  if (isPropertyName(literal)) return true;
  if (isRuntimeCallArgument(literal, runtimeLocals)) return true;
  // Values in the 2nd argument of a runtime call, e.g. render props:
  // h(x, { class: "my-tag", id: "my-tag" }).
  if (isRenderPropValue(literal, runtimeLocals)) return true;
  // Meta tuple: proxyCustomElement(class {}, [1, "tag", ...]).
  if (
    ts.isArrayLiteralExpression(parent) &&
    isRuntimeCallArgument(parent, runtimeLocals)
  ) {
    return true;
  }
  for (let node: ts.Node = parent; !ts.isSourceFile(node); node = node.parent) {
    if (
      isComponentsForEach(node, tags) ||
      isComponentsDeclaration(node, tags)
    ) {
      return true;
    }
  }
  return false;
}

function isRuntimeCallArgument(
  node: ts.Expression,
  runtimeLocals: Set<string>,
): boolean {
  const call = node.parent;
  return (
    ts.isCallExpression(call) &&
    call.arguments.includes(node) &&
    ts.isIdentifier(call.expression) &&
    runtimeLocals.has(call.expression.text)
  );
}

function isPropertyName(literal: TagLiteral): boolean {
  // `{ ['my-tag']: x }` names the property just like `{ 'my-tag': x }`.
  const name = ts.isComputedPropertyName(literal.parent)
    ? literal.parent
    : literal;
  const parent = name.parent;
  return (
    (ts.isPropertyAssignment(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent)) &&
    parent.name === name
  );
}

/**
 * A string value of a property of the 2nd argument (the props object of
 * `h()`) of any runtime call, possibly behind `?:`, `||`, `&&`, `??` or parentheses.
 */
function isRenderPropValue(
  literal: TagLiteral,
  runtimeLocals: Set<string>,
): boolean {
  let node: ts.Node = literal;
  for (;;) {
    const parent = node.parent;
    if (ts.isParenthesizedExpression(parent)) {
      node = parent;
    } else if (
      ts.isConditionalExpression(parent) &&
      parent.condition !== node
    ) {
      node = parent;
    } else if (
      ts.isBinaryExpression(parent) &&
      [
        ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.AmpersandAmpersandToken,
        ts.SyntaxKind.QuestionQuestionToken,
      ].includes(parent.operatorToken.kind)
    ) {
      node = parent;
    } else {
      break;
    }
  }
  const prop = node.parent;
  if (!ts.isPropertyAssignment(prop) || prop.initializer !== node) {
    return false;
  }
  const props = prop.parent;
  const call = props.parent;
  return (
    ts.isCallExpression(call) &&
    call.arguments[1] === props &&
    ts.isIdentifier(call.expression) &&
    runtimeLocals.has(call.expression.text)
  );
}

/**
 * The generated defineCustomElement loop: `["tag-a", "tag-b"].forEach(...)`
 * (minified) or `const components = ["tag-a"]; components.forEach(...)`
 * (unminified, e.g. Stencil 4.39).
 */
function isComponentsForEach(node: ts.Node, tags: Set<string>): boolean {
  if (!ts.isCallExpression(node)) return false;
  const callee = node.expression;
  if (
    !ts.isPropertyAccessExpression(callee) ||
    callee.name.text !== 'forEach'
  ) {
    return false;
  }
  const receiver = callee.expression;
  if (ts.isArrayLiteralExpression(receiver)) {
    return isTagArray(receiver, tags);
  }
  return (
    ts.isIdentifier(receiver) &&
    findComponentsDeclaration(node, receiver.text, tags) !== undefined
  );
}

/**
 * `const components = ["tag", ...]` whose name is iterated with
 * `components.forEach(...)` by a later statement of the same block.
 */
function isComponentsDeclaration(
  node: ts.Node,
  tags: Set<string>,
): node is ts.VariableDeclaration {
  if (
    !ts.isVariableDeclaration(node) ||
    !ts.isIdentifier(node.name) ||
    node.initializer === undefined ||
    !ts.isArrayLiteralExpression(node.initializer) ||
    !isTagArray(node.initializer, tags)
  ) {
    return false;
  }
  const list = node.parent;
  const statement = list.parent;
  if (
    !ts.isVariableDeclarationList(list) ||
    (list.flags & ts.NodeFlags.Const) === 0 ||
    !ts.isVariableStatement(statement) ||
    !ts.isBlock(statement.parent)
  ) {
    return false;
  }
  const name = node.name.text;
  const statements = statement.parent.statements;
  return statements
    .slice(statements.indexOf(statement) + 1)
    .some(
      (s) =>
        ts.isExpressionStatement(s) &&
        ts.isCallExpression(s.expression) &&
        ts.isPropertyAccessExpression(s.expression.expression) &&
        s.expression.expression.name.text === 'forEach' &&
        ts.isIdentifier(s.expression.expression.expression) &&
        s.expression.expression.expression.text === name,
    );
}

/** The components declaration a `name.forEach(...)` call iterates over. */
function findComponentsDeclaration(
  call: ts.CallExpression,
  name: string,
  tags: Set<string>,
): ts.VariableDeclaration | undefined {
  const statement = call.parent;
  if (!ts.isExpressionStatement(statement) || !ts.isBlock(statement.parent)) {
    return undefined;
  }
  const statements = statement.parent.statements;
  for (const s of statements.slice(0, statements.indexOf(statement))) {
    if (!ts.isVariableStatement(s)) continue;
    for (const decl of s.declarationList.declarations) {
      if (
        ts.isIdentifier(decl.name) &&
        decl.name.text === name &&
        isComponentsDeclaration(decl, tags)
      ) {
        return decl;
      }
    }
  }
  return undefined;
}

function isTagArray(array: ts.ArrayLiteralExpression, tags: Set<string>) {
  return (
    array.elements.length > 0 &&
    array.elements.every(
      (el) =>
        (ts.isStringLiteral(el) || ts.isNoSubstitutionTemplateLiteral(el)) &&
        tags.has(el.text),
    )
  );
}

function findRuntimeModules(
  filePath: string,
  sourceFile: ts.SourceFile,
  tags: Set<string>,
): string[] {
  const modules: string[] = [];
  const importsByLocal = new Map<string, string>();
  forEachNamedImport(filePath, sourceFile, (key, imported, local) => {
    importsByLocal.set(local, key);
    if (RUNTIME_EXPORT_NAMES.has(imported)) modules.push(key);
  });

  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      isComponentMetaCall(node, tags)
    ) {
      const key = importsByLocal.get(node.expression.text);
      if (key !== undefined) modules.push(key);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return modules;
}

/** `x(class extends ... {}, [n, "tag", ...])`, i.e. proxyCustomElement. */
function isComponentMetaCall(call: ts.CallExpression, tags: Set<string>) {
  const [cls, meta] = call.arguments;
  if (!cls || !meta || !ts.isClassExpression(cls)) return false;
  if (!ts.isArrayLiteralExpression(meta)) return false;
  const [flags, tag] = meta.elements;
  return (
    flags !== undefined &&
    ts.isNumericLiteral(flags) &&
    tag !== undefined &&
    (ts.isStringLiteral(tag) || ts.isNoSubstitutionTemplateLiteral(tag)) &&
    tags.has(tag.text)
  );
}

/** Local names behind `export { local as name }` for the given names. */
function exportedLocals(
  sourceFile: ts.SourceFile,
  names: Set<string>,
): string[] {
  const locals: string[] = [];
  for (const statement of sourceFile.statements) {
    if (
      !ts.isExportDeclaration(statement) ||
      statement.moduleSpecifier !== undefined ||
      !statement.exportClause ||
      !ts.isNamedExports(statement.exportClause)
    ) {
      continue;
    }
    for (const specifier of statement.exportClause.elements) {
      if (names.has(specifier.name.text)) {
        locals.push((specifier.propertyName ?? specifier.name).text);
      }
    }
  }
  return locals;
}

/**
 * Runtime functions recognised by the code Stencil generates around them:
 * the `proxyCustomElement` callee of the meta call, the `transformTag`
 * callee in `customElements.get(x(tag))` inside defineCustomElement, and
 * `h` from `h("tag", { key: ... })` or `h("tag", null)`.
 */
function structuralRuntimeLocals(
  sourceFile: ts.SourceFile,
  tags: Set<string>,
): Set<string> {
  const locals = new Set<string>();
  const visit = (node: ts.Node, inForEach: boolean): void => {
    const forEach = inForEach || isComponentsForEach(node, tags);
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const name = node.expression.text;
      const [first, second] = node.arguments;
      if (isComponentMetaCall(node, tags)) locals.add(name);
      if (
        forEach &&
        node.arguments.length === 1 &&
        first !== undefined &&
        ts.isIdentifier(first) &&
        ts.isCallExpression(node.parent) &&
        ts.isPropertyAccessExpression(node.parent.expression) &&
        ['get', 'define'].includes(node.parent.expression.name.text)
      ) {
        locals.add(name);
      }
      if (
        first !== undefined &&
        (ts.isStringLiteral(first) ||
          ts.isNoSubstitutionTemplateLiteral(first)) &&
        second !== undefined &&
        (second.kind === ts.SyntaxKind.NullKeyword ||
          (ts.isObjectLiteralExpression(second) &&
            second.properties.some(
              (prop) =>
                prop.name !== undefined &&
                ts.isIdentifier(prop.name) &&
                prop.name.text === 'key',
            )))
      ) {
        locals.add(name);
      }
    }
    ts.forEachChild(node, (child) => visit(child, forEach));
  };
  visit(sourceFile, false);
  return locals;
}

function importedLocals(
  filePath: string,
  sourceFile: ts.SourceFile,
  include: (key: string) => boolean,
): Set<string> {
  const locals = new Set<string>();
  forEachNamedImport(filePath, sourceFile, (key, _imported, local) => {
    if (include(key)) locals.add(local);
  });
  return locals;
}

function forEachNamedImport(
  filePath: string,
  sourceFile: ts.SourceFile,
  callback: (moduleKey: string, imported: string, local: string) => void,
): void {
  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      continue;
    }
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    const key = moduleKey(filePath, statement.moduleSpecifier.text);
    for (const specifier of bindings.elements) {
      callback(
        key,
        (specifier.propertyName ?? specifier.name).text,
        specifier.name.text,
      );
    }
  }
}

/** Resolves relative specifiers so the same module matches across files. */
function moduleKey(filePath: string, specifier: string): string {
  return specifier.startsWith('.')
    ? path.posix.join(path.posix.dirname(toPosix(filePath)), specifier)
    : specifier;
}

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}
