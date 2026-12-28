import {nativeMetadataSchema,type NativeMetadata} from './native-metadata.ts';
import {agentAccountSchema,type AgentAccount} from './agent-account-contracts.ts';
import type {RuntimeMcpRequest} from './runtime-mcp-inbox.ts';
import {RuntimeMcpOAuthInbox} from './runtime-mcp-oauth-inbox.ts';
import type {NativeMcpOAuthResult} from '../../contracts/src/native-mcp-oauth.ts';
import * as fs from 'node:fs/promises';
import { watch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { modelCatalogSchema, type ModelCatalog } from './model-catalog.ts';
import { RuntimeMcpInbox, type RuntimeMcpCallbacks } from './runtime-mcp-inbox.ts';
import { controlTtlSchema, localControlDeadline } from './runtime-control-deadline.ts';
import { quotaReaderResultSchema, type QuotaReaderResult } from './quota-reader-contract.ts';
import type {
  NativeInterjectionCapability,
  NativeInterjectionInput,
  NativeInterjectionResult,
} from './native-interjection.ts';
import { nativeAudioInputsSchema, nativeEmbeddedContextsSchema, nativeImageInputsSchema } from './image-input.ts';

export const RUNTIME_CONTROL_MAX_FILE_BYTES = 32 * 1024 * 1024;

export const runtimeControlId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/);
export const runtimeControlRequest = z
  .object({
    lease: z.string().regex(/^[a-f0-9]{48}$/),
    session_id: runtimeControlId,
    id: runtimeControlId,
    text: z.string().max(100000),
    images: nativeImageInputsSchema.optional(),
    audio: nativeAudioInputsSchema.optional(),
    embedded_contexts: nativeEmbeddedContextsSchema.optional(),
    action: z.enum(['idle_touch', 'stop_subagent', 'goal_control', 'native_metadata', 'native_metadata_title', 'model_catalog','account_info','quota_read','fork_session','mcp_status','mcp_reconnect','mcp_reconnect_result','mcp_reload','mcp_reload_result','mcp_oauth_login','mcp_oauth_result']).optional(),
    goal_action: z.enum(['pause','clear']).optional(),
    goal_interrupt:z.boolean().optional(),
    expected_native_session_id:z.string().min(1).max(200).optional(),
    fork_cwd:z.string().min(1).max(2048).optional(),
    server_name:z.string().min(1).max(512).optional(),
    native_id: z.string().min(1).optional(),
    attempt_id: z.string().min(1).max(200).optional(),
    expires_at: z.number().int().positive(),
    ttl_ms: controlTtlSchema.optional(),
    sequence: z.number().int().positive(),
  })
  .strict().refine(value => value.action === 'stop_subagent' ? !!value.native_id : value.native_id === undefined)
  .refine(value => value.action === 'stop_subagent' || value.attempt_id === undefined)
  .refine(value => value.action === 'goal_control' ? !!value.goal_action : value.goal_action === undefined)
  .refine(value=>value.action==='goal_control'||value.goal_interrupt===undefined)
  .refine(value => value.action === 'idle_touch' || value.action?.startsWith('native_metadata') || value.action === 'model_catalog' || value.action==='account_info' || value.action==='quota_read' || value.action==='fork_session' || value.action?.startsWith('mcp_') ? value.text === '' : value.text.length > 0 || (value.action === undefined && ((value.images?.length ?? 0) > 0 || (value.audio?.length ?? 0) > 0 || (value.embedded_contexts?.length ?? 0) > 0)))
  .refine(value => value.action === undefined || (value.images === undefined && value.audio === undefined && value.embedded_contexts === undefined))
  .refine(value => value.action === 'idle_touch' || value.action === 'fork_session' || value.action?.startsWith('mcp_') || value.action?.startsWith('native_metadata') ? !!value.expected_native_session_id : value.expected_native_session_id===undefined)
  .refine(value => value.action === 'fork_session' ? !!value.fork_cwd : value.fork_cwd === undefined)
  .refine(value => value.action==='mcp_reconnect'||value.action==='mcp_reconnect_result'||value.action?.startsWith('mcp_oauth_') ? !!value.server_name : value.server_name===undefined);
