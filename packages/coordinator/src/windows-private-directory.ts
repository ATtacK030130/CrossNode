import { WINDOWS_ACL_PROBE } from './windows-acl.ts';
import { windowsPowerShell } from './nodes.ts';
import { gzipSync } from 'node:zlib';

/** Create exactly one protected child; an existing directory is never re-ACL'd. */
export function windowsPrivateDirectoryCommand(directory: string, options: { initializeExistingEmpty?: boolean } = {}): string {
  if (!/^[A-Za-z]:\/[^\\:*?"<>|\x00-\x1f]+$/.test(directory) ||
      directory.split('/').slice(1).some(part => !part || part === '.' || part === '..' || /[ .]$/.test(part)))
    throw Error('Invalid Windows private directory path');
  const encoded = Buffer.from(directory, 'utf8').toString('base64');
  const setup = String.raw`
$ErrorActionPreference = 'Stop'
$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__PATH_BASE64__'))
$parent = [IO.Path]::GetDirectoryName($p)
if (-not $parent -or -not [IO.Directory]::Exists($parent)) { throw 'Parent directory unavailable' }
for ($item = $parent; $item; ) {
  $attr = [IO.File]::GetAttributes($item)
  if (($attr -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Reparse point in directory path' }
  $next = [IO.Directory]::GetParent($item)
  if ($null -eq $next) { break }; $item = $next.FullName
}
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().User
$trusted = @($owner.Value, 'S-1-5-18', 'S-1-5-32-544')
$parentAcl = [IO.Directory]::GetAccessControl($parent)
if ($parentAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted) { throw 'Untrusted parent owner' }
$write = [Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership
foreach ($rule in $parentAcl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
  if ($rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and $rule.IdentityReference.Value -notin $trusted -and ($rule.FileSystemRights -band $write) -ne 0) { throw 'Untrusted parent write access' }
}
if ([IO.File]::Exists($p)) { throw 'Directory path is a file' }
if (__INIT_EXISTING__ -and -not [IO.Directory]::Exists($p)) { throw 'Created directory is missing' }
if (__INIT_EXISTING__ -or -not [IO.Directory]::Exists($p)) {
  if (__INIT_EXISTING__) {
    $createdAttrs = [IO.File]::GetAttributes($p)
    if (($createdAttrs -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Created directory is a reparse point' }
    if ([IO.Directory]::EnumerateFileSystemEntries($p).GetEnumerator().MoveNext()) { throw 'Created directory is not empty' }
  }
  $acl = New-Object Security.AccessControl.DirectorySecurity
  $acl.SetAccessRuleProtection($true, $false)
  $inherit = [Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
  foreach ($sid in $trusted | Select-Object -Unique) {
    $identity = New-Object Security.Principal.SecurityIdentifier($sid)
    $entry = New-Object Security.AccessControl.FileSystemAccessRule($identity, [Security.AccessControl.FileSystemRights]::FullControl, $inherit, [Security.AccessControl.PropagationFlags]::None, [Security.AccessControl.AccessControlType]::Allow)
    $acl.AddAccessRule($entry)
  }
  if (__INIT_EXISTING__) { [IO.Directory]::SetAccessControl($p, $acl) }
  else { [IO.Directory]::CreateDirectory($p, $acl) | Out-Null }
}
`;
  // Windows OpenSSH may use cmd.exe, whose complete command line is limited
  // to 8191 characters. Encode the bounded script once as compressed data.
  const payload = gzipSync(Buffer.from((setup + WINDOWS_ACL_PROBE).replaceAll('__PATH_BASE64__', encoded)
    .replaceAll('__INIT_EXISTING__', options.initializeExistingEmpty ? '$true' : '$false'))).toString('base64');
  const bootstrap = `$m=New-Object IO.MemoryStream(,[Convert]::FromBase64String('${payload}'));$z=New-Object IO.Compression.GZipStream($m,[IO.Compression.CompressionMode]::Decompress);$r=New-Object IO.StreamReader($z,[Text.Encoding]::UTF8);Invoke-Expression $r.ReadToEnd()`;
  const command = windowsPowerShell(bootstrap);
  if (command.length > 8000) throw Error('Windows private directory command is too long');
  return command;
}
