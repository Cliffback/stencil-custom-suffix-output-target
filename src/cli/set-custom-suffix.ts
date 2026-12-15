#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hideBin } from 'yargs/helpers';
import { CliError, parseArgs, run } from './set-custom-suffix-core.ts';

function resolvePackageDir(packageName: string): string {
  const pkgJsonUrl = import.meta.resolve(`${packageName}/package.json`);
  return path.dirname(fileURLToPath(new URL(pkgJsonUrl)));
}

try {
  run(parseArgs(hideBin(process.argv)), {
    resolvePackageDir,
    log: (message) => console.log(message),
  });
} catch (error) {
  if (!(error instanceof CliError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
