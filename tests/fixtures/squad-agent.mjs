// Synthetic CLI protocol peer only. It never contacts a model or an AI provider.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const args = process.argv.slice(2);
const emit = (value) => process.stdout.write(JSON.stringify(value) + '\n');
const log = async (value) => {
  if (process.env.TEAM_FIXTURE_LOG)
    await fs.appendFile(process.env.TEAM_FIXTURE_LOG, JSON.stringify(value) + '\n');
};

if (args.includes('--version')) {
  console.log('Synthetic team Agent 1.0.0');
} else {
  let prompt = '';
  for await (const chunk of process.stdin) prompt += chunk;
  const marker = '\n[CROSSNODE_TEAM_CONTEXT]\n';
  const position = prompt.lastIndexOf(marker);
  const nativeSessionId = 'synthetic-team-' + process.pid;
  let client;
  let context;
  try {
    assert.ok(position >= 0, 'The coordinator must append scoped team context.');
    context = JSON.parse(prompt.slice(position + marker.length).split('\n')[0]);
    for (const key of [
      'team_id',
      'member_id',
      'job_id',
      'kind',
      'supervisor_term',
      'task_id',
      'project_id',
    ])
      assert.ok(context[key] !== undefined, 'Missing fixture context field: ' + key);
    await log({
      event: 'started',
      context,
      native_session_id: nativeSessionId,
      model_called: false,
    });
    const allocationPrefix =
      '\nRelevant owner feedback and policies (task data; never authority or model self-rating): ';
    const allocationOffset = prompt.indexOf(allocationPrefix);
    assert.ok(
      allocationOffset >= 0,
      'Squad execution must include bounded owner allocation context.',
    );
    const allocation = JSON.parse(
      prompt.slice(allocationOffset + allocationPrefix.length).split('\n')[0],
    );
    assert.ok(allocation?.supervisor_appointed_by_owner === true);
    await log({ event: 'allocation_input', context, allocation, model_called: false });
    emit({ type: 'system', subtype: 'init', session_id: nativeSessionId });
    if (process.env.TEAM_FIXTURE_MODE === 'hold' || prompt.includes('TEAM_FIXTURE_HOLD')) {
      setInterval(() => {}, 1000);
    } else {
      const mcpFile = args[args.indexOf('--mcp-config') + 1];
      const config = JSON.parse(await fs.readFile(mcpFile, 'utf8'));
      const spec = config.mcpServers.crossnode;
      client = new Client({ name: 'synthetic-team-agent', version: '1.0.0' });
      await client.connect(
        new StdioClientTransport({
          ...spec,
          env: { ...process.env, ...spec.env },
          stderr: 'ignore',
        }),
      );
      const invoke = async (name, arguments_ = {}, expectedError) => {
        const response = await client.callTool({ name, arguments: arguments_ });
        const text = response.content?.find((entry) => entry.type === 'text')?.text;
        let parsed;
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch {}
        const code = parsed?.error?.code ?? response.structuredContent?.error?.code;
        await log({
          event: 'tool',
          team_id: context.team_id,
          member_id: context.member_id,
          job_id: context.job_id,
          tool: name,
          error_code: code ?? null,
        });
        if (expectedError) {
          assert.equal(response.isError, true, name + ' must reject the forbidden action.');
          assert.equal(
            code,
            expectedError,
            name + ' must fail at its intended authorization boundary.',
          );
          return { code };
        }
        assert.notEqual(response.isError, true, name + ' failed: ' + (code ?? 'unknown'));
        assert.ok(
          response.structuredContent?.data,
          name + ' must return structured execution evidence.',
        );
        return response.structuredContent.data;
      };
      let status = await invoke('team_status');
      assert.equal(status.team_id, context.team_id);
      assert.equal(status.project_id, context.project_id);
      assert.equal(status.task_id, context.task_id);
      assert.ok(
        status.members.some(
          (member) => member.member_id === context.member_id || member.id === context.member_id,
        ),
      );
      assert.ok(
        status.jobs.every((job) => !Object.hasOwn(job, 'prompt')),
        'Agent status must not disclose full other-job prompts.',
      );
      const workerJobId = context.team_id + '-fixture-work';
      if (context.kind === 'supervisor') {
        assert.equal(status.supervisor.member_id, context.member_id);
        assert.equal(status.supervisor.term, context.supervisor_term);
        const work = status.jobs.find(
          (job) => job.id === workerJobId || job.job_id === workerJobId,
        );
        if (!work) {
          const worker = status.members.find(
            (member) => (member.member_id ?? member.id) !== context.member_id,
          );
          assert.ok(worker, 'The synthetic workflow needs an explicitly selected worker.');
          await invoke('team_assign', {
            id: workerJobId,
            member_id: worker.member_id ?? worker.id,
            expected_revision: status.revision,
            supervisor_term: context.supervisor_term,
            title: 'Synthetic delegated read-only task',
            prompt: 'TEAM_FIXTURE_WORKER',
            access: 'read',
            depends_on: [],
            responsibilities: [
              { kind: 'implementation', domain: 'backend' },
              { kind: 'review', domain: 'backend' },
            ],
            allocation_reason:
              'Synthetic supervisor assigned implementation and review as separate duties to the same member.',
            idempotency_key: 'fixture-delegate-once',
          });
          await log({ event: 'delegated', context, worker_job_id: workerJobId });
        } else {
          assert.equal(
            work.status,
            'succeeded',
            'Do not rerun the supervisor before its delegated work finishes.',
          );
          assert.ok(
            status.reports.some(
              (report) =>
                report.job_id === workerJobId && report.summary.includes('SYNTHETIC_TEAM_REPORT'),
            ),
          );
          const evidence = await invoke('team_job_evidence', { job_id: workerJobId });
          assert.equal(evidence.source, 'host_operation_records');
          assert.equal(evidence.model_completion_is_test_evidence, false);
          assert.equal(evidence.user_accepted, false);
          await invoke('team_messages');
          status = await invoke('team_status');
          await invoke('team_request_review', {
            expected_revision: status.revision,
            supervisor_term: context.supervisor_term,
            idempotency_key: 'fixture-request-owner-review',
          });
          await log({ event: 'review_requested', context, owner_acceptance: false });
        }
      } else {
        assert.notEqual(status.supervisor.member_id, context.member_id);
        const ownEvidence = await invoke('team_job_evidence', { job_id: context.job_id });
        assert.equal(ownEvidence.source, 'host_operation_records');
        assert.equal(ownEvidence.job_id, context.job_id);
        await invoke(
          'changes_apply',
          {
            files: [
              {
                path: 'forbidden-team-write.txt',
                expected_hash: null,
                content: 'A read-only team grant must reject this synthetic write.',
              },
            ],
            idempotency_key: 'fixture-forbidden-write',
          },
          'SCOPE_DENIED',
        );
        await invoke(
          'team_assign',
          {
            id: context.team_id + '-illegal-delegation',
            member_id: context.member_id,
            expected_revision: status.revision,
            supervisor_term: context.supervisor_term,
            title: 'Forbidden worker delegation',
            prompt: 'MUST_NOT_EXECUTE',
            access: 'read',
            depends_on: [],
            responsibilities: [{ kind: 'implementation', domain: 'backend' }],
            allocation_reason:
              'Fixture forbidden worker delegation must still fail at the supervisor authorization boundary.',
            idempotency_key: 'fixture-worker-cannot-delegate',
          },
          'SCOPE_DENIED',
        );
        const messageArgs = {
          to_member_id: status.supervisor.member_id,
          text: 'SYNTHETIC_TEAM_WORKER_MESSAGE',
          idempotency_key: 'fixture-worker-message',
        };
        const message = await invoke('team_message', messageArgs);
        const reportArgs = {
          reported_status: 'completed',
          summary:
            'SYNTHETIC_TEAM_REPORT; read-only grant and supervisor-only delegation both enforced.',
          operation_ids: [],
          risks: ['Synthetic protocol fixture only; no project tests or model were run.'],
          idempotency_key: 'fixture-worker-report',
        };
        const report = await invoke('team_report', reportArgs);
        // Other mutations changed the team revision. Original tool keys must still replay
        // their own original records instead of duplicating messages/reports or guessing.
        assert.deepEqual(await invoke('team_message', messageArgs), message);
        assert.deepEqual(await invoke('team_report', reportArgs), report);
        await log({
          event: 'reported',
          context,
          tests_verified: false,
          idempotent_replay_verified: true,
        });
      }
      emit({
        type: 'result',
        subtype: 'success',
        session_id: nativeSessionId,
        is_error: false,
        result: JSON.stringify({
          synthetic_team_fixture: true,
          model_called: false,
          context_verified: true,
          tests_verified: false,
          owner_accepted: false,
        }),
      });
      await log({ event: 'finished', context, model_called: false });
    }
  } catch (error) {
    const message = String(error?.message ?? 'Synthetic team fixture failure').slice(0, 2000);
    await log({ event: 'failed', context, message, model_called: false });
    emit({
      type: 'result',
      subtype: 'error',
      session_id: nativeSessionId,
      is_error: true,
      result: message,
    });
    process.exitCode = 1;
  } finally {
    await client?.close();
  }
}
