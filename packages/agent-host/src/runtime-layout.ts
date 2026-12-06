/** Remote POSIX spelling is part of saved node/session identity. Derive only
 * the location for new runtimes; never normalize or replace the install root. */
export function executionRuntimeRoot(root:string,executionUser:string):string{
  if(!/^[a-zA-Z_][a-zA-Z0-9_-]{0,50}$/.test(executionUser))throw new Error('Invalid execution user.');
  return root+'/runtime-'+executionUser;
}
