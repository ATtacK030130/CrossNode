import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('..', import.meta.url));
const source = path.join(root, 'packages/workbench/src');
const candidate = path.join(root, '.crossnode/frontend-candidate/packages/workbench/src');
const baselineFile = process.argv[2];
if (!baselineFile) throw new Error('Pass the original integration.json manifest.');
const baseline = JSON.parse(await fs.readFile(baselineFile, 'utf8')) as {
  source: string;
  baseline: Record<string, string>;
};
if (path.resolve(baseline.source) !== path.resolve(root))
  throw new Error('Manifest belongs to another source project.');
async function inventory(dir: string) {
  const result: Record<string, string> = {};
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile()) throw new Error('Unexpected nested directory or symlink: ' + entry.name);
    result[entry.name] =
      'sha256:' +
      createHash('sha256')
        .update(await fs.readFile(path.join(dir, entry.name)))
        .digest('hex');
  }
  return result;
}
const current = await inventory(source),
  proposed = await inventory(candidate);
const rows = [
  ...new Set([
    ...Object.keys(baseline.baseline),
    ...Object.keys(current),
    ...Object.keys(proposed),
  ]),
]
  .sort()
  .map((file) => ({
    file,
    baseline: baseline.baseline[file] ?? null,
    current: current[file] ?? null,
    candidate: proposed[file] ?? null,
    source_changed: (current[file] ?? null) !== (baseline.baseline[file] ?? null),
    candidate_changed: (proposed[file] ?? null) !== (baseline.baseline[file] ?? null),
    conflict:
      (current[file] ?? null) !== (baseline.baseline[file] ?? null) &&
      (proposed[file] ?? null) !== (baseline.baseline[file] ?? null) &&
      (current[file] ?? null) !== (proposed[file] ?? null),
  }));
const report = {
  at: new Date().toISOString(),
  source,
  candidate,
  conflicts: rows.filter((r) => r.conflict),
  source_changes: rows.filter((r) => r.source_changed),
  rows,
};
const review = path.join(root, '.crossnode/frontend-conflicts.json');
await fs.writeFile(review, JSON.stringify(report, null, 2));
if (!process.argv.includes('--apply'))
  console.log(
    JSON.stringify({
      report: review,
      source_changes: report.source_changes.map((r) => r.file),
      conflicts: report.conflicts.map((r) => r.file),
      original_files: Object.keys(current).length,
      candidate_files: Object.keys(proposed).length,
    }),
  );
else {
  if (report.conflicts.length)
    throw new Error('Source changed since baseline. Resolve conflicts before applying.');
  const directory = path.join(root, '.crossnode/frontend-integration-' + Date.now());
  await fs.mkdir(directory);
  await fs.cp(candidate, path.join(directory, 'candidate'), {
    recursive: true,
    errorOnExist: true,
  });
  await fs.writeFile(path.join(directory, 'report.json'), JSON.stringify(report, null, 2));
  // Verify again immediately before the reversible directory swap; never mix old and new modules.
  if (JSON.stringify(await inventory(source)) !== JSON.stringify(current))
    throw new Error('Source changed during integration.');
  const staged = path.join(root, 'packages/workbench/src-incoming-' + Date.now());
  await fs.cp(candidate, staged, { recursive: true, errorOnExist: true });
  const saved = path.join(directory, 'original-src');
  await fs.rename(source, saved);
  try {
    await fs.rename(staged, source);
  } catch (error) {
    await fs.rename(saved, source);
    throw error;
  }
  console.log(
    JSON.stringify({
      status: 'integrated',
      backup: directory,
      original_files: Object.keys(current).length,
      new_files: Object.keys(proposed).length,
    }),
  );
}
