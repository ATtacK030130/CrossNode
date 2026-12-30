import * as fs from 'node:fs/promises';
import path from 'node:path';
import { applicationDataDirectory } from '../../platform/src/paths.ts';

export type OperatorEndpointSource = 'arg' | 'env' | 'endpoint_file' | 'state_dir' | 'app_data';
export type OperatorTokenSource = 'arg' | 'env' | 'credentials_file';

export interface OperatorDiscoveryOptions {
  endpoint?: string;
  token?: string;
  endpointFile?: string;
  credentialsFile?: string;
  stateDir?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
}

export interface OperatorEndpointDocument {
  endpoint?: string;
  url?: string;
  state_dir?: string;
  credentials_file?: string;
  mcp_http_url?: string;
  pid?: number;
}

export interface ResolvedOperatorConnection {
  endpoint: string;
  token: string;
  mcpHttpUrl: string;
  stateDir?: string;
  endpointSource: OperatorEndpointSource;
  tokenSource: OperatorTokenSource;
  endpointFile?: string;
  credentialsFile?: string;
  pid?: number;
}

export class OperatorDiscoveryError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'OperatorDiscoveryError';
    this.code = code;
  }
}

function cleanString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function normalizeOperatorEndpoint(rawEndpoint: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawEndpoint.trim());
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
  if (pathname.endsWith('/api/v1/operator/mcp')) {
    pathname = pathname.slice(0, -'/api/v1/operator/mcp'.length);
  } else if (pathname.endsWith('/api/v1/rpc')) {
    pathname = pathname.slice(0, -'/api/v1/rpc'.length);
  } else if (pathname.endsWith('/api/v1')) {
    pathname = pathname.slice(0, -'/api/v1'.length);
  }
  return `${parsed.origin}${pathname}`;
}