export const runtimeControlResult = z
  .object({
    status: z.enum(['accepted', 'rejected', 'unknown']),
    delivery: z.enum(['current_turn', 'native_queue']),
    native_message_id: z.string().min(1).max(200).optional(),
    reason: z
      .string()
      .regex(/^[A-Z0-9_]{1,100}$/)
      .optional(),
  })
  .strict();
export const runtimeControlCapability = z
  .object({
    supported: z.boolean(),
    images: z.boolean().optional(),
    audio: z.boolean().optional(),
    embeddedContext: z.boolean().optional(),
    reason: z
      .string()
      .regex(/^[A-Z0-9_]{1,100}$/)
      .optional(),
  })
  .strict();
export const controlFilename = (lease: string, id: string) =>
  `runtime-control-${lease}-${createHash('sha256').update(id).digest('hex')}.json`;
export const controlResult = (
  status: 'rejected' | 'unknown',
  reason: string,
): NativeInterjectionResult => ({ status, delivery: 'current_turn', reason });
export type RuntimeForkSessionResult =
  | { ok: true; native_session_id: string }
  | { ok: false; code: string; message: string };
export interface RuntimeControlTarget {
  id: string;
  signal: AbortSignal;
  capability: NativeInterjectionCapability;
  interject: (input: NativeInterjectionInput) => Promise<NativeInterjectionResult>;
  stopSubagent?: (nativeId: string, signal?: AbortSignal, expectedAttemptId?: string) => Promise<void | NativeInterjectionResult>;
  controlGoal?: (action: 'pause'|'clear', signal?: AbortSignal,interrupt?:boolean) => Promise<void>;
}

