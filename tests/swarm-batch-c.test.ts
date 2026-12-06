import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import type { Grant } from '../packages/contracts/src/index.ts';
import { PRIMARY_CHECKOUT_ID } from '../packages/p0-host/src/checkouts.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { CheckoutLeases } from '../packages/coordinator/src/checkout-leases.ts';
import { Workspaces } from '../packages/coordinator/src/workspaces.ts';
import {
  SwarmService,
  type SwarmTurnDispatchContext,
} from '../packages/coordinator/src/swarm-service.ts';
import { SWARM_COORDINATOR_NAME, SwarmStore } from '../packages/swarm/src/index.ts';
import { createFixture } from '../scripts/fixture.ts';

const execFileAsync = promisify(execFile);

function runGit(cwd: string, args: string[]) {
  return execFileAsync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    windowsHide: true,
  });
}

async function initGitRepo(root: string): Promise<string> {
  await runGit(root, ['init', '-b', 'main']);
  await runGit(root, ['config', 'user.name', 'Swarm BatchC']);
  await runGit(root, ['config', 'user.email', 'batch-c@crossnode.test']);
  await fs.mkdir(path.join(root, 'src'), { recursive: true });
  await fs.writeFile(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n', 'utf8');
  await fs.writeFile(path.join(root, 'src', 'b.ts'), 'export const b = 1;\n', 'utf8');
  await fs.writeFile(
    path.join(root, 'src', 'shared.ts'),
    'export const shared = "base";\n',
    'utf8',
  );
  await runGit(root, ['add', '.']);
  await runGit(root, ['commit', '-m', 'initial commit']);
  const head = await runGit(root, ['rev-parse', 'HEAD']);
  return head.stdout.trim();
}

async function createRealGitSwarmHarness(options: { isGit?: boolean } = {}) {
  const isGit = options.isGit ?? true;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-swarm-batchc-'));
  const fixture = await createFixture(path.join(dir, 'fixture'));
  let initialHead: string | null = null;
  if (isGit) {
    initialHead = await initGitRepo(fixture.root);
  } else {
    await fs.mkdir(path.join(fixture.root, 'src'), { recursive: true });
    await fs.writeFile(path.join(fixture.root, 'src', 'plain.ts'), 'export const x = 1;\n', 'utf8');
  }

  const host = await Host.open(fixture.config);
  const projectId = host.config.workspace.id;
  const db = new DatabaseSync(':memory:');
  const workspaces = new Workspaces(db);
  const checkoutLeases = new CheckoutLeases(db);
  const store = new SwarmStore(db);
  const dispatched: SwarmTurnDispatchContext[] = [];
  const grantsById = new Map<string, Grant>();
  const tokensByGrantId = new Map<string, string>();
  let grantSeq = 0;

  const profiles = new Map([
    [
      'prof_claude',
      {
        id: 'prof_claude',
        provider: 'claude' as const,
        node_id: 'local',
        model: 'claude-opus-4-6',
        reasoning_effort: 'high',
        revision: 1,
      },
    ],
    [
      'prof_codex',
      {
        id: 'prof_codex',
        provider: 'codex' as const,
        node_id: 'local',
        model: 'gpt-5.4',
        reasoning_effort: 'high',
        revision: 1,
      },
    ],
  ]);

  const service = new SwarmService(db, store, {
    host: () => host,
    profiles: {
      get: (id: string) => {
        const p = profiles.get(id);
        if (!p) throw new Error(`Missing profile: ${id}`);
        return p as ReturnType<SwarmService['ports']['profiles']['get']>;
      },
    },
    sessions: {
      create: () => {
        throw new Error('Mock dispatchTurn intercepts sessions.create');
      },
      cancel: (sid: string) => ({ id: sid, status: 'cancelled' }) as never,
      get: () => ({ id: 's' }) as never,
    },
    workspaces,
    checkoutLeases,
    resolveHostConversation: () => ({
      agent_profile_id: 'prof_claude',
      checkout_id: PRIMARY_CHECKOUT_ID,
      model: 'claude-opus-4-6',
      reasoning_effort: 'high',
    }),
    issueGrant: async (input) => {
      const id = `grant_c_${++grantSeq}`;
      const rawToken = `tok_batchc_${String(grantSeq).padStart(32, '0')}`;
      const checkoutId = input.checkout_id ?? PRIMARY_CHECKOUT_ID;
      const checkoutRec =
        checkoutId === PRIMARY_CHECKOUT_ID
          ? await host.checkouts.ensurePrimary()
          : host.checkouts.get(checkoutId);
      const grant: Grant = {
        id,
        token_hash: createHash('sha256').update(rawToken).digest('hex'),
        session_id: input.session_id,
        workspace_id: input.project_id,
        permission_mode: input.permission_mode,
        modes: input.modes,
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
        command_profiles: [],
        browser_ids: [],
        visual_origins: [],
        artifact_ids: [],
        approval_tools: [],
        workspace_jailed: input.workspace_jailed,
        checkout: {
          id: checkoutRec.checkout_id,
          generation: checkoutRec.generation,
          root_identity: checkoutRec.root_fs_id,
        },
        swarm: input.swarm,
      };
      host.config.grants.push(grant);
      grantsById.set(id, grant);
      tokensByGrantId.set(id, rawToken);
      return { id };
    },
    dispatchTurn: async (ctx) => {
      dispatched.push(ctx);
      return undefined;
    },
  });

  const cleanup = async () => {
    await service.close();
    await host.close();
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  };

  return {
    dir,
    root: fixture.root,
    projectId,
    initialHead,
    host,
    db,
    workspaces,
    checkoutLeases,
    store,
    service,
    dispatched,
    getGrant: (id: string) => grantsById.get(id)!,
    getToken: (id: string) => tokensByGrantId.get(id)!,
    cleanup,
  };
}

test('Batch C Stage 1-4: dual-vendor isolated worktrees, auto-verifier anchoring, VERIFICATION_STALE, zero primary draft corruption, auto-land & kill cleanup', async (t) => {
  const h = await createRealGitSwarmHarness({ isGit: true });
  t.after(h.cleanup);

  // User has an untracked draft in primary that must NEVER be touched or lost.
  await fs.mkdir(path.join(h.root, 'notes'), { recursive: true });
  const userDraftPath = path.join(h.root, 'notes', 'user-draft.md');
  await fs.writeFile(userDraftPath, '# My Personal Draft\nDo not overwrite!\n', 'utf8');

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: h.projectId,
    host_conversation_id: 'conv_main',
    prompt: 'Implement A (Claude) and B (Codex) concurrently in isolated worktrees',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_c1',
    authorized_slots: [
      {
        slot_id: 'slot_codex',
        agent_profile_id: 'prof_codex',
        provider: 'codex',
        node_id: 'local',
        model: 'gpt-5.4',
        reasoning_effort: 'high',
        max_instances: 1,
        display_label: 'Codex Backend',
      },
    ],
  })) as { swarm: { id: string; base_oid: string | null } };
  const swarmId = snap.swarm.id;
  assert.equal(snap.swarm.base_oid, h.initialHead, 'swarm.start must anchor base_oid to primary HEAD');

  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordCtx = h.dispatched[0]!;
  const coordGrant = h.getGrant(coordCtx.grant_id);

  // Spawn dual-vendor coding Workers in real isolated Git worktrees.
  const spawnA = (await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_a',
    name: 'worker-a',
    brief: 'Update src/a.ts',
    permission: 'workspace_full',
    workspace: 'worktree',
  })) as { members: Array<{ name: string; checkout_id: string }> };
  const spawnB = (await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_b',
    name: 'worker-b',
    brief: 'Update src/b.ts',
    permission: 'workspace_full',
    workspace: 'worktree',
    authorized_slot_id: 'slot_codex',
  })) as { members: Array<{ name: string; checkout_id: string }> };

  const memberA = h.store.getMember(swarmId, 'worker-a');
  const memberB = h.store.getMember(swarmId, 'worker-b');
  assert.ok(memberA.checkout_id.startsWith('wt_'));
  assert.ok(memberB.checkout_id.startsWith('wt_'));
  assert.notEqual(memberA.checkout_id, memberB.checkout_id);
  assert.ok(memberA.physical_checkout_key);
  assert.ok(memberB.physical_checkout_key);

  const recA = h.host.checkouts.get(memberA.checkout_id);
  const recB = h.host.checkouts.get(memberB.checkout_id);
  assert.ok(recA.managed_branch_ref?.startsWith('refs/heads/swarm/'));
  assert.ok(recB.managed_branch_ref?.startsWith('refs/heads/swarm/'));

  // Dispatch both workers and verify worktree_jailed_writes = true.
  await h.service.dispatchMemberTurn(swarmId, 'worker-a');
  await h.service.dispatchMemberTurn(swarmId, 'worker-b');
  const ctxA = h.dispatched.find((d) => d.member.name === 'worker-a')!;
  const ctxB = h.dispatched.find((d) => d.member.name === 'worker-b')!;
  assert.equal(ctxA.swarm_controls.worktree_jailed_writes, true);
  assert.equal(ctxB.swarm_controls.worktree_jailed_writes, true);

  // Worker A edits src/a.ts (uncommitted in wt_a); Worker B edits & commits src/b.ts in wt_b.
  await fs.writeFile(path.join(recA.code_root, 'src', 'a.ts'), 'export const a = 42;\n', 'utf8');
  await fs.writeFile(path.join(recB.code_root, 'src', 'b.ts'), 'export const b = 99;\n', 'utf8');
  await runGit(recB.code_root, ['add', 'src/b.ts']);
  await runGit(recB.code_root, ['commit', '-m', 'worker-b update']);

  // Settle both worker turns so they are in steady state ('waiting').
  h.service.settleTurn(swarmId, 'worker-a', ctxA.session_id, ctxA.grant_id, null, {
    outcome: 'succeeded',
    final_assistant_text: 'Updated src/a.ts',
    had_external_evidence: true,
  });
  h.service.settleTurn(swarmId, 'worker-b', ctxB.session_id, ctxB.grant_id, null, {
    outcome: 'succeeded',
    final_assistant_text: 'Updated src/b.ts',
    had_external_evidence: true,
  });

  // Unverified worktrees must be flagged by swarm_land_plan and rejected by swarm_land_execute with VERIFICATION_STALE.
  const planBeforeVerify = (await h.service.invoke(coordGrant, 'swarm_land_plan', {
    member_names: ['worker-a', 'worker-b'],
  })) as { ready_to_land: boolean; stale_members: Array<{ name: string; reason: string }> };
  assert.equal(planBeforeVerify.ready_to_land, false);
  assert.equal(planBeforeVerify.stale_members.length, 2);
  assert.equal(planBeforeVerify.stale_members[0]!.reason, 'missing_verification');

  await assert.rejects(
    () =>
      h.service.invoke(coordGrant, 'swarm_land_execute', {
        idempotency_key: 'land_unverified',
        member_names: ['worker-a', 'worker-b'],
      }),
    (err: { code?: string }) => err.code === 'VERIFICATION_STALE',
  );

  // Spawn a read_only Verifier on target_checkout = worker-a's worktree.
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_ver_a',
    name: 'verifier-a',
    brief: 'Verify worker-a worktree',
    permission: 'read_only',
    workspace: 'target_checkout',
    target_checkout_id: spawnA.members[0]!.checkout_id,
  });
  await h.service.dispatchMemberTurn(swarmId, 'verifier-a');
  const ctxVerA = h.dispatched.find((d) => d.member.name === 'verifier-a')!;
  const verAGrant = h.getGrant(ctxVerA.grant_id);

  // Verifier reads src/a.ts via real Host MCP invoke (proves target_checkout reads wt_a, NOT primary!).
  const readRes = (await h.host.invoke(h.getToken(ctxVerA.grant_id), {
    protocol_version: '0.1',
    tool: 'files_read',
    arguments: { paths: ['src/a.ts'] },
  })) as { data: { files: Array<{ content: string }> } };
  assert.equal(
    readRes.data.files[0]!.content,
    'export const a = 42;\n',
    'target_checkout Verifier must read worker-a isolated worktree rather than primary',
  );

  // Record a genuine passing verification receipt in Host store owned by verifier-a's grant.
  const verOp = h.host.store.create(verAGrant.id, 'commands_exec', 'verify_a_cmd_1', {}, {});
  h.host.store.finish(verOp.operation.id, 'succeeded', { exit_code: 0, stdout: 'ok' });

  // Verifier posts a passing result -> automatically anchors worker-a's verified_tree_oid!
  const verdictRes = (await h.service.invoke(verAGrant, 'swarm_post', {
    idempotency_key: 'verdict_a_1',
    kind: 'result',
    mentions: ['coordinator'],
    body: 'Verified src/a.ts = 42 cleanly.',
    evidence_op_ids: [verOp.operation.id],
  })) as { verification_anchored?: { target_member: string; verified_tree_oid: string } };
  assert.equal(verdictRes.verification_anchored?.target_member, 'worker-a');
  assert.ok(verdictRes.verification_anchored?.verified_tree_oid);
  const anchoredOidA = h.store.getMember(swarmId, 'worker-a').verified_tree_oid;
  assert.equal(anchoredOidA, verdictRes.verification_anchored?.verified_tree_oid);

  // Also anchor worker-b.
  await h.service.anchorVerifiedTree(swarmId, { member_name: 'worker-b' });

  // CRITICAL BATCH C GATE: Mutate worker-a AFTER verification -> must be blocked by VERIFICATION_STALE!
  await fs.writeFile(
    path.join(recA.code_root, 'src', 'a.ts'),
    'export const a = 43; // post-verify edit\n',
    'utf8',
  );
  const planStale = (await h.service.invoke(coordGrant, 'swarm_land_plan', {
    member_names: ['worker-a', 'worker-b'],
  })) as { ready_to_land: boolean; stale_members: Array<{ name: string; reason: string }> };
  assert.equal(planStale.ready_to_land, false);
  assert.equal(planStale.stale_members.length, 1);
  assert.equal(planStale.stale_members[0]!.name, 'worker-a');
  assert.equal(planStale.stale_members[0]!.reason, 'tree_modified_after_verify');

  await assert.rejects(
    () =>
      h.service.invoke(coordGrant, 'swarm_land_execute', {
        idempotency_key: 'land_stale_after_edit',
        member_names: ['worker-a', 'worker-b'],
      }),
    (err: { code?: string }) => err.code === 'VERIFICATION_STALE',
  );

  // Re-verify worker-a after the new edit.
  await h.service.anchorVerifiedTree(swarmId, { member_name: 'worker-a' });

  // Stage 1 plan should now be green & predict auto_land (user draft is in unrelated notes/user-draft.md).
  const planReady = (await h.service.invoke(coordGrant, 'swarm_land_plan', {
    member_names: ['worker-a', 'worker-b'],
  })) as {
    ready_to_land: boolean;
    pairwise_conflicts: unknown[];
    primary_dirty_overlaps: string[];
    predicted_stage4_outcome: string;
  };
  assert.equal(planReady.ready_to_land, true);
  assert.equal(planReady.pairwise_conflicts.length, 0);
  assert.deepEqual(planReady.primary_dirty_overlaps, []);
  assert.equal(planReady.predicted_stage4_outcome, 'auto_land');

  // Stage 2-4 execute -> auto-lands into primary while preserving untracked user draft & original worker trees!
  const landed = (await h.service.invoke(coordGrant, 'swarm_land_execute', {
    idempotency_key: 'land_exec_1',
    member_names: ['worker-a', 'worker-b'],
  })) as {
    stage: string;
    landed_commit_oid: string | null;
    staging_checkout_id: string | null;
    original_worktrees_preserved: boolean;
  };
  assert.equal(landed.stage, 'landed');
  assert.equal(landed.original_worktrees_preserved, true);
  assert.ok(landed.landed_commit_oid);

  // Verify primary now contains BOTH worker changes AND untouched untracked user draft!
  assert.equal(
    await fs.readFile(path.join(h.root, 'src', 'a.ts'), 'utf8'),
    'export const a = 43; // post-verify edit\n',
  );
  assert.equal(
    await fs.readFile(path.join(h.root, 'src', 'b.ts'), 'utf8'),
    'export const b = 99;\n',
  );
  assert.equal(
    await fs.readFile(userDraftPath, 'utf8'),
    '# My Personal Draft\nDo not overwrite!\n',
    'Untracked user draft in primary must be 100% preserved',
  );
  // Staging wt_integrate was automatically removed after landing.
  assert.equal(h.host.checkouts.getOptional(landed.staging_checkout_id!)?.status, 'removed');

  // Worker B (exact landed tree) can now be killed with worktree_action='require_landed', removing directory & swarm/* branch!
  const killB = (await h.service.invoke(coordGrant, 'swarm_kill', {
    idempotency_key: 'kill_b',
    target_name: 'worker-b',
    worktree_action: 'require_landed',
  })) as { worktree_cleanup?: { removed: boolean } };
  assert.equal(killB.worktree_cleanup?.removed, true);
  assert.equal(h.host.checkouts.getOptional(spawnB.members[0]!.checkout_id)?.status, 'removed');
  const branchCheckB = await runGit(h.root, [
    'branch',
    '--list',
    recB.managed_branch_ref!.replace('refs/heads/', ''),
  ]);
  assert.equal(branchCheckB.stdout.trim(), '', 'Managed swarm/* branch must be deleted on require_landed kill');

  // If worker-a gets a NEW post-land edit, swarm_kill(require_landed) must refuse with UNLANDED_WORKTREE_CHANGES!
  await fs.writeFile(path.join(recA.code_root, 'src', 'a.ts'), 'export const a = 999;\n', 'utf8');
  await assert.rejects(
    () =>
      h.service.invoke(coordGrant, 'swarm_kill', {
        idempotency_key: 'kill_a_blocked',
        target_name: 'worker-a',
        worktree_action: 'require_landed',
      }),
    (err: { code?: string }) => err.code === 'UNLANDED_WORKTREE_CHANGES',
  );
  // force_discard overrides and cleans up worker-a's worktree cleanly.
  const killAForced = (await h.service.invoke(coordGrant, 'swarm_kill', {
    idempotency_key: 'kill_a_force',
    target_name: 'worker-a',
    worktree_action: 'force_discard',
  })) as { worktree_cleanup?: { removed: boolean } };
  assert.equal(killAForced.worktree_cleanup?.removed, true);
});

