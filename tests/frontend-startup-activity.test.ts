import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordedActivity, conversationActivity, teamConversationActivity, isStartupActivity }
  from '../packages/workbench/src/lib-agent-activity.ts';

test('recorded startup stages have distinct short labels in ordinary and team conversations', () => {
  const expected = {
    queued: '等待调度',
    connecting_node: '准备 SSH 连接',
    preparing_runtime: '准备运行环境',
    validating_message: '检查消息',
    configuring_permissions: '应用 Agent 权限',
    preparing_bridge: '连接 MCP 工具',
    starting_cli: '启动 Agent',
    initializing_agent: '初始化 Agent',
    restoring_session: '恢复会话',
    submitting_message: '发送消息',
    reusing_runtime: '复用已有进程',
  };
  for (const [phase, label] of Object.entries(expected)) {
    const activity = { phase, source: 'lifecycle', updated_at: '2026-10-28T03:00:00Z' };
    assert.equal(recordedActivity(activity)?.label, label);
    assert.equal(isStartupActivity(phase), true);
    const ordinary = conversationActivity({
      status: 'running',
      session: { runtime: { activity } },
    });
    const team = teamConversationActivity({ state: 'running', activity });
    assert.equal(ordinary.phase, phase);
    assert.equal(ordinary.label, label);
    assert.equal(ordinary.pending, label, 'the UI adds animated dots rather than baking ellipses into labels');
    assert.deepEqual(team, {
      phase,
      label,
      pending: label,
      tone: phase === 'queued' ? 'wait' : 'active',
      started_at: activity.updated_at,
    });
  }
});

test('legacy and unknown activity values fall back without inventing CLI startup evidence', () => {
  for (const activity of [null, undefined, 'starting_cli', {}, { phase: 'future_phase' }]) {
    assert.equal(recordedActivity(activity), null);
    assert.equal(teamConversationActivity({ state: 'running', activity }), null);
  }
  assert.equal(conversationActivity({ status: 'accepted' }).phase, 'starting');
  assert.equal(conversationActivity({ status: 'running' }).phase, 'waiting_model');
  for (const phase of ['waiting_model', 'thinking', 'responding', 'running_command', 'testing', 'failed', 'unknown'])
    assert.equal(isStartupActivity(phase), false);
  assert.equal(
    teamConversationActivity({ state: 'queued', activity: { phase: 'starting_cli' } })?.label,
    '等待主管处理',
  );
});

test('durable compact and reconnect phases remain visible without claiming a fresh model reply',()=>{
  for(const [phase,label,pending,tone,short] of [
    ['compacting_context','压缩上下文','正在压缩上下文','active'],
    ['recovering_compact','恢复压缩连接','云端压缩继续，正在恢复连接','wait'],
    ['recovering_runtime','正在重连云端','连接中断，正在接回原任务','wait','重连云端'],
    ['syncing_runtime','正在补齐云端输出','正在补齐云端输出','active','补齐输出'],
  ]){
    const activity={phase,source:'lifecycle',updated_at:'2026-11-06T14:00:00Z'};
    assert.deepEqual(recordedActivity(activity),{phase,label,...(short?{short}:{}),pending,tone});
    assert.equal(conversationActivity({status:'running',session:{runtime:{activity}}}).phase,phase);
    assert.equal(teamConversationActivity({state:'running',activity})?.label,label);
    assert.equal(isStartupActivity(phase),false);
  }
});

test('terminal, approval and queue evidence take priority over stale startup activity', () => {
  const session = { runtime: { activity: { phase: 'starting_cli' } } };
  for (const [status, phase] of [
    ['failed', 'failed'],
    ['unknown', 'unknown'],
    ['succeeded', 'idle'],
    ['cancelled', 'cancelled'],
  ]) {
    assert.equal(conversationActivity({ status, session }).phase, phase);
    assert.equal(
      teamConversationActivity({ state: status, activity: { phase: 'starting_cli' } }),
      null,
    );
  }
  assert.equal(
    conversationActivity({
      status: 'running',
      session: { runtime: { ...session.runtime, waiting_for_approval: true } },
    }).phase,
    'waiting_approval',
  );
  assert.equal(
    conversationActivity(
      { status: 'accepted', session: { ...session, scheduling: { state: 'queued' } } },
      '等待内存',
    ).label,
    '等待内存',
  );
  assert.equal(
    conversationActivity({
      status: 'running',
      session,
      timing: { cleanup_pending: true, response_status: 'completed' },
    }).phase,
    'finishing',
  );
});
