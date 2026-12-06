import { collectNodeTelemetry } from './node-telemetry.ts';
// A closed SSH channel must not leave a hung filesystem probe indefinitely alive.
const deadline = setTimeout(() => process.exit(1), 6000);
deadline.unref();
try {
  process.stdout.write(JSON.stringify(await collectNodeTelemetry()) + '\n');
} catch {
  process.stderr.write('NODE_TELEMETRY_COLLECTION_FAILED\n');
  process.exitCode = 1;
} finally {
  clearTimeout(deadline);
}
