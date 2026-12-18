import { spawn } from 'node:child_process';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

export interface AgentDiscoveryFootprints { directories: string[]; complete: boolean }
// Only installation paths leave this fixed collector. Process arguments, registry data and
// shortcut arguments are never returned or logged, and discovered programs are never executed.
const windowsSource = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
function Emit-Directory([string]$value) {
  if ($value -and [IO.Path]::IsPathRooted($value) -and $value -notmatch '[\x00-\x1f]' -and $value -notmatch '^\\\\' -and $value -notmatch '(?i)\\WindowsApps\\|\\Claude-3p\\|\\AnthropicClaude\\|\\Programs\\Claude(?:\\|$)') {
    ConvertTo-Json -InputObject $value -Compress
  }
}
function Emit-Program([string]$value) {
  if ($value -and [IO.Path]::IsPathRooted($value)) { Emit-Directory ([IO.Path]::GetDirectoryName($value)) }
}
function Inspect-Arguments([string]$value) {
  foreach ($m in [regex]::Matches($value, '(?:"([A-Za-z]:\\[^"\r\n]+\.(?:js|mjs|cjs|ts))"|(?:^|\s)([A-Za-z]:\\[^\s"\r\n]+\.(?:js|mjs|cjs|ts)))(?:\s|$)')) {
    $file = if ($m.Groups[1].Success) { $m.Groups[1].Value } else { $m.Groups[2].Value }
    Emit-Program $file
  }
}
foreach ($entry in Get-CimInstance Win32_Process -Filter "Name = 'node.exe' OR Name = 'claude.exe' OR Name = 'codex.exe' OR Name = 'dsh.exe' OR Name = 'agy.exe' OR Name = 'mcode.exe' OR Name = 'zcode.exe' OR Name = 'ZCode.exe' OR Name = 'grok.exe' OR Name = 'pi.exe' OR Name = 'bun.exe'") {
  if ($entry.Name -in @('claude.exe','codex.exe','dsh.exe','agy.exe','mcode.exe','zcode.exe','ZCode.exe','grok.exe','pi.exe')) {
    Emit-Program $entry.ExecutablePath
    if ($entry.Name -ieq 'ZCode.exe' -and $entry.ExecutablePath) {
      $zcodeGlm = Join-Path ([IO.Path]::GetDirectoryName($entry.ExecutablePath)) 'resources\glm'
      if (Test-Path -LiteralPath $zcodeGlm) { Emit-Directory $zcodeGlm }
    }
  }
  else { Inspect-Arguments $entry.CommandLine }
}
if (Test-Path -LiteralPath 'D:\zcode') { Emit-Directory 'D:\zcode' }
if (Test-Path -LiteralPath 'D:\GrokCLI\bin') { Emit-Directory 'D:\GrokCLI\bin' }
if (Test-Path -LiteralPath 'D:\PiCLI') { Emit-Directory 'D:\PiCLI' }
if (Test-Path -LiteralPath 'D:\PiCLI\node_modules\.bin') { Emit-Directory 'D:\PiCLI\node_modules\.bin' }
foreach ($base in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall','HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall','HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall')) {
  foreach ($entry in Get-ItemProperty -Path ($base + '\*')) {
    if ($entry.DisplayName -match '(?i)codex|claude|deepseek|deep.seek.harness|minimax|mcode|zcode|grok') {
      Emit-Directory $entry.InstallLocation
      if ($entry.DisplayName -match '(?i)zcode' -and $entry.InstallLocation) {
        $zcodeGlm = Join-Path $entry.InstallLocation 'resources\glm'
        if (Test-Path -LiteralPath $zcodeGlm) { Emit-Directory $zcodeGlm }
      }
    }
  }
}
$shell = New-Object -ComObject WScript.Shell
$roots = @([Environment]::GetFolderPath('DesktopDirectory'), [Environment]::GetFolderPath('CommonDesktopDirectory'), [Environment]::GetFolderPath('StartMenu'), [Environment]::GetFolderPath('CommonStartMenu')) | Select-Object -Unique
foreach ($root in $roots) {
  foreach ($file in Get-ChildItem -LiteralPath $root -Filter '*.lnk' -File -Recurse) {
    $link = $shell.CreateShortcut($file.FullName)
    $name = [IO.Path]::GetFileName($link.TargetPath)
    if ($name -match '^(?i:codex|claude|dsh|deepseek-harness|mcode|zcode|grok|pi)\.(?:exe|cmd)$') {
      Emit-Program $link.TargetPath
      if ($name -ieq 'ZCode.exe' -and $link.TargetPath) {
        $zcodeGlm = Join-Path ([IO.Path]::GetDirectoryName($link.TargetPath)) 'resources\glm'
        if (Test-Path -LiteralPath $zcodeGlm) { Emit-Directory $zcodeGlm }
      }
    }
    if ($name -match '^(?i:node|bun)\.exe$') { Inspect-Arguments $link.Arguments }
    if ($file.BaseName -match '(?i)codex|claude|deepseek|deep.seek.harness|minimax|mcode|zcode|grok') { Emit-Directory $link.WorkingDirectory }
  }
}
`;

/** Background hints complement filesystem detection; metadata still decides Agent identity. */
export async function collectAgentDiscoveryFootprints(signal?: AbortSignal): Promise<AgentDiscoveryFootprints> {
  if (process.platform !== 'win32' || signal?.aborted) return { directories: [], complete: !signal?.aborted };
  return new Promise(resolve => {
    const directories = new Map<string, string>();
    const decoder = new StringDecoder('utf8');
    let pending = '', settled = false;
    const child = spawn(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(windowsSource, 'utf16le').toString('base64')],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const finish = (complete: boolean) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', cancel);
      resolve({ directories: [...directories.values()], complete });
    };
    const line = (text: string) => {
      try {
        const value: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
        if (typeof value === 'string' && path.isAbsolute(value) && !/[\x00-\x1f]/.test(value))
          directories.set(path.normalize(value).toLowerCase(), path.normalize(value));
      } catch {}
    };
    const cancel = () => { child.kill(); finish(false); };
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    child.stdout.on('data', (chunk: Buffer) => {
      if (settled) return;
      pending += decoder.write(chunk);
      let index: number;
      while ((index = pending.indexOf('\n')) >= 0) { line(pending.slice(0, index)); pending = pending.slice(index + 1); }
    });
    child.once('error', () => finish(false));
    child.once('close', code => { if (pending) line(pending + decoder.end()); finish(code === 0); });
  });
}
