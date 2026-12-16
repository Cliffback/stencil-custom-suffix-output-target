import ts from 'typescript';

jest.mock('typescript', () => {
  const actual = jest.requireActual('typescript');
  const wrapped = {
    ...actual,
    createSourceFile: jest.fn(actual.createSourceFile),
  };
  return { __esModule: true, default: wrapped, ...wrapped };
});

import {
  findUntransformedTagLiterals,
  formatTagLiteralWarning,
  type ScannedFile,
} from '../tag-literal-check.ts';
import {
  type CapturedDir,
  v4Auto,
  v4External,
  v4ExternalBad,
  v4Inline,
  v4Single,
  v4SingleBad,
  v5Dev,
  v5Minified,
  v5MinifiedBad,
  v439External,
  v439Inline,
} from './tag-literal-check.data.ts';

const TAGS = ['p-parent', 'p-child', 'p-bad'];
const DIR = '/dist/components';

function filesOf(dir: CapturedDir): ScannedFile[] {
  return Object.entries(dir).map(([name, content]) => ({
    filePath: `${DIR}/${name}`,
    content,
  }));
}

function scan(...contents: string[]) {
  return findUntransformedTagLiterals(
    contents.map((content, i) => ({
      filePath: `${DIR}/file${i}.js`,
      content,
    })),
    TAGS,
  );
}

/** A component chunk shaped like v5 output, with `body` inside a method. */
function v5Component(body: string): string {
  return `import{i as e,l as t,r}from"./runtime.js";const o=e(class{m(x){${body}}render(){return r(\`p-child\`,{key:\`0\`})}static get style(){return\`\${t(\`p-child\`)}{color:red}\`}},[1,\`p-bad\`]);export{o as P};`;
}

describe('findUntransformedTagLiterals - real Stencil output', () => {
  it.each([
    ['v4 externalRuntime', v4External],
    ['v4 inline runtime', v4Inline],
    ['v4 single-export-module', v4Single],
    ['v4 auto-define-custom-elements', v4Auto],
    ['v5 minified', v5Minified],
    ['v5 dev', v5Dev],
  ])('reports nothing for clean %s output', (_name, dir) => {
    expect(findUntransformedTagLiterals(filesOf(dir), TAGS)).toEqual([]);
  });

  it.each([
    ['v4 externalRuntime', v4ExternalBad],
    ['v4 single-export-module', v4SingleBad],
    ['v5 minified', v5MinifiedBad],
  ])('reports only the hand-written literals in %s output', (_name, dir) => {
    expect(findUntransformedTagLiterals(filesOf(dir), TAGS)).toEqual([
      {
        filePath: `${DIR}/p-bad.js`,
        literals: ['P-CHILD', 'P-PARENT', 'p-child', 'p-bad'],
      },
    ]);
  });
});

