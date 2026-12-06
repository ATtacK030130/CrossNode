/** A conservative Windows DACL check for Crossnode runtime and credential files. */
export const WINDOWS_ACL_PROBE = String.raw`
$ProgressPreference = 'SilentlyContinue'
$ErrorActionPreference = 'Stop'
$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__PATH_BASE64__'))
$attributes = [IO.File]::GetAttributes($p)
if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { exit 1 }
$acl = if (($attributes -band [IO.FileAttributes]::Directory) -ne 0) {
  [IO.Directory]::GetAccessControl($p)
} else { [IO.File]::GetAccessControl($p) }
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$allowed = @($user, 'S-1-5-18', 'S-1-5-32-544')
if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $allowed) { exit 1 }
foreach ($entry in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
  if ($entry.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and $entry.IdentityReference.Value -notin $allowed) { exit 1 }
}
exit 0
`;

/** Batch Windows DACL check: emits comma-separated 1/0 per path in one PowerShell spawn. */
export const WINDOWS_ACL_BATCH_PROBE = String.raw`
$ProgressPreference = 'SilentlyContinue'
$ErrorActionPreference = 'Stop'
$paths = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__PATHS_BASE64__')) | ConvertFrom-Json
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$allowed = @($user, 'S-1-5-18', 'S-1-5-32-544')
$results = @()
foreach ($p in $paths) {
  if ($null -eq $p) { continue }
  $ok = $false
  try {
    $attributes = [IO.File]::GetAttributes($p)
    if (($attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
      $acl = if (($attributes -band [IO.FileAttributes]::Directory) -ne 0) {
        [IO.Directory]::GetAccessControl($p)
      } else { [IO.File]::GetAccessControl($p) }
      if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -in $allowed) {
        $ok = $true
        foreach ($entry in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
          if ($entry.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and $entry.IdentityReference.Value -notin $allowed) { $ok = $false; break }
        }
      }
    }
  } catch { $ok = $false }
  $results += $(if ($ok) { '1' } else { '0' })
}
[Console]::Out.WriteLine(($results -join ','))
exit 0
`;

/**
 * Combined Windows regular-file DACL verification + streaming SHA-256 digest in
 * one PowerShell invocation. Exits 1 immediately on unsafe ACL/reparse/directory
 * (fail-closed) and prints the 64-char lowercase SHA-256 hex on success.
 */
export const WINDOWS_ACL_AND_SHA256_PROBE = String.raw`
$ProgressPreference = 'SilentlyContinue'
$ErrorActionPreference = 'Stop'
$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__PATH_BASE64__'))
$attributes = [IO.File]::GetAttributes($p)
if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or ($attributes -band [IO.FileAttributes]::Directory) -ne 0) { exit 1 }
$acl = [IO.File]::GetAccessControl($p)
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$allowed = @($user, 'S-1-5-18', 'S-1-5-32-544')
if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $allowed) { exit 1 }
foreach ($entry in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
  if ($entry.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and $entry.IdentityReference.Value -notin $allowed) { exit 1 }
}
try {
  $sha = [Security.Cryptography.SHA256]::Create()
  $stream = [IO.File]::OpenRead($p)
  try {
    $bytes = $sha.ComputeHash($stream)
    [Console]::Out.WriteLine([BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant())
  } finally {
    $stream.Dispose()
    $sha.Dispose()
  }
} catch {
  [Console]::Out.WriteLine('CROSSNODE_SHA256_UNAVAILABLE')
}
exit 0
`;

/** Safe for either default Windows OpenSSH shell: all dynamic data is encoded. */
export function buildWindowsAclCommand(filename: string): string {
  const source = WINDOWS_ACL_PROBE.replace('__PATH_BASE64__', Buffer.from(filename, 'utf8').toString('base64'));
  return 'powershell.exe -NoProfile -NonInteractive -EncodedCommand ' + Buffer.from(source, 'utf16le').toString('base64');
}

/** Verify a Windows file's private DACL and compute its SHA-256 remotely in one step. */
export function buildWindowsAclAndSha256Command(filename: string): string {
  const source = WINDOWS_ACL_AND_SHA256_PROBE.replace('__PATH_BASE64__', Buffer.from(filename, 'utf8').toString('base64'));
  return 'powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ' + Buffer.from(source, 'utf16le').toString('base64');
}
