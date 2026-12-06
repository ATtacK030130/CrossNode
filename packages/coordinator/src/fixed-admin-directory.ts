import path from 'node:path';
import {shellQuote,nodeRuntimeHash,type Nodes,type NodeConfig} from './nodes.ts';
import {CrossnodeError} from '../../contracts/src/error.ts';
import {onboardingCommand} from './onboarding-remote.ts';

/** A fixed system shell is the only program run with the SSH login privilege.
 * Never insert a configured Node executable or runtime bundle into this step. */
export const fixedAdminDirectoryScript=String.raw`
set -efu
export LC_ALL=C
script=$1; base=$2; child=$3; login=$4; user=$5
fail(){ printf '%s\n' "$1" >&2; exit 1; }
actual=$(/usr/bin/id -un) || fail RUNTIME_LAYOUT_LOGIN_MISMATCH
[ "$actual" = "$login" ] || fail RUNTIME_LAYOUT_LOGIN_MISMATCH
current_uid=$(/usr/bin/id -u) || fail RUNTIME_LAYOUT_LOGIN_MISMATCH
account=$(/usr/bin/getent passwd "$user") || fail RUNTIME_LAYOUT_ACCOUNT_INVALID
case "$account" in *'
'*) fail RUNTIME_LAYOUT_ACCOUNT_INVALID;; esac
IFS=: read -r account_name password uid gid gecos home account_shell <<EOF
$account
EOF
[ "$account_name" = "$user" ] || fail RUNTIME_LAYOUT_ACCOUNT_INVALID
case "$uid:$gid" in *[!0-9:]*|:*|*:) fail RUNTIME_LAYOUT_ACCOUNT_INVALID;; esac
[ "$uid" != 0 ] || [ "$user" = root ] || fail RUNTIME_LAYOUT_EXECUTION_MISMATCH
case "$child" in runtime-bundles|"runtime-$user") ;; *) fail RUNTIME_LAYOUT_BASE_UNSAFE;; esac
if [ "$login" != "$user" ]; then
 [ "$login" = root ] && [ "$current_uid" = 0 ] || fail RUNTIME_LAYOUT_ROOT_REQUIRED
else
 [ "$current_uid" = "$uid" ] || fail RUNTIME_LAYOUT_LOGIN_MISMATCH
fi
# The fd pins the checked base even if a writable ancestor is renamed later.
[ ! -L "$base" ] && [ -d "$base" ] || fail RUNTIME_LAYOUT_BASE_UNSAFE
exec 9< "$base" || fail RUNTIME_LAYOUT_BASE_UNSAFE
[ "$(/usr/bin/readlink /proc/self/fd/9)" = "$base" ] || fail RUNTIME_LAYOUT_BASE_UNSAFE
base_info=$(/usr/bin/stat -Lc '%F:%u:%g:%a' /proc/self/fd/9) || fail RUNTIME_LAYOUT_BASE_UNSAFE
IFS=: read -r kind base_uid base_gid mode <<EOF
$base_info
EOF
[ "$kind" = directory ] || fail RUNTIME_LAYOUT_BASE_UNSAFE
case "$mode" in ''|*[!0-7]*) fail RUNTIME_LAYOUT_BASE_UNSAFE;; esac
[ "$((0$mode & 0022))" = 0 ] || fail RUNTIME_LAYOUT_BASE_UNSAFE
[ "$base_uid" = 0 ] || [ "$base_uid" = "$uid" ] || fail RUNTIME_LAYOUT_BASE_UNSAFE
if [ "$base_uid" = "$uid" ] && [ "$current_uid" != "$uid" ]; then
 # A user-writable parent is never a privileged chown target. Reopen it only
 # after dropping privileges; the identical checks still apply there.
 exec /usr/sbin/runuser -u "$user" -- /bin/sh -c "$script" crossnode-private-directory "$script" "$base" "$child" "$user" "$user"
fi
target=/proc/self/fd/9/$child
created=0
if [ ! -e "$target" ] && [ ! -L "$target" ]; then
 [ "$base_uid" = "$uid" ] || [ "$current_uid" = 0 ] || fail RUNTIME_LAYOUT_ROOT_REQUIRED
 if /usr/bin/mkdir -m 700 -- "$target" 2>/dev/null; then created=1;
 else [ -d "$target" ] || fail RUNTIME_LAYOUT_PREPARATION_FAILED; fi
fi
[ ! -L "$target" ] && [ -d "$target" ] || fail RUNTIME_LAYOUT_OWNER_MISMATCH
exec 8< "$target" || fail RUNTIME_LAYOUT_OWNER_MISMATCH
if [ "$created" = 1 ] && [ "$current_uid" = 0 ]; then
 # Root reaches this branch only through a root-owned, non-writable parent.
 # Ownership applies to the held inode, never a later path replacement.
 /usr/bin/chown --dereference -- "$uid:$gid" /proc/self/fd/8 || fail RUNTIME_LAYOUT_PREPARATION_FAILED
 /usr/bin/chmod 700 -- /proc/self/fd/8 || fail RUNTIME_LAYOUT_PREPARATION_FAILED
fi
child_info=$(/usr/bin/stat -Lc '%F:%u:%g:%a:%d:%i' /proc/self/fd/8) || fail RUNTIME_LAYOUT_OWNER_MISMATCH
IFS=: read -r kind child_uid child_gid child_mode device inode <<EOF
$child_info
EOF
# A 0700 directory grants its group no access. Preserve legacy private dirs
# owned by the execution UID even when their historical group differs.
[ "$kind" = directory ] && [ "$child_uid" = "$uid" ] && [ "$child_mode" = 700 ] || fail RUNTIME_LAYOUT_OWNER_MISMATCH
[ ! -L "$target" ] || fail RUNTIME_LAYOUT_OWNER_MISMATCH
[ "$(/usr/bin/stat -Lc '%d:%i' "$target")" = "$device:$inode" ] || fail RUNTIME_LAYOUT_OWNER_MISMATCH
`;