async function readJsonObjectFile(
  filePath: string,
  kindLabel: string,
): Promise<{ exists: false; value: null } | { exists: true; value: Record<string, unknown> }> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as { code?: string })?.code === 'ENOENT') {
      return { exists: false, value: null };
    }
    throw new OperatorDiscoveryError(
      'OPERATOR_DISCOVERY_READ_FAILED',
      `Failed to read Crossnode ${kindLabel} at "${filePath}": ${(error as Error).message}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new OperatorDiscoveryError(
      'OPERATOR_DISCOVERY_INVALID_JSON',
      `Crossnode ${kindLabel} at "${filePath}" contains invalid JSON. Restart Crossnode or check Settings -> Operator bridge (设置 -> 外部接管).`,
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new OperatorDiscoveryError(
      'OPERATOR_DISCOVERY_INVALID_JSON',
      `Crossnode ${kindLabel} at "${filePath}" must contain a JSON object.`,
    );
  }
  return { exists: true, value: parsed as Record<string, unknown> };
}

/**
 * Resolves the local Crossnode Operator connection (`endpoint` + `token`) with zero configuration.
 *
 * Priority (highest to lowest):
 * 1. Explicit options (`endpoint`, `token`, `endpointFile`, `credentialsFile`, `stateDir`)
 * 2. Environment variables (`CROSSNODE_OPERATOR_ENDPOINT`, `CROSSNODE_OPERATOR_TOKEN`,
 *    `CROSSNODE_OPERATOR_ENDPOINT_FILE`, `CROSSNODE_OPERATOR_CREDENTIALS_FILE`, `CROSSNODE_OPERATOR_STATE_DIR`)
 * 3. Auto-discovery files in `stateDir` or `applicationDataDirectory()`
 */
export async function resolveOperatorConnection(
  options: OperatorDiscoveryOptions = {},
): Promise<ResolvedOperatorConnection> {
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

  let endpointRaw: string | undefined = argEndpoint ?? envEndpoint;
  let endpointSource: OperatorEndpointSource = argEndpoint
    ? 'arg'
    : envEndpoint
      ? 'env'
      : argEndpointFile || envEndpointFile
        ? 'endpoint_file'
        : explicitStateDir
          ? 'state_dir'
          : 'app_data';

  const endpointFileCandidate =
    argEndpointFile ??
    envEndpointFile ??
    (explicitStateDir
      ? path.join(explicitStateDir, 'operator-endpoint.json')
      : path.join(appDataDir, 'operator-endpoint.json'));

  let endpointDoc: OperatorEndpointDocument | null = null;
  let usedEndpointFile: string | undefined;

  const needEndpointDoc =
    !endpointRaw || (!argToken && !envToken && !argCredentialsFile && !envCredentialsFile);
  if (needEndpointDoc) {
    const loaded = await readJsonObjectFile(endpointFileCandidate, 'operator endpoint file');
    if (loaded.exists) {
      usedEndpointFile = endpointFileCandidate;
      endpointDoc = loaded.value as OperatorEndpointDocument;
      if (!endpointRaw) {
        endpointRaw = cleanString(endpointDoc.endpoint) ?? cleanString(endpointDoc.url);
      }
    } else if (!endpointRaw) {
      throw new OperatorDiscoveryError(
        'OPERATOR_ENDPOINT_NOT_FOUND',
        `Crossnode operator endpoint file was not found at "${endpointFileCandidate}". ` +
          'Make sure Crossnode is running on this machine and External Takeover is enabled in "Settings -> Operator bridge" (设置 -> 外部接管), ' +
          'or pass --endpoint / set CROSSNODE_OPERATOR_ENDPOINT.',
      );
    }
  }

  if (!endpointRaw) {
    throw new OperatorDiscoveryError(
      'OPERATOR_ENDPOINT_NOT_FOUND',
      `Crossnode operator endpoint file "${endpointFileCandidate}" did not contain an "endpoint" URL. ` +
        'Confirm Crossnode is running and External Takeover (设置 -> 外部接管) is enabled.',
    );
  }

  const endpoint = normalizeOperatorEndpoint(endpointRaw);
  const resolvedStateDir =
    explicitStateDir ?? cleanString(endpointDoc?.state_dir) ?? path.dirname(endpointFileCandidate);

  let token: string | undefined = argToken ?? envToken;
  let tokenSource: OperatorTokenSource = argToken
    ? 'arg'
    : envToken
      ? 'env'
      : 'credentials_file';
  let usedCredentialsFile: string | undefined;

  if (!token) {
    const credentialsCandidates: string[] = [];
    const primaryCredentials =
      argCredentialsFile ??
      envCredentialsFile ??
      cleanString(endpointDoc?.credentials_file);
    if (primaryCredentials) {
      credentialsCandidates.push(primaryCredentials);
    }
    if (explicitStateDir) {
      credentialsCandidates.push(
        path.join(explicitStateDir, 'operator', 'credentials.operator.json'),
      );
    }
    if (cleanString(endpointDoc?.state_dir)) {
      credentialsCandidates.push(
        path.join(String(endpointDoc!.state_dir), 'operator', 'credentials.operator.json'),
      );
    }
    credentialsCandidates.push(path.join(appDataDir, 'operator', 'credentials.operator.json'));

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
            'Open Crossnode "Settings -> Operator bridge" (设置 -> 外部接管) to inspect or rotate the local token.',
        );
      }
      token = docToken;
      break;
    }

    if (!token) {
      throw new OperatorDiscoveryError(
        'OPERATOR_TOKEN_NOT_FOUND',
        `Crossnode operator credentials file was not found (checked: ${uniqueCandidates.map((p) => `"${p}"`).join(', ')}). ` +
          'Open Crossnode "Settings -> Operator bridge" (设置 -> 外部接管) to ensure External Takeover is enabled, ' +
          'or pass --token / set CROSSNODE_OPERATOR_TOKEN.',
      );
    }
  }

  const mcpHttpUrl =
    cleanString(endpointDoc?.mcp_http_url) ?? `${endpoint}/api/v1/operator/mcp`;
  const pid =
    typeof endpointDoc?.pid === 'number' && Number.isInteger(endpointDoc.pid)
      ? endpointDoc.pid
      : undefined;

  return {
    endpoint,
    token,
    mcpHttpUrl,
    stateDir: resolvedStateDir,
    endpointSource,
    tokenSource,
    ...(usedEndpointFile ? { endpointFile: usedEndpointFile } : {}),
    ...(usedCredentialsFile ? { credentialsFile: usedCredentialsFile } : {}),
    ...(pid !== undefined ? { pid } : {}),
  };
}
