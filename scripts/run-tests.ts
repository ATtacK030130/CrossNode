import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type TestTier = 'unit' | 'integration' | 'browser';

export interface TierClassification {
  unit: string[];
  integration: string[];
  browser: string[];
}

const root = fileURLToPath(new URL('..', import.meta.url));
const testsDir = path.join(root, 'tests');

const BROWSER_PATTERN =
  /playwright-core|chromium\.launch|VisualBrowser|task-browser|TaskBrowser/;
const ENV_MUTATION_PATTERN = /process\.env\.[A-Z0-9_]+\s*=|delete\s+process\.env\./;
const INTEGRATION_PATTERN =
  /spawn\(|execFile|Host\.open|CoordinatorBackend|createFixture|ssh2|createServer|windowsExecution|runRemote|AgentHost|ConnectionService|PersistentRunner/;

/** Deterministically partition all `tests/*.test.ts` files into 3 disjoint execution tiers. */
export function classifyTests(dir = testsDir): TierClassification {
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.test.ts'))
    .sort();
  const result: TierClassification = { unit: [], integration: [], browser: [] };
  for (const name of files) {
    const rel = `tests/${name}`;
    const source = fs.readFileSync(path.join(dir, name), 'utf8');
    if (name.includes('browser') || BROWSER_PATTERN.test(source)) {
      result.browser.push(rel);
    } else if (INTEGRATION_PATTERN.test(source) || ENV_MUTATION_PATTERN.test(source)) {
      result.integration.push(rel);
    } else {
      result.unit.push(rel);
    }
  }
  return result;
}

/** Round-robin sharding balances slower files evenly across shards (1-indexed). */
export function selectShard(files: readonly string[], index: number, total: number): string[] {
  if (!Number.isInteger(index) || !Number.isInteger(total) || total < 1 || index < 1 || index > total) {
    throw new Error(`Invalid shard specification ${index}/${total}. Expected 1..total.`);
  }
  return files.filter((_, i) => i % total === index - 1);
}

const DEFAULT_CONCURRENCY: Record<TestTier, number> = {
  unit: 6,
  integration: 3,
  browser: 2,
};

function parseShard(raw: string | undefined): { index: number; total: number } | null {
  if (!raw) return null;
  const match = raw.match(/^(\d+)\/(\d+)$/);
  if (!match) throw new Error(`Invalid --shard value "${raw}". Use format i/n (e.g. 1/3).`);
  return { index: Number(match[1]), total: Number(match[2]) };
}

function normalizedTestEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (process.platform === 'win32') {
    for (const key of ['TEMP', 'TMP'] as const) {
      const value = env[key];
      if (!value) continue;
      try {
        env[key] = fs.realpathSync.native(value);
      } catch {
        /* Keep original env var if realpath cannot resolve it. */
      }
    }
  }
  return env;
}

function supportsTestIsolationFlag(): boolean {
  const major = Number(process.versions.node.split('.')[0]);
  return Number.isFinite(major) && major >= 23;
}

async function runNodeTest(files: string[], concurrency: number): Promise<number> {
  if (files.length === 0) return 0;
  const args = [
    '--test',
    ...(supportsTestIsolationFlag() ? ['--test-isolation=process'] : []),
    `--test-concurrency=${concurrency}`,
    ...files,
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      args,
      { cwd: root, stdio: 'inherit', windowsHide: true, env: normalizedTestEnv() },
    );
    child.once('error', reject);
    child.once('close', (code) => resolve(code ?? 1));
  });
}

async function main() {
  const argv = process.argv.slice(2);
  const classified = classifyTests();

  if (argv.includes('--list')) {
    const total = classified.unit.length + classified.integration.length + classified.browser.length;
    console.log(
      JSON.stringify(
        {
          total,
          tiers: {
            unit: { count: classified.unit.length, default_concurrency: DEFAULT_CONCURRENCY.unit },
            integration: {
              count: classified.integration.length,
              default_concurrency: DEFAULT_CONCURRENCY.integration,
            },
            browser: {
              count: classified.browser.length,
              default_concurrency: DEFAULT_CONCURRENCY.browser,
            },
          },
        },
        null,
        2,
      ),
    );
    return;
  }

  const tierArg = argv.find((a) => !a.startsWith('--')) ?? 'unit';
  const shardArg = argv.find((a) => a.startsWith('--shard='))?.slice('--shard='.length);
  const concArg = argv.find((a) => a.startsWith('--concurrency='))?.slice('--concurrency='.length);
  const shard = parseShard(shardArg);
  const customConc = concArg ? Number(concArg) : null;
  if (customConc !== null && (!Number.isInteger(customConc) || customConc < 1 || customConc > 32)) {
    throw new Error(`Invalid --concurrency value "${concArg}".`);
  }

  if (tierArg === 'all') {
    for (const tier of ['unit', 'integration', 'browser'] as const) {
      const files = shard ? selectShard(classified[tier], shard.index, shard.total) : classified[tier];
      const concurrency = customConc ?? DEFAULT_CONCURRENCY[tier];
      console.log(`\n=== Running ${tier} tier (${files.length} files, concurrency=${concurrency}) ===`);
      const code = await runNodeTest(files, concurrency);
      if (code !== 0) process.exit(code);
    }
    return;
  }

  if (tierArg !== 'unit' && tierArg !== 'integration' && tierArg !== 'browser') {
    throw new Error(`Unknown test tier "${tierArg}". Use unit | integration | browser | all | --list.`);
  }

  const tier: TestTier = tierArg;
  const allForTier = classified[tier];
  const files = shard ? selectShard(allForTier, shard.index, shard.total) : allForTier;
  const concurrency = customConc ?? DEFAULT_CONCURRENCY[tier];
  const shardNote = shard ? `, shard=${shard.index}/${shard.total}` : '';
  console.log(`Running ${tier} tier (${files.length}/${allForTier.length} files, concurrency=${concurrency}${shardNote})`);
  const code = await runNodeTest(files, concurrency);
  process.exit(code);
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