test('Batch C Stage 2-3: merge conflict in wt_integrate preserves original worktrees, resolves via target_checkout, and enforces Stage 3 verification gate', async (t) => {
  const h = await createRealGitSwarmHarness({ isGit: true });
  t.after(h.cleanup);

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: h.projectId,
    host_conversation_id: 'conv_conflict',
    prompt: 'Two workers concurrently edit src/shared.ts',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_c2',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;
  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordGrant = h.getGrant(h.dispatched[0]!.grant_id);

  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_c2_a',
    name: 'coder-1',
    brief: 'Edit shared.ts to one',
    permission: 'workspace_full',
    workspace: 'worktree',
  });
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_c2_b',
    name: 'coder-2',
    brief: 'Edit shared.ts to two',
    permission: 'workspace_full',
    workspace: 'worktree',
  });

  const m1 = h.store.getMember(swarmId, 'coder-1');
  const m2 = h.store.getMember(swarmId, 'coder-2');
  const rec1 = h.host.checkouts.get(m1.checkout_id);
  const rec2 = h.host.checkouts.get(m2.checkout_id);

  const edit1 = 'export const shared = "from-coder-1";\n';
  const edit2 = 'export const shared = "from-coder-2";\n';
  await fs.writeFile(path.join(rec1.code_root, 'src', 'shared.ts'), edit1, 'utf8');
  await fs.writeFile(path.join(rec2.code_root, 'src', 'shared.ts'), edit2, 'utf8');

  // Dispatch & settle both workers into steady state ('waiting').
  await h.service.dispatchMemberTurn(swarmId, 'coder-1');
  await h.service.dispatchMemberTurn(swarmId, 'coder-2');
  const ctx1 = h.dispatched.find((d) => d.member.name === 'coder-1')!;
  const ctx2 = h.dispatched.find((d) => d.member.name === 'coder-2')!;
  h.service.settleTurn(swarmId, 'coder-1', ctx1.session_id, ctx1.grant_id, null, {
    outcome: 'succeeded',
    final_assistant_text: 'Edited shared.ts (1)',
    had_external_evidence: true,
  });
  h.service.settleTurn(swarmId, 'coder-2', ctx2.session_id, ctx2.grant_id, null, {
    outcome: 'succeeded',
    final_assistant_text: 'Edited shared.ts (2)',
    had_external_evidence: true,
  });

  // Anchor verification on both workers.
  await h.service.anchorVerifiedTree(swarmId, { member_name: 'coder-1' });
  await h.service.anchorVerifiedTree(swarmId, { member_name: 'coder-2' });

  // Stage 1: swarm_land_plan detects in-memory conflict without mutating primary or worker trees!
  const plan = (await h.service.invoke(coordGrant, 'swarm_land_plan', {
    member_names: ['coder-1', 'coder-2'],
  })) as {
    ready_to_land: boolean;
    pairwise_conflicts: Array<{ conflict_files: string[] }>;
    sequential_conflict_files: string[];
  };
  assert.equal(plan.ready_to_land, false);
  assert.ok(plan.sequential_conflict_files.includes('src/shared.ts'));
  assert.equal(
    await fs.readFile(path.join(h.root, 'src', 'shared.ts'), 'utf8'),
    'export const shared = "base";\n',
    'Stage 1 plan must never mutate primary',
  );

  // Stage 2: swarm_land_execute creates wt_integrate and returns stage='conflict' preserving wt_1 & wt_2!
  const conflictExec = (await h.service.invoke(coordGrant, 'swarm_land_execute', {
    idempotency_key: 'land_conflict_1',
    member_names: ['coder-1', 'coder-2'],
  })) as {
    stage: string;
    staging_checkout_id: string;
    conflict_files: string[];
    original_worktrees_preserved: boolean;
  };
  assert.equal(conflictExec.stage, 'conflict');
  assert.ok(conflictExec.staging_checkout_id.startsWith('wt_integrate_'));
  assert.ok(conflictExec.conflict_files.includes('src/shared.ts'));
  assert.equal(conflictExec.original_worktrees_preserved, true);

  // Original worker worktrees are 100% preserved!
  assert.equal(await fs.readFile(path.join(rec1.code_root, 'src', 'shared.ts'), 'utf8'), edit1);
  assert.equal(await fs.readFile(path.join(rec2.code_root, 'src', 'shared.ts'), 'utf8'), edit2);

  // Coordinator spawns a resolver/verifier targeting active wt_integrate via workspace='target_checkout'!
  const spawnResolver = (await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_resolver',
    name: 'resolver',
    brief: 'Resolve conflict in wt_integrate',
    permission: 'workspace_full',
    workspace: 'target_checkout',
    target_checkout_id: conflictExec.staging_checkout_id,
  })) as { members: Array<{ name: string; checkout_id: string }> };
  assert.equal(spawnResolver.members[0]!.checkout_id, conflictExec.staging_checkout_id);

  // Resolve the conflict inside wt_integrate and run stage_only=true -> Stage 3 'verifying'!
  const stagingRec = h.host.checkouts.get(conflictExec.staging_checkout_id);
  const resolvedContent = 'export const shared = "merged-1-and-2";\n';
  await fs.writeFile(path.join(stagingRec.code_root, 'src', 'shared.ts'), resolvedContent, 'utf8');
  await runGit(stagingRec.code_root, ['add', 'src/shared.ts']);

  const stageOnlyRes = (await h.service.invoke(coordGrant, 'swarm_land_execute', {
    idempotency_key: 'land_stage_only_2',
    member_names: ['coder-1', 'coder-2'],
    stage_only: true,
  })) as { stage: string; staging_checkout_id: string; staging_tree_oid: string | null };
  assert.equal(stageOnlyRes.stage, 'verifying');
  assert.equal(stageOnlyRes.staging_checkout_id, conflictExec.staging_checkout_id);
  assert.ok(stageOnlyRes.staging_tree_oid);

  // Anchor whole-tree verification on wt_integrate, then mutate wt_integrate -> Stage 3 VERIFICATION_STALE!
  await h.service.anchorVerifiedTree(swarmId, { checkout_id: conflictExec.staging_checkout_id });
  await fs.writeFile(
    path.join(stagingRec.code_root, 'src', 'shared.ts'),
    'export const shared = "merged-1-and-2-tweaked";\n',
    'utf8',
  );
  await assert.rejects(
    () =>
      h.service.invoke(coordGrant, 'swarm_land_execute', {
        idempotency_key: 'land_stage3_stale',
        member_names: ['coder-1', 'coder-2'],
      }),
    (err: { code?: string }) => err.code === 'VERIFICATION_STALE',
  );

  // Re-anchor wt_integrate verification -> Stage 4 lands cleanly to primary!
  await h.service.anchorVerifiedTree(swarmId, { checkout_id: conflictExec.staging_checkout_id });
  const finalLand = (await h.service.invoke(coordGrant, 'swarm_land_execute', {
    idempotency_key: 'land_final_3',
    member_names: ['coder-1', 'coder-2'],
  })) as { stage: string; landed_commit_oid: string | null };
  assert.equal(finalLand.stage, 'landed');
  assert.ok(finalLand.landed_commit_oid);
  assert.equal(
    await fs.readFile(path.join(h.root, 'src', 'shared.ts'), 'utf8'),
    'export const shared = "merged-1-and-2-tweaked";\n',
  );
});

