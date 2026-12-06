import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { build } from 'esbuild';
import path from 'node:path';

test('Windows unavailable swap and Linux disabled swap are displayed distinctly', async () => {
  const entry = path.resolve('packages/workbench/src/ui-telemetry.tsx').replaceAll('\\', '/');
  const result = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from 'react';
    import {renderToStaticMarkup} from 'react-dom/server';
    import {SnapshotView} from ${JSON.stringify(entry)};
    module.exports = (swap, warnings = []) => renderToStaticMarkup(<SnapshotView snapshot={{
      system:{platform:'win32',architecture:'x64',kernel_release:'10',uptime_seconds:60},
      cpu:{model:'CPU',logical_processors:8,frequency_mhz:null,used_percent:25,load_average:null},
      memory:{total_bytes:16000,available_bytes:8000,used_bytes:8000,used_percent:50,available_estimated:false,source:'os_memory',swap},
      disks:[],warnings}} samples={[]} interval={5000} dim={false}/>);
  ` }, bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external', logLevel: 'silent',
    loader: { '.png': 'empty', '.mp4': 'empty', '.svg': 'empty', '.webp': 'empty', '.jpg': 'empty', '.css': 'empty' } });
  const module = { exports: {} as unknown };
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports);
  const render = module.exports as (swap: unknown, warnings?: string[]) => string;
  const windows = render(null, ['SWAP_UNAVAILABLE']), linux = render({ total_bytes: 0, used_bytes: 0, used_percent: null });
  assert.match(windows, /交换空间/);
  assert.match(windows, /不可用/);
  assert.doesNotMatch(windows, /未启用/);
  assert.match(windows, /交换空间数据不可用/);
  assert.match(windows, /50%/);
  assert.match(linux, /未启用/);
  assert.doesNotMatch(windows, /非 Linux/);
});
