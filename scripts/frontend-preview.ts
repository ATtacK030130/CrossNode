import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fork } from 'node:child_process';
import { createFixture } from './fixture.ts';
import { Host, readConfig } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
const root = fileURLToPath(new URL('..', import.meta.url));
const frontend = path.resolve(process.env.CROSSNODE_PREVIEW_FRONTEND ?? root);
if (!process.argv.includes('--worker')) {
  const resumeIndex = process.argv.indexOf('--resume');
  const resume = resumeIndex >= 0;
  const directory = resume
    ? await fs.realpath(process.argv[resumeIndex + 1])
    : path.join(root, '.crossnode', 'frontend-acceptance-' + Date.now());
  if (
    path.dirname(directory) !== path.join(root, '.crossnode') ||
    !path.basename(directory).startsWith('frontend-acceptance-')
  )
    throw new Error('Preview state must be an isolated acceptance directory.');
  const child = fork(
    fileURLToPath(import.meta.url),
    ['--worker', directory, ...(resume ? ['--resume'] : [])],
    {
      detached: true,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    },
  );
  const result = await new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Preview startup timed out'));
    }, 20000);
    child.once('error', reject);
    child.once('exit', () => reject(new Error('Preview exited')));
    child.once('message', (message) => {
      clearTimeout(timer);
      resolve(message);
    });
  });
  child.disconnect();
  child.unref();
  console.log(JSON.stringify(result));
} else {
  const directory = process.argv[3];
  const resume = process.argv.includes('--resume');
  const fixture = resume ? null : await createFixture(directory);
  const config = fixture?.config ?? (await readConfig(path.join(directory, 'host.json')));
  if (fixture) config.grants[0].approval_tools = ['changes_apply'];
  const host = await Host.open(config);
  await host.listen();
  const server = new WorkbenchServer(host, {
    assetsRoot: path.join(frontend, 'dist/workbench'),
    connectionServiceDirectory: path.join(directory, 'connection-service'),
  });
  const launch = await server.listen();
  if (fixture) {
    const readme = path.join(fixture.root, 'README.md');
    await fs.writeFile(readme, '# 前端验收测试项目\n\n此目录仅用于界面与后端流程验收。\n');
    await host.invoke(fixture.token, {
      protocol_version: '0.1',
      tool: 'changes_apply',
      arguments: {
        idempotency_key: 'preview-approval',
        files: [
          {
            path: 'approval-example.txt',
            expected_hash: null,
            content: '这是待审批的测试内容。\n',
          },
        ],
      },
    });
  }
  const result = {
    directory,
    frontend,
    endpoint: launch.endpoint,
    user_launch_url: launch.launch_url,
    agent_launch_url: server.issueLaunchLink(),
    pid: process.pid,
  };
  await fs.writeFile(path.join(directory, 'preview.json'), JSON.stringify(result, null, 2), {
    mode: 0o600,
  });
  process.send?.(result);
  const stop = async () => {
    await server.close();
    await host.close();
  };
  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
}
