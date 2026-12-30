# Custom Suffix Output Target for Stencil

> Safely run multiple versions of the same Stencil component library in a **microfrontend** architecture by automatically suffixing component tag names validated at runtime.

[![npm version](https://img.shields.io/npm/v/stencil-custom-suffix-output-target.svg)](https://www.npmjs.com/package/stencil-custom-suffix-output-target)  
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)
---

## 📖 Table of Contents
- [❓ Why](#-why)
- [🏗 Microfrontend Scenario](#-microfrontend-scenario)
- [🔧 How It Works](#-how-it-works)
- [🤔 Why Not Just Use `setTagTransformer` Directly?](#-why-not-just-use-settagtransformer-directly)
- [📝 Example](#-example)
- [✅ Supported Stencil Versions](#-supported-stencil-versions)
- [📦 Installation](#-installation)
- [🧹 sideEffects](#-sideeffects)
- [⬆ Migrating from 2.x to 3.0](#-migrating-from-2x-to-30)
- [⚡ Configuring the Suffix](#-configuring-the-suffix)
- [🅰 Angular Wrapper Integration](#%F0%9F%85%B0-angular-wrapper-integration)
- [🔃 Updating Tag Names](#-updating-tag-names)
- [❗ Limitations](#-limitations)
- [🔍 Lint Rule: `require-transform-tag`](#-lint-rule-require-transform-tag)
- [❓ FAQ](#-faq)

---

## ❓ Why

In **microfrontend architectures**, multiple independently deployed applications may use their own versions of a shared component library.  

Problem:  
- Web components are **global**. The first `customElements.define('my-button')` call locks that tag name.  
- Another microfrontend trying to use the same component library with a different version will lead to problems.  
- This leads to **version conflicts, unexpected behavior, and debugging nightmares**.  

✅ **Solution:** This output target automatically appends a **custom suffix** to all Stencil component tag names at build time. Each app can configure its own suffix, ensuring safe coexistence of multiple versions of the same component system.

---

## 🏗 Microfrontend Scenario
<details>
<summary>📊 Show Mermaid Diagram</summary>
    
```mermaid
flowchart TD
    %% Libraries
    L1["Library v1.0<br>🔵 Blue Button"] --> A["App 1 (App A)<br>Library v1.0<br>🔵 Blue Button"]
    L2["Library v2.3<br>🟢 Green Button"] --> B["App 2 (App B)<br>Library v2.3<br>🟢 Green Button"]
    A --> Shared["Shared Microfrontend Environment"]
    B --> Shared["Shared Microfrontend Environment"]

    %% First action: Checkout
    Shared --> loadApp1["Load App 1 page<br>🔵 Button v1.0"]

    %% Second action: Admin
    loadApp1 --> clickApp2["Navigate to App 2<br>🔵 Button v1.0"]

    %% Third action: Admin
    clickApp2 --> refreshApp2["Refresh App 2<br>🟢 Button v2.3"]

    %% Fourth action: Checkout
    refreshApp2 --> revisitApp1["Navigate to App 1<br>🟢 Button v2.3"]

    %% Apply colors
    style L1 fill:#0052cc
    style L2 fill:#1e7e34 
```

</details>

- **Without suffixing:** both apps try to register `<my-button>` → 💥 conflict.
- **With suffixing:** App A gets `<my-button--checkout>`, App B gets `<my-button--admin>` → ✅ no conflicts, both versions coexist.

---

## 🔧 How It Works

Stencil already routes every tag name through its runtime `transformTag()` when `additionalTagTransformers` is enabled (`compat.additionalTagTransformers` on v5, `extras.additionalTagTransformers` on v4): rendering (`h()`), custom element registration, `querySelector`/`closest` selectors, and tag selectors in component CSS. This output target only supplies the transformer.

During build, the output target:

- Writes a `custom-suffix.js` module to every `standalone` (v5) or `dist-custom-elements` (v4) output directory. It holds the suffix as a string literal (`const suffix = ""; // set by set-custom-suffix`, rewritten by `set-custom-suffix`) and calls Stencil's `setTagTransformer()`, appending the suffix to the library's own tag names only. It also exports `customSuffix` and `transformCustomTag` (typed in `custom-suffix.d.ts`), so framework wrappers with their own tag transformer (e.g. `@stencil/react-output-target`'s `setTagTransformer`) can reuse the same logic.
- Imports that module from `index.js`, `loader.js` (Stencil v5 standalone, when present) and every component file (`<tag>.js`), so the transformer is set before any component is defined or rendered.
- Adds `` [key: `my-tag--${string}`] `` index signatures to `components.d.ts`, so suffixed tags are typed.
- Writes an empty `custom-suffix.json` next to the output. The modules don't read it; `set-custom-suffix` uses it to find the library's output and keeps it in sync with the modules, so scripts that read it keep working.

With several output targets (for example an unminified `dist/components` and a minified `dist/react-components` with `externalRuntime: false`), each directory gets its own `custom-suffix.js`, importing `setTagTransformer` from that directory's runtime. There is one shared `custom-suffix.json`, placed in the parent of the **first** `standalone`/`dist-custom-elements` directory (`dist/custom-suffix.json` for `dist/components`). `set-custom-suffix` finds every `custom-suffix.json` and `custom-suffix.js` in the package, so output dirs can sit anywhere (e.g. `dist/x/y` or `www/build`).

### Tag literal check

Hand-written tag comparisons in component source are not suffixed; see [Hand-written tag comparisons](#hand-written-tag-comparisons) for the affected patterns and how to fix them in component source.

Outside component source (framework wrappers, app code importing the built library), use the helpers exported by the generated `custom-suffix.js`, typed in `custom-suffix.d.ts`:

- `isTag(el, tag)`: `true` when `el` is an element whose `localName` equals the (suffixed) tag. `tag` is the unsuffixed name, in any case. Tags of other libraries are compared unchanged.
- `tagName(tag)`: the tag as defined at runtime; an alias of `transformCustomTag`. Library tags match in any case and come back lowercase with the suffix; other tags are returned unchanged.

After each build, the output target scans the `.js` files of every output directory (except `custom-suffix.js` and `loader.js`) for string literals equal to one of the library's own tag names, in lowercase or UPPERCASE, and emits one warning per file. The path is relative to the Stencil `rootDir`:

```
[ WARN ] dist/components/my-tag.js: tag name literal 'MY-OTHER' is not passed through transformTag; comparisons will fail when a suffix is set. Use transformTag('my-other') from @stencil/core, or isTag(el, 'my-other') from custom-suffix.js outside component source. If it is passed to your own helper, pass transformTag('my-other') at the call site instead; if the helper applies transformTag itself, turn the check off with checkTagLiterals: 'off'.
```

Ignored, because Stencil handles them: arguments to Stencil runtime functions (`transformTag(...)`, `h(...)`, under any minified name), the component meta tuple passed to `proxyCustomElement`, and the generated `['my-tag', ...].forEach(...)` block of `defineCustomElement`. Also ignored: object keys (class maps such as `{ 'my-tag': true }`) and attribute values in the props of `h()` (`class: 'my-tag'`, slot `name: 'my-tag'`, `id: 'my-tag'`). Because object keys are exempt, lookup maps keyed by tag (`({ 'MY-TAG': fn })[el.tagName]`) are not reported either.

Arguments to your own helpers (`isTag(el, 'my-tag')` from your own code, `findInPath(event, ['my-tag'])`) are still reported, because the check cannot tell whether the helper applies `transformTag`. Prefer passing the transformed tag at the call site, e.g. `isTag(el, transformTag('my-tag'))`: arguments to `transformTag` are already ignored. This assumes the helper compares the value as given, or transforms idempotently like the generated `isTag`. If you can't change the call site, turn the check off. Not detected: tag names built at runtime (`'MY-' + name`), mixed case (`'My-Tag'`), tags inside longer strings (`'my-tag > a'`, `'my-tag, div'`) and tags of other libraries. The check prefers no false positives over catching everything.

Configure it with the `checkTagLiterals` option:

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `checkTagLiterals` | `'warn' \| 'error' \| 'off'` | `'warn'` | `'warn'` reports build warnings. `'error'` reports build errors, so `stencil build` exits non-zero. `'off'` skips the scan. `true`/`false` are deprecated aliases of `'warn'`/`'off'`. Any other value throws a config error. |

Recommended: use `'error'` in CI, so new untransformed tag literals fail the build, and combine it with the [`require-transform-tag` lint rule](#-lint-rule-require-transform-tag), which catches them in source with autofixes before the build:

```ts
customSuffixOutputTarget({
  checkTagLiterals: process.env.CI ? 'error' : 'warn',
});
```

---

## 🤔 Why Not Just Use `setTagTransformer` Directly?

Stencil 4.39+ and 5 provide the hook, `setTagTransformer()`. This package supplies everything around it that a library shipped to several microfrontends needs:

| Need | Without this package | With it |
| --- | --- | --- |
| Suffix chosen by the consuming app, after install | Rebuild the library per app, or every consumer calls `setTagTransformer` before any component loads | The app runs `set-custom-suffix --set myapp --target @your-org/your-library`; the library isn't rebuilt |
| Transformer set before any component is defined | Every entry (`index.js`, each component file, v5 `loader.js`) must import the setup first, otherwise elements register unsuffixed | An import is added to every entry automatically |
| Finding `setTagTransformer` in the build output | Mangled name that moves between versions and modes (external runtime, inline, chunks, `runtime.js`) | Resolved per output directory, on v4 and v5 |
| Only your own tags suffixed | A naive `tag => tag + suffix` also renames other libraries' elements | Limited to the tags this library defines |
| Angular wrappers | Selectors are fixed at compile time; the runtime transformer can't reach them | `--angular` / `--angular-dir` patches wrapper selectors to match |
| TypeScript | `querySelector('my-button--app')` and JSX are untyped | `components.d.ts` gets `` `my-button--${string}` `` index signatures |
| Knowing the real tag name in app code | Reimplement the logic | `customSuffix` and `transformCustomTag` exported from `custom-suffix.js` |
| Configuration mistakes | Tags silently left unsuffixed | Build warning when `additionalTagTransformers` is off; build error with the exact fix when v4 tree-shakes `setTagTransformer` |
| Stencil v4 → v5 | Different flags, output targets and runtime layout | Same output target config on both |

---

## 📝 Example

<details>
<summary>Generated <code>custom-suffix.js</code></summary>

```js
import { f as setTagTransformer } from "./runtime.js";
const suffix = ""; // set by set-custom-suffix
const tagNames = new Set(["my-button", "my-checkbox"]);
export const customSuffix = suffix;
export const transformCustomTag = (tag) => {
  if (!suffix) return tag;
  const lower = String(tag).toLowerCase();
  return tagNames.has(lower) ? lower + suffix : tag;
};
export const tagName = transformCustomTag;
export const isTag = (el, tag) => !!el && el.nodeType === 1 && el.localName === transformCustomTag(String(tag).toLowerCase());
if (suffix) {
  setTagTransformer(transformCustomTag);
}
```
</details>

<details>
<summary>Component output</summary>

```js
import "./custom-suffix.js";
// ...unchanged Stencil output, e.g.
customElements.define(transformTag("my-button"), MyButton);
const myCss = () => `${transformTag("my-checkbox")} { /* styles */ }`;
```
</details>

---

## ✅ Supported Stencil Versions

| Stencil | Supported range | Tag transformer flag | Output target |
|---|---|---|---|
| v4 | `>=4.39.0 <5` | `extras.additionalTagTransformers` | `dist-custom-elements` |
| v5 | `>=5.0.0-rc.23` | `compat.additionalTagTransformers` | `standalone` |

The peer dependency range is `@stencil/core: >=4.39.0 <5 || >=5.0.0-rc.23 <6`. Earlier v5 betas/rcs are not supported.

---

## 📦 Installation

Install as a dependency (If you're not relying on the `set-custom-suffix` script, or have the package installed in your consuming project, you can install it as a dev dependency in your library):

```bash
npm install stencil-custom-suffix-output-target
```

### Stencil v5

Add it to your **stencil.config.ts**:

```ts
import { Config } from '@stencil/core';
import { customSuffixOutputTarget } from 'stencil-custom-suffix-output-target';

export const config: Config = {
  compat: {
    // Enable tag name transformation
    additionalTagTransformers: true,
  },
  outputTargets: [
    {
      type: 'standalone',
      minify: false,
    },
    customSuffixOutputTarget(),
  ],
};
```

### Stencil v4

```ts
import { Config } from '@stencil/core';
import { customSuffixOutputTarget } from 'stencil-custom-suffix-output-target';

export const config: Config = {
  extras: {
    // Enable tag name transformation
    additionalTagTransformers: true,
  },
  outputTargets: [
    {
      type: 'dist-custom-elements',
      dir: 'dist/components',
    },
    customSuffixOutputTarget(),
  ],
};
```

**Required on v4:** export `setTagTransformer` from your library's public entry, `src/index.ts`:

```ts
// src/index.ts
export { setTagTransformer } from '@stencil/core';
```

Without this, Stencil v4 does not export `setTagTransformer` from `index.js`. With `externalRuntime: false` the transformer is tree-shaken out entirely. The build then fails with an error that names this missing export.

> **Inline runtime caveat (v4, `externalRuntime: false` with the default `customElementsExportBehavior`):** Stencil declares the runtime inline in `index.js`. `custom-suffix.js` then imports `setTagTransformer` from `./index.js`, and `index.js` itself does **not** import `custom-suffix.js` (that would create an import cycle that resets the transformer). The suffix is applied once any component file (`<tag>.js`) is loaded. If your consumers only import from `index.js` and never load a component file, import `custom-suffix.js` yourself (e.g. `import '@your-org/your-library/components/custom-suffix.js'`) before defining components, or use `customElementsExportBehavior: 'single-export-module'`, where the runtime lives in a separate chunk.

---

## 🧹 sideEffects

`custom-suffix.js` works by side effect: importing it calls `setTagTransformer()`. If your library's `package.json` declares `sideEffects`, list the generated module for every output directory, or bundlers may drop the import:

```json
{
  "sideEffects": [
    "./dist/components/custom-suffix.js",
    "./dist/react-components/custom-suffix.js"
  ]
}
```

---

## ⬆ Migrating from 2.x to 3.0

3.0 replaces build-time tag rewriting with Stencil's runtime tag transformer (`setTagTransformer`).

1. **Remove `extras.tagNameTransform`.** The output target warns while it is still set.
2. **Enable `additionalTagTransformers`:** `extras.additionalTagTransformers: true` on v4, `compat.additionalTagTransformers: true` on v5. If it isn't enabled, the target warns and generates nothing.
3. **v4 only:** add `export { setTagTransformer } from '@stencil/core';` to `src/index.ts` (see [Stencil v4](#stencil-v4)).
4. **New file `<dir>/custom-suffix.js`** (plus `custom-suffix.d.ts`) is generated in each output directory. If you use `sideEffects`, add an entry for each (see [sideEffects](#-sideeffects)).
5. **`set-custom-suffix` keeps its name and flags.** Keep the same `postinstall` script. It now updates every `custom-suffix.json` it finds in the package (not just `dist/custom-suffix.json`), rejects invalid suffixes, and fails if the library wasn't built with this target (see [Configuring the Suffix](#-configuring-the-suffix)).
   - **Breaking for `--angular` / `--angular-dir`:** the Angular patch is now strict. If no wrapper selector matches, or a selector for one of your library's tags stays unpatched, the command exits 1 and writes no files (see [Angular Wrapper Integration](#%F0%9F%85%B0-angular-wrapper-integration)).
6. **Check hand-written tag comparisons** (see [Hand-written tag comparisons](#hand-written-tag-comparisons)). They are no longer rewritten and fail once a suffix is set. The build warns about them (see [Tag literal check](#tag-literal-check)). Disable the warning with `customSuffixOutputTarget({ checkTagLiterals: 'off' })`.
7. Make sure `@stencil/core` satisfies `>=4.39.0 <5 || >=5.0.0-rc.23 <6` (now a peer dependency).

### From 3.0.0 to later 3.x

3.0.0's `custom-suffix.js` imported `custom-suffix.json` with `with { type: "json" }`, which needed Node >= 18.20/20.10, webpack >= 5.90, esbuild >= 0.19.7, TypeScript >= 5.3 and ESM-aware Jest. Later 3.x versions embed the suffix in `custom-suffix.js` instead, so those requirements are gone.

- If you set the suffix with `set-custom-suffix`, nothing changes. The CLI handles libraries built with either version.
- If you write `custom-suffix.json` yourself instead of running the CLI, that no longer sets the suffix of a library built with a later 3.x version. Run `set-custom-suffix` instead. The JSON file is still written and kept in sync, so scripts that read it keep working.

---

## ⚡ Configuring the Suffix

Each consuming project must provide its own suffix.  

Set it with the `set-custom-suffix` script, for example in your project's `package.json` (requires `stencil-custom-suffix-output-target` to be installed as a dependency in your library, or as a dev dependency in your consuming project):

```bash
"postinstall": "set-custom-suffix --set your-suffix --target @your-org/your-library"
```

The script:
- adds `--` itself, so `--set your-suffix` gives tags like `my-button--your-suffix`;
- accepts only lowercase letters, digits and underscores, optionally separated by single hyphens (`app`, `my-app2`, `my_app`). This is a deliberate subset of the characters the custom element name spec allows (PCENChar), limited to characters that are also safe in CSS selectors. Anything else (uppercase, `.`, spaces, a leading or trailing `-`, `--`) is rejected with exit code 1;
- rewrites the suffix line in every `custom-suffix.js` and updates every `custom-suffix.json` under the package directory (skipping `node_modules` and dot dirs), and fails if there is no `custom-suffix.json`. Re-running with the same suffix changes nothing;
- also handles libraries built with 3.0.0, whose `custom-suffix.js` imports `custom-suffix.json`: there only the JSON is updated. A `custom-suffix.js` in neither format makes it fail;
- checks everything first, including the Angular patch below, and writes nothing if any check fails.
---

## 🅰 Angular Wrapper Integration

This plugin was designed with the official [`angularOutputTarget`](https://stenciljs.com/docs/angular) in mind. For the angular wrapper to work with custom suffixes, a manual patch of the different generated files must be done. 

By adding another argument to the `set-custom-suffix` script, this patching can be automated:

```bash
"postinstall": "set-custom-suffix --set your-suffix --target @your-org/your-library --angular @your-org/your-angular-wrapper"
```

This will patch the following files in the angular wrapper project:
- `./fesm5.js`
- `./fesm2015.js`
- `./directives/proxies.d.ts`

These files are generated by the `angular-output-target` in your Stencil library, and is now patched to use the same suffix as the web components. Angular requires static tag names at build time, and cannot resolve them at runtime like web components can, at least as far as I've been able to determine, so a manual patch is necessary.

Only selectors of this library's tags (read from the `custom-suffix.js` files anywhere in the library's package directory, skipping `node_modules` and dot dirs) are patched. Re-running with the same suffix is a no-op, and a new suffix replaces the old one. If no selector matches, or any of the library's tags is still left unpatched, the command exits non-zero, names each `file: tag`, and changes no files at all (the library's `custom-suffix.json` included). Selectors in single, double or backtick quotes are patched.

---

### Patching a directory instead of an installed package

`--target-dir <path>` and `--angular-dir <path>` take a package directory instead of a package name. Use them with tools that copy a package somewhere else for editing, such as `pnpm patch`:

```bash
pnpm patch @your-org/your-library@1.2.3 --edit-dir /tmp/lib
set-custom-suffix --set your-suffix --target-dir /tmp/lib
pnpm patch-commit /tmp/lib
```

Files are written by replacing them rather than editing them in place. This leaves hardlinked copies in the pnpm and bun global stores untouched.

---

## 🔃 Updating Tag Names

After configuring the suffix (and running the angular patch if applicable), you must update all places where the tag names from the component library are used in your consuming app. This includes test, html templates, and any `querySelector` calls. Any reference to the original tag names must be updated to include the suffix.

--- 

## ❗ Limitations

- Only transforms **`standalone`** (v5) and **`dist-custom-elements`** (v4) output targets (not `loader-bundle` / `dist`).
- Requires `compat.additionalTagTransformers: true` (v5) or `extras.additionalTagTransformers: true` (v4).
- On v4, requires `export { setTagTransformer } from '@stencil/core';` in `src/index.ts`.
- On v4, `stencil build --dev` doesn't build `dist-custom-elements`, so there is nothing to suffix and the target only logs an info message. Use `stencil build --dev --esm` to test suffixes locally.
- All packages need to be in the same node_modules tree.
- Requires consumer apps to set the suffix with `set-custom-suffix`.  
- Production builds (`stencil build` without `--dev` or `--watch`) always reset the suffix in `custom-suffix.js` and `custom-suffix.json` to `""`, so a suffix set while developing is never published. Dev and watch builds keep a suffix set with `set-custom-suffix`; if the existing `custom-suffix.js` has no valid suffix line (or the output dirs disagree), they reset it to `""` and warn (expected once after upgrading from 3.0.0). `devMode: true` in `stencil.config.ts` also counts as a dev build, so a plain `stencil build` keeps the suffix there; publish from a production build. Stencil v5 skips custom output targets in `--dev` builds by default; this target opts out with `skipInDev: false`.
- Multiple apps must use **different suffixes** to avoid conflicts.
- Multiple versions of the same library in one app is not supported.
- With a shared runtime (`externalRuntime: true` on v4 `dist-custom-elements` or on v5 `standalone`; v5 defaults to `false`), several libraries share one `@stencil/core` runtime instance (same app bundle, or microfrontends sharing `@stencil/core` via Module Federation/import maps), and that runtime keeps only one tag transformer. Libraries built with this target (3.2.0 or later) handle this: each registers its tags and suffix in a shared registry on `globalThis` (keyed by `Symbol.for("stencil-custom-suffix-output-target/registry@1")`) and they all install one transformer that knows every registered library, so the order in which they load doesn't matter. If two libraries register the same tag, the first one's suffix wins and a warning is logged. A transformer from anything else (another tool, or a library built with an older version of this target) still replaces ours: v4 warns when that happens, v5 overwrites silently. Where the runtime exports `transformTag` (v4 `externalRuntime: true`, v5 `standalone`), `custom-suffix.js` then logs a warning, once, that names the replaced tag. Detection is best-effort: it runs at load, after each plugin library registers, and on the first `tagName()`/`isTag()` calls (up to 3 passing checks), so a foreign transformer installed later with no new registration isn't detected. Workaround for that case: use `externalRuntime: false` (the v5 default), so each library bundles its own runtime and transformer. This also applies to libraries built with 3.1 or older: if one of them loads (calls `setTagTransformer`) before a 3.2+ library, the 3.2+ library replaces its transformer. Its tags then lose their suffix, silently on v5 and with only Stencil's generic "tagTransformer has already been set" warning on v4, because old libraries have no detection. When plugin libraries share a runtime, rebuild all of them with 3.2 or later. A different version of the same library with a different tag list (for example a pinned older release in a microfrontend) gets its own registry entry. Where two entries share a tag with different suffixes, the first one wins, and `tagName()`/`isTag()` of both return the suffix that is actually rendered.
- Requres manual updating of all places where tag names from the component library are used in the consuming app (e.g. in Angular templates, or `querySelector` calls).

### Hand-written tag comparisons

Since 3.0, only code routed through Stencil's `transformTag` gets the suffix. Inside your library, these patterns still use the unsuffixed name:

- `tagName` / `nodeName` / `localName` comparisons
- `.matches('my-tag')`
- tag checks on `event.composedPath()`
- `querySelector` in code Stencil doesn't transform
- hand-written `customElements.get()` / `customElements.whenDefined()`
- tag selectors in global CSS
- tests asserting literal tag names

Unaffected: JSX / `h()`, component CSS, `this.el.querySelector()` / `this.el.closest()`, and component registration.

These fail silently, and only when a suffix is set. Run component tests or Storybook with a suffix set (e.g. `set-custom-suffix --set test --target-dir .`) to catch them. The fix is to compare against the transformed name:

```ts
import { transformTag } from '@stencil/core';

if (el.tagName.toLowerCase() === transformTag('my-tag')) { /* ... */ }
```

---

## 🔍 Lint Rule: `require-transform-tag`

The package ships an ESLint plugin, also loadable as an oxlint JS plugin, with one rule: `require-transform-tag`. It flags tag names from your library that Stencil won't add the suffix to (see [Hand-written tag comparisons](#hand-written-tag-comparisons)).

**Why:** Stencil only rewrites tag names in h()/JSX, bare `document.createElement(...)`, bare `customElements.get|define|whenDefined(...)`, and plain string-literal selectors in `querySelector`/`querySelectorAll`/`closest`. Other hand-written tag names keep the unsuffixed name. This fails silently, and only when a suffix is set.

**What it checks:**

| Position | Example | Fix |
| --- | --- | --- |
| `tagName` / `nodeName` comparisons (`===`, `!==`, `==`, `!=`, either side, optional chaining) and `switch` cases | `el.tagName === 'MY-X'` | `el.tagName === transformTag('my-x').toUpperCase()` |
| `tagName` / `nodeName` compared with a lowercase or mixed-case literal | `el.tagName === 'my-x'` | report only: it never matches, because HTML `tagName`/`nodeName` is uppercase |
| `localName` comparisons | `el.localName === 'my-x'` | `el.localName === transformTag('my-x')` |
| `matches` / `webkitMatchesSelector` | `el.matches('my-x')` | `el.matches(transformTag('my-x'))` |
| `createElement` / `customElements.*` on anything other than the bare globals | `el.ownerDocument.createElement('my-x')` | `...createElement(transformTag('my-x'))` |
| `define` / `whenDefined` on a receiver other than the bare `customElements` global whose name looks like a registry (`customElements` or contains `registry`, any case), or with a tag listed in `componentsDts` | `registry.define('my-x', X)` | `registry.define(transformTag('my-x'), X)` |
| Functions listed in `helpers` (string or array arguments; the literal's case is kept) | `isInside(e, ['MY-X'])` | `isInside(e, [transformTag('my-x').toUpperCase()])` |
| `querySelector` / `querySelectorAll` / `closest`, **only** for tag names built at runtime | ``el.closest(`my-${kind}`)`` | report only |

- The fix adds `transformTag` to your `@stencil/core` import, or reuses an existing import: named, aliased (`tt('my-x')`) or namespace (`import * as S` → `S.transformTag('my-x')`, no import added).
- A new import goes after the last import, so `eslint-disable-next-line` comments above imports keep their target. In a file without imports it goes after the directive prologue (`'use strict'`) and after a leading license header (`/*!` or `@license`) or block comment followed by a blank line, but before a JSDoc attached to the first statement and before a leading `eslint-disable-next-line` line comment.
- If the `transformTag` binding (or the name the new import would use) is shadowed where the tag is used, the problem is reported without a fix.
- Selectors with more than a tag name (`'my-x > div'`) are reported without a fix.
- Tag names built at runtime (template literals with expressions, `'my-' + kind`) in these positions are reported without a fix. Wrap the full tag name: ``transformTag(`my-${kind}`)``.
- `get` on a custom registry (`registry.get('my-x')`) is not reported, to avoid false positives on `Map#get` and similar; only `customElements.get` reached through a property (`window.customElements.get`) is. Wrap those by hand.
- `componentsDts` is re-read when the file's modification time changes, so long-running lint servers pick up new tags after a rebuild.
- Code already inside `transformTag(...)` (named, aliased or namespace import of `@stencil/core`; a local function named `transformTag` doesn't count) and strings outside these positions (ids such as ``my-listbox-${n}``) are not reported.

**Options** (`prefix` or `componentsDts` is required):

| Option | Type | Description |
| --- | --- | --- |
| `prefix` | `string \| string[]` | Tag prefixes, matched case-insensitively (e.g. `"my-"`). |
| `componentsDts` | `string` | Path to Stencil's generated `components.d.ts`, resolved from the lint working directory. Only tags in its `HTMLElementTagNameMap` are reported. If the file doesn't exist (e.g. before the first build), the rule falls back to `prefix`. If `prefix` isn't set either, it reports a configuration error. Without `prefix`, the prefixes for runtime-built names come from the tag list (text up to and including the first `-`). |
| `helpers` | `string[]` | Function names whose arguments are tag names. Default `[]`. |

**ESLint (flat config):**

```js
// eslint.config.js
import customSuffix from 'stencil-custom-suffix-output-target/eslint-plugin';

export default [
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: { 'custom-suffix': customSuffix },
    rules: {
      'custom-suffix/require-transform-tag': [
        'error',
        { componentsDts: 'src/components.d.ts', prefix: 'my-' },
      ],
    },
  },
];
```

**oxlint:**

```json
{
  "jsPlugins": ["stencil-custom-suffix-output-target/eslint-plugin"],
  "rules": {
    "stencil-custom-suffix-output-target/require-transform-tag": [
      "error",
      { "componentsDts": "src/components.d.ts", "prefix": "my-" }
    ]
  }
}
```

Every fix that needs the import carries it, so a suppressed or skipped fix never leaves the others without the import. ESLint merges and re-runs fixes until the file is stable, so one `eslint --fix` fixes everything. oxlint applies fixes in a single pass and drops overlapping ones: in a file without the import, each `oxlint --fix` run applies one fix (plus the import). Run it again, or add `import { transformTag } from '@stencil/core'` first, after which all fixes apply in one run.

**Types:** the plugin's `.d.ts` files import types from `eslint`, which is an optional peer dependency. If you use the plugin from TypeScript without `eslint` installed (e.g. oxlint only), enable `skipLibCheck` or install `eslint` (types only). The plugin is exported as `stencil-custom-suffix-output-target/eslint-plugin`; the compiled files are also reachable through the `./dist/*` export, but that path is not a stable API.

---

## ❓ FAQ

**Q: What happens if two apps use the same suffix?**  
Then you’re back to name collisions. Each app must choose a unique suffix.  

**Q: Does this affect performance?**  
No, the suffix is resolved at build time and read once at runtime.  

**Q: Can I use this without Angular?**  
Yes — it works with plain web components or other frameworks as long as you set the suffix with `set-custom-suffix` and consume the components from the `standalone` (v5) or `dist-custom-elements` (v4) output target (e.g. the `dist/components` folder).

**Q: What if I forget to set a suffix?**  
If no suffix is set, the default tag names will be used, which may cause conflicts if multiple versions are loaded together, but it will not break the build as long as the tag names in your source corresponds with the suffix.

---