test('Batch C Stage 4 Option 2.A: primary overlapping dirty user draft holds in held_for_user, supports owner confirm & abort', async (t) => {
  const h = await createRealGitSwarmHarness({ isGit: true });
  t.after(h.cleanup);

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: h.projectId,
    host_conversation_id: 'conv_dirty',
    prompt: 'Edit shared.ts safely around user dirty draft',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_c3',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;
  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordGrant = h.getGrant(h.dispatched[0]!.grant_id);

  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_c3_w',
    name: 'worker-shared',
    brief: 'Update shared.ts',
    permission: 'workspace_full',
    workspace: 'worktree',
  });
  const m = h.store.getMember(swarmId, 'worker-shared');
  const rec = h.host.checkouts.get(m.checkout_id);
  await fs.writeFile(
    path.join(rec.code_root, 'src', 'shared.ts'),
    'export const shared = "worker-version";\n',
    'utf8',
  );
  await h.service.dispatchMemberTurn(swarmId, 'worker-shared');
  const ctxShared = h.dispatched.find((d) => d.member.name === 'worker-shared')!;
  h.service.settleTurn(swarmId, 'worker-shared', ctxShared.session_id, ctxShared.grant_id, null, {
    outcome: 'succeeded',
    final_assistant_text: 'Updated shared.ts',
    had_external_evidence: true,
  });
  await h.service.anchorVerifiedTree(swarmId, { member_name: 'worker-shared' });

  // User has an uncommitted dirty edit on the SAME file in primary!
  const userEdit = 'export const shared = "user-wip-draft";\n';
  await fs.writeFile(path.join(h.root, 'src', 'shared.ts'), userEdit, 'utf8');

  const plan = (await h.service.invoke(coordGrant, 'swarm_land_plan', {
    member_names: ['worker-shared'],
  })) as { primary_dirty_overlaps: string[]; predicted_stage4_outcome: string };
  assert.deepEqual(plan.primary_dirty_overlaps, ['src/shared.ts']);
  assert.equal(plan.predicted_stage4_outcome, 'held_for_user');

  // Execute holds in wt_integrate ('held_for_user') without touching user's dirty file!
  const held = (await h.service.invoke(coordGrant, 'swarm_land_execute', {
    idempotency_key: 'land_held_1',
    member_names: ['worker-shared'],
  })) as {
    stage: string;
    landing: { id: string; status: string };
    staging_checkout_id: string;
    primary_dirty_overlaps: string[];
  };
  assert.equal(held.stage, 'held_for_user');
  assert.equal(held.landing.status, 'held_for_user');
  assert.deepEqual(held.primary_dirty_overlaps, ['src/shared.ts']);
  assert.equal(
    await fs.readFile(path.join(h.root, 'src', 'shared.ts'), 'utf8'),
    userEdit,
    'Primary dirty user draft must NOT be overwritten when held_for_user',
  );

  // Confirm without overwrite_primary_conflicts must fail closed with VERSION_CONFLICT.
  await assert.rejects(
    () =>
      h.service.ownerInvoke('swarm.landing_confirm', {
        project_id: h.projectId,
        swarm_id: swarmId,
        landing_id: held.landing.id,
        overwrite_primary_conflicts: false,
        idempotency_key: 'confirm_no_overwrite',
      }),
    (err: { code?: string }) => err.code === 'VERSION_CONFLICT',
  );

  // Confirm with overwrite_primary_conflicts=true applies landing cleanly and cleans up wt_integrate!
  const confirmed = (await h.service.ownerInvoke('swarm.landing_confirm', {
    project_id: h.projectId,
    swarm_id: swarmId,
    landing_id: held.landing.id,
    overwrite_primary_conflicts: true,
    idempotency_key: 'confirm_overwrite',
  })) as { landing: { status: string } };
  assert.equal(confirmed.landing.status, 'landed');
  assert.equal(
    await fs.readFile(path.join(h.root, 'src', 'shared.ts'), 'utf8'),
    'export const shared = "worker-version";\n',
  );
  assert.equal(h.host.checkouts.getOptional(held.staging_checkout_id)?.status, 'removed');

  // Also test swarm.landing_abort on a new held landing.
  await fs.writeFile(
    path.join(rec.code_root, 'src', 'shared.ts'),
    'export const shared = "worker-v2";\n',
    'utf8',
  );
  await h.service.anchorVerifiedTree(swarmId, { member_name: 'worker-shared' });
  const held2 = (await h.service.invoke(coordGrant, 'swarm_land_execute', {
    idempotency_key: 'land_held_2',
    member_names: ['worker-shared'],
  })) as { stage: string; landing: { id: string }; staging_checkout_id: string };
  assert.equal(held2.stage, 'held_for_user');

  const aborted = (await h.service.ownerInvoke('swarm.landing_abort', {
    project_id: h.projectId,
    swarm_id: swarmId,
    landing_id: held2.landing.id,
    idempotency_key: 'abort_held_2',
  })) as { landing: { status: string }; staging_removed: boolean };
  assert.equal(aborted.landing.status, 'aborted');
  assert.equal(aborted.staging_removed, true);
  assert.equal(h.host.checkouts.getOptional(held2.staging_checkout_id)?.status, 'removed');
});