describe('findUntransformedTagLiterals - patterns', () => {
  it.each([
    ['tagName comparison', "x.tagName==='P-CHILD'", 'P-CHILD'],
    ['nodeName comparison', 'x.nodeName==`P-CHILD`', 'P-CHILD'],
    ['localName comparison', "x.localName==='p-child'", 'p-child'],
    ['matches', "x.matches('p-child')", 'p-child'],
    ['closest', "x.closest('p-child')", 'p-child'],
    [
      'composedPath().find',
      "x.composedPath().find(e=>e.tagName==='P-CHILD')",
      'P-CHILD',
    ],
    ['customElements.get', "customElements.get('p-child')", 'p-child'],
    ['whenDefined', "customElements.whenDefined('p-child')", 'p-child'],
    ['querySelector', "document.querySelector('p-child')", 'p-child'],
    ['createElement', "document.createElement('p-child')", 'p-child'],
    ['switch case', "switch(x.localName){case 'p-child':}", 'p-child'],
  ])('reports a %s', (_name, body, literal) => {
    expect(scan(v5Component(body))).toEqual([
      { filePath: `${DIR}/file0.js`, literals: [literal] },
    ]);
  });

  it('ignores other strings, mixed case and selectors containing the tag', () => {
    expect(
      scan(
        v5Component(
          "x.matches('p-child > a');x.tagName==='P-Child';x.id==='p-other'",
        ),
      ),
    ).toEqual([]);
  });

  it('ignores transformTag calls under any local name', () => {
    expect(
      scan(
        'import{transformTag as q}from"@stencil/core/internal/client";q("p-child");',
      ),
    ).toEqual([]);
  });

  it('resolves the runtime module from another file in the dir', () => {
    const helper =
      'import{l as z}from"./runtime.js";export const f=x=>x.matches(z("p-child"))||x.tagName==="P-PARENT";';
    expect(scan(v5Component(''), helper)).toEqual([
      { filePath: `${DIR}/file1.js`, literals: ['P-PARENT'] },
    ]);
  });

  it('reports a file without runtime imports as plain code', () => {
    expect(scan('export const f=x=>x.localName==="p-child";')).toEqual([
      { filePath: `${DIR}/file0.js`, literals: ['p-child'] },
    ]);
  });

  it('lists each literal once', () => {
    expect(
      scan(v5Component("x.matches('p-child');x.closest('p-child')")),
    ).toEqual([{ filePath: `${DIR}/file0.js`, literals: ['p-child'] }]);
  });

  it('does not parse files without any tag text', () => {
    const parse = jest.mocked(ts.createSourceFile);
    parse.mockClear();
    scan(v5Component("x.matches('p-child')"), 'export const x=1;');
    expect(parse.mock.calls.map(([fileName]) => fileName)).toEqual([
      `${DIR}/file0.js`,
    ]);
  });

  it('returns nothing without tag names', () => {
    expect(findUntransformedTagLiterals(filesOf(v5MinifiedBad), [])).toEqual(
      [],
    );
  });
});

describe('formatTagLiteralWarning', () => {
  it('names the literals and suggests the lowercase tag', () => {
    expect(
      formatTagLiteralWarning({
        filePath: 'dist/a/p-bad.js',
        literals: ['P-CHILD', 'p-bad'],
      }),
    ).toBe(
      "dist/a/p-bad.js: tag name literals 'P-CHILD', 'p-bad' are not passed through transformTag; comparisons will fail when a suffix is set. Use transformTag('p-child') from @stencil/core, or isTag(el, 'p-child') from custom-suffix.js outside component source.",
    );
  });
});

describe('findUntransformedTagLiterals - Stencil 4.39 unminified define block', () => {
  it.each([
    ['externalRuntime', v439External],
    ['inline runtime', v439Inline],
  ])('reports nothing for %s', (_name, dir) => {
    expect(findUntransformedTagLiterals(filesOf(dir), TAGS)).toEqual([]);
  });

  it('still reports hand-written comparisons next to the define block', () => {
    const files = filesOf(v439External).map((file) =>
      file.filePath.endsWith('/p-child2.js')
        ? {
            ...file,
            content: file.content.replace(
              'render() {',
              'isChild(el) { return el.tagName === \'P-CHILD\' || el.localName === "p-parent"; }\n    render() {',
            ),
          }
        : file,
    );
    expect(findUntransformedTagLiterals(files, TAGS)).toEqual([
      { filePath: `${DIR}/p-child2.js`, literals: ['P-CHILD', 'p-parent'] },
    ]);
  });

  it('does not exempt a tag array that is not iterated by forEach', () => {
    expect(
      scan(
        'function f(el) { const components = ["p-child"]; return components.includes(el.localName); }',
      ),
    ).toEqual([{ filePath: `${DIR}/file0.js`, literals: ['p-child'] }]);
  });

  it('does not exempt a mutable components array', () => {
    expect(
      scan(
        'function f() { let components = ["p-child"]; components.forEach((t) => { if (t === "p-child") {} }); }',
      ),
    ).toEqual([{ filePath: `${DIR}/file0.js`, literals: ['p-child'] }]);
  });
});
