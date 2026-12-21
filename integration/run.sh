#!/usr/bin/env bash
# Integration smoke test: pack the plugin, install the tarball (not a link) into a
# probe project, run a real `stencil build`, apply a suffix with the packaged
# `set-custom-suffix` bin, and check the result in Chromium with Playwright.
#
# Usage: STENCIL_VERSION=4.45.6 bash integration/run.sh
#        STENCIL_VERSION=5.0.0-rc.23 bash integration/run.sh
# Set SKIP_SUFFIX=1 to skip the CLI step (the smoke test must then fail).
set -euo pipefail

: "${STENCIL_VERSION:?set STENCIL_VERSION, e.g. 4.45.6 or 5.0.0-rc.23}"
SUFFIX_ARG="${SUFFIX_ARG:-x}"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
INTEGRATION="$ROOT/integration"

major="${STENCIL_VERSION%%.*}"
case "$major" in
  4 | 5) PROBE="$INTEGRATION/probe-v$major" ;;
  *) echo "Unsupported STENCIL_VERSION: $STENCIL_VERSION" >&2; exit 1 ;;
esac

echo "::group::Build and pack plugin"
cd "$ROOT"
npm run build
PACK_DIR="$(mktemp -d)"
trap 'rm -rf "$PACK_DIR"' EXIT
TARBALL="$PACK_DIR/$(npm pack --silent --pack-destination "$PACK_DIR" | tail -n 1)"
echo "Packed $TARBALL"
echo "::endgroup::"

echo "::group::Install probe (@stencil/core@$STENCIL_VERSION + tarball)"
cd "$PROBE"
rm -rf node_modules dist www src/components.d.ts package-lock.json
npm install --no-save --no-package-lock --no-audit --no-fund \
  "@stencil/core@$STENCIL_VERSION" "$TARBALL"
node -p "'@stencil/core ' + require('./node_modules/@stencil/core/package.json').version"
echo "::endgroup::"

echo "::group::stencil build"
npx --no-install stencil build
echo "::endgroup::"

if [ "${SKIP_SUFFIX:-}" = "1" ]; then
  echo "SKIP_SUFFIX=1: not running set-custom-suffix"
else
  echo "::group::set-custom-suffix (bin from tarball)"
  npx --no-install set-custom-suffix --set "$SUFFIX_ARG" --target-dir .
  echo "::endgroup::"

  # Every custom-suffix.js and custom-suffix.json must hold the given suffix,
  # and no custom-suffix.js may go missing between builds.
  expect_suffix() {
    local want="$1" file files js_count
    files="$(find . -path ./node_modules -prune -o -name 'custom-suffix.js' -print -o -name 'custom-suffix.json' -print)"
    js_count="$(printf '%s\n' "$files" | grep -c 'custom-suffix\.js$' || true)"
    if [ "$js_count" = "0" ] || { [ -n "${EXPECTED_JS_COUNT:-}" ] && [ "$js_count" != "$EXPECTED_JS_COUNT" ]; }; then
      echo "expected ${EXPECTED_JS_COUNT:-some} custom-suffix.js files, found $js_count" >&2
      exit 1
    fi
    EXPECTED_JS_COUNT="$js_count"
    for file in $files; do
      if ! grep -qF "\"$want\"" "$file"; then
        echo "$file: expected suffix \"$want\":" >&2
        grep -n 'suffix' "$file" >&2 || cat "$file" >&2
        exit 1
      fi
    done
    echo "All custom-suffix files hold \"$want\""
  }

  echo "::group::Dev rebuild keeps the suffix"
  expect_suffix "--$SUFFIX_ARG"
  # v4 only builds dist-custom-elements in dev builds with --esm. Delete the
  # index.js files (custom-suffix.js holds the suffix to keep) so the check
  # can't pass on output left by the previous build.
  index_count="$(find dist -name index.js | wc -l)"
  find dist -name index.js -delete
  if [ "$major" = "4" ]; then
    npx --no-install stencil build --dev --esm
  else
    npx --no-install stencil build --dev
  fi
  if [ "$(find dist -name index.js | wc -l)" != "$index_count" ]; then
    echo "dev build did not rebuild all $index_count index.js files" >&2
    exit 1
  fi
  expect_suffix "--$SUFFIX_ARG"
  echo "::endgroup::"

  if [ "$major" = "4" ]; then
    echo "::group::Plain v4 dev build logs one info and no warnings"
    dev_log="$(npx --no-install stencil build --dev 2>&1)"
    printf '%s\n' "$dev_log"
    if ! printf '%s\n' "$dev_log" | tr -s ' \n' '  ' | grep -qF -- 'buildDist is false'; then
      echo "expected the dev-build info message" >&2
      exit 1
    fi
    if printf '%s\n' "$dev_log" | grep -qE '\[ WARN|was not found'; then
      echo "expected no warnings in a plain v4 dev build" >&2
      exit 1
    fi
    echo "::endgroup::"
  fi

  echo "::group::Production build resets the suffix"
  npx --no-install stencil build
  expect_suffix ""
  npx --no-install set-custom-suffix --set "$SUFFIX_ARG" --target-dir .
  echo "::endgroup::"

  # A second library with q-* tags and its own suffix. Its externalRuntime
  # output shares the Stencil runtime with the first one on one page.
  echo "::group::Second library sharing the runtime"
  SECOND="$(mktemp -d)"
  trap 'rm -rf "$PACK_DIR" "$SECOND"' EXIT
  cp -r "$PROBE/src" "$PROBE/stencil.config.ts" "$PROBE/tsconfig.json" "$PROBE/package.json" "$SECOND/"
  ln -s "$PROBE/node_modules" "$SECOND/node_modules"
  find "$SECOND/src" -type f -exec sed -i -e 's/p-parent/q-parent/g' -e 's/p-child/q-child/g' -e 's/PParent/QParent/g' -e 's/PChild/QChild/g' {} +
  for f in "$SECOND"/src/components/p-*.tsx; do mv "$f" "$(dirname "$f")/q-$(basename "$f" | cut -c3-)"; done
  sed -i "s/namespace: 'probe'/namespace: 'probeq'/" "$SECOND/stencil.config.ts"
  (cd "$SECOND" && npx --no-install stencil build && npx --no-install set-custom-suffix --set "${SUFFIX_ARG}q" --target-dir .)
  echo "::endgroup::"
fi

echo "::group::Playwright smoke test"
cd "$INTEGRATION"
if [ ! -d node_modules/@playwright/test ]; then
  npm ci --no-audit --no-fund
fi
PROBE_DIR="$PROBE" SECOND_DIR="${SECOND:-}" STENCIL_MAJOR="$major" TAG_SUFFIX="--$SUFFIX_ARG" \
  npx --no-install playwright test
echo "::endgroup::"