test('Batch C non-Git honesty (NON_GIT_WORKTREE_UNAVAILABLE) & keep_branch preservation on kill', async (t) => {
  // 1. Non-Git directory rejects workspace='worktree' with NON_GIT_WORKTREE_UNAVAILABLE.
  const nonGit = await createRealGitSwarmHarness({ isGit: false });
  t.after(nonGit.cleanup);

  const ngSnap = (await nonGit.service.ownerInvoke('swarm.start', {
    project_id: nonGit.projectId,
    host_conversation_id: 'conv_ng',
    prompt: 'Inspect non-git workspace',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_ng',
  })) as { swarm: { id: string; base_oid: string | null } };
  assert.equal(ngSnap.swarm.base_oid, null);
  await nonGit.service.dispatchMemberTurn(ngSnap.swarm.id, SWARM_COORDINATOR_NAME);
  const ngGrant = nonGit.getGrant(nonGit.dispatched[0]!.grant_id);

  await assert.rejects(
    () =>
      nonGit.service.invoke(ngGrant, 'swarm_spawn', {
        idempotency_key: 'sp_ng_wt',
        name: 'ng-worker',
        brief: 'Try worktree on non-git',
        permission: 'workspace_full',
        workspace: 'worktree',
      }),
    (err: { code?: string }) => err.code === 'NON_GIT_WORKTREE_UNAVAILABLE',
  );
  // workspace='inherit' works cleanly on non-Git projects.
  const ngInherit = (await nonGit.service.invoke(ngGrant, 'swarm_spawn', {
    idempotency_key: 'sp_ng_inherit',
    name: 'ng-inherit',
    brief: 'Work in shared non-git root',
    permission: 'workspace_full',
    workspace: 'inherit',
  })) as { members: Array<{ checkout_id: string }> };
  assert.equal(ngInherit.members[0]!.checkout_id, PRIMARY_CHECKOUT_ID);

  // 2. Git repo: swarm_kill(worktree_action='keep_branch') removes worktree dir while keeping refs/heads/swarm/* branch!
  const gitH = await createRealGitSwarmHarness({ isGit: true });
  t.after(gitH.cleanup);
  const gSnap = (await gitH.service.ownerInvoke('swarm.start', {
    project_id: gitH.projectId,
    host_conversation_id: 'conv_kb',
    prompt: 'Keep branch test',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_kb',
  })) as { swarm: { id: string } };
  await gitH.service.dispatchMemberTurn(gSnap.swarm.id, SWARM_COORDINATOR_NAME);
  const gGrant = gitH.getGrant(gitH.dispatched[0]!.grant_id);

  await gitH.service.invoke(gGrant, 'swarm_spawn', {
    idempotency_key: 'sp_kb',
    name: 'worker-kb',
    brief: 'Commit experimental work',
    permission: 'workspace_full',
    workspace: 'worktree',
  });
  const mKb = gitH.store.getMember(gSnap.swarm.id, 'worker-kb');
  const recKb = gitH.host.checkouts.get(mKb.checkout_id);
  await fs.writeFile(path.join(recKb.code_root, 'src', 'a.ts'), 'export const a = 777;\n', 'utf8');
  await runGit(recKb.code_root, ['add', 'src/a.ts']);
  await runGit(recKb.code_root, ['commit', '-m', 'experimental commit']);

  const killKb = (await gitH.service.invoke(gGrant, 'swarm_kill', {
    idempotency_key: 'kill_kb',
    target_name: 'worker-kb',
    worktree_action: 'keep_branch',
  })) as { worktree_cleanup?: { removed: boolean; preserved: boolean } };
  assert.equal(killKb.worktree_cleanup?.removed, true);
  assert.equal(killKb.worktree_cleanup?.preserved, true);

  const branchName = recKb.managed_branch_ref!.replace('refs/heads/', '');
  const preservedBranch = await runGit(gitH.root, ['branch', '--list', branchName]);
  assert.ok(
    preservedBranch.stdout.includes(branchName),
    `Expected branch ${branchName} to be preserved after keep_branch kill`,
  );
});
