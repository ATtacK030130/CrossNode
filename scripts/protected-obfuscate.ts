import { randomBytes } from 'node:crypto';
import * as babel from '@babel/core';
import { transform as esbuildTransform } from 'esbuild';

export interface ObfuscateOptions {
  format: 'esm' | 'cjs';
  target?: string;
  maxVaultStrings?: number;
  seed?: Buffer;
}

function makeSeededPrng(seed: Buffer): () => number {
  let a = seed.readUInt32LE(0) || 0x9e3779b9;
  let b = seed.readUInt32LE(4) || 0x243f6a88;
  let c = seed.readUInt32LE(8) || 0xb7e15162;
  let d = seed.readUInt32LE(12) || 0xdeadbeef;
  return () => {
    a |= 0;
    b |= 0;
    c |= 0;
    d |= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
}

function xorEncodeString(value: string, keyBytes: Uint8Array, salt: number): string {
  const buf = Buffer.from(value, 'utf8');
  const out = Buffer.allocUnsafe(buf.length);
  for (let i = 0; i < buf.length; i++) {
    const k = keyBytes[(i + salt) % keyBytes.length] ^ ((i * 31 + salt) & 0xff);
    out[i] = buf[i] ^ k;
  }
  return out.toString('base64');
}

function shouldSkipStringLiteral(path: any): boolean {
  const value = path.node?.value;
  if (typeof value !== 'string') return true;
  if (value.length < 3 || value.length > 2048) return true;
  // Never touch strict/asm directives or core runtime markers.
  if (value === 'use strict' || value === 'use asm') return true;
  if (value.startsWith('__crossnode')) return true;

  const parent = path.parent;
  const key = path.key;
  if (!parent) return true;

  // Preserve module specifiers in static/dynamic import & export statements.
  if (
    parent.type === 'ImportDeclaration' ||
    parent.type === 'ExportNamedDeclaration' ||
    parent.type === 'ExportAllDeclaration' ||
    parent.type === 'ImportExpression' ||
    parent.type === 'ImportAttribute' ||
    parent.type === 'DirectiveLiteral'
  ) {
    return true;
  }

  // Preserve non-computed object/class/method keys and JSX attributes.
  if (
    (parent.type === 'ObjectProperty' ||
      parent.type === 'ObjectMethod' ||
      parent.type === 'ClassProperty' ||
      parent.type === 'ClassMethod' ||
      parent.type === 'Property') &&
    key === 'key' &&
    !parent.computed
  ) {
    return true;
  }
  if (parent.type === 'JSXAttribute') return true;

  // Preserve static require('...') and require.resolve('...') specifiers.
  if (parent.type === 'CallExpression' && path.listKey === 'arguments' && key === 0) {
    const callee = parent.callee;
    if (callee?.type === 'Identifier' && callee.name === 'require') return true;
    if (
      callee?.type === 'MemberExpression' &&
      callee.object?.type === 'Identifier' &&
      callee.object.name === 'require' &&
      callee.property?.type === 'Identifier' &&
      callee.property.name === 'resolve'
    ) {
      return true;
    }
  }

  // Avoid breaking Object.defineProperty/import.meta checks or template literal pieces.
  if (parent.type === 'TemplateLiteral') return true;
  return false;
}

/**
 * High-strength, AST-safe JS obfuscation pass built on @babel/core + esbuild:
 * - Vaults eligible string literals into a per-build shuffled, XOR-encrypted table with a
 *   randomized runtime decoder (preserving imports, static requires, directives, and object keys).
 * - Strips all comments, `debugger` statements, and legal metadata.
 * - Produces minified, ASCII-only output safe for both browsers (ESM) and Node 24 V8 bytecode (CJS).
 */
export async function obfuscateJs(
  source: string,
  options: ObfuscateOptions,
): Promise<string> {
  if (source.trim().length === 0) {
    return '';
  }
  const seed = options.seed ?? randomBytes(16);
  const rand = makeSeededPrng(seed);
  const keyBytes = Uint8Array.from({ length: 16 }, () => Math.floor(rand() * 256));
  const rotation = Math.floor(rand() * 251) + 3;
  const maxStrings = options.maxVaultStrings ?? 6000;

  const suffix = Buffer.from(seed.subarray(0, 4)).toString('hex');
  const tableId = `_cnT_${suffix}`;
  const cacheId = `_cnC_${suffix}`;
  const keyId = `_cnK_${suffix}`;
  const decodeId = `_cnD_${suffix}`;

  const stringToRawIndex = new Map<string, number>();
  const rawStrings: string[] = [];

  const vaultPlugin = ({ types: t }: typeof babel) => ({
    visitor: {
      StringLiteral(nodePath: any) {
        if (shouldSkipStringLiteral(nodePath)) return;
        const value = nodePath.node.value as string;
        let idx = stringToRawIndex.get(value);
        if (idx === undefined) {
          if (rawStrings.length >= maxStrings) return;
          idx = rawStrings.length;
          stringToRawIndex.set(value, idx);
          rawStrings.push(value);
        }
        nodePath.replaceWith(
          t.callExpression(t.identifier(decodeId), [t.numericLiteral(idx)]),
        );
      },
    },
  });

  // Pass 1: collect and replace eligible string literals safely via Babel AST.
  const transformed = await babel.transformAsync(source, {
    babelrc: false,
    configFile: false,
    compact: true,
    comments: false,
    sourceType: options.format === 'esm' ? 'module' : 'script',
    parserOpts: {
      allowReturnOutsideFunction: options.format === 'cjs',
      allowAwaitOutsideFunction: options.format === 'esm',
    },
    plugins: [vaultPlugin],
  });

  if (typeof transformed?.code !== 'string') {
    throw new Error('Obfuscation AST transform returned empty code.');
  }
  if (transformed.code.length === 0) {
    return '';
  }

  let assembled = transformed.code;

  if (rawStrings.length > 0) {
    // Shuffle the string table order and store rotated encoded indices.
    const perm = Array.from({ length: rawStrings.length }, (_, i) => i);
    for (let i = perm.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [perm[i], perm[j]] = [perm[j], perm[i]];
    }
    const encodedTable: string[] = new Array(rawStrings.length);
    const indexMap: number[] = new Array(rawStrings.length);
    for (let slot = 0; slot < perm.length; slot++) {
      const rawIdx = perm[slot];
      indexMap[rawIdx] = slot;
      encodedTable[slot] = xorEncodeString(rawStrings[rawIdx], keyBytes, (slot + rotation) & 0xff);
    }

    const isNodeCjs = options.format === 'cjs';
    const b64DecodeSnippet = isNodeCjs
      ? `var _b=Buffer.from(${tableId}[_p],'base64');var _o=Buffer.allocUnsafe(_b.length);for(var _j=0;_j<_b.length;_j++)_o[_j]=_b[_j]^(${keyId}[(_j+_s)%16]^((_j*31+_s)&255));_v=_o.toString('utf8');`
      : `var _r=atob(${tableId}[_p]);var _u=new Uint8Array(_r.length);for(var _j=0;_j<_r.length;_j++)_u[_j]=_r.charCodeAt(_j)^(${keyId}[(_j+_s)%16]^((_j*31+_s)&255));_v=new TextDecoder().decode(_u);`;

    const prelude =
      `var ${tableId}=${JSON.stringify(encodedTable)};` +
      `var _cnM_${suffix}=${JSON.stringify(indexMap)};` +
      `var ${keyId}=[${Array.from(keyBytes).join(',')}];` +
      `var ${cacheId}=new Array(${rawStrings.length});` +
      `function ${decodeId}(_i){var _v=${cacheId}[_i];if(_v!==void 0)return _v;var _p=_cnM_${suffix}[_i];var _s=(_p+${rotation})&255;${b64DecodeSnippet}${cacheId}[_i]=_v;return _v;}\n`;

    if (options.format === 'esm') {
      // Insert prelude after static import declarations so ESM remains strictly valid.
      const parsed = await babel.transformAsync(assembled, {
        babelrc: false,
        configFile: false,
        compact: true,
        comments: false,
        sourceType: 'module',
        plugins: [
          () => ({
            visitor: {
              Program(programPath: any) {
                const body = programPath.node.body;
                let insertAt = 0;
                while (insertAt < body.length && body[insertAt].type === 'ImportDeclaration') {
                  insertAt++;
                }
                const ast = babel.parseSync(prelude, {
                  babelrc: false,
                  configFile: false,
                  sourceType: 'script',
                }) as any;
                if (ast?.program?.body) {
                  body.splice(insertAt, 0, ...ast.program.body);
                }
              },
            },
          }),
        ],
      });
      if (!parsed?.code) throw new Error('Failed to inject ESM obfuscation prelude.');
      assembled = parsed.code;
    } else {
      assembled = prelude + assembled;
    }
  }

  // Final minify + identifier mangling + ASCII-only pass via esbuild.
  const finalResult = await esbuildTransform(assembled, {
    loader: 'js',
    minify: true,
    charset: 'ascii',
    legalComments: 'none',
    drop: ['debugger'],
    target: options.target ?? (options.format === 'cjs' ? 'node24' : 'es2022'),
  });

  // Guarantee strict ASCII (some regex literals can still retain non-ASCII chars).
  return finalResult.code.replace(
    /[^\x00-\x7f]/g,
    (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}
