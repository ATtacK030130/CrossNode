import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import type { ClientChannel } from 'ssh2';
import { remoteCommand, type Nodes } from './nodes.ts';

export const WINDOWS_LOGON_EXEC_FAILED_EXIT = 197;

export function parseWindowsLogonAccount(account: string): {
  username: string;
  domain: string | null;
} {
  const trimmed = account.trim();
  const slash = trimmed.indexOf('\\');
  if (slash > 0 && slash < trimmed.length - 1) {
    return { domain: trimmed.slice(0, slash), username: trimmed.slice(slash + 1) };
  }
  if (trimmed.includes('@')) {
    return { domain: null, username: trimmed };
  }
  return { domain: '.', username: trimmed };
}

export function quoteWindowsCommandArg(value: string): string {
  if (value.length === 0) return '""';
  if (!/[\s"]/.test(value)) return value;
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}

const WIN_LOGON_CSHARP = String.raw`
using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

public static class CrossnodeWinLogonExec {
  [StructLayout(LayoutKind.Sequential)]
  public struct SECURITY_ATTRIBUTES {
    public int nLength;
    public IntPtr lpSecurityDescriptor;
    [MarshalAs(UnmanagedType.Bool)]
    public bool bInheritHandle;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct STARTUPINFO {
    public int cb;
    public string lpReserved;
    public string lpDesktop;
    public string lpTitle;
    public int dwX;
    public int dwY;
    public int dwXSize;
    public int dwYSize;
    public int dwXCountChars;
    public int dwYCountChars;
    public int dwFillAttribute;
    public int dwFlags;
    public short wShowWindow;
    public short cbReserved2;
    public IntPtr lpReserved2;
    public IntPtr hStdInput;
    public IntPtr hStdOutput;
    public IntPtr hStdError;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct PROCESS_INFORMATION {
    public IntPtr hProcess;
    public IntPtr hThread;
    public int dwProcessId;
    public int dwThreadId;
  }

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CreatePipe(out IntPtr hReadPipe, out IntPtr hWritePipe, ref SECURITY_ATTRIBUTES lpPipeAttributes, int nSize);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetHandleInformation(IntPtr hObject, uint dwMask, uint dwFlags);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CloseHandle(IntPtr hObject);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcessWithLogonW(
    string lpUsername,
    string lpDomain,
    string lpPassword,
    uint dwLogonFlags,
    string lpApplicationName,
    string lpCommandLine,
    uint dwCreationFlags,
    IntPtr lpEnvironment,
    string lpCurrentDirectory,
    ref STARTUPINFO lpStartupInfo,
    out PROCESS_INFORMATION lpProcessInformation);

  static void Pump(Stream src, Stream dst) {
    try {
      byte[] buf = new byte[16384];
      int n;
      while ((n = src.Read(buf, 0, buf.Length)) > 0) {
        dst.Write(buf, 0, n);
        dst.Flush();
      }
    } catch {}
  }

  public static int Run() {
    Stream rawIn = Console.OpenStandardInput();
    MemoryStream header = new MemoryStream();
    int b;
    while ((b = rawIn.ReadByte()) != -1) {
      if (b == 10) break;
      header.WriteByte((byte)b);
      if (header.Length > 131072) return 197;
    }
    var ser = new JavaScriptSerializer();
    var cfg = ser.Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(header.ToArray()));
    if (cfg == null) return 197;
    string user = cfg.ContainsKey("u") && cfg["u"] != null ? cfg["u"].ToString() : "";
    string domain = cfg.ContainsKey("d") && cfg["d"] != null ? cfg["d"].ToString() : null;
    string pass = cfg.ContainsKey("p") && cfg["p"] != null ? cfg["p"].ToString() : "";
    string cmd = cfg.ContainsKey("cmd") && cfg["cmd"] != null ? cfg["cmd"].ToString() : "";
    string cwd = cfg.ContainsKey("cwd") && cfg["cwd"] != null ? cfg["cwd"].ToString() : null;

    var sa = new SECURITY_ATTRIBUTES { nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)), bInheritHandle = true };
    IntPtr inRead = IntPtr.Zero, inWrite = IntPtr.Zero;
    IntPtr outRead = IntPtr.Zero, outWrite = IntPtr.Zero;
    IntPtr errRead = IntPtr.Zero, errWrite = IntPtr.Zero;
    if (!CreatePipe(out inRead, out inWrite, ref sa, 0) ||
        !CreatePipe(out outRead, out outWrite, ref sa, 0) ||
        !CreatePipe(out errRead, out errWrite, ref sa, 0)) {
      Console.Error.WriteLine("WINDOWS_LOGON_EXEC_FAILED:PIPE");
      return 197;
    }
    SetHandleInformation(inWrite, 1, 0);
    SetHandleInformation(outRead, 1, 0);
    SetHandleInformation(errRead, 1, 0);

    var si = new STARTUPINFO {
      cb = Marshal.SizeOf(typeof(STARTUPINFO)),
      dwFlags = 0x00000101,
      wShowWindow = 0,
      hStdInput = inRead,
      hStdOutput = outWrite,
      hStdError = errWrite
    };
    PROCESS_INFORMATION pi;
    bool ok = CreateProcessWithLogonW(
      user,
      string.IsNullOrEmpty(domain) ? null : domain,
      pass,
      1u,
      null,
      cmd,
      0x08000000u,
      IntPtr.Zero,
      string.IsNullOrEmpty(cwd) ? null : cwd,
      ref si,
      out pi);
    CloseHandle(inRead);
    CloseHandle(outWrite);
    CloseHandle(errWrite);
    if (!ok) {
      int err = Marshal.GetLastWin32Error();
      CloseHandle(inWrite);
      CloseHandle(outRead);
      CloseHandle(errRead);
      Console.Error.WriteLine("WINDOWS_LOGON_EXEC_FAILED:" + err);
      return 197;
    }

    Stream rawOut = Console.OpenStandardOutput();
    Stream rawErr = Console.OpenStandardError();
    var outThread = new Thread(() => {
      using (var s = new FileStream(new SafeFileHandle(outRead, true), FileAccess.Read)) Pump(s, rawOut);
    }) { IsBackground = true };
    var errThread = new Thread(() => {
      using (var s = new FileStream(new SafeFileHandle(errRead, true), FileAccess.Read)) Pump(s, rawErr);
    }) { IsBackground = true };
    var inThread = new Thread(() => {
      using (var s = new FileStream(new SafeFileHandle(inWrite, true), FileAccess.Write)) Pump(rawIn, s);
    }) { IsBackground = true };
    outThread.Start();
    errThread.Start();
    inThread.Start();

    WaitForSingleObject(pi.hProcess, 0xFFFFFFFFu);
    outThread.Join(500);
    errThread.Join(500);
    uint exitCode = 1;
    GetExitCodeProcess(pi.hProcess, out exitCode);
    CloseHandle(pi.hProcess);
    CloseHandle(pi.hThread);
    return (int)exitCode;
  }

  public static int RunPipe(string pipeName) {
    IntPtr outRead = IntPtr.Zero;
    IntPtr errRead = IntPtr.Zero;
    PROCESS_INFORMATION pi;
    using (var pipe = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut)) {
      pipe.Connect(8000);
      var header = new MemoryStream();
      int b;
      while ((b = pipe.ReadByte()) != -1) {
        if (b == 10) break;
        header.WriteByte((byte)b);
        if (header.Length > 131072) return 197;
      }
      var ser = new JavaScriptSerializer();
      var cfg = ser.Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(header.ToArray()));
      if (cfg == null) return 197;
      string user = cfg.ContainsKey("u") && cfg["u"] != null ? cfg["u"].ToString() : "";
      string domain = cfg.ContainsKey("d") && cfg["d"] != null ? cfg["d"].ToString() : null;
      string pass = cfg.ContainsKey("p") && cfg["p"] != null ? cfg["p"].ToString() : "";
      string cmd = cfg.ContainsKey("cmd") && cfg["cmd"] != null ? cfg["cmd"].ToString() : "";
      string cwd = cfg.ContainsKey("cwd") && cfg["cwd"] != null ? cfg["cwd"].ToString() : null;

      var sa = new SECURITY_ATTRIBUTES { nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)), bInheritHandle = true };
      IntPtr inRead = IntPtr.Zero, inWrite = IntPtr.Zero;
      IntPtr outWrite = IntPtr.Zero, errWrite = IntPtr.Zero;
      if (!CreatePipe(out inRead, out inWrite, ref sa, 0) ||
          !CreatePipe(out outRead, out outWrite, ref sa, 0) ||
          !CreatePipe(out errRead, out errWrite, ref sa, 0)) {
        byte[] pe = Encoding.UTF8.GetBytes("ERR:PIPE\n");
        pipe.Write(pe, 0, pe.Length);
        pipe.Flush();
        return 197;
      }
      SetHandleInformation(inWrite, 1, 0);
      SetHandleInformation(outRead, 1, 0);
      SetHandleInformation(errRead, 1, 0);

      var si = new STARTUPINFO {
        cb = Marshal.SizeOf(typeof(STARTUPINFO)),
        dwFlags = 0x00000101,
        wShowWindow = 0,
        hStdInput = inRead,
        hStdOutput = outWrite,
        hStdError = errWrite
      };
      bool ok = CreateProcessWithLogonW(
        user,
        string.IsNullOrEmpty(domain) ? null : domain,
        pass,
        1u,
        null,
        cmd,
        0x08000000u,
        IntPtr.Zero,
        string.IsNullOrEmpty(cwd) ? null : cwd,
        ref si,
        out pi);
      pass = null;
      CloseHandle(inRead);
      CloseHandle(inWrite);
      CloseHandle(outWrite);
      CloseHandle(errWrite);
      if (!ok) {
        int err = Marshal.GetLastWin32Error();
        CloseHandle(outRead);
        CloseHandle(errRead);
        byte[] eb = Encoding.UTF8.GetBytes("ERR:" + err + "\n");
        pipe.Write(eb, 0, eb.Length);
        pipe.Flush();
        return 197;
      }
      byte[] ob = Encoding.UTF8.GetBytes("OK:" + pi.dwProcessId + "\n");
      pipe.Write(ob, 0, ob.Length);
      pipe.Flush();
    }

    var outThread = new Thread(() => {
      using (var s = new FileStream(new SafeFileHandle(outRead, true), FileAccess.Read)) Pump(s, Stream.Null);
    }) { IsBackground = true };
    var errThread = new Thread(() => {
      using (var s = new FileStream(new SafeFileHandle(errRead, true), FileAccess.Read)) Pump(s, Stream.Null);
    }) { IsBackground = true };
    outThread.Start();
    errThread.Start();

    WaitForSingleObject(pi.hProcess, 0xFFFFFFFFu);
    uint exitCode = 0;
    GetExitCodeProcess(pi.hProcess, out exitCode);
    CloseHandle(pi.hProcess);
    CloseHandle(pi.hThread);
    return (int)exitCode;
  }

  public static int Main(string[] args) {
    if (args != null && args.Length == 2 && args[0] == "--pipe") {
      return RunPipe(args[1]);
    }
    return Run();
  }
}
`;

export const WIN_LOGON_HELPER_HASH = createHash('sha256').update(WIN_LOGON_CSHARP).digest('hex').slice(0, 16);

const WIN_LOGON_PS_ENCODED = Buffer.from(
  `$ProgressPreference='SilentlyContinue';$ErrorActionPreference='Stop';Add-Type -TypeDefinition @'\n${WIN_LOGON_CSHARP}\n'@ -Language CSharp -ReferencedAssemblies System.Web.Extensions,System.Core;[Environment]::Exit([CrossnodeWinLogonExec]::Run())`,
  'utf16le',
).toString('base64');

export const WIN_LOGON_COMPILE_PS_ENCODED = Buffer.from(
  `$ProgressPreference='SilentlyContinue';$ErrorActionPreference='Stop';Add-Type -TypeDefinition @'\n${WIN_LOGON_CSHARP}\n'@ -Language CSharp -ReferencedAssemblies System.Web.Extensions,System.Core -OutputAssembly $env:CROSSNODE_LOGON_OUT -OutputType ConsoleApplication`,
  'utf16le',
).toString('base64');

export const NODE_LOGON_BOOTSTRAP = `(()=>{
const {spawn,spawnSync}=require('node:child_process');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const chunks=[];let total=0,started=false,stdinEnded=false;
const validExe=(p)=>{try{const s=fs.lstatSync(p);return s.isFile()&&!s.isSymbolicLink()&&s.size>0;}catch{return false;}};
const ensureHelper=(pwsh,cfg)=>{
  const dir=path.win32.join(os.homedir(),'.crossnode-logon-helper');
  try{
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    const ds=fs.lstatSync(dir);
    if(!ds.isDirectory()||ds.isSymbolicLink())return null;
  }catch{return null;}
  const exe=path.win32.join(dir,'crossnode-win-logon-'+cfg.hash+'.exe');
  try{
    const ex=fs.lstatSync(exe);
    if(ex.isFile()&&!ex.isSymbolicLink()&&ex.size>0)return exe;
    if(ex.isSymbolicLink()||ex.isDirectory())return null;
    try{fs.unlinkSync(exe);}catch{return null;}
  }catch(e){if(e&&e.code!=='ENOENT')return null;}
  const tmp=path.win32.join(dir,'crossnode-win-logon-'+cfg.hash+'.'+process.pid+'.'+Math.random().toString(16).slice(2,8)+'.tmp.exe');
  try{
    const res=spawnSync(pwsh,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',cfg.compile_b64],{
      env:{...process.env,CROSSNODE_LOGON_OUT:tmp},stdio:'ignore',windowsHide:true,timeout:20000});
    if(res.status===0&&validExe(tmp)){
      try{fs.renameSync(tmp,exe);}catch{try{fs.unlinkSync(tmp);}catch{}}
      const cur='crossnode-win-logon-'+cfg.hash+'.exe';
      try{for(const f of fs.readdirSync(dir)){if(f!==cur&&/^crossnode-win-logon-[a-f0-9]{16}\\.exe$/i.test(f))try{fs.unlinkSync(path.win32.join(dir,f));}catch{}}}catch{}
    }else{try{fs.unlinkSync(tmp);}catch{}}
  }catch{try{fs.unlinkSync(tmp);}catch{}}
  return validExe(exe)?exe:null;
};
const launch=(file,args,cfg,rest,onSpawnErr)=>{
  let child;
  try{child=spawn(file,args,{stdio:['pipe','pipe','pipe'],windowsHide:true});}
  catch{if(onSpawnErr){onSpawnErr();return;}process.exit(197);return;}
  let spawned=false;
  child.stdin.on('error',()=>{});
  child.once('spawn',()=>{
    spawned=true;
    child.stdout.pipe(process.stdout);child.stderr.pipe(process.stderr);
    process.stdout.once('error',()=>{try{child.kill();}catch{}});
    child.stdin.write(JSON.stringify({u:cfg.u,d:cfg.d,p:cfg.p,cmd:cfg.cmd,cwd:cfg.cwd})+'\\n');
    if(cfg.forward_env)child.stdin.write(JSON.stringify({env:process.env})+'\\n');
    if(rest.length)child.stdin.write(rest);
    if(stdinEnded||process.stdin.readableEnded)child.stdin.end();
    else process.stdin.pipe(child.stdin);
  });
  child.once('error',()=>{
    if(!spawned&&onSpawnErr){try{child.kill();}catch{}onSpawnErr();return;}
    process.exit(197);
  });
  child.once('exit',(code)=>{process.exit(code??1);});
};
const start=(head,rest)=>{
  started=true;
  const cfg=JSON.parse(head.toString('utf8'));
  const pwsh=path.win32.join(process.env.SystemRoot||'C:\\\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const exe=ensureHelper(pwsh,cfg);
  const runFallback=()=>launch(pwsh,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',cfg.ps_b64],cfg,rest);
  if(exe)launch(exe,[],cfg,rest,()=>{try{fs.unlinkSync(exe);}catch{}runFallback();});
  else runFallback();
};
const onData=(chunk)=>{
  if(started)return;
  const nl=chunk.indexOf(10);
  if(nl>=0){
    const head=Buffer.concat([...chunks,chunk.subarray(0,nl)]);
    const rest=chunk.subarray(nl+1);
    chunks.length=0;
    process.stdin.off('data',onData);
    process.stdin.pause();
    start(head,rest);
  }else{
    total+=chunk.length;if(total>262144){process.exit(197);return;}
    chunks.push(chunk);
  }
};
process.stdin.on('data',onData);
process.stdin.once('end',()=>{stdinEnded=true;if(!started)process.exit(197);});
})();`;

const NODE_LOGON_BOOTSTRAP_COMPRESSED = deflateRawSync(
  Buffer.from(NODE_LOGON_BOOTSTRAP, 'utf8'),
).toString('base64');

const NODE_LOGON_BOOTSTRAP_EVAL =
  `eval(require('node:zlib').inflateRawSync(Buffer.from('${NODE_LOGON_BOOTSTRAP_COMPRESSED}','base64')).toString())`;

export interface RemoteNodeExecResult {
  channel: ClientChannel;
  usedWindowsLogon: boolean;
}

/**
 * Open a remote Node command, optionally inside a Windows `LOGON_WITH_PROFILE`
 * interactive logon session when the node is connected with SSH password auth.
 * The password travels strictly over encrypted SSH stdin (never argv/disk/env).
 */
export async function execRemoteNodeChannel(
  nodes: Nodes,
  nodeId: string,
  nodeArgs: string[],
  options: {
    useWindowsLogon: boolean;
    forwardEnv?: boolean;
    cwd?: string;
    project_id?: string;
    signal?: AbortSignal;
  },
): Promise<RemoteNodeExecResult> {
  const config = nodes.config(nodeId);
  if (options.useWindowsLogon && config.remote_platform === 'windows' && typeof nodes.windowsLogonCredential === 'function') {
    const cred = await nodes.windowsLogonCredential(nodeId);
    if (cred) {
      const cmd = [config.remote_node, ...nodeArgs].map(quoteWindowsCommandArg).join(' ');
      const channel = await nodes.exec(
        nodeId,
        remoteCommand(config, ['-e', NODE_LOGON_BOOTSTRAP_EVAL]),
        { project_id: options.project_id, signal: options.signal },
      );
      const header =
        JSON.stringify({
          u: cred.username,
          d: cred.domain,
          p: cred.password,
          cmd,
          cwd: options.cwd ?? null,
          hash: WIN_LOGON_HELPER_HASH,
          forward_env: options.forwardEnv === true,
          compile_b64: WIN_LOGON_COMPILE_PS_ENCODED,
          ps_b64: WIN_LOGON_PS_ENCODED,
        }) + '\n';
      channel.write(header);
      return { channel, usedWindowsLogon: true };
    }
  }
  const channel = await nodes.exec(nodeId, remoteCommand(config, nodeArgs), {
    project_id: options.project_id,
    signal: options.signal,
  });
  return { channel, usedWindowsLogon: false };
}

/**
 * Best-effort pre-ensure for Windows CNS daemon using the node's in-memory SSH
 * password so the detached daemon starts in a `LOGON_WITH_PROFILE` session via
 * WMI + one-time local Named Pipe + `CreateProcessWithLogonW`, surviving SSH
 * Job Object teardown while unlocking Windows Credential Manager (DPAPI) for
 * child CLIs like `agy`. Password travels strictly over encrypted SSH stdin ->
 * local kernel Named Pipe (never argv/disk/env).
 * Never blocks or throws on failure; the caller always proceeds to `--connect`.
 */
export async function ensureWindowsCnsWithLogon(
  nodes: Nodes,
  nodeId: string,
  script: string,
  root: string,
  version: string,
  binding: string,
  signal?: AbortSignal,
): Promise<void> {
  const config = nodes.config(nodeId);
  if (config.remote_platform !== 'windows' || typeof nodes.windowsLogonCredential !== 'function') return;
  const cred = await nodes.windowsLogonCredential(nodeId).catch(() => null);
  if (!cred || signal?.aborted) return;
  const bounded = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(30000)])
    : AbortSignal.timeout(30000);
  try {
    const channel = await nodes.exec(
      nodeId,
      remoteCommand(config, [script, '--ensure-logon', root, version, binding]),
      {
        project_id: 'cloud-control-ensure',
        signal: bounded,
      },
    );
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        bounded.removeEventListener('abort', abort);
        resolve();
      };
      const abort = () => {
        try {
          channel.close();
        } catch {}
        finish();
      };
      bounded.addEventListener('abort', abort, { once: true });
      channel.resume();
      channel.stderr.resume();
      channel.once('error', finish);
      channel.once('close', finish);
      if (bounded.aborted) {
        abort();
        return;
      }
      try {
        channel.end(
          JSON.stringify({
            u: cred.username,
            d: cred.domain,
            p: cred.password,
            hash: WIN_LOGON_HELPER_HASH,
            compile_b64: WIN_LOGON_COMPILE_PS_ENCODED,
          }) + '\n',
        );
      } catch {
        finish();
      }
    });
  } catch {
    // Fall through to standard `--connect` (which spawns via WMI if needed).
  }
}
