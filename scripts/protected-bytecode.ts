import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import * as babel from '@babel/core';
import { build, transform } from 'esbuild';
import { obfuscateJs } from './protected-obfuscate.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const execFileAsync = promisify(execFile);

export const EXTERNAL_PROTECTED_PACKAGES = [
  'ssh2',
  'ws',
  'yaml',
  'diff',
  'ajv',
  '@modelcontextprotocol/sdk',
  '@modelcontextprotocol/sdk/*',
  'playwright-core',
  '@napi-rs/canvas',
  'pdfjs-dist',
  'pdfjs-dist/*',
  'mammoth',
  '@anthropic-ai/claude-agent-sdk',
  '@deepseek-ai/dsh-token-meter',
];

export interface BytecodeArtifact {
  bytecode: Buffer;
  sourceLength: number;
  cjsBytes: number;
}

/**
 * Bundles a TypeScript/ESM entrypoint into a self-contained CommonJS ASCII bundle,
 * runs AST string-vaulting + full esbuild minification, and compiles it into V8 bytecode
 * using the exact target Node binary (`--no-lazy --no-flush-bytecode`).
 */
/**
 * Wraps top-level executable statements (after static import declarations) of an entry file
 * inside an async IIFE so esbuild can emit CommonJS bytecode even when the entry uses
 * top-level `await` or `for await`.
 */
async function wrapEntryTopLevelAsync(jsCode: string): Promise<string> {
  const transformed = await babel.transformAsync(jsCode, {
    babelrc: false,
    configFile: false,
    compact: false,
    sourceType: 'module',
    plugins: [
      ({ types: t }: typeof babel) => ({
        visitor: {
          Program(programPath: any) {
            const body = programPath.node.body as any[];
            const imports: any[] = [];
            const rest: any[] = [];
            for (const stmt of body) {
              if (stmt.type === 'ImportDeclaration') imports.push(stmt);
              else rest.push(stmt);
            }
            if (!rest.length) return;
            // Only wrap if the module contains a top-level await / for-await outside functions.
            let hasTopLevelAwait = false;
            programPath.traverse({
              Function(fnPath: any) {
                fnPath.skip();
              },
              AwaitExpression() {
                hasTopLevelAwait = true;
              },
              ForOfStatement(forPath: any) {
                if (forPath.node.await) hasTopLevelAwait = true;
              },
            });
            if (!hasTopLevelAwait) return;
            const iife = t.expressionStatement(
              t.callExpression(
                t.memberExpression(
                  t.callExpression(
                    t.arrowFunctionExpression([], t.blockStatement(rest), true),
                    [],
                  ),
                  t.identifier('catch'),
                ),
                [
                  t.arrowFunctionExpression(
                    [t.identifier('__cnErr')],
                    t.blockStatement([
                      t.expressionStatement(
                        t.callExpression(
                          t.memberExpression(t.identifier('console'), t.identifier('error')),
                          [t.identifier('__cnErr')],
                        ),
                      ),
                      t.expressionStatement(
                        t.assignmentExpression(
                          '=',
                          t.memberExpression(t.identifier('process'), t.identifier('exitCode')),
                          t.numericLiteral(1),
                        ),
                      ),
                    ]),
                  ),
                ],
              ),
            );
            programPath.node.body = [...imports, iife];
          },
        },
      }),
    ],
  });
  return transformed?.code ?? jsCode;
}

