//! A single parent-owned ConPTY and Job Object. Shell bytes never become control messages.
use std::{ffi::OsStr, fs::File, io::{self, BufRead, Read, Write}, mem::{size_of, zeroed}, os::windows::{ffi::OsStrExt, io::FromRawHandle}, ptr::{null, null_mut}, sync::{Arc, Mutex}, thread};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use windows_sys::Win32::{Foundation::*, System::{Console::*, JobObjects::*, Pipes::CreatePipe, Threading::*}};

struct Handle(HANDLE);
impl Handle { fn raw(&self)->HANDLE { self.0 } }
unsafe impl Send for Handle {}
unsafe impl Sync for Handle {}
impl Drop for Handle { fn drop(&mut self) { unsafe { CloseHandle(self.0); } } }
struct Console(Mutex<Option<HPCON>>);
unsafe impl Send for Console {}
unsafe impl Sync for Console {}
impl Console { fn close(&self) { if let Some(h)=self.0.lock().unwrap().take(){unsafe{ClosePseudoConsole(h)}} } }
impl Drop for Console { fn drop(&mut self){self.close();} }
type Output=Arc<Mutex<io::Stdout>>;
fn emit(out:&Output,value:Value){let mut out=out.lock().unwrap();if serde_json::to_writer(&mut *out,&value).map_err(io::Error::other).and_then(|_|out.write_all(b"\n")).and_then(|_|out.flush()).is_err(){std::process::exit(125)}}
fn invalid()->io::Error{io::Error::from_raw_os_error(87)}
fn wide(value:&OsStr)->Vec<u16>{value.encode_wide().chain(Some(0)).collect()}
fn quote(value:&str)->Vec<u16>{let mut out=vec![34];let mut slashes=0;for c in value.encode_utf16(){if c==92{slashes+=1;continue;}out.extend(std::iter::repeat_n(92,if c==34{slashes*2+1}else{slashes}));slashes=0;out.push(c);}out.extend(std::iter::repeat_n(92,slashes*2));out.push(34);out}
fn pipe()->io::Result<(Handle,Handle)>{let(mut read,mut write)=(null_mut(),null_mut());if unsafe{CreatePipe(&mut read,&mut write,null(),0)}==0{return Err(io::Error::last_os_error())}Ok((Handle(read),Handle(write)))}
fn file(handle:Handle)->File{let result=unsafe{File::from_raw_handle(handle.0)};std::mem::forget(handle);result}
fn size(value:&Value)->io::Result<COORD>{let cols=value["cols"].as_u64().filter(|n|*n>0&&*n<=32767).ok_or_else(invalid)?;let rows=value["rows"].as_u64().filter(|n|*n>0&&*n<=32767).ok_or_else(invalid)?;Ok(COORD{X:cols as i16,Y:rows as i16})}
fn line(reader:&mut impl BufRead)->io::Result<Option<Value>>{let mut bytes=Vec::new();let n=reader.take(1_048_577).read_until(b'\n',&mut bytes)?;if n==0{return Ok(None)}if n>1_048_576||bytes.last()!=Some(&b'\n'){return Err(invalid())}serde_json::from_slice(&bytes).map(Some).map_err(io::Error::other)}

