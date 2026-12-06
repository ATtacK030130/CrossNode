import * as fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  computeMachineFingerprint,
  generateBetaKeypair,
  signBetaLicense,
  verifyBetaLicense,
} from '../packages/platform/src/beta-license.ts';

function option(name: string): string | undefined {
  const i = process.argv.indexOf('--' + name);
  return i < 0 ? undefined : process.argv[i + 1];
}

function required(name: string): string {
  const value = option(name);
  if (!value || value.startsWith('--')) throw new Error('Missing --' + name);
  return value;
}

async function main() {
  const command = process.argv[2] ?? 'help';
  if (command === 'help' || command === '--help') {
    console.log(`Crossnode closed-beta license CLI

Commands:
  keygen [--out-dir <dir>]
    Generate an Ed25519 keypair for signing closed-beta licenses.

  sign --private-key <pem-file> --tester <id> --label <name> [--expires <ISO-date>]
       [--watermark <text>] [--max-version <semver>] [--machine <hash>] [--notes <text>]
       --out <beta-license.json>
    Sign a per-tester closed-beta license file (omit --expires for unlimited expiry).

  verify --public-key <base64-or-file> --license <beta-license.json> [--version <semver>] [--machine <hash>]
    Verify a signed closed-beta license.

  machine-id
    Print the local machine fingerprint (for optional machine-bound licenses).`);
    return;
  }

  if (command === 'machine-id') {
    console.log(computeMachineFingerprint());
    return;
  }

  if (command === 'keygen') {
    const pair = generateBetaKeypair();
    const outDir = option('out-dir');
    if (outDir) {
      const dir = path.resolve(outDir);
      await fs.mkdir(dir, { recursive: true });
      const privPath = path.join(dir, 'beta-private.pem');
      const pubPath = path.join(dir, 'beta-public.b64');
      await fs.writeFile(privPath, pair.privateKeyPem, { mode: 0o600 });
      await fs.writeFile(pubPath, pair.publicKeyBase64 + '\n', 'utf8');
      console.log(
        JSON.stringify(
          {
            private_key: privPath,
            public_key_file: pubPath,
            public_key_base64: pair.publicKeyBase64,
          },
          null,
          2,
        ),
      );
    } else {
      console.log(JSON.stringify(pair, null, 2));
    }
    return;
  }

  if (command === 'sign') {
    const privateKeyPem = await fs.readFile(path.resolve(required('private-key')), 'utf8');
    const signed = signBetaLicense(
      {
        schema_version: 1,
        tester_id: required('tester'),
        label: required('label'),
        issued_at: new Date().toISOString(),
        expires_at: option('expires') ?? null,
        ...(option('watermark') ? { watermark: option('watermark') } : {}),
        ...(option('max-version') ? { max_version: option('max-version') } : {}),
        ...(option('machine') ? { machine_hash: option('machine') } : {}),
        ...(option('notes') ? { notes: option('notes') } : {}),
      },
      privateKeyPem,
    );
    const outPath = path.resolve(required('out'));
    await fs.mkdir(path.dirname(outPath), { recursive: true });
    await fs.writeFile(outPath, JSON.stringify(signed, null, 2) + '\n', 'utf8');
    console.log(JSON.stringify({ written: outPath, tester_id: signed.payload.tester_id, expires_at: signed.payload.expires_at }, null, 2));
    return;
  }

  if (command === 'verify') {
    const pubInput = required('public-key');
    const pubKey = await fs.readFile(path.resolve(pubInput), 'utf8').catch(() => pubInput);
    const raw = await fs.readFile(path.resolve(required('license')), 'utf8');
    const result = verifyBetaLicense(raw, pubKey.trim(), {
      currentVersion: option('version'),
      machineHash: option('machine'),
    });
    console.log(JSON.stringify(result, null, 2));
    if (!result.valid) process.exitCode = 1;
    return;
  }

  throw new Error('Unknown command: ' + command);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
