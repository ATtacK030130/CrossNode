import os from 'node:os';
import { z } from 'zod';
import { nativeAgentSourceSchema } from '../../contracts/src/native-subagents.ts';
import { fail, id, invokeSchema, toolSchemas } from '../../contracts/src/index.ts';
import type { Host } from './host.ts';
import { canonical, hash } from './hash.ts';

const reconciliationSchema = z
  .object({
    operation_id: id,
    inspection_hash: z.string().min(1),
    note: z.string().trim().max(2000).default(''),
    acknowledge_external_effects: z.literal(true),
    decision: z.literal('keep_current'),
  })
  .strict();
export class LocalControl {
  host: Host;
  extraOutput?: (id: string) => { stdout: string; stderr: string; truncated: boolean } | undefined;
  constructor(host: Host, extraOutput?: LocalControl['extraOutput']) {
    this.host = host;
    this.extraOutput = extraOutput;
  }
  /** Owner diagnostics for one execution credential. Reading this projection
   * never refreshes its lease or loads unrelated operations and events. */
  grantDiagnostic(grantId: string) {
    const grant = this.host.config.grants.find((item) => item.id === grantId);
    if (!grant) return null;
    return {
      id: grant.id,
      session_id: grant.session_id,
      modes: [...grant.modes],
      command_profiles: [...grant.command_profiles],
      permission_mode: grant.permission_mode ?? null,
      ...this.host.grantLifetime(grant.id),
      revoked: this.host.store.revoked(grant.id),
      revocation_reason: this.host.store.revocationReason(grant.id),
    };
  }
  snapshot() {
    const host = this.host;
    return {
      node: {
        id: host.config.node_id,
        platform: os.platform(),
        arch: os.arch(),
        hostname: os.hostname(),
        containment: process.platform === 'win32' ? 'windows-job-object' : 'posix-process-group',
      },
      workspace: host.config.workspace,
      fenced: false,
      busy: host.busy || host.commands.running.size > 0,
      profiles: host.config.command_profiles,
      grants: host.config.grants.map((g) => ({
        id: g.id,
        session_id: g.session_id,
        modes: g.modes,
        command_profiles: g.command_profiles,
        ...(g.approval_tools?.length ? { approval_tools: g.approval_tools } : {}),
        browser_ids: g.browser_ids ?? [],
        visual_origins: g.visual_origins,
        artifact_ids: g.artifact_ids ?? [],
        ...host.grantLifetime(g.id),
        revoked: host.store.revoked(g.id),
        revocation_reason: host.store.revocationReason(g.id),
      })),
      operations: host.store.localList().map((op) => this.summary(op)),
      operations_has_more: host.store.operationCount() > 100,
      events: host.store.localEvents(
        Math.max(
          0,
          Number(host.store.db.prepare('SELECT MAX(seq) AS seq FROM events').get()?.seq ?? 0) - 100,
        ),
      ),
      limitations: {
        prototype: true,
        file_replace_toctou: true,
        command_sandbox: host.sandboxCapabilities.workspace_sandbox_available,
        remote_connection_observed: false,
      },
    };
  }
  summary(
    op: ReturnType<Host['store']['localGet']> & {
      reconciliation?: ReturnType<Host['store']['reconciliation']>;
    },
  ) {
    const result =
      op.result && typeof op.result === 'object'
        ? ({ ...op.result } as Record<string, unknown>)
        : op.result;
    // Large output is fetched only for the selected operation, using cursor offsets.
    if (result && typeof result === 'object') {
      delete (result as Record<string, unknown>).stdout;
      delete (result as Record<string, unknown>).stderr;
    }
    return {
      ...op,
      result,
      output_omitted: ['commands_start', 'commands_exec', 'service_start'].includes(op.tool),
      reconciliation:
        'reconciliation' in op && op.reconciliation !== undefined
          ? op.reconciliation
          : this.host.store.reconciliation(op.id),
      live_output: null,
    };
  }
  approvals() {
    return this.host.store.pendingApprovals().map((a) => {
      const source = a.tool === 'agent_native_approval'
        ? nativeAgentSourceSchema.safeParse((this.host.store.operationRequest(a.operation_id) as {source?:unknown})?.source)
        : null;
      return {
      ...a,
      source: this.host.store.operationSource(a.operation_id) ?? (source?.success ? source.data : null),
      session_id:
        this.host.config.grants.find((g) => g.id === a.grant_id)?.session_id ??
        a.source_session_id ??
        null,
      execution_node_id: this.host.config.node_id,
      workspace_id: this.host.config.workspace.id,
    }; });
  }
  approval(operationId: string, revealContent = false) {
    const approval = this.approvals().find((a) => a.operation_id === operationId);
    if (!approval) fail('NOT_FOUND', 'Pending approval not found.');
    if (revealContent) {
      this.host.store.event('local-owner', operationId, 'approval.content_viewed', {});
      return {
        ...approval,
        request: this.host.store.operationRequest(operationId),
        content_redacted: false,
      };
    }
    return approval;
  }
  async inspect(operationId: string) {
    await this.host.files.rootCheck();
    const operation = this.host.store.localGet(operationId);
    const files = [];
    const changes = this.host.store.changes(operationId);
    const createTwoFilesPatch = changes.length ? (await import('diff')).createTwoFilesPatch : null;
    for (const row of changes) {
      const name = String(row.path);
      let current: Buffer | null;
      try {
        current = await this.host.files.readBytesForMutation(name, {
          allowExternal: true,
          protectedDirs: [this.host.config.state_dir],
        });
      } catch (error) {
        if ((error as { code?: string }).code === 'NOT_FOUND') current = null;
        else throw error;
      }
      const before = row.before_bytes === null ? null : Buffer.from(row.before_bytes as Uint8Array);
      const beforeHash = before === null ? 'absent' : hash(before),
        afterHash = String(row.after_hash),
        currentHash = current === null ? 'absent' : hash(current);
      const diff = createTwoFilesPatch!(
        name,
        name,
        before?.toString('utf8') ?? '',
        current?.toString('utf8') ?? '',
      );
      files.push({
        path: name,
        before_hash: beforeHash,
        after_hash: afterHash,
        current_hash: currentHash,
        matches:
          currentHash === afterHash ? 'after' : currentHash === beforeHash ? 'before' : 'other',
        recorded_status: String(row.status),
        diff: diff.slice(0, 50000),
        diff_truncated: diff.length > 50000,
      });
    }
    const snapshot = {
      operation_id: operationId,
      tool: operation.tool,
      status: operation.status,
      files,
    };
    return {
      ...snapshot,
      inspection_hash: hash(canonical(snapshot)),
      reconciliation: this.host.store.reconciliation(operationId),
    };
  }
  async reconcile(input: unknown) {
    const request = reconciliationSchema.parse(input);
    if (this.host.busy || this.host.commands.running.size)
      fail('BUSY', 'Wait for active mutations before reconciliation.');
    const inspection = await this.inspect(request.operation_id);
    if (inspection.inspection_hash !== request.inspection_hash)
      fail(
        'VERSION_CONFLICT',
        'Files changed since inspection. Review the new state before confirming.',
      );
    return this.host.store.reconcile(
      request.operation_id,
      request.inspection_hash,
      request.note,
      inspection,
    );
  }
  async invoke(input: unknown) {
    const request = invokeSchema.parse(input);
    const args = toolSchemas[request.tool].parse(request.arguments) as Record<string, unknown>;
    // This object is reachable only through the authenticated owner plane. Agent reads
    // still use Store.get(operationId, grantId) in Host.execute.
    if (['commands_status', 'changes_get', 'operations_get'].includes(request.tool))
      return this.host.evidence(this.host.store.localGet(String(args.operation_id)));
    if (request.tool === 'commands_output') {
      const op = this.host.store.localGet(String(args.operation_id));
      if (!['commands_start', 'commands_exec', 'service_start'].includes(op.tool))
        fail('INVALID_REQUEST', 'Operation is not a command or service.');
      const output =
        this.host.commands.running.get(op.id)?.output() ??
        this.extraOutput?.(op.id) ??
        (op.result as { stdout?: string; stderr?: string; truncated?: boolean } | null);
      const stdout = output?.stdout ?? '',
        stderr = output?.stderr ?? '';
      const out = Number(args.stdout_offset),
        err = Number(args.stderr_offset),
        limit = Number(args.limit);
      return this.host.evidence({
        operation_id: op.id,
        status: op.status,
        stdout: stdout.slice(out, out + limit),
        stderr: stderr.slice(err, err + limit),
        next_stdout_offset: Math.min(stdout.length, out + limit),
        next_stderr_offset: Math.min(stderr.length, err + limit),
        offset_unit: 'utf16_code_units',
        truncated: output?.truncated ?? false,
      });
    }
    if (request.tool === 'commands_cancel') {
      const operation = this.host.store.localGet(id.parse(request.arguments.operation_id));
      if (operation.status === 'running') await this.host.commands.cancel(operation.id);
      return this.host.evidence(this.host.store.localGet(operation.id));
    }
    return this.host.invokeLocalOwner(request);
  }
  async revoke(grantId: string) {
    if (!this.host.config.grants.some((g) => g.id === grantId))
      fail('NOT_FOUND', 'Grant not found.');
    await this.host.revokeGrant(grantId, 'owner_revoked');
    this.host.store.event('local-owner', null, 'grant.revoked', { grant_id: grantId });
    return { revoked: true };
  }
}