export function fixedAdminDirectoryCommand(config:Pick<NodeConfig,'remote_root'|'username'|'execution_user'>,child:string):string{
  const user=config.execution_user??config.username,base=path.posix.normalize(config.remote_root);
  if(!/^[A-Za-z_][A-Za-z0-9_-]{0,50}$/.test(user)||!/^[A-Za-z_][A-Za-z0-9_-]{0,50}$/.test(config.username)||
    !path.posix.isAbsolute(base)||config.remote_root.split('/').includes('..')||![`runtime-${user}`,'runtime-bundles'].includes(child))throw new Error('Invalid private runtime directory.');
  return ['/bin/sh','-c',fixedAdminDirectoryScript,'crossnode-private-directory',fixedAdminDirectoryScript,base,child,config.username,user].map(shellQuote).join(' ');
}

type DirectoryFlight={abort:AbortController;promise:Promise<void>;users:number};
const preparations=new WeakMap<Nodes,Map<string,DirectoryFlight>>();
/** Collapse concurrent first preparations on this Host. No success cache or
 * cloud lock is retained: later calls still check the existing private child. */
export async function ensureFixedAdminDirectory(options:{nodes:Nodes;nodeId:string;configuration?:NodeConfig;child:string;signal:AbortSignal}):Promise<void>{
  const cancelled=()=>new CrossnodeError('CANCELLED','Private directory preparation was cancelled.');
  if(options.signal.aborted)throw cancelled();
  const config=options.configuration??options.nodes.config(options.nodeId),binding=nodeRuntimeHash(config);
  const assertCurrent=()=>{if(nodeRuntimeHash(options.nodes.config(options.nodeId))!==binding)
    throw new CrossnodeError('NODE_CONFIG_CHANGED','Private directory preparation belongs to an older node configuration.');};
  assertCurrent();const command=fixedAdminDirectoryCommand(config,options.child);
  let pool=preparations.get(options.nodes);if(!pool){pool=new Map();preparations.set(options.nodes,pool);}
  const key=JSON.stringify([options.nodeId,binding,options.child]);
  let task=pool.get(key);
  if(!task){
    const entry:DirectoryFlight={abort:new AbortController(),users:0,promise:undefined as any};
    entry.promise=Promise.resolve().then(async()=>{
      assertCurrent();entry.abort.signal.throwIfAborted();
      await onboardingCommand(options.nodes,options.nodeId,command,entry.abort.signal,15000,8192);
      assertCurrent();entry.abort.signal.throwIfAborted();
    });
    pool.set(key,entry);task=entry;
    void entry.promise.finally(()=>{if(pool!.get(key)===entry)pool!.delete(key);}).catch(()=>{});
  }
  const shared=task;shared.users++;
  return new Promise((resolve,reject)=>{
    let done=false;
    const finish=(error?:unknown)=>{if(done)return;done=true;options.signal.removeEventListener('abort',abort);
      if(--shared.users===0){shared.abort.abort();if(pool!.get(key)===shared)pool!.delete(key);}error?reject(error):resolve();};
    const abort=()=>finish(cancelled());options.signal.addEventListener('abort',abort,{once:true});if(options.signal.aborted)abort();
    void shared.promise.then(()=>finish(),error=>finish(error));
  });
}
