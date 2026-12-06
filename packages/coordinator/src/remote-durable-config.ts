/** Small control configuration is delivered through SSH stdin, never process
 * arguments. Running as the execution user avoids SFTP/chown/rename round trips.
 * Only these two lease-bound files are eligible; turn commands keep their
 * existing publication-unknown handling. */
export const remoteDurableConfigPublication = String.raw`
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const q=JSON.parse(Buffer.from(process.argv[1],'base64').toString()),root=q.runtime_directory;
const dir=fs.lstatSync(root);if(!dir.isDirectory()||dir.isSymbolicLink()||(dir.mode&0o077)||dir.uid!==process.getuid())throw Error('Invalid durable directory');
const input=fs.readFileSync(0,'utf8');if(Buffer.byteLength(input)>32768)throw Error('Invalid durable configuration');
const {name,value}=JSON.parse(input),endpoint='runtime-endpoint-'+q.lease_sha256.slice(0,32)+'.json';
if(name==='runtime-bootstrap.json'){
 if(value?.protocol_version!==3||value.durable!==true||value.parent_stdin!==false||value.runtime_directory!==root||typeof value.control_lease!=='string'||crypto.createHash('sha256').update(value.control_lease).digest('hex')!==q.lease_sha256)throw Error('Invalid durable bootstrap');
}else if(name===endpoint){
 if(typeof value?.endpoint!=='string'||!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(value.endpoint)||Number(value.endpoint.split(':').at(-1))>65535)throw Error('Invalid durable configuration');
}else throw Error('Invalid durable configuration');
const destination=path.join(root,name),temporary=destination+'.'+crypto.randomBytes(12).toString('hex')+'.tmp';
const fd=fs.openSync(temporary,'wx',0o600);
try{
 try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 fs.renameSync(temporary,destination);
}finally{try{fs.unlinkSync(temporary);}catch(e){if(e.code!=='ENOENT')throw e;}}
`;
export const remoteDurableConfigScript=remoteDurableConfigPublication+'\nconsole.log(JSON.stringify({published:true}));';