/** Separate inbox: never overwrites the running prompt or changes its capability epoch. */
export class RuntimeControlInbox {
  private mcp:RuntimeMcpInbox;
  private oauth:RuntimeMcpOAuthInbox;
  private stopped = new AbortController();
  private task?: Promise<void>;
  private receipts = new Map<string, { hash: string; result: NativeInterjectionResult }>();
  private receiptSessionId?: string;
  private lastCapability = '';
  private lastSequence = 0;
  constructor(privateOptions: {
    directory: string;
    lease: string;
    target: () => RuntimeControlTarget | null;
    idleTouch?: (session: string, native: string) => void;
    modelCatalog?: () => Promise<ModelCatalog | null>;
    accountInfo?:(signal:AbortSignal)=>Promise<AgentAccount|null>;
    quotaRead?:(signal:AbortSignal)=>Promise<QuotaReaderResult|null>;
    forkSession?:(request:{session_id:string;expected_native_session_id:string;fork_cwd:string},signal:AbortSignal)=>Promise<RuntimeForkSessionResult>;
    mcpOAuthLogin?:(request:RuntimeMcpRequest,signal:AbortSignal)=>Promise<NativeMcpOAuthResult>;
  nativeMetadata?:(request:RuntimeMcpRequest,signal:AbortSignal)=>Promise<NativeMetadata|null>;
    emit: (value: unknown) => void;
    intervalMs?: number;
    timeoutMs?: number;
  } & RuntimeMcpCallbacks) {
    this.options = privateOptions;
    this.mcp = new RuntimeMcpInbox(privateOptions);
    this.oauth = new RuntimeMcpOAuthInbox({...privateOptions,login:privateOptions.mcpOAuthLogin});
  }
  private options: {
    directory: string;
    lease: string;
    target: () => RuntimeControlTarget | null;
    idleTouch?: (session: string, native: string) => void;
    modelCatalog?: () => Promise<ModelCatalog | null>;
    accountInfo?:(signal:AbortSignal)=>Promise<AgentAccount|null>;
    quotaRead?:(signal:AbortSignal)=>Promise<QuotaReaderResult|null>;
    forkSession?:(request:{session_id:string;expected_native_session_id:string;fork_cwd:string},signal:AbortSignal)=>Promise<RuntimeForkSessionResult>;
    nativeMetadata?:(request:RuntimeMcpRequest,signal:AbortSignal)=>Promise<NativeMetadata|null>;
    emit: (value: unknown) => void;
    intervalMs?: number;
    timeoutMs?: number;
  };
  start() {
    this.task ??= this.loop();
  }
  async close() {
    this.stopped.abort();
    await this.task;
  }
  updateMcpOAuth(id:string,result:NativeMcpOAuthResult){return this.oauth.update(id,result);}
  flushMcpOAuth(){return this.oauth.flush();}
  private receipt(
    request: z.infer<typeof runtimeControlRequest>,
    result: NativeInterjectionResult,
  ) {
    this.options.emit({
      type: 'crossnode.runtime.control_receipt',
      lease: this.options.lease,
      session_id: request.session_id,
      id: request.id,
      result,
    });
  }
  private capability() {
    const target = this.options.target();
    this.retainTurnReceipts(target?.id);
    if (!target) {
      this.lastCapability = '';
      return;
    }
    const capability = runtimeControlCapability.safeParse(target.capability);
    const value = capability.success
      ? capability.data
      : { supported: false, reason: 'UNSUPPORTED' };
    const signature = JSON.stringify([target.id, value]);
    if (signature !== this.lastCapability) {
      this.lastCapability = signature;
      this.options.emit({
        type: 'crossnode.runtime.control_capability',
        lease: this.options.lease,
        session_id: target.id,
        capability: value,
      });
    }
  }
  private retainTurnReceipts(sessionId: string | undefined) {
    if (this.receiptSessionId === sessionId) return;
    // The host persists delivery outcomes. This cache only deduplicates the
    // active execution; an old execution can never be delivered into a new one.
    this.receipts.clear();
    this.receiptSessionId = sessionId;
  }
  private async deliver(request: z.infer<typeof runtimeControlRequest>) {
    if (request.action === 'idle_touch') {
      // A selection is a hint only. Never start a query, activate grants or change
      // the ordered mutation sequence, and never append it to a completed turn.
      if (!this.stopped.signal.aborted && request.expires_at > Date.now())
        this.options.idleTouch?.(request.session_id, request.expected_native_session_id!);
      return;
    }
    if(request.action?.startsWith('native_metadata')){
      const signal=AbortSignal.any([this.stopped.signal,AbortSignal.timeout(Math.max(1,Math.min(5000,request.expires_at-Date.now())))]);
          const parsed=nativeMetadataSchema.safeParse(await this.options.nativeMetadata?.(request,signal).catch(()=>null));
      this.options.emit({type:'crossnode.runtime.native_metadata',lease:this.options.lease,session_id:request.session_id,id:request.id,metadata:!signal.aborted&&Date.now()<request.expires_at&&parsed.success?parsed.data:null});return;
    }
    if(request.action?.startsWith('mcp_oauth_')){
      const signal=AbortSignal.any([this.stopped.signal,AbortSignal.timeout(Math.max(1,Math.min(30000,request.expires_at-Date.now())))]);
      const result=await this.oauth.deliver(request,signal);
      this.options.emit({type:'crossnode.runtime.mcp_oauth',lease:this.options.lease,session_id:request.session_id,id:request.id,result});return;
    }
    if(request.action?.startsWith('mcp_')){
      const result=await this.mcp.deliver(request,AbortSignal.any([this.stopped.signal,AbortSignal.timeout(Math.max(1,Math.min(30000,request.expires_at-Date.now())))]));
      this.options.emit({type:request.action==='mcp_status'?'crossnode.runtime.mcp_status':request.action?.startsWith('mcp_reload')?'crossnode.runtime.mcp_reload':'crossnode.runtime.mcp_reconnect',lease:this.options.lease,session_id:request.session_id,id:request.id,result});
      return;
    }
    if(request.action==='account_info') {
      const signal=AbortSignal.any([this.stopped.signal,AbortSignal.timeout(Math.max(1,Math.min(5000,request.expires_at-Date.now())))]);
      const value=request.expires_at>Date.now()&&!signal.aborted
        ?await this.options.accountInfo?.(signal).catch(()=>null):null;
      const parsed=agentAccountSchema.safeParse(value);
      this.options.emit({type:'crossnode.runtime.account_info',lease:this.options.lease,session_id:request.session_id,id:request.id,
        account:!signal.aborted&&request.expires_at>Date.now()&&parsed.success?parsed.data:null});return;
    }
    if (request.action === 'quota_read') {
      const remaining = request.expires_at - Date.now();
      let quota: QuotaReaderResult | null = null;
      if (remaining > 0 && !this.stopped.signal.aborted) {
        const signal = AbortSignal.any([
          this.stopped.signal,
          AbortSignal.timeout(Math.max(1, Math.min(10000, remaining))),
        ]);
        const value = await this.options.quotaRead?.(signal).catch(() => null);
        const parsed = quotaReaderResultSchema.safeParse(value);
        if (!signal.aborted && request.expires_at > Date.now() && parsed.success) {
          quota = parsed.data;
        }
      }
      this.options.emit({
        type: 'crossnode.runtime.quota_read',
        lease: this.options.lease,
        session_id: request.session_id,
        id: request.id,
        quota,
      });
      return;
    }
    if (request.action === 'fork_session') {
      const remaining = request.expires_at - Date.now();
      let result: RuntimeForkSessionResult = {
        ok: false,
        code: 'RESIDENT_FORK_UNAVAILABLE',
        message: 'Resident session fork expired or is unavailable.',
      };
      if (remaining > 0 && !this.stopped.signal.aborted && this.options.forkSession) {
        const signal = AbortSignal.any([
          this.stopped.signal,
          AbortSignal.timeout(Math.max(1, Math.min(25000, remaining))),
        ]);
        try {
          const value = await this.options.forkSession(
            {
              session_id: request.session_id,
              expected_native_session_id: request.expected_native_session_id!,
              fork_cwd: request.fork_cwd!,
            },
            signal,
          );
          if (!signal.aborted && request.expires_at > Date.now()) {
            result = value;
          }
        } catch (cause) {
          const code =
            typeof (cause as { code?: unknown } | null)?.code === 'string' && (cause as { code: string }).code.trim()
              ? (cause as { code: string }).code.trim()
              : 'RESIDENT_FORK_UNAVAILABLE';
          const message =
            cause instanceof Error && cause.message.trim()
              ? cause.message.trim()
              : 'Could not fork native session in resident runtime.';
          result = { ok: false, code, message };
        }
      }
      this.options.emit({
        type: 'crossnode.runtime.fork_session',
        lease: this.options.lease,
        session_id: request.session_id,
        id: request.id,
        result,
      });
      return;
    }
    if (request.action === 'model_catalog') {
      // Read-only queries have independent correlation. They must not consume
      // mutation sequence numbers, deliver text, or activate an idle grant.
      let catalog: ModelCatalog | null = null;
      if (request.expires_at > Date.now() && !this.stopped.signal.aborted) {
        const safe = modelCatalogSchema.safeParse(await this.options.modelCatalog?.().catch(() => null));
        if (safe.success && !safe.data.reason && ['claude','codex'].includes(safe.data.provider) &&
            request.expires_at > Date.now() && !this.stopped.signal.aborted) catalog = safe.data;
      }
      this.options.emit({ type: 'crossnode.runtime.model_catalog', lease: this.options.lease,
        session_id: request.session_id, id: request.id, catalog });
      return;
    }
    const target = this.options.target();
    this.retainTurnReceipts(target?.id);
    if (!target || target.id !== request.session_id) {
      this.lastSequence = Math.max(this.lastSequence, request.sequence);
      this.receipt(request, controlResult('rejected', 'NO_ACTIVE_TURN'));
      return;
    }
    const digest = createHash('sha256')
      .update(JSON.stringify([
        request.session_id,
        request.text,
        request.action,
        request.native_id,
        request.attempt_id,
        request.goal_action,
        ...(request.goal_interrupt===false?[false]:[]),
        ...(request.images?.length ? [request.images.map(image => [image.mime_type, image.bytes, image.sha256])] : []),
        ...(request.audio?.length ? [request.audio.map(item => ['audio', item.mime_type, item.bytes, item.sha256])] : []),
        ...(request.embedded_contexts?.length ? [request.embedded_contexts.map(item => ['ctx', item.uri, item.mime_type ?? '', item.bytes, item.sha256])] : []),
      ]))
      .digest('hex');
    const previous = this.receipts.get(request.id);
    if (previous) {
      this.receipt(
        request,
        previous.hash === digest
          ? previous.result
          : controlResult('rejected', 'IDEMPOTENCY_CONFLICT'),
      );
      return;
    }
    let result: NativeInterjectionResult;
    if (request.sequence <= this.lastSequence)
      result = controlResult('rejected', 'CONTROL_OUT_OF_ORDER');
    else if (request.expires_at <= Date.now())
      result = controlResult('rejected', 'CONTROL_EXPIRED');
    else if (target.signal.aborted || this.stopped.signal.aborted)
      result = controlResult('rejected', 'NO_ACTIVE_TURN');
    else if (request.action === 'goal_control' ? !target.controlGoal : request.action === 'stop_subagent' ? !target.stopSubagent : !target.capability.supported)
      result = controlResult('rejected', target.capability.reason ?? 'UNSUPPORTED');
    else if (request.action === undefined && request.images?.length && target.capability.images !== true)
      result = controlResult('rejected', 'IMAGE_INPUT_UNSUPPORTED');
    else if (request.action === undefined && request.audio?.length && target.capability.audio !== true)
      result = controlResult('rejected', 'AUDIO_INPUT_UNSUPPORTED');
    else if (request.action === undefined && request.embedded_contexts?.length && target.capability.embeddedContext !== true)
      result = controlResult('rejected', 'EMBEDDED_CONTEXT_UNSUPPORTED');
    else {
      const abort = new AbortController();
      const remaining = Math.max(
        1,
        Math.min(this.options.timeoutMs ?? 14000, request.expires_at - Date.now()),
      );
      result = await new Promise<NativeInterjectionResult>((resolve) => {
        let settled = false;
        const finish = (value: NativeInterjectionResult) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          target.signal.removeEventListener('abort', cancel);
          this.stopped.signal.removeEventListener('abort', cancel);
          abort.abort();
          resolve(value);
        };
        const cancel = () => finish(controlResult('unknown', 'CONTROL_INTERRUPTED'));
        const timer = setTimeout(
          () => finish(controlResult('unknown', 'CONTROL_TIMEOUT')),
          remaining,
        );
        target.signal.addEventListener('abort', cancel, { once: true });
        this.stopped.signal.addEventListener('abort', cancel, { once: true });
        if (target.signal.aborted || this.stopped.signal.aborted) {
          cancel();
          return;
        }
        void Promise.resolve()
          .then(() => {
            if (abort.signal.aborted) return controlResult('rejected', 'NO_ACTIVE_TURN');
            const current = this.options.target();
            if (
              !current ||
              current.id !== target.id ||
              current.signal !== target.signal ||
              current.signal.aborted
            )
              return controlResult('rejected', 'NO_ACTIVE_TURN');
            if (request.action === 'stop_subagent') {
              if (!current.stopSubagent) return controlResult('rejected', 'UNSUPPORTED');
              return current.stopSubagent(request.native_id!, abort.signal, request.attempt_id).then((outcome) =>
                outcome ?? ({ status: 'accepted' as const, delivery: 'current_turn' as const }),
              );
            }
            if (request.action === 'goal_control') {
              if (!current.controlGoal) return controlResult('rejected', 'UNSUPPORTED');
              return current.controlGoal(request.goal_action!,abort.signal,request.goal_interrupt!==false).then(()=>({status:'accepted' as const,delivery:'current_turn' as const}));
            }
            return current.interject({
              id: request.id,
              text: request.text,
              ...(request.images?.length ? { images: request.images } : {}),
              ...(request.audio?.length ? { audio: request.audio } : {}),
              ...(request.embedded_contexts?.length ? { embeddedContexts: request.embedded_contexts } : {}),
              signal: abort.signal,
            });
          })
          .then(
            (value) => {
              const safe = runtimeControlResult.safeParse(value);
              finish(
                safe.success ? safe.data : controlResult('unknown', 'INVALID_CONTROL_RECEIPT'),
              );
            },
            (err) => {
              const code = typeof (err as { code?: unknown })?.code === 'string'
                ? (err as { code: string }).code
                : undefined;
              if (
                request.action === 'stop_subagent' &&
                code &&
                [
                  'SUBAGENT_STOP_REJECTED',
                  'SUBAGENT_STOP_UNSUPPORTED',
                  'SUBAGENT_UNAVAILABLE',
                  'UNSUPPORTED_CAPABILITY',
                  'ATTEMPT_MISMATCH',
                  'SUBAGENT_ALREADY_TERMINAL',
                ].includes(code)
              ) {
                finish(controlResult('rejected', code));
                return;
              }
              finish(
                controlResult(
                  'unknown',
                  code && /^[A-Z0-9_]{1,100}$/.test(code) ? code : 'CONTROL_FAILED',
                ),
              );
            },
          );
      });
    }
    this.lastSequence = Math.max(this.lastSequence, request.sequence);
    this.receipts.set(request.id, { hash: digest, result });
    this.receipt(request, result);
  }
  private async drain(matches: (name: string) => boolean) {
    const names = (await fs.readdir(this.options.directory).catch(() => [] as string[])).filter(matches);
    const batch = names.slice(0, 64);
    const requests: Array<{ file: string; request: z.infer<typeof runtimeControlRequest> }> = [];
    for (const name of batch) {
      if (this.stopped.signal.aborted) break;
      const file = path.join(this.options.directory, name);
      try {
        const stat = await fs.lstat(file);
        if (
          !stat.isFile() ||
          stat.isSymbolicLink() ||
          stat.size > RUNTIME_CONTROL_MAX_FILE_BYTES ||
          stat.nlink !== 1
        )
          continue;
        const request = localControlDeadline(
          runtimeControlRequest.parse(JSON.parse(await fs.readFile(file, 'utf8'))), stat.mtimeMs);
        if (
          request.lease !== this.options.lease ||
          controlFilename(request.lease, request.id) !== name
        )
          continue;
        requests.push({ file, request });
      } catch {
        /* Never echo malformed input or a file path into model-visible output. */
      } finally {
        if (!requests.some((item) => item.file === file)) await fs.unlink(file).catch(() => {});
      }
    }
    for (const { file, request } of requests.sort(
      (a, b) => a.request.sequence - b.request.sequence,
    )) {
      if (this.stopped.signal.aborted) break;
      try {
        await this.deliver(request);
      } finally {
        await fs.unlink(file).catch(() => {});
      }
    }
    return names.length > batch.length;
  }
  private async loop() {
    const prefix = 'runtime-control-' + this.options.lease + '-';
    const matches = (name: string) =>
      name.startsWith(prefix) && /^[a-f0-9]{64}\.json$/.test(name.slice(prefix.length));
    const signal = this.stopped.signal;
    let watcher: FSWatcher | undefined;
    const detach = () => {
      const current = watcher;
      watcher = undefined;
      current?.close();
    };
    signal.addEventListener('abort', detach, { once: true });
    try {
      let pending = true;
      let nextSweep = 0;
      while (!signal.aborted) {
        // Turn capability can change without a file event. Keep its fast in-memory
        // check and coalesce directory changes until the next control tick.
        this.capability();
        const now = performance.now();
        if (now >= nextSweep) {
          nextSweep = now + 1000;
          pending = true;
          if (!watcher) {
            try {
              const current = watch(this.options.directory, { persistent: false }, (_event, name) => {
                if (name == null || matches(name)) pending = true;
              });
              watcher = current;
              // Native watcher errors can close the handle without emitting 'close'.
              const lost = () => {
                if (watcher !== current) return;
                watcher = undefined;
                current.close();
              };
              current.on('error', lost);
              current.once('close', lost);
            } catch {
              // Unsupported watch or temporarily missing directory. Keep the
              // original polling cadence and retry on the next safety sweep.
            }
          }
        }
        if (pending || !watcher) {
          // Reset before awaiting I/O so new publications during delivery survive.
          pending = false;
          if (await this.drain(matches)) pending = true;
        }
        if (!this.stopped.signal.aborted)
          await new Promise<void>((resolve) => {
            const done = () => {
              clearTimeout(timer);
              this.stopped.signal.removeEventListener('abort', done);
              resolve();
            };
            const timer = setTimeout(done, this.options.intervalMs ?? 40);
            this.stopped.signal.addEventListener('abort', done, { once: true });
          });
      }
    } finally {
      signal.removeEventListener('abort', detach);
      detach();
    }
  }
}