fn run(out:Output)->io::Result<()>{
 let stdin=io::stdin();let mut reader=stdin.lock();
 let init=line(&mut reader)?.ok_or_else(invalid)?;
 if init["type"]!="start"{return Err(invalid())}
 let executable=init["executable"].as_str().filter(|x|!x.contains('\0')&&std::path::Path::new(x).is_absolute()).ok_or_else(invalid)?;
 let cwd=init["cwd"].as_str().filter(|x|!x.contains('\0')&&std::path::Path::new(x).is_absolute()).ok_or_else(invalid)?;
 let args=init["args"].as_array().ok_or_else(invalid)?;
 let (pty_input,writer)=pipe()?;let(output_read,pty_output)=pipe()?;
 let mut hpc=0;
 let result=unsafe{CreatePseudoConsole(size(&init)?,pty_input.0,pty_output.0,0,&mut hpc)};
 if result<0{return Err(io::Error::from_raw_os_error(result))}
 let console=Arc::new(Console(Mutex::new(Some(hpc))));
 let output=out.clone();
 let output_thread=thread::spawn(move||{let mut reader=file(output_read);let mut bytes=[0u8;16384];while let Ok(n)=reader.read(&mut bytes){if n==0{break}emit(&output,json!({"type":"data","data":STANDARD.encode(&bytes[..n])}));}});
 let job=Arc::new(Handle(unsafe{CreateJobObjectW(null(),null())}));if job.0.is_null(){return Err(io::Error::last_os_error())}
 let mut limits:JOBOBJECT_EXTENDED_LIMIT_INFORMATION=unsafe{zeroed()};limits.BasicLimitInformation.LimitFlags=JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
 if unsafe{SetInformationJobObject(job.0,JobObjectExtendedLimitInformation,&limits as *const _ as *const _,size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32)}==0{return Err(io::Error::last_os_error())}
 let mut si:STARTUPINFOEXW=unsafe{zeroed()};si.StartupInfo.cb=size_of::<STARTUPINFOEXW>() as u32;
 // Never inherit the supervisor's JSON stdio. ConPTY supplies console handles.
 si.StartupInfo.dwFlags=STARTF_USESTDHANDLES;
 si.StartupInfo.hStdInput=INVALID_HANDLE_VALUE;si.StartupInfo.hStdOutput=INVALID_HANDLE_VALUE;si.StartupInfo.hStdError=INVALID_HANDLE_VALUE;
 let mut attr_size=0;unsafe{InitializeProcThreadAttributeList(null_mut(),2,0,&mut attr_size)};
 let mut attrs=vec![0usize;attr_size.div_ceil(size_of::<usize>())];si.lpAttributeList=attrs.as_mut_ptr().cast();
 if unsafe{InitializeProcThreadAttributeList(si.lpAttributeList,2,0,&mut attr_size)}==0{return Err(io::Error::last_os_error())}
 let jobs=[job.0];
 let attributes_ok=unsafe{UpdateProcThreadAttribute(si.lpAttributeList,0,PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize,hpc as *const _,size_of::<HPCON>(),null_mut(),null())}!=0
  &&unsafe{UpdateProcThreadAttribute(si.lpAttributeList,0,PROC_THREAD_ATTRIBUTE_JOB_LIST as usize,jobs.as_ptr().cast(),size_of_val(&jobs),null_mut(),null())}!=0;
 if !attributes_ok{let error=io::Error::last_os_error();unsafe{DeleteProcThreadAttributeList(si.lpAttributeList)};return Err(error)}
 let mut command=quote(executable);for arg in args{let value=arg.as_str().filter(|x|!x.contains('\0')).ok_or_else(invalid)?;command.push(32);command.extend(quote(value));}command.push(0);
 let exe=wide(OsStr::new(executable));let cwd=wide(OsStr::new(cwd));let mut pi:PROCESS_INFORMATION=unsafe{zeroed()};
 let created=unsafe{CreateProcessW(exe.as_ptr(),command.as_mut_ptr(),null(),null(),0,EXTENDED_STARTUPINFO_PRESENT|CREATE_SUSPENDED,null(),cwd.as_ptr(),&si.StartupInfo,&mut pi)};
 let error=io::Error::last_os_error();unsafe{DeleteProcThreadAttributeList(si.lpAttributeList)};if created==0{return Err(error)}
 drop(pty_input);drop(pty_output);
 let process=Handle(pi.hProcess);let primary=Handle(pi.hThread);
 emit(&out,json!({"type":"ready","pid":pi.dwProcessId}));
 if unsafe{ResumeThread(primary.0)}==u32::MAX{return Err(io::Error::last_os_error())}drop(primary);
 let monitor_job=job.clone();let monitor_console=console.clone();let monitor_out=out.clone();
 thread::spawn(move||{
  unsafe{WaitForSingleObject(process.raw(),INFINITE)};
  let mut code=125;unsafe{GetExitCodeProcess(process.raw(),&mut code);TerminateJobObject(monitor_job.0,0xC000013A)};
  monitor_console.close();let _=output_thread.join();emit(&monitor_out,json!({"type":"exit","code":code}));std::process::exit(0);
 });
 let mut writer=file(writer);
 loop {
  let message=match line(&mut reader){Ok(Some(value))=>value,_=>break};
  let id=message["id"].as_u64();
  let result=match message["type"].as_str(){
   Some("input")=>message["data"].as_str().ok_or_else(invalid).and_then(|data|STANDARD.decode(data).map_err(io::Error::other)).and_then(|bytes|writer.write_all(&bytes)),
   Some("resize")=>size(&message).and_then(|size|{let guard=console.0.lock().unwrap();let hpc=guard.as_ref().ok_or_else(invalid)?;let result=unsafe{ResizePseudoConsole(*hpc,size)};if result<0{Err(io::Error::from_raw_os_error(result))}else{Ok(())}}),
   Some("close")=>break,
   _=>Err(invalid()),
  };
  match result {Ok(())=>emit(&out,json!({"type":"ack","id":id})),Err(error)=>{emit(&out,json!({"type":"error","id":id,"code":"PTY_IO_ERROR","os_error":error.raw_os_error()}));break}}
 }
 unsafe{TerminateJobObject(job.0,0xC000013A)};
 Ok(())
}
pub fn main(){let out=Arc::new(Mutex::new(io::stdout()));if let Err(error)=run(out.clone()){emit(&out,json!({"type":"error","code":"PTY_START_FAILED","os_error":error.raw_os_error()}));std::process::exit(125);} // The owned job closes even if stdin ends unexpectedly.
 thread::sleep(std::time::Duration::from_millis(2000));std::process::exit(0);
}