export async function compileProtectedEntryBytecode(options: {
  entry: string;
  nodeExecutable: string;
  external?: string[];
  obfuscate?: boolean;
  virtualName: string;
}): Promise<BytecodeArtifact> {
  const external = options.external ?? EXTERNAL_PROTECTED_PACKAGES;
  const resolvedEntry = path.resolve(root, options.entry);
  const bannerJs = [
    `const __crossnodePath = require('node:path');`,
    `const __crossnodeUrl = require('node:url');`,
    `const __crossnodeModule = require('node:module');`,
    `const __crossnodeRuntimeRoot = globalThis.__CROSSNODE_RUNTIME_ROOT__ || __crossnodeUrl.pathToFileURL(__crossnodePath.resolve(__dirname, '../..')).href.replace(/\\/?$/, '/');`,
  ].join('\n');

  const result = await build({
    absWorkingDir: root,
    entryPoints: [options.entry],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    external,
    minify: true,
    charset: 'ascii',
    legalComments: 'none',
    drop: ['debugger'],
    banner: { js: bannerJs },
    plugins: [
      {
        name: 'protected-module-urls',
        setup(builder) {
          builder.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, async ({ path: filename }) => {
            if (filename.includes(`${path.sep}node_modules${path.sep}`)) return null;
            const raw = await fs.readFile(filename, 'utf8');
            const isTs = /\.[cm]?tsx?$/.test(filename);
            const loader = filename.endsWith('.tsx')
              ? 'tsx'
              : filename.endsWith('.jsx')
                ? 'jsx'
                : isTs
                  ? 'ts'
                  : 'js';
            const relative = path.relative(root, filename).split(path.sep).join('/');
            if (relative.startsWith('../') || path.isAbsolute(relative)) {
              throw new Error('Protected bundle input left the source root: ' + filename);
            }
            const replaced = raw.replaceAll('import.meta.resolve(', '__crossnodeResolve(');
            const transformed = await transform(replaced, {
              loader,
              target: 'node24',
              define: { 'import.meta.url': '__crossnodeModuleUrl' },
            });
            const codeBody =
              path.resolve(filename) === resolvedEntry
                ? await wrapEntryTopLevelAsync(transformed.code)
                : transformed.code;
            const header =
              `const __crossnodeModuleUrl = new URL(${JSON.stringify(relative)}, __crossnodeRuntimeRoot).href;\n` +
              (replaced.includes('__crossnodeResolve(')
                ? `const __crossnodeResolve = (specifier) => __crossnodeUrl.pathToFileURL(__crossnodeModule.createRequire(__crossnodeModuleUrl).resolve(specifier)).href;\n`
                : '');
            return { contents: header + codeBody, loader: 'js' };
          });
        },
      },
    ],
  });

  if (!result.outputFiles?.length) {
    throw new Error('esbuild produced no output for ' + options.entry);
  }
  let cjsCode = result.outputFiles[0].text;
  if (options.obfuscate !== false) {
    cjsCode = await obfuscateJs(cjsCode, { format: 'cjs', target: 'node24' });
  }

  // Ensure no build-machine path leaked into the code before bytecode compilation.
  for (const leak of [root, root.replaceAll('\\', '/')]) {
    if (cjsCode.toLowerCase().includes(leak.toLowerCase())) {
      throw new Error('Build-machine path leaked into protected bundle: ' + options.virtualName);
    }
  }

  // Compile using the EXACT staged Node binary so V8 bytecode magic/version/arch match 100%.
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-v8bc-'));
  try {
    const srcFile = path.join(tempDir, 'input.cjs');
    const outFile = path.join(tempDir, 'output.jsc');
    await fs.writeFile(srcFile, cjsCode, 'utf8');

    const compilerScript = `
      const fs = require('node:fs');
      const Module = require('node:module');
      const v8 = require('node:v8');
      const vm = require('node:vm');
      v8.setFlagsFromString('--no-lazy');
      v8.setFlagsFromString('--no-flush-bytecode');
      const raw = fs.readFileSync(process.argv[1], 'utf8');
      const wrapped = Module.wrap(raw);
      const script = new vm.Script(wrapped, {
        filename: process.argv[3],
        produceCachedData: true,
      });
      const cached = script.createCachedData();
      if (!cached || cached.length === 0) throw new Error('V8 produced empty bytecode.');
      // Verify immediately that dummy whitespace of matching length is accepted by V8.
      const verify = new vm.Script(' '.repeat(wrapped.length), {
        cachedData: cached,
        filename: process.argv[3],
      });
      if (verify.cachedDataRejected) {
        throw new Error('V8 rejected freshly generated bytecode.');
      }
      fs.writeFileSync(process.argv[2], cached);
      process.stdout.write(JSON.stringify({ sourceLength: wrapped.length, bytes: cached.length }));
    `;

    const { stdout } = await execFileAsync(
      options.nodeExecutable,
      [
        '--no-flush-bytecode',
        '-e',
        compilerScript,
        srcFile,
        outFile,
        options.virtualName,
      ],
      {
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: '' },
      },
    );
    const meta = JSON.parse(stdout.trim()) as { sourceLength: number; bytes: number };
    const bytecode = await fs.readFile(outFile);
    if (bytecode.length !== meta.bytes) {
      throw new Error('Bytecode output length mismatch for ' + options.virtualName);
    }
    return {
      bytecode,
      sourceLength: meta.sourceLength,
      cjsBytes: Buffer.byteLength(cjsCode, 'utf8'),
    };
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}
