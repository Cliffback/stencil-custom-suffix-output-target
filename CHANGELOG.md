# Changelog

## [3.4.0](https://github.com/Cliffback/stencil-custom-suffix-output-target/compare/v3.3.1...v3.4.0) (2026-12-30)


### Features

* add checkTagLiterals option to fail the build on untransformed tag literals ([#83](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/83)) ([dd35769](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/dd357695217f9201f459e9e86a6f3a2af63f08ee))

## [3.3.1](https://github.com/Cliffback/stencil-custom-suffix-output-target/compare/v3.3.0...v3.3.1) (2026-12-30)


### Bug Fixes

* allow underscores in suffix values ([#81](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/81)) ([d590db2](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/d590db2ae1c0bdc223a1f080e781b5f17e13042c))

## [3.3.0](https://github.com/Cliffback/stencil-custom-suffix-output-target/compare/v3.2.0...v3.3.0) (2026-12-30)


### Features

* add require-transform-tag lint rule for ESLint and oxlint ([#79](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/79)) ([a42dde1](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/a42dde14347e3bf32586706698aaea298c35cd72))

## [3.2.0](https://github.com/Cliffback/stencil-custom-suffix-output-target/compare/v3.1.0...v3.2.0) (2026-12-21)


### Features

* share one tag transformer between libraries on a common Stencil runtime and warn when a foreign transformer replaces it ([#77](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/77)) ([5a3f64f](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/5a3f64fe0fdbdeb98c240c1812ebe9886a68a345))

## [3.1.0](https://github.com/Cliffback/stencil-custom-suffix-output-target/compare/v3.0.0...v3.1.0) (2026-12-16)


### Features

* embed the suffix in custom-suffix.js instead of importing custom-suffix.json ([#72](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/72)) ([d5770f1](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/d5770f1f5d59f39f6f6a0ee354c3429ad7a31b6d))


### Bug Fixes

* keep the CLI-set suffix in dev and watch rebuilds ([252269b](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/252269b5d44318ff23ed7c1a95935bcfcdcb650e))
* report one info instead of missing-index warnings when Stencil v4 skips dist-custom-elements ([#76](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/76)) ([ce7430a](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/ce7430a337014706d042bdb02f9df092b9fabf23))
* run the output target in Stencil v5 --dev builds (skipInDev: false), so dev builds get custom-suffix.js ([252269b](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/252269b5d44318ff23ed7c1a95935bcfcdcb650e))

## [3.0.0](https://github.com/Cliffback/stencil-custom-suffix-output-target/compare/v2.1.0...v3.0.0) (2026-12-16)


### ⚠ BREAKING CHANGES

* **cli:** --set must match ^[a-z0-9]+(-[a-z0-9]+)*$ (a leading '-' is rejected; the CLI adds '--'). The CLI updates every custom-suffix.json in the package and fails if there is none. --angular patching is strict: exit 1 and no writes if any own-tag selector stays unpatched. scripts/ is no longer published; the bin is dist/cli/set-custom-suffix.js.
* hand-written tag name comparisons in component source (e.g. el.tagName === 'MY-TAG') are no longer rewritten; compare against transformTag('my-tag') instead. Requires compat.additionalTagTransformers.

### Features

* support Stencil v4 and v5 via setTagTransformer ([#59](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/59)) ([fbeb145](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/fbeb1457b8e6eca84dfe12809d0f02777905e6de))
* warn on tag literals not routed through transformTag and add isTag helper ([#64](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/64)) ([0460250](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/0460250851b3298ab9c76acdbfc625b2c3004069))


### Bug Fixes

* **cli:** ignore comments when patching and checking Angular selectors ([#70](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/70)) ([656bcd4](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/656bcd45b24760ecaf4c314a5221e259c509c554))
* fail on unpatched Angular selectors and tolerate whitespace ([#65](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/65)) ([56ef86f](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/56ef86fba5ba6feac025723f89ae12bae0ccc7cf))
* **tag-literal-check:** ignore object keys and h() prop values ([#71](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/71)) ([1a349e8](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/1a349e88834d43dd4c231884a46edba85bcd15ce))
* **tag-literal-check:** ignore Stencil 4.39 unminified defineCustomElement components block ([#69](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/69)) ([2edeba0](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/2edeba00fa4205c3365e6eec5adef1a268812fef))


### Code Refactoring

* **cli:** port set-custom-suffix to TypeScript with config discovery and suffix validation ([b2dc5a4](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/b2dc5a40f522c644b72c263d982bcb083c592f0e))

## [2.1.0](https://github.com/Cliffback/stencil-custom-suffix-output-target/compare/v2.0.5...v2.1.0) (2026-11-12)


### Features

* add --target-dir and --angular-dir options ([#57](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/57)) ([2face8a](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/2face8a172bdb53edd607b887f3ac7f4d4d2c99a))

## [2.0.5](https://github.com/Cliffback/stencil-custom-suffix-output-target/compare/v2.0.4...v2.0.5) (2026-10-31)


### Bug Fixes

* **deps:** bump postcss-selector-parser to ^7.1.7 ([#55](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/55)) ([10da924](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/10da924957f570234185318856fcdd078dd68a52))

## [2.0.4](https://github.com/Cliffback/stencil-custom-suffix-output-target/compare/v2.0.3...v2.0.4) (2026-10-21)


### Bug Fixes

* add JSON import attribute to custom suffix import ([#51](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/51)) ([e98ae7e](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/e98ae7e9b1fdbed9256f8d308d3ffe3f3d9ca291))

## [2.0.3](https://github.com/Cliffback/stencil-custom-suffix-output-target/compare/v2.0.2...v2.0.3) (2026-08-06)


### Bug Fixes

* skip components whose files cannot be read ([#48](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/48)) ([1739240](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/17392408578c7443a416ce62e0818f6a337d0cee))

## [2.0.2](https://github.com/Cliffback/stencil-custom-suffix-output-target/compare/v2.0.1...v2.0.2) (2026-05-28)


### Bug Fixes

* support Stencil &gt;=4.43 lazy CSS arrow function emission ([#44](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/44)) ([442ae2e](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/442ae2ed2980e05138fe51558bc06c8b777db915))

## [2.0.1](https://github.com/Cliffback/stencil-custom-suffix-output-target/compare/v2.0.0...v2.0.1) (2026-02-02)


### Bug Fixes

* revert onSlotchange  ([273b000](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/273b000075111ff7c5b36c02ca1e9301dcf29189))

## [2.0.0](https://github.com/Cliffback/stencil-custom-suffix-output-target/compare/v1.6.1...v2.0.0) (2026-01-30)


### ⚠ BREAKING CHANGES

* support stencil v4.39.0+ ([#37](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/37))

### Features

* patch slotted css ([#41](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/41)) ([66500b4](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/66500b42cb0cee9dab57cc30bc379a7b6c5466c8))
* support onSlotchange ([#40](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/40)) ([f393fb0](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/f393fb03fede21af74add1ac862e240dbc05ed9b))


### Bug Fixes

* satisfy OutputTarget type ([#32](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/32)) ([a1c7928](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/a1c79282bcc63fa44e0bf68dcc3bbc4989c81bfd))
* support stencil v4.39.0+ ([#37](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/37)) ([505caa5](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/505caa552c80df11561752c0363ea06eb5dfd0ae))

## [1.6.1](https://github.com/Cliffback/stencil-custom-suffix-output-target/compare/v1.6.0...v1.6.1) (2026-01-12)


### Bug Fixes

* **script:** better error handling ([#35](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/35)) ([049f17e](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/049f17e1d6c3290cf42b3312ff9f78f1a52d2020))

## [1.6.0](https://github.com/Cliffback/stencil-custom-suffix-output-target/compare/v1.5.0...v1.6.0) (2026-01-08)


### Features

* **script:** more robust target package import handling ([#33](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/33)) ([2258a1e](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/2258a1eff517cc4e309aa7c25d9d2e85b7fcd91b))

## [1.5.0](https://github.com/Cliffback/stencil-custom-suffix-output-target/compare/v1.4.0...v1.5.0) (2025-11-13)


### Features

* add wildcard support for fesm*.js files in patching script ([#24](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/24)) ([939c72f](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/939c72f139d668d5f702f446f393275f34d5c574))

## [1.4.0](https://github.com/Cliffback/stencil-custom-suffix-output-target/compare/v1.3.1...v1.4.0) (2025-10-10)


### Features

* add support for document.createElement ([#17](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/17)) ([ba844d0](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/ba844d0eba7668a89c4d2e293b1195291c3d7f32))

## [1.3.1](https://github.com/Cliffback/stencil-custom-suffix-output-target/compare/v1.3.0...v1.3.1) (2025-10-03)


### Bug Fixes

* update script to use double dash ([#15](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/15)) ([9d7ef57](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/9d7ef57bef020f57579c67ca1087416a3d50e1a9))

## [1.3.0](https://github.com/Cliffback/stencil-custom-suffix-output-target/compare/v1.2.0...v1.3.0) (2025-10-03)


### Features

* patch components.d.ts ([#11](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/11)) ([d4dc157](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/d4dc157baf0c9c00e3f56f6dc0f673b3ba8c66ae))

## [1.2.0](https://github.com/Cliffback/stencil-custom-suffix-output-target/compare/v1.1.0...v1.2.0) (2025-08-25)


### Features

* add angular wrapper patch script ([#3](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/3)) ([7ed7987](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/7ed798710a53a363ef0b8ee2a60a3efd6c48e030))


### Bug Fixes

* remove icons ([#2](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/2)) ([2597c4c](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/2597c4cd1cf2d2e26e43fbadee96fca823fb9baf))

## [1.1.0](https://github.com/Cliffback/stencil-custom-suffix-output-target/compare/v1.0.2...v1.1.0) (2025-08-22)


### Features

* add set-custom-suffix script ([#1](https://github.com/Cliffback/stencil-custom-suffix-output-target/issues/1)) ([e08fc54](https://github.com/Cliffback/stencil-custom-suffix-output-target/commit/e08fc547a73f21a569afc96dd4ef686776a73400))

## [1.0.2](https://github.com/Cliffback/stencil-custom-suffix-output-target/compare/v1.0.1...v1.0.2) (2025-08-22)


### Documentation

* Updated README

## [1.0.1](https://github.com/Cliffback/stencil-custom-suffix-output-target/compare/v1.0.0...v1.0.1) (2025-08-22)


### Documentation

* Updated README

## [1.0.0](https://github.com/Cliffback/stencil-custom-suffix-output-target/releases/tag/v1.0.0) (2025-08-22)


### Features

* Initial release of stencil-custom-suffix-output-target
