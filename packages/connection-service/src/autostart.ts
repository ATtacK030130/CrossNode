import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fail } from '../../contracts/src/index.ts';

const ps = (text: string) => "'" + text.replaceAll("'", "''") + "'";
export function taskDefinition(directory: string, entry: string, executable = process.execPath) {
  const protectedEntry = entry === 'connection-service' && path.isAbsolute(executable);
  if (
    [directory, executable].some((s) => /["\r\n\0]/.test(s) || !path.isAbsolute(s)) ||
    (!protectedEntry && (/["\r\n\0]/.test(entry) || !path.isAbsolute(entry)))
  )
    fail('INVALID_CONFIG', 'Autostart needs ordinary absolute paths.');
  const suffix = createHash('sha256')
    .update(directory.toLowerCase() + os.userInfo().username)
    .digest('hex')
    .slice(0, 16);
  const name = 'Crossnode-Connection-' + suffix;
  const previousScript = `$ErrorActionPreference='Stop'; & ${ps(executable)} ${ps(entry)} 'run' '--state-dir' ${ps(directory)}; exit $LASTEXITCODE`;
  const script = `$ErrorActionPreference='Stop'
$attempt=0
while($true){
  try { & ${ps(executable)} ${ps(entry)} 'run' '--state-dir' ${ps(directory)}; $code=$LASTEXITCODE } catch { $code=1 }
  [pscustomobject]@{last_exit_code=$code;at=[DateTime]::UtcNow.ToString('o');restart_attempt=$attempt}|ConvertTo-Json -Compress|Set-Content -LiteralPath ${ps(path.join(directory, 'scheduler-state.json'))} -Encoding UTF8
  if($code -eq 0){exit 0}
  $attempt++
  if($attempt -ge 5){exit 1}
  Start-Sleep -Seconds ([Math]::Min(30,[Math]::Pow(2,$attempt)))
}
`;
  const shell = path.join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'System32/WindowsPowerShell/v1.0/powershell.exe',
  );
  return {
    name,
    arguments:
      '-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ' +
      Buffer.from(script, 'utf16le').toString('base64'),
    previous_arguments:
      '-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ' +
      Buffer.from(previousScript, 'utf16le').toString('base64'),
    executable: shell,
    legacy_executable: executable,
    legacy_arguments: `"${entry}" run --state-dir "${directory}"`,
    working_directory: protectedEntry ? path.dirname(executable) : path.dirname(entry),
  };
}
export async function manageAutostart(
  command: string,
  directory: string,
  entry: string,
  executable = process.execPath,
) {
  if (process.platform !== 'win32')
    fail('UNSUPPORTED', 'This autostart adapter requires Windows Task Scheduler.');
  const task = taskDefinition(directory, entry, executable);
  const common = `$ErrorActionPreference='Stop'
$taskName=${ps(task.name)}
$existing=Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
`;
  let body: string;
  if (command === 'autostart-status')
    body = `if($existing){$info=Get-ScheduledTaskInfo -TaskName $taskName; [pscustomobject]@{installed=$true;name=$taskName;state=[string]$existing.State;last_result=$info.LastTaskResult}|ConvertTo-Json -Compress}else{[pscustomobject]@{installed=$false;name=$taskName}|ConvertTo-Json -Compress}`;
  else {
    const ownership = `if($existing -and ($existing.Description -ne 'Crossnode managed connection supervisor v1' -or !(($existing.Actions.Execute -eq ${ps(task.executable)} -and ($existing.Actions.Arguments -eq ${ps(task.arguments)} -or $existing.Actions.Arguments -eq ${ps(task.previous_arguments)})) -or ($existing.Actions.Execute -eq ${ps(task.legacy_executable)} -and $existing.Actions.Arguments -eq ${ps(task.legacy_arguments)})))){throw 'Task ownership mismatch'}
`;
    if (command === 'autostart-start')
      body =
        ownership +
        `if($existing){Start-ScheduledTask -TaskName $taskName; [pscustomobject]@{started=$true}|ConvertTo-Json -Compress}else{[pscustomobject]@{started=$false}|ConvertTo-Json -Compress}`;
    else if (command === 'autostart-remove')
      body =
        ownership +
        `if($existing){Unregister-ScheduledTask -TaskName $taskName -Confirm:$false}; [pscustomobject]@{installed=$false;name=$taskName;running_service_stopped=$false}|ConvertTo-Json -Compress`;
    else if (command === 'autostart-install')
      body =
        ownership +
        `
$account=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$action=New-ScheduledTaskAction -Execute ${ps(task.executable)} -Argument ${ps(task.arguments)} -WorkingDirectory ${ps(task.working_directory)}
$trigger=New-ScheduledTaskTrigger -AtLogOn -User $account
$principal=New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Limited
$settings=New-ScheduledTaskSettingsSet -Hidden -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Crossnode managed connection supervisor v1' -Force | Out-Null
[pscustomobject]@{installed=$true;name=$taskName;scope='current-user-logon';credentials_stored=$false}|ConvertTo-Json -Compress
`;
    else fail('INVALID_REQUEST', 'Unknown autostart command.');
  }
  const shell = path.join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'System32/WindowsPowerShell/v1.0/powershell.exe',
  );
  const result = await promisify(execFile)(
    shell,
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(common + body, 'utf16le').toString('base64'),
    ],
    { windowsHide: true, timeout: 20000 },
  );
  return JSON.parse(result.stdout.trim());
}
