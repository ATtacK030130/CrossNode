import { Worker } from 'node:worker_threads';
import { CrossnodeError } from '../../contracts/src/error.ts';
import { isProtectedRuntime, readProtectedBytecode } from '../../platform/src/protected-runtime.ts';

const PROTECTED_WORKER_LOADER = `'use strict';
const Module = require('node:module');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const v8 = require('node:v8');
const vm = require('node:vm');
const { workerData } = require('node:worker_threads');
try {
  v8.setFlagsFromString('--no-lazy');
  v8.setFlagsFromString('--no-flush-bytecode');
} catch {}
const root = workerData.runtimeRoot;
const virtualFilename = path.join(root, 'dist', 'native', 'documents-worker.cjs');
const virtualDir = path.dirname(virtualFilename);
const mod = new Module(virtualFilename);
mod.filename = virtualFilename;
mod.paths = Module._nodeModulePaths(virtualDir);
const modRequire = Module.createRequire(virtualFilename);
Object.defineProperty(globalThis, '__CROSSNODE_RUNTIME_ROOT__', {
  value: pathToFileURL(root).href.replace(/\\/?$/, '/'),
  writable: false, enumerable: false, configurable: false,
});
const script = new vm.Script(' '.repeat(workerData.sourceLength), {
  cachedData: Buffer.from(workerData.bytecode),
  filename: virtualFilename,
  importModuleDynamically: async (specifier) => {
    if (specifier.startsWith('node:') || specifier.startsWith('file:')) return import(specifier);
    try { return await import(pathToFileURL(modRequire.resolve(specifier)).href); }
    catch {
      const candidate = path.join(root, 'node_modules', specifier);
      return import(pathToFileURL(candidate).href);
    }
  },
});
if (script.cachedDataRejected) throw new Error('Protected documents worker bytecode rejected.');
const wrapper = script.runInThisContext();
wrapper.call(mod.exports, mod.exports, modRequire, mod, virtualFilename, virtualDir);
mod.loaded = true;
`;

export interface DocumentSource { filename: string; name: string }
export interface DocumentReadOptions {
  mode?: 'info' | 'text' | 'pages';
  pages?: string;
  query?: string;
  offset?: number;
  max_chars?: number;
  expected_hash?: string;
}
export interface DocumentFrame {
  source_path: string; page: number; mime_type: 'image/png' | 'image/jpeg';
  image_base64: string; bytes: number; sha256: string; width: number; height: number;
}
export interface DocumentReadResult {
  name: string; format: 'pdf' | 'docx' | 'text'; bytes: number; hash: string;
  total_pages?: number; image_count?: number; mode: 'info' | 'text' | 'pages';
  content: string; content_format: 'text' | 'html';
  pages?: number[]; next_offset: number | null; truncated: boolean;
  frames?: DocumentFrame[]; guidance?: string;
}

/** Local parsers run outside the Host event loop and never stage source files elsewhere. */
export class Documents {
  private worker?: Worker;
  private pending?: { resolve: (result: DocumentReadResult) => void; reject: (error: Error) => void };
  private tail: Promise<unknown> = Promise.resolve();
  private closed = false;

  read(source: DocumentSource, options: DocumentReadOptions = {}, assertAuthorized: () => void = () => {}): Promise<DocumentReadResult> {
    const work = this.tail.then(async () => {
      if (this.closed) throw new CrossnodeError('CANCELLED', 'The local document reader is closed.');
      assertAuthorized();
      const result = await this.request(source, options);
      if (this.closed) throw new CrossnodeError('CANCELLED', 'The local document reader closed during the read.');
      assertAuthorized();
      return result;
    });
    this.tail = work.catch(() => {});
    return work;
  }

  private async request(source: DocumentSource, options: DocumentReadOptions): Promise<DocumentReadResult> {
    if (!this.worker) {
      const protectedWorker = isProtectedRuntime()
        ? await readProtectedBytecode('native/documents-worker.jsc')
        : undefined;
      const worker = protectedWorker
        ? new Worker(PROTECTED_WORKER_LOADER, {
            eval: true,
            execArgv: ['--no-flush-bytecode'],
            workerData: {
              bytecode: protectedWorker.bytecode,
              sourceLength: protectedWorker.sourceLength,
              runtimeRoot: protectedWorker.runtimeRoot,
            },
          })
        : new Worker(new URL('./documents-worker.ts', import.meta.url));
      this.worker = worker;
      worker.on('message', (message) => {
        if (this.worker !== worker) return;
        const pending = this.pending; this.pending = undefined;
        if (message.ok) pending?.resolve(message.result);
        else pending?.reject(new CrossnodeError(message.error?.code ?? 'DOCUMENT_PARSE_FAILED',
          message.error?.message ?? 'The local document could not be read.'));
      });
      const failed = () => {
        if (this.worker !== worker) return;
        this.worker = undefined;
        const pending = this.pending; this.pending = undefined;
        pending?.reject(new CrossnodeError('DOCUMENT_PARSE_FAILED', 'The local document reader stopped; no document result was returned.'));
      };
      worker.on('error', failed);
      worker.on('exit', failed);
    }
    const worker = this.worker;
    return new Promise((resolve, reject) => {
      // Matches the existing local media call budget and leaves time for MCP delivery.
      const timer = setTimeout(() => {
        if (this.worker !== worker) return;
        this.worker = undefined; this.pending = undefined;
        void worker.terminate();
        reject(new CrossnodeError('DOCUMENT_TIMEOUT', 'Document reading exceeded 45 seconds. Read a smaller PDF page range.'));
      }, 45_000);
      timer.unref();
      this.pending = {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      };
      worker.postMessage({ source, options });
    });
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    const worker = this.worker; this.worker = undefined;
    const pending = this.pending; this.pending = undefined;
    pending?.reject(new CrossnodeError('CANCELLED', 'The local document reader was closed.'));
    await worker?.terminate();
    await this.tail;
  }
}
