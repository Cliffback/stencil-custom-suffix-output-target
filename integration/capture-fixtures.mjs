#!/usr/bin/env node
// Captures RAW Stencil output (no custom-suffix output target) from the
// integration probes into src/test/fixtures/<major>/.
//
// Usage: npm run fixtures:capture
//   STENCIL_V4_VERSION  default 4.45.6
//   STENCIL_V5_VERSION  default 5.0.0-rc.23
//
// The probes' stencil.config.ts include customSuffixOutputTarget() for
// integration/run.sh. To keep the fixtures raw, each probe is copied to a
// scratch dir, the plugin import and call are stripped from the config (the
// script fails if they aren't found), and the pinned @stencil/core is
// installed there. The probe dirs themselves are never touched, so this
// neither depends on nor clobbers run.sh state. Output is deterministic for a
// fixed Stencil version: a second run gives no diff.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const fixturesRoot = path.join(repoRoot, 'src/test/fixtures');

const probes = [
  {
    name: 'v4',
    dir: path.join(repoRoot, 'integration/probe-v4'),
    version: process.env.STENCIL_V4_VERSION ?? '4.45.6',
  },
  {
    name: 'v5',
    dir: path.join(repoRoot, 'integration/probe-v5'),
    version: process.env.STENCIL_V5_VERSION ?? '5.0.0-rc.23',
  },
];

const PLUGIN_IMPORT =
  /^import \{ customSuffixOutputTarget \} from 'stencil-custom-suffix-output-target';\n/m;
const PLUGIN_CALL = /^\s*customSuffixOutputTarget\(\),\n/m;

function stripPlugin(config, name) {
  for (const pattern of [PLUGIN_IMPORT, PLUGIN_CALL]) {
    if (!pattern.test(config)) {
      throw new Error(`${name}: stencil.config.ts does not match ${pattern}`);
    }
    config = config.replace(pattern, '');
  }
  if (config.includes('customSuffix')) {
    throw new Error(`${name}: plugin reference left in stencil.config.ts`);
  }
  return config;
}

function buildRaw({ name, dir, version }) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), `capture-${name}-`));
  for (const entry of ['src', 'tsconfig.json', 'package.json']) {
    fs.cpSync(path.join(dir, entry), path.join(work, entry), {
      recursive: true,
      filter: (src) => path.basename(src) !== 'components.d.ts',
    });
  }
  const config = fs.readFileSync(path.join(dir, 'stencil.config.ts'), 'utf8');
  fs.writeFileSync(
    path.join(work, 'stencil.config.ts'),
    stripPlugin(config, name),
  );
  const run = (cmd, args) =>
    execFileSync(cmd, args, {
      cwd: work,
      stdio: ['ignore', 'inherit', 'inherit'],
    });
  run('npm', [
    'install',
    '--no-save',
    '--no-package-lock',
    '--no-audit',
    '--no-fund',
    `@stencil/core@${version}`,
  ]);
  run('npx', ['--no-install', 'stencil', 'build']);
  return work;
}

// Copies every dist/<dir> that has an index.js (all *.js files, including
// runtime.js, loader.js and hashed chunks) plus dist/types/components.d.ts.
function capture(probe) {
  const work = buildRaw(probe);
  try {
    const dist = path.join(work, 'dist');
    const outRoot = path.join(fixturesRoot, probe.name);
    fs.rmSync(outRoot, { recursive: true, force: true });
    const written = [];
    const copy = (from, to) => {
      if (/custom-suffix/.test(path.basename(from))) {
        throw new Error(`${probe.name}: custom-suffix artefact ${from}`);
      }
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
      written.push(path.relative(repoRoot, to));
    };
    const outputDirs = fs
      .readdirSync(dist, { withFileTypes: true })
      .filter(
        (e) =>
          e.isDirectory() && fs.existsSync(path.join(dist, e.name, 'index.js')),
      )
      .map((e) => e.name)
      .sort();
    for (const outDir of outputDirs) {
      const files = fs
        .readdirSync(path.join(dist, outDir))
        .filter((f) => f.endsWith('.js'))
        .sort();
      for (const file of files) {
        copy(path.join(dist, outDir, file), path.join(outRoot, outDir, file));
      }
    }
    copy(
      path.join(dist, 'types/components.d.ts'),
      path.join(outRoot, 'types/components.d.ts'),
    );
    return written;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

for (const probe of probes) {
  const written = capture(probe);
  console.log(
    `${probe.name} (@stencil/core@${probe.version}): ${written.length} files`,
  );
  for (const file of written) console.log(`  ${file}`);
}
