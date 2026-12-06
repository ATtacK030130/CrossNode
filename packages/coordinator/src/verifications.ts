import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { id, fail } from '../../contracts/src/index.ts';
import { canonical, hash } from '../../p0-host/src/hash.ts';
import type { Host } from '../../p0-host/src/host.ts';
import type { Files } from '../../p0-host/src/files.ts';
import type { TeamStore } from '../../teams/src/store.ts';
import { PRIMARY_CHECKOUT_ID } from './checkout-status-cache.ts';
export const verificationRun = z
  .object({
    id,
    project_id: id,
    team_id: id,
    job_id: id.optional(),
    expected_team_revision: z.number().int().positive(),
    profile_id: id,
    paths: z.array(z.string().min(1).max(1000)).min(1).max(100),
    checkout_id: id.optional(),
  })
  .strict();
type Input = z.infer<typeof verificationRun>;
export class Verifications {
  readonly db: DatabaseSync;
  readonly teams: TeamStore;
  constructor(db: DatabaseSync, teams: TeamStore) {
    this.db = db;
    this.teams = teams;
    db.exec(
      'CREATE TABLE IF NOT EXISTS independent_verifications(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,team_id TEXT NOT NULL,job_id TEXT,request_hash TEXT NOT NULL,input_json TEXT NOT NULL,manifest_json TEXT NOT NULL,operation_id TEXT,created_at TEXT NOT NULL)',
    );
  }
  private key(id: string) {
    return 'verification-' + hash(id).slice(7);
  }
  private async resolveCheckout(host: Host, checkoutId: string): Promise<{
    checkout_id: string;
    generation: number;
    files: Files;
  }> {
    if (checkoutId === PRIMARY_CHECKOUT_ID) {
      const rec = await host.checkouts.ensurePrimary();
      return { checkout_id: PRIMARY_CHECKOUT_ID, generation: rec.generation, files: host.files };
    }
    const ctx = await host.checkouts.resolveContext(undefined, checkoutId);
    return { checkout_id: ctx.checkout_id, generation: ctx.checkout_generation, files: ctx.files };
  }
  private binding(host: Host, checkout: { checkout_id: string; generation: number; files: Files }) {
    if (checkout.checkout_id === PRIMARY_CHECKOUT_ID && checkout.generation === 1) {
      return hash(
        canonical({
          project_id: host.config.workspace.id,
          node_id: host.config.node_id,
          root: host.files.root,
          root_identity: host.files.rootIdentity,
        }),
      );
    }
    return hash(
      canonical({
        project_id: host.config.workspace.id,
        node_id: host.config.node_id,
        checkout_id: checkout.checkout_id,
        checkout_generation: checkout.generation,
        root: checkout.files.root,
        root_identity: checkout.files.rootIdentity,
      }),
    );
  }
  private quiescent(host: Host, checkoutId = PRIMARY_CHECKOUT_ID) {
    if (
      host.isCheckoutBusy(checkoutId) ||
      host.runningCommandsForCheckout(checkoutId) > 0 ||
      host.closed ||
      host.maintenance
    )
      fail(
        'BUSY',
        'Resolve active or uncertain project operations before independent verification.',
      );
    for (const team of this.teams.list({ project_id: host.config.workspace.id })) {
      const membersById = new Map(team.definition.members.map((m) => [m.id, m]));
      if (
        this.teams.jobs(team.definition.id).some((job) => {
          if (!['starting', 'running'].includes(job.status) || job.access !== 'write') return false;
          const memberCheckout = membersById.get(job.member_id)?.scope.checkout_id ?? PRIMARY_CHECKOUT_ID;
          return memberCheckout === checkoutId;
        })
      )
        fail('BUSY', 'A team writer still owns the target checkout.');
    }
    for (const row of this.db
      .prepare(
        "SELECT grant_id FROM agent_sessions WHERE project_id=? AND status IN ('accepted','preparing','running','cancelling')",
      )
      .all(host.config.workspace.id)) {
      const grant = host.config.grants.find((g) => g.id === row.grant_id);
      if (
        grant?.modes.some((mode) => mode !== 'read') &&
        (grant.checkout?.id ?? PRIMARY_CHECKOUT_ID) === checkoutId
      )
        fail('BUSY', 'A write-capable Agent session still owns the target checkout.');
    }
  }
  private target(p: Input) {
    const team = this.teams.get(p.team_id);
    if (team.definition.project_id !== p.project_id)
      fail('SCOPE_DENIED', 'Verification team belongs to another project.');
    if (p.job_id && this.teams.getJob(p.job_id).team_id !== p.team_id)
      fail('SCOPE_DENIED', 'Verification job belongs to another team.');
    if (team.revision !== p.expected_team_revision)
      fail('VERSION_CONFLICT', 'Team changed before independent verification.');
    return team;
  }
  private async manifest(files: Files, paths: string[]) {
    return Promise.all(
      paths.map(async (item) => {
        const file = await files.read(item);
        return { path: file.path, hash: file.hash };
      }),
    );
  }
  async run(host: Host, input: Input) {
    const p = verificationRun.parse(input),
      digest = hash(canonical(p));
    const old = this.db
      .prepare('SELECT request_hash FROM independent_verifications WHERE id=?')
      .get(p.id);
    if (old) {
      if (old.request_hash !== digest)
        fail('IDEMPOTENCY_CONFLICT', 'Verification ID belongs to another intent.');
      return this.get(host, p.id);
    }
    if (host.config.workspace.id !== p.project_id)
      fail('SCOPE_DENIED', 'Verification execution host mismatch.');
    const checkoutId = p.checkout_id ?? PRIMARY_CHECKOUT_ID;
    const checkout = await this.resolveCheckout(host, checkoutId);
    this.target(p);
    this.quiescent(host, checkoutId);
    if (!host.config.command_profiles.some((profile) => profile.id === p.profile_id))
      fail('INVALID_REQUEST', 'Verification requires a registered command profile.');
    const manifest = await this.manifest(checkout.files, p.paths);
    this.target(p);
    this.quiescent(host, checkoutId);
    if (host.store.lookup('local-owner', this.key(p.id)))
      fail('IDEMPOTENCY_CONFLICT', 'This command key predates its verification intent.');
    this.db
      .prepare('INSERT INTO independent_verifications VALUES(?,?,?,?,?,?,?,NULL,?)')
      .run(
        p.id,
        p.project_id,
        p.team_id,
        p.job_id ?? null,
        digest,
        JSON.stringify({ ...p, project_binding_hash: this.binding(host, checkout) }),
        JSON.stringify(manifest),
        new Date().toISOString(),
      );
    // The durable intent precedes submission. The owner operation key is stable;
    // a crash must never manufacture a new command invocation on recovery.
    try {
      await host.invokeLocalOwner(
        {
          protocol_version: '0.1',
          tool: 'commands_start',
          arguments: { profile_id: p.profile_id, idempotency_key: this.key(p.id) },
        },
        { checkout_id: checkoutId },
      );
    } finally {
      const operation = host.store.lookup('local-owner', this.key(p.id));
      if (operation)
        this.db
          .prepare('UPDATE independent_verifications SET operation_id=? WHERE id=?')
          .run(operation.id, p.id);
    }
    return this.get(host, p.id);
  }
  async get(host: Host, verificationId: string) {
    const row = this.db
      .prepare('SELECT * FROM independent_verifications WHERE id=? AND project_id=?')
      .get(verificationId, host.config.workspace.id);
    if (!row) fail('NOT_FOUND', 'Verification does not belong to this project.');
    const input = JSON.parse(String(row.input_json)) as Input & { project_binding_hash: string };
    const checkoutId = input.checkout_id ?? PRIMARY_CHECKOUT_ID;
    const manifest = JSON.parse(String(row.manifest_json)) as Array<{ path: string; hash: string }>;
    const operation = row.operation_id
      ? host.store.localGet(String(row.operation_id))
      : host.store.lookup('local-owner', this.key(input.id));
    if (operation && (operation.grant_id !== 'local-owner' || operation.tool !== 'commands_start'))
      fail('SCOPE_DENIED', 'Independent evidence must be an Owner command.');
    if (operation && host.store.operationRequest(operation.id).profile_id !== input.profile_id)
      fail('SCOPE_DENIED', 'Verification command profile does not match its intent.');
    let inputsUnchanged: boolean | null = null;
    let projectBindingUnchanged = false;
    try {
      const checkout = await this.resolveCheckout(host, checkoutId);
      projectBindingUnchanged = input.project_binding_hash === this.binding(host, checkout);
      inputsUnchanged =
        canonical(
          await this.manifest(
            checkout.files,
            manifest.map((file) => file.path),
          ),
        ) === canonical(manifest);
    } catch {
      inputsUnchanged = null;
      projectBindingUnchanged = false;
    }
    const revision = this.teams.get(input.team_id).revision;
    const result = operation?.result as {
      exit_code?: number;
      timed_out?: boolean;
      cancelled?: boolean;
    } | null;
    return {
      id: input.id,
      project_id: input.project_id,
      checkout_id: checkoutId,
      team_id: input.team_id,
      job_id: input.job_id ?? null,
      reviewed_team_revision: input.expected_team_revision,
      current_team_revision: revision,
      profile_id: input.profile_id,
      created_at: String(row.created_at),
      source: 'owner_command' as const,
      operation_id: operation?.id ?? null,
      execution_node_id: host.config.node_id,
      status: operation?.status ?? 'unknown',
      exit_code: result?.exit_code ?? null,
      command_passed:
        operation?.status === 'succeeded' &&
        result?.exit_code === 0 &&
        result?.timed_out !== true &&
        result?.cancelled !== true,
      input_manifest: manifest,
      inputs_unchanged: inputsUnchanged,
      team_revision_unchanged: revision === input.expected_team_revision,
      project_binding_unchanged: projectBindingUnchanged,
      coverage: 'explicit_paths_only' as const,
      user_accepted: false as const,
      automatic_replay: false as const,
    };
  }
  async list(host: Host, teamId?: string, jobId?: string, limit = 100) {
    const clauses = ['project_id=?'],
      values: Array<string | number> = [host.config.workspace.id];
    if (teamId) {
      const team = this.teams.get(teamId);
      if (team.definition.project_id !== host.config.workspace.id)
        fail('SCOPE_DENIED', 'Team belongs to another project.');
      clauses.push('team_id=?');
      values.push(teamId);
    }
    if (jobId) {
      const job = this.teams.getJob(jobId);
      if (this.teams.get(job.team_id).definition.project_id !== host.config.workspace.id)
        fail('SCOPE_DENIED', 'Job belongs to another project.');
      clauses.push('job_id=?');
      values.push(jobId);
    }
    return Promise.all(
      this.db
        .prepare(
          'SELECT id FROM independent_verifications WHERE ' +
            clauses.join(' AND ') +
            ' ORDER BY created_at DESC,id LIMIT ?',
        )
        .all(...values, limit)
        .map((row) => this.get(host, String(row.id))),
    );
  }
}
