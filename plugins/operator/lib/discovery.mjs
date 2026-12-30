import * as fs from 'node:fs/promises';
import path from 'node:path';
import { applicationDataDirectory } from './paths.mjs';

export class OperatorDiscoveryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'OperatorDiscoveryError';
    this.code = code;
  }
}

function cleanString(value) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function normalizeOperatorEndpoint(rawEndpoint) {
  let parsed;
  try {
    parsed = new URL(String(rawEndpoint ?? '').trim());
  } catch {
    throw new OperatorDiscoveryError(
      'INVALID_OPERATOR_ENDPOINT',
      `Invalid Crossnode operator endpoint URL "${rawEndpoint}". Expected an http(s) URL such as http://127.0.0.1:43110.`,
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new OperatorDiscoveryError(
      'INVALID_OPERATOR_ENDPOINT',
      `Unsupported Crossnode operator endpoint protocol "${parsed.protocol}". Expected http: or https:.`,
    );
  }
  let pathname = parsed.pathname.replace(/\/+$/, '');
  for (const suffix of ['/api/v1/operator/mcp', '/api/v1/rpc', '/api/v1', '/mcp', '/rpc']) {
    if (pathname.endsWith(suffix)) {
      pathname = pathname.slice(0, -suffix.length);
      break;
    }
  }
  return `${parsed.origin}${pathname}`;
}

async function readJsonObjectFile(filePath, kindLabel) {
  let raw;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      return { exists: false, value: null };
    }
    throw new OperatorDiscoveryError(
      'OPERATOR_DISCOVERY_READ_FAILED',
      `Failed to read Crossnode ${kindLabel} at "${filePath}": ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new OperatorDiscoveryError(
      'OPERATOR_DISCOVERY_INVALID_JSON',
      `Crossnode ${kindLabel} at "${filePath}" contains invalid JSON. Reload the Operator plugin in Crossnode Settings -> Plugins.`,
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new OperatorDiscoveryError(
      'OPERATOR_DISCOVERY_INVALID_JSON',
      `Crossnode ${kindLabel} at "${filePath}" must contain a JSON object.`,
    );
  }
  return { exists: true, value: parsed };
}

/**
 * Resolves the local Crossnode Operator plugin connection (`endpoint` + `token`) with zero config.
 *
 * Priority (highest to lowest):
 * 1. Explicit options (`endpoint`, `token`, `endpointFile`, `credentialsFile`, `stateDir`)
 * 2. Environment variables (`CROSSNODE_OPERATOR_ENDPOINT`, `CROSSNODE_OPERATOR_TOKEN`,
 *    `CROSSNODE_OPERATOR_ENDPOINT_FILE`, `CROSSNODE_OPERATOR_CREDENTIALS_FILE`, `CROSSNODE_OPERATOR_STATE_DIR`)
 * 3. Auto-discovery `operator-endpoint.json` in `stateDir` / `appDataDir` (with `plugin-data/operator/operator-endpoint.json` fallback)
 * 4. Token from `credentials_file` in discovery doc or `plugin-data/operator/credentials.operator.json`
 */
export async function resolveOperatorConnection(options = {}) {
  const env = options.env ?? process.env;

  const argEndpoint = cleanString(options.endpoint);
  const envEndpoint = cleanString(env.CROSSNODE_OPERATOR_ENDPOINT);
  const argToken = cleanString(options.token);
  const envToken = cleanString(env.CROSSNODE_OPERATOR_TOKEN);

  const argEndpointFile = cleanString(options.endpointFile);
  const envEndpointFile = cleanString(env.CROSSNODE_OPERATOR_ENDPOINT_FILE);
  const argCredentialsFile = cleanString(options.credentialsFile);
  const envCredentialsFile = cleanString(env.CROSSNODE_OPERATOR_CREDENTIALS_FILE);

  const explicitStateDir =
    cleanString(options.stateDir) ?? cleanString(env.CROSSNODE_OPERATOR_STATE_DIR);

  const appDataDir = applicationDataDirectory({
    platform: options.platform,
    home: options.home,
    environment: env,
  });

  const explicitEndpointFile = argEndpointFile ?? envEndpointFile;
  const endpointFileCandidates = argEndpointFile
    ? [argEndpointFile]
    : envEndpoint && !argEndpoint
      ? []
      : envEndpointFile
        ? [envEndpointFile]
        : explicitStateDir
          ? [
              path.join(explicitStateDir, 'operator-endpoint.json'),
              path.join(explicitStateDir, 'plugin-data', 'operator', 'operator-endpoint.json'),
            ]
          : [
              path.join(appDataDir, 'operator-endpoint.json'),
              path.join(appDataDir, 'plugin-data', 'operator', 'operator-endpoint.json'),
            ];

  let endpointRaw = argEndpoint ?? (argEndpointFile ? undefined : envEndpoint);
  const endpointSource = argEndpoint
    ? 'arg'
    : argEndpointFile
      ? 'endpoint_file'
      : envEndpoint
        ? 'env'
        : envEndpointFile
          ? 'endpoint_file'
          : explicitStateDir
            ? 'state_dir'
            : 'app_data';

  let endpointDoc = null;
  let usedEndpointFile;

  const needEndpointDoc =
    !endpointRaw || (!argToken && !envToken && !argCredentialsFile && !envCredentialsFile);
  if (needEndpointDoc && endpointFileCandidates.length > 0) {
    for (const candidate of endpointFileCandidates) {
      const loaded = await readJsonObjectFile(candidate, 'operator endpoint file');
      if (!loaded.exists) continue;
      const candidateEndpointRaw =
        cleanString(loaded.value.endpoint) ?? cleanString(loaded.value.url);
      if (
        endpointRaw &&
        candidateEndpointRaw &&
        normalizeOperatorEndpoint(candidateEndpointRaw) !== normalizeOperatorEndpoint(endpointRaw)
      ) {
        // Discovered endpoint file belongs to a different instance than the explicit endpoint.
        continue;
      }
      usedEndpointFile = candidate;
      endpointDoc = loaded.value;
      if (!endpointRaw) {
        endpointRaw = candidateEndpointRaw;
      }
      break;
    }
    if (!usedEndpointFile && !endpointRaw) {
      throw new OperatorDiscoveryError(
        'OPERATOR_ENDPOINT_NOT_FOUND',
        `Crossnode operator endpoint file was not found (checked: ${endpointFileCandidates.map((p) => `"${p}"`).join(', ')}). ` +
          'Make sure Crossnode is running with the "operator" plugin enabled, ' +
          'or pass --endpoint / set CROSSNODE_OPERATOR_ENDPOINT.',
      );
    }
  }

  if (!endpointRaw) {
    throw new OperatorDiscoveryError(
      'OPERATOR_ENDPOINT_NOT_FOUND',
      `Crossnode operator endpoint file "${usedEndpointFile ?? explicitEndpointFile ?? 'operator-endpoint.json'}" did not contain an "endpoint" URL. ` +
        'Confirm Crossnode is running with the Operator bridge plugin enabled.',
    );
  }

  const endpoint = normalizeOperatorEndpoint(endpointRaw);
  const resolvedStateDir =
    explicitStateDir ??
    cleanString(endpointDoc?.state_dir) ??
    (usedEndpointFile ? path.dirname(usedEndpointFile) : undefined);

  let token = argToken ?? envToken;
  const tokenSource = argToken ? 'arg' : envToken ? 'env' : 'credentials_file';
  let usedCredentialsFile;

  if (!token) {
    const credentialsCandidates = [];
    const primaryCredentials =
      argCredentialsFile ?? envCredentialsFile ?? cleanString(endpointDoc?.credentials_file);
    if (primaryCredentials) {
      credentialsCandidates.push(primaryCredentials);
    }
    if (cleanString(endpointDoc?.data_dir)) {
      credentialsCandidates.push(
        path.join(String(endpointDoc.data_dir), 'credentials.operator.json'),
      );
    }
    if (explicitStateDir) {
      credentialsCandidates.push(
        path.join(explicitStateDir, 'plugin-data', 'operator', 'credentials.operator.json'),
        path.join(explicitStateDir, 'operator', 'credentials.operator.json'),
      );
    }
    if (cleanString(endpointDoc?.state_dir)) {
      credentialsCandidates.push(
        path.join(String(endpointDoc.state_dir), 'plugin-data', 'operator', 'credentials.operator.json'),
        path.join(String(endpointDoc.state_dir), 'operator', 'credentials.operator.json'),
      );
    }
    // Only fall back to global appDataDir credentials when no unmatched explicit endpoint was forced.
    if (!argEndpoint && !envEndpoint) {
      credentialsCandidates.push(
        path.join(appDataDir, 'plugin-data', 'operator', 'credentials.operator.json'),
        path.join(appDataDir, 'operator', 'credentials.operator.json'),
      );
    }

    const uniqueCandidates = [...new Set(credentialsCandidates)];
    for (const candidate of uniqueCandidates) {
      const loaded = await readJsonObjectFile(candidate, 'operator credentials file');
      if (!loaded.exists) continue;
      usedCredentialsFile = candidate;
      const docToken =
        cleanString(loaded.value.token) ??
        cleanString(loaded.value.operator_token) ??
        cleanString(loaded.value.bearer_token);
      if (!docToken) {
        throw new OperatorDiscoveryError(
          'OPERATOR_TOKEN_INVALID',
          `Crossnode operator credentials file "${candidate}" does not contain a valid "token". ` +
            'Open Crossnode Operator Bridge plugin settings to inspect or rotate the local token.',
        );
      }
      token = docToken;
      break;
    }

    if (!token) {
      throw new OperatorDiscoveryError(
        'OPERATOR_TOKEN_NOT_FOUND',
        `Crossnode operator credentials file was not found (checked: ${uniqueCandidates.map((p) => `"${p}"`).join(', ')}). ` +
          'Ensure the Operator bridge plugin is installed and enabled in Crossnode, ' +
          'or pass --token / set CROSSNODE_OPERATOR_TOKEN.',
      );
    }
  }

  const mcpHttpUrl = cleanString(endpointDoc?.mcp_http_url) ?? `${endpoint}/api/v1/operator/mcp`;
  const rpcUrl = cleanString(endpointDoc?.rpc_url) ?? `${endpoint}/api/v1/rpc`;
  const eventsUrl = cleanString(endpointDoc?.events_url) ?? `${endpoint}/api/v1/events`;
  const pluginDir = cleanString(endpointDoc?.plugin_dir);
  const dataDir = cleanString(endpointDoc?.data_dir);
  const nodeCommand = cleanString(endpointDoc?.node_command);
  const port =
    typeof endpointDoc?.port === 'number' && Number.isInteger(endpointDoc.port)
      ? endpointDoc.port
      : Number(new URL(endpoint).port) || undefined;
  const pid =
    typeof endpointDoc?.pid === 'number' && Number.isInteger(endpointDoc.pid)
      ? endpointDoc.pid
      : undefined;

  return {
    endpoint,
    token,
    mcpHttpUrl,
    rpcUrl,
    eventsUrl,
    ...(port !== undefined ? { port } : {}),
    ...(resolvedStateDir ? { stateDir: resolvedStateDir } : {}),
    ...(pluginDir ? { pluginDir } : {}),
    ...(dataDir ? { dataDir } : {}),
    ...(nodeCommand ? { nodeCommand } : {}),
    endpointSource,
    tokenSource,
    ...(usedEndpointFile ? { endpointFile: usedEndpointFile } : {}),
    ...(usedCredentialsFile ? { credentialsFile: usedCredentialsFile } : {}),
    ...(pid !== undefined ? { pid } : {}),
  };
}
