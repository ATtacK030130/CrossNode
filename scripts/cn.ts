#!/usr/bin/env node
import { runOperatorCli } from '../packages/operator-bridge/src/cli.ts';

const exitCode = await runOperatorCli(process.argv.slice(2));
if (exitCode !== 0) {
  process.exitCode = exitCode;
}
