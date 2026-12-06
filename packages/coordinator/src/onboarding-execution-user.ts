import { fail } from '../../contracts/src/index.ts';
import { shellQuote } from './nodes.ts';

export function onboardingExecutionUser(login: string, selected?: string, existing?: string, windows = false) {
  if (windows) return selected;
  const user = selected ?? existing ?? (login === 'root' ? 'crossnode' : login);
  if (user === 'root' && existing !== 'root')
    fail('EXECUTION_USER_ROOT', 'New Linux nodes require a non-root execution user. Keep root for SSH and use crossnode.');
  return user === login && selected === undefined ? undefined : user;
}

/** No mutation during inspection. Creation is called only by the confirmed prepare action. */
export function executionUserScript(user: string, create = false, requireMissing = false) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_-]{0,50}$/.test(user) || user === 'root')
    fail('EXECUTION_USER_ROOT', 'Choose a non-root execution user.');
  return `set -eu
# crossnode-execution-user
user=${shellQuote(user)}
home=${shellQuote('/home/' + user)}
entry=$(getent passwd "$user" || true)
${create&&requireMissing?'[ -z "$entry" ] || exit 1':''}
if [ -z "$entry" ]; then
  ${create ? `[ "$(id -u)" = 0 ] || exit 1
  [ ! -e "$home" ] && [ ! -L "$home" ] || exit 1
  useradd --create-home --user-group --home-dir "$home" --shell /bin/bash "$user"
  chmod 700 -- "$home"
  entry=$(getent passwd "$user")` : `printf 'CROSSNODE_USER_MISSING\n'; exit 0`}
fi
uid=$(printf '%s' "$entry" | cut -d: -f3)
actual_home=$(printf '%s' "$entry" | cut -d: -f6)
[ "$uid" -gt 0 ] && [ "$actual_home" = "$home" ] || exit 1
[ -d "$home" ] && [ ! -L "$home" ] && [ "$(stat -c %u -- "$home")" = "$uid" ] || exit 1
for group in $(id -nG "$user"); do
  case "$group" in root|sudo|wheel|admin) exit 1;; esac
done
printf 'CROSSNODE_USER_READY\n'`;
}

export interface ExecutionUser {
  username:string;uid:number;home:string;shell:string;kind:'regular'|'root'|'system';selectable:boolean;reason?:string;
}
/** Enumerate public passwd fields only. Password/shadow material never leaves the server. */
export const executionUsersScript=String.raw`set -eu
# crossnode-execution-users
minimum=$(awk '$1=="UID_MIN" {print $2; exit}' /etc/login.defs 2>/dev/null || true)
case "$minimum" in ''|*[!0-9]*) minimum=1000;; esac
printf 'uid_min\t%s\n' "$minimum"
if command -v getent >/dev/null 2>&1; then getent passwd; else cat /etc/passwd; fi |
awk -F: '{printf "user\t%s\t%s\t%s\t%s\n",$1,$3,$6,$7}'
`;
export function parseExecutionUsers(output:string,login:string):ExecutionUser[] {
  const rows=output.split(/\r?\n/).filter(Boolean),first=rows.shift()?.split('\t');
  if(first?.[0]!=='uid_min'||!/^\d+$/.test(first[1]??''))fail('INVALID_REMOTE_INSPECTION','The server did not return its execution users.');
  const minimum=Number(first[1]),seen=new Set<string>(),users:ExecutionUser[]=[];
  for(const line of rows){
    const fields=line.split('\t');
    if(fields.length!==5||fields[0]!=='user'||!fields[1]||!/^\d+$/.test(fields[2])||fields.slice(1).some(value=>/[\x00-\x1f\x7f]/.test(value)))
      fail('INVALID_REMOTE_INSPECTION','The server returned an invalid user record.');
    const [,username,uidText,home,shell]=fields,uid=Number(uidText);
    if(seen.has(username)||!Number.isSafeInteger(uid))fail('INVALID_REMOTE_INSPECTION','The server returned duplicate or invalid user identities.');
    seen.add(username);
    const validName=/^[a-zA-Z_][a-zA-Z0-9_-]{0,50}$/.test(username);
    const validHome=/^\/[a-zA-Z0-9_./-]+$/.test(home)&&!home.split('/').includes('..')&&home!=='/';
    const reason=!validName?'UNSUPPORTED_ACCOUNT_NAME':!validHome?'UNSUPPORTED_REMOTE_HOME':login!=='root'&&username!==login?'SSH_USER_SWITCH_UNAVAILABLE':undefined;
    users.push({username,uid,home,shell,kind:uid===0?'root':uid<minimum||/(?:nologin|false|sync|shutdown|halt)$/.test(shell)?'system':'regular',selectable:!reason,...(reason?{reason}:{})});
  }
  if(!users.some(user=>user.username===login))fail('INVALID_REMOTE_INSPECTION','The SSH login user was absent from the server account list.');
  return users;
}
