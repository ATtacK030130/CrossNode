// One accepted /compact control, independent of the SSH observation channel.
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createClaudeRuntime, type ClaudeRuntime } from './claude-runtime.ts';
import { RuntimeBridgeGate } from './runtime-bridge-gate.ts';
import { RuntimeShutdownInbox } from './runtime-shutdown.ts';
import { nativeAgentEnvironment } from './native-config.ts';
import { nodeChildEnvironment } from './runtime-settings.ts';
import {
  CompactReceiptCollector,
  compactReceiptFilename,
  persistCompactReceipt,
  type CompactReceipt,
} from './compact-receipt.ts';
import {
  claimCompactJob,
  compactJobInputFilename,
  compactJobInputMaxBytes,
  compactJobLeaseDigest,
  compactJobOwnerFilename,
  compactJobPhaseSchema,
  compactJobStatusFilename,
  compactJobStatusSchema,
  currentCompactJobOwner,
  parseCompactJobInput,
  writeCompactJobRecord,
  type CompactJobPhase,
  type CompactJobStatus,
} from './compact-job.ts';

async function main(): Promise<void> {
  const filename = path.resolve(process.argv[2] ?? '');
  const stat = await fs.lstat(filename);
  if (
    path.basename(filename) !== compactJobInputFilename ||
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.nlink !== 1 ||
    stat.size > compactJobInputMaxBytes ||
    (process.getuid && stat.uid !== process.getuid())
  )
    throw new Error('Invalid compact job input file.');
  const input = parseCompactJobInput(await fs.readFile(filename));
  if (path.dirname(filename) !== input.runtime_directory)
    throw new Error('Compact job input directory changed.');
  const directory = await fs.lstat(input.runtime_directory);
  if (
    !directory.isDirectory() ||
    directory.isSymbolicLink() ||
    (process.getuid && directory.uid !== process.getuid())
  )
    throw new Error('Compact job directory ownership changed.');
  if (!(await claimCompactJob(input))) return;
  await writeCompactJobRecord(
    input.runtime_directory,
    compactJobOwnerFilename,
    await currentCompactJobOwner(input),
  );

  const abort = new AbortController(),
    collector = new CompactReceiptCollector();
  let runtime: ClaudeRuntime | undefined,
    gate: RuntimeBridgeGate | undefined,
    inbox: RuntimeShutdownInbox | undefined;
  let modelStarted = false,
    phase: CompactJobPhase = 'accepted';
  let state: CompactJobStatus['state'] = 'accepted',
    errorCode: CompactJobStatus['error_code'];
  let candidate: CompactReceipt | undefined, receiptFilename: string | undefined;
  let writes = Promise.resolve();
  const publish = (
    nextState: CompactJobStatus['state'],
    nextPhase: CompactJobPhase,
  ): Promise<void> => {
    state = nextState;
    phase = nextPhase;
    const record = compactJobStatusSchema.parse({
      version: 1,
      lease_sha256: compactJobLeaseDigest(input.lease),
      session_id: input.session_id,
      native_session_id: input.native_session_id,
      state,
      phase,
      model_started: modelStarted,
      updated_at: new Date().toISOString(),
      receipt_filename: receiptFilename,
      error_code: errorCode,
    });
    const write = writes.then(() =>
      writeCompactJobRecord(input.runtime_directory, compactJobStatusFilename, record),
    );
    writes = write.catch(() => {});
    return write;
  };
  const progress = (next: CompactJobPhase) => {
    if (next === phase || phase === 'shutting_down' || phase === 'settled') return;
    void publish('running', next).catch(() => {});
  };
  const emit = (event: Record<string, any>) => {
    collector.observe(event);
    if (event.method === 'crossnode/runtimeProgress') {
      const value = compactJobPhaseSchema.safeParse(event.params?.phase);
      if (value.success) progress(value.data);
    }
  };
  const cancel = () => abort.abort();
  const ignoreHangup = () => {};
  process.on('SIGTERM', cancel);
  process.on('SIGINT', cancel);
  // A detached control has its own explicit cancellation inbox. Neither a lost
  // observer's pipe nor an SSH hangup is user cancellation.
  process.on('SIGHUP', ignoreHangup);
  process.stdout.on('error', ignoreHangup);
  process.stderr.on('error', ignoreHangup);
  try {
    await publish('accepted', 'accepted');
    inbox = await RuntimeShutdownInbox.open(input.runtime_directory, input.lease, cancel);
    abort.signal.throwIfAborted();
    await publish('running', 'preparing_bridge');
    gate = await RuntimeBridgeGate.open(input.runtime_directory, input.mcp_config);
    await gate.activate(input.mcp_config, abort.signal, { disableTools: true });
    const environment = input.runtime
      ? await nativeAgentEnvironment('claude', input.runtime)
      : nodeChildEnvironment();
    runtime = await createClaudeRuntime({
      executable: input.executable,
      executableArgs: input.executable_args,
      cwd: input.native_cwd,
      mcpConfig: gate.mcpConfig,
      env: environment,
      nativeControls: input.native_controls,
      model: input.model,
      resume: input.native_session_id,
      reasoningEffort: input.runtime?.reasoning_effort,
      nativeConfig: input.runtime?.native_config,
      webSearch: input.runtime?.web_search === 'disabled' ? 'disabled' : 'live',
      signal: abort.signal,
      progress: (next) => progress(next),
      stderr: () => {},
      // The one-shot control owns a numeric collector even without a live observer.
      dashboard: () => {},
    });
    const result = await runtime.control({
      action: 'compact',
      ...(input.compact_instructions ? { instructions: input.compact_instructions } : {}),
      signal: abort.signal,
      emit,
      onSubmissionStarted: () => {
        modelStarted = true;
        void publish('running', 'submitting_message').catch(() => {});
      },
    });
    if (abort.signal.aborted) state = 'cancelled';
    else if (result.status === 'completed') {
      // Join the bounded passive read before closing this one-shot CLI. A missing
      // reading never changes a confirmed compact result or sends another prompt.
      collector.setContextUsage(await runtime.refreshContext());
      candidate = collector.build({
        lease: input.lease,
        sessionId: input.session_id,
        nativeSessionId: result.sessionId,
        submitted: modelStarted,
        status: result.status,
      });
      if (candidate?.native_session_id !== input.native_session_id) candidate = undefined;
      state = candidate ? 'completed' : 'unknown';
      if (!candidate) errorCode = 'COMPACT_RESULT_UNCONFIRMED';
    } else {
      state = 'failed';
      errorCode = 'COMPACT_RESULT_UNCONFIRMED';
    }
  } catch {
    state = abort.signal.aborted ? 'cancelled' : modelStarted ? 'unknown' : 'failed';
    if (!abort.signal.aborted)
      errorCode = modelStarted
        ? 'COMPACT_JOB_FAILED_AFTER_SUBMISSION'
        : 'COMPACT_JOB_FAILED_BEFORE_SUBMISSION';
  } finally {
    // A terminal record proves the one-shot CLI has actually been closed, not
    // merely that its result or a compact boundary appeared in a stream.
    const terminal = state;
    await publish('running', 'shutting_down').catch(() => {});
    let closed = true;
    try {
      await gate?.deactivate();
    } catch {
      closed = false;
    }
    try {
      await runtime?.close();
    } catch {
      closed = false;
    }
    try {
      await gate?.close();
    } catch {
      closed = false;
    }
    state = closed ? (abort.signal.aborted ? 'cancelled' : terminal) : 'unknown';
    if (!closed) errorCode = 'COMPACT_JOB_CLEANUP_UNCONFIRMED';
    if (state === 'completed' && candidate) {
      try {
        await persistCompactReceipt(input.runtime_directory, input.lease, candidate);
        receiptFilename = compactReceiptFilename(input.lease, input.session_id);
      } catch {
        state = 'unknown';
        errorCode = 'COMPACT_RECEIPT_UNAVAILABLE';
      }
    }
    if (state === 'cancelled') errorCode = undefined;
    inbox?.close();
    await publish(state, 'settled');
    process.off('SIGTERM', cancel);
    process.off('SIGINT', cancel);
    process.off('SIGHUP', ignoreHangup);
    // No private status content is copied to stdout or stderr.
    process.exitCode = state === 'completed' || state === 'cancelled' ? 0 : 1;
  }
}

try {
  await main();
} catch {
  process.exitCode = 1;
}
