import path from 'node:path';
import { remoteCommand, type NodeConfig } from './nodes.ts';
import { buildWindowsAclCommand } from './windows-acl.ts';

/** Check an already-private root before creating a direct child, then check the child ACL. */
export function windowsSessionDirectoryCommands(config: NodeConfig, directory: string, mode: 'create' | 'ensure' | 'existing') {
  const root = path.win32.resolve(config.remote_root), child = path.win32.resolve(directory);
  if (!/^[A-Za-z]:[\\/]/.test(config.remote_root) || path.win32.dirname(child).toLowerCase() !== root.toLowerCase())
    throw new Error('Windows session directory must be a direct child of its private root');
  const script = `const fs=require('node:fs'),path=require('node:path');` +
    `const root=${JSON.stringify(root)},dir=${JSON.stringify(child)};` +
    `const check=p=>{const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink()||path.resolve(fs.realpathSync(p)).toLowerCase()!==path.resolve(p).toLowerCase())throw Error('Unsafe Windows runtime directory')};` +
    `check(root);if(${JSON.stringify(mode)}!=='existing'){try{fs.mkdirSync(dir)}catch(e){if(${JSON.stringify(mode)}!=='ensure'||e.code!=='EEXIST')throw e}}check(dir);`;
  return [buildWindowsAclCommand(root), remoteCommand(config, ['-e', script]), buildWindowsAclCommand(child)];
}
