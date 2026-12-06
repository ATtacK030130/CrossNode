import os from 'node:os';

/** This is deliberately unavailable on a developer workstation or self-hosted runner. */
export function assertDisposableWindowsRunner(env: NodeJS.ProcessEnv = process.env, platform = process.platform, username = os.userInfo().username) {
  if (platform !== 'win32' || env.GITHUB_ACTIONS !== 'true' || env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
      env.RUNNER_OS !== 'Windows' || !/^runneradmin$/i.test(username) || !env.RUNNER_TEMP || !env.GITHUB_WORKSPACE)
    throw new Error('Real installer acceptance is restricted to a disposable GitHub-hosted Windows runner. Never run it in a user installation.');
}
