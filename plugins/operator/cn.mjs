#!/usr/bin/env node
import { runOperatorCli } from './lib/cli.mjs';

const exitCode = await runOperatorCli(process.argv.slice(2));
if (exitCode !== 0) {
  process.exitCode = exitCode;
}
