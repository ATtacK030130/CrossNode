import { z } from 'zod';
import { id } from '../../contracts/src/index.ts';
import { credentialSchema } from '../../coordinator/src/nodes.ts';
import { connectionSchema } from './contracts.ts';
import type { ConnectionManager } from './manager.ts';
import {sshPoolPolicySchema} from '../../coordinator/src/ssh-pool.ts';

export const connectionProcedures = {
  'connection_service.status': z.object({}).strict(),
  'connection_service.start': z.object({}).strict(),
  'connection_service.stop': z.object({}).strict(),
  'connection_service.pools':z.object({}).strict(),
  'connection_service.pool.configure':z.object({server_id:id,expected_revision:z.number().int().min(0),policy:sshPoolPolicySchema}).strict(),
  'connections.register': connectionSchema,
  'connections.list': z.object({}).strict(),
  'connections.get': z.object({ id }).strict(),
  'connections.update': z
    .object({
      id,
      expected_revision: z.number().int().positive(),
      profile: connectionSchema,
      confirm_identity_change: z.boolean().default(false),
    })
    .strict(),
  'connections.archive': z.object({ id, expected_revision: z.number().int().positive() }).strict(),
  'connections.start': z
    .object({
      id,
      credentials: credentialSchema.optional(),
      remember_credentials: z.boolean().default(false),
      use_saved_credentials: z.boolean().default(true),
    })
    .strict(),
  'connections.retry': z
    .object({
      id,
      credentials: credentialSchema.optional(),
      remember_credentials: z.boolean().default(false),
      use_saved_credentials: z.boolean().default(true),
    })
    .strict(),
  'connections.credentials.status': z.object({ id }).strict(),
  'connections.credentials.forget': z.object({ id }).strict(),
  'connections.stop': z.object({ id }).strict(),
  'connections.lifetime.set': z
    .object({
      id,
      expected_revision: z.number().int().positive(),
      mode: z.enum(['application', 'timed']),
      expires_at: z.iso.datetime().optional(),
      request_id: id,
    })
    .strict(),
  'connections.revoke': z.object({ id }).strict(),
  'connections.renew': z
    .object({
      id,
      expected_revision: z.number().int().positive(),
      expires_at: z.iso.datetime(),
      request_id: id,
    })
    .strict(),
  'connections.lookup': z
    .object({
      id,
      idempotency_key: id,
      request_hash: z
        .string()
        .regex(/^sha256:[a-f0-9]{64}$/)
        .optional(),
    })
    .strict(),
  'connections.events': z
    .object({
      after: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(200).default(100),
      latest: z.boolean().default(false),
      connection_id: id.optional(),
    })
    .strict(),
} as const;
export type ConnectionProcedure = keyof typeof connectionProcedures;
export type ConnectionServiceResults = {
  'connection_service.start': {
    version: number;
    capabilities?: {
      visual_origins: boolean;
      frontend_migration: number;
      frontend_browser_preview?: number;
      connection_event_epochs?: number;
      saved_ssh_credentials?: boolean;
      application_lifetime?: number;
      elastic_transport_pools?:number;
      node_lifecycle?:number;
    };
    status: 'running';
    pid: number;
    connections: ReturnType<ConnectionManager['status']>[];
  };
  'connection_service.status':
    | {
        version: number;
        capabilities?: {
          visual_origins: boolean;
          frontend_migration: number;
          frontend_browser_preview?: number;
          connection_event_epochs?: number;
          saved_ssh_credentials?: boolean;
          application_lifetime?: number;
          elastic_transport_pools?:number;
          node_lifecycle?:number;
        };
        status: 'running';
        pid: number;
        connections: ReturnType<ConnectionManager['status']>[];
      }
    | { status: 'unavailable'; available: false };
  'connection_service.stop': { stopping: boolean };
  'connection_service.pools':ReturnType<ConnectionManager['transportPools']['status']>;
  'connection_service.pool.configure':ReturnType<ConnectionManager['transportPools']['status']>[number];
  'connections.register': Awaited<ReturnType<ConnectionManager['register']>>;
  'connections.list': ReturnType<ConnectionManager['status']>[];
  'connections.get': ReturnType<ConnectionManager['status']>;
  'connections.update': Awaited<ReturnType<ConnectionManager['update']>>;
  'connections.archive': Awaited<ReturnType<ConnectionManager['archive']>>;
  'connections.start': Awaited<ReturnType<ConnectionManager['start']>>;
  'connections.credentials.status': Omit<
    Awaited<ReturnType<ConnectionManager['credentialStatus']>>,
    'source'
  > & {
    source: 'connection_saved' | 'connection_memory' | 'node_saved' | null;
    node_id?: string;
  };
  'connections.credentials.forget': Awaited<ReturnType<ConnectionManager['forgetCredentials']>>;
  'connections.retry': Awaited<ReturnType<ConnectionManager['retry']>>;
  'connections.stop': Awaited<ReturnType<ConnectionManager['stop']>>;
  'connections.lifetime.set': Awaited<ReturnType<ConnectionManager['setLifetime']>>;
  'connections.revoke': Awaited<ReturnType<ConnectionManager['revoke']>>;
  'connections.renew': Awaited<ReturnType<ConnectionManager['renew']>>;
  'connections.lookup': Awaited<ReturnType<ConnectionManager['lookup']>>;
  'connections.events': ReturnType<ConnectionManager['catalogue']['events']>;
};
