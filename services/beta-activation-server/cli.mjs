#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import path from 'node:path';

function option(name) {
  const i = process.argv.indexOf('--' + name);
  return i < 0 ? undefined : process.argv[i + 1];
}

function required(name, fallbackEnv) {
  const val = option(name) ?? (fallbackEnv ? process.env[fallbackEnv] : undefined);
  if (!val || val.startsWith('--')) {
    throw new Error(`Missing --${name}${fallbackEnv ? ` (or env ${fallbackEnv})` : ''}`);
  }
  return val;
}

async function request(baseUrl, pathname, method, adminToken, body) {
  const url = baseUrl.replace(/\/+$/, '') + pathname;
  const res = await fetch(url, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(adminToken ? { Authorization: `Bearer ${adminToken}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`${res.status} ${data.code ?? 'ERROR'}: ${data.message ?? 'Request failed'}`);
  }
  return data;
}

async function main() {
  const cmd = process.argv[2] ?? 'help';
  if (cmd === 'help' || cmd === '--help') {
    console.log(`Crossnode Beta Activation Server Admin CLI

Env defaults: ACTIVATION_SERVER_URL, ADMIN_TOKEN

Commands:
  health --url <server-url>
  generate --url <server-url> --token <admin-token> [--count 10] [--prefix CN]
           [--tester-prefix beta] [--labels "张三,李四"] [--watermark "Crossnode 内测 · {label}"]
           [--expires <ISO>] [--notes <text>]
  list --url <server-url> --token <admin-token> [--status unused|activated|revoked]
  revoke --url <server-url> --token <admin-token> (--tester <id> | --code <CN-...>) [--reason <text>]`);
    return;
  }

  const baseUrl = required('url', 'ACTIVATION_SERVER_URL');
  if (cmd === 'health') {
    console.log(JSON.stringify(await request(baseUrl, '/health', 'GET'), null, 2));
    return;
  }

  const token = required('token', 'ADMIN_TOKEN');
  if (cmd === 'generate') {
    const labelsRaw = option('labels');
    const labels = labelsRaw
      ? labelsRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
    const body = {
      count: Number(option('count') ?? (labels?.length || 1)),
      ...(option('prefix') ? { prefix: option('prefix') } : {}),
      ...(option('tester-prefix') ? { tester_prefix: option('tester-prefix') } : {}),
      ...(option('tester') ? { tester_id: option('tester') } : {}),
      ...(option('label') ? { label: option('label') } : {}),
      ...(labels ? { labels } : {}),
      ...(option('watermark') ? { watermark: option('watermark') } : {}),
      ...(option('expires') ? { expires_at: option('expires') } : {}),
      ...(option('notes') ? { notes: option('notes') } : {}),
    };
    console.log(
      JSON.stringify(
        await request(baseUrl, '/api/v1/admin/codes/generate', 'POST', token, body),
        null,
        2,
      ),
    );
    return;
  }

  if (cmd === 'list') {
    const status = option('status');
    const qs = status ? '?status=' + encodeURIComponent(status) : '';
    console.log(
      JSON.stringify(await request(baseUrl, '/api/v1/admin/codes' + qs, 'GET', token), null, 2),
    );
    return;
  }

  if (cmd === 'revoke') {
    const body = {
      ...(option('tester') ? { tester_id: option('tester') } : {}),
      ...(option('code') ? { code: option('code') } : {}),
      ...(option('reason') ? { reason: option('reason') } : {}),
    };
    console.log(
      JSON.stringify(
        await request(baseUrl, '/api/v1/admin/codes/revoke', 'POST', token, body),
        null,
        2,
      ),
    );
    return;
  }

  throw new Error('Unknown command: ' + cmd);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
