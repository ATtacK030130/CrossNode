// Private Windows Job child: relay an MCP stdio stream through a random named pipe.
// The supervisor owns this process and all children. No model, credential file or shell is used.
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';

const [pipe, encoded] = process.argv.slice(2);
let config;
try {
  config = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  if (
    process.platform !== 'win32' ||
    !/^\\\\\.\\pipe\\crossnode-mcp-[a-f0-9]{48}$/.test(pipe) ||
    !path.isAbsolute(config.command) ||
    !path.isAbsolute(config.cwd) ||
    !Array.isArray(config.args) ||
    config.args.some((arg) => typeof arg !== 'string')
  )
    throw new Error();
} catch {
  process.exit(126);
}

process.stderr.on('error', () => {});

const socket = net.createConnection(pipe);
let child;
let stopped = false;
let exited = false;
let pendingStderrWrites = 0;
let onStderrFlushed = null;
let stderrPaused = false;

const exitNow = () => {
  if (exited) return;
  exited = true;
  socket.destroy();
  child?.kill();
  // Exiting the Job's root causes the supervisor to terminate all descendants.
  process.exit(0);
};

const writeStderr = (chunk) => {
  if (!chunk || chunk.length === 0 || process.stderr.destroyed || !process.stderr.writable) {
    return true;
  }
  pendingStderrWrites += 1;
  try {
    return process.stderr.write(chunk, () => {
      pendingStderrWrites = Math.max(0, pendingStderrWrites - 1);
      if (pendingStderrWrites === 0 && onStderrFlushed) {
        const cb = onStderrFlushed;
        onStderrFlushed = null;
        cb();
      }
    });
  } catch {
    pendingStderrWrites = Math.max(0, pendingStderrWrites - 1);
    return true;
  }
};

const stop = () => {
  if (stopped) return;
  stopped = true;
  child?.kill();
  if (pendingStderrWrites === 0) {
    exitNow();
    return;
  }
  const timer = setTimeout(exitNow, 150);
  timer.unref?.();
  onStderrFlushed = () => {
    clearTimeout(timer);
    exitNow();
  };
};

socket.on('error', stop);
socket.on('close', stop);
socket.once('connect', () => {
  child = spawn(config.command, config.args, {
    cwd: config.cwd,
    env: process.env,
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.on('error', (error) => {
    if (error && typeof error.message === 'string' && error.message) {
      writeStderr(`${error.message}\n`);
    }
    stop();
  });
  child.on('close', stop);
  child.stdin.on('error', () => {
    socket.unpipe(child.stdin);
    const timer = setTimeout(() => {
      if (child && child.exitCode === null && child.signalCode === null) stop();
    }, 100);
    timer.unref?.();
  });
  child.stdout.on('error', stop);
  child.stderr.on('error', () => {});
  // Stream child stderr to the supervisor without a cumulative byte kill limit;
  // OwnedStdioTransport retains a bounded rolling tail and redacts configured secrets.
  child.stderr.on('data', (chunk) => {
    const ok = writeStderr(chunk);
    if (!ok && !stderrPaused && !stopped) {
      stderrPaused = true;
      child.stderr.pause();
      process.stderr.once('drain', () => {
        stderrPaused = false;
        if (!stopped) child.stderr.resume();
      });
    }
  });
  child.stdout.on('end', () => {
    const timer = setTimeout(() => {
      if (child && child.exitCode === null && child.signalCode === null) stop();
    }, 100);
    timer.unref?.();
  });
  socket.pipe(child.stdin);
  child.stdout.pipe(socket, { end: false });
});
