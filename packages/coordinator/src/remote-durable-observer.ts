/** Publish the lease-bound tool address and enter the existing --observe
 * entry point in one execution-user Node process. The address is loopback-only;
 * the lease capability stays in the private bootstrap, never argv or stdin.
 * Keeping stdin untouched preserves old readers' EOF detach semantics. */
export const remoteDurableObserverScript=String.raw`
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const q=JSON.parse(Buffer.from(process.argv[1],'base64').toString()),root=q.runtime_directory;
const fail=error=>{
 const known=['Invalid durable directory','Invalid durable bootstrap','Durable owner changed','Invalid observer endpoint','Invalid observer cursor'];
 const reason=known.includes(error?.message)?error.message:'Observer endpoint preparation failed';
 process.stderr.write('Error: '+reason+'\n');process.exitCode=1;
};
try{
 if(!Number.isSafeInteger(q.seq)||q.seq<0||!Number.isSafeInteger(q.offset)||q.offset<0||(q.seq===0)!==(q.offset===0))throw Error('Invalid observer cursor');
 if(typeof q.endpoint!=='string'||!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(q.endpoint)||Number(q.endpoint.split(':').at(-1))>65535)throw Error('Invalid observer endpoint');
 const directory=fs.lstatSync(root);if(!directory.isDirectory()||directory.isSymbolicLink()||(directory.mode&0o077)||directory.uid!==process.getuid())throw Error('Invalid durable directory');
 const file=path.join(root,'runtime-bootstrap.json'),stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>16384||(stat.mode&0o077)||stat.uid!==process.getuid())throw Error('Invalid durable bootstrap');
 const b=JSON.parse(fs.readFileSync(file,'utf8'));
 if(b.durable!==true||b.parent_stdin!==false||b.protocol_version!==3||b.runtime_directory!==root||typeof b.control_lease!=='string'||crypto.createHash('sha256').update(b.control_lease).digest('hex')!==q.lease_sha256)throw Error('Durable owner changed');
 const destination=path.join(root,'runtime-endpoint-'+q.lease_sha256.slice(0,32)+'.json'),temporary=destination+'.'+crypto.randomBytes(12).toString('hex')+'.tmp';
 const fd=fs.openSync(temporary,'wx',0o600);
 try{
  try{fs.writeFileSync(fd,JSON.stringify({endpoint:q.endpoint}));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  fs.renameSync(temporary,destination);
 }finally{try{fs.unlinkSync(temporary);}catch(error){if(error.code!=='ENOENT')throw error;}}
 process.stdout.write(JSON.stringify({durable_observer_bound:1,lease_sha256:q.lease_sha256})+'\n');
 process.argv=[process.execPath,q.runner,'--observe',file,q.lease_sha256,String(q.seq),String(q.offset)];
 import(require('url').pathToFileURL(q.runner).href).catch(()=>{process.stderr.write('Error: Durable observer reader failed\n');process.exitCode=1;});
}catch(error){fail(error);}
`;
