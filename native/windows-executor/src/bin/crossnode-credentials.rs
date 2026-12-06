//! A single bounded DPAPI operation. Secrets never enter argv, environment or logs.
//! Request: CND1, mode:u8 (1 protect/2 unprotect), data_len:u32le,
//! entropy_len:u32le, data, entropy, EOF. Response: CNR1, len:u32le, data.
use std::{io::{self, Read, Write}, ptr::{null, null_mut}, sync::atomic::{compiler_fence, Ordering}};
use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB}};

const LIMIT: usize = 65_536;
fn wipe(bytes: &mut [u8]) {
    for byte in bytes { unsafe { std::ptr::write_volatile(byte, 0) }; }
    compiler_fence(Ordering::SeqCst);
}
struct Secret(Vec<u8>);
impl Drop for Secret { fn drop(&mut self) { wipe(&mut self.0); } }
struct ProtectedOutput(CRYPT_INTEGER_BLOB);
impl Drop for ProtectedOutput {
    fn drop(&mut self) {
        if !self.0.pbData.is_null() {
            unsafe {
                wipe(std::slice::from_raw_parts_mut(self.0.pbData, self.0.cbData as usize));
                LocalFree(self.0.pbData.cast());
            }
        }
    }
}
fn invalid() -> io::Error { io::Error::from_raw_os_error(87) }
fn run() -> io::Result<()> {
    if std::env::args_os().skip(1).collect::<Vec<_>>() != [std::ffi::OsString::from("--dpapi-v1")] { return Err(invalid()); }
    let mut input = io::stdin().lock();
    let mut header = [0u8; 13];
    input.read_exact(&mut header)?;
    if &header[..4] != b"CND1" || ![1, 2].contains(&header[4]) { return Err(invalid()); }
    let data_len = u32::from_le_bytes(header[5..9].try_into().unwrap()) as usize;
    let entropy_len = u32::from_le_bytes(header[9..13].try_into().unwrap()) as usize;
    if data_len == 0 || data_len > LIMIT || entropy_len > 1024 { return Err(invalid()); }
    let mut data = Secret(vec![0; data_len]);
    let mut entropy = Secret(vec![0; entropy_len]);
    input.read_exact(&mut data.0)?;
    input.read_exact(&mut entropy.0)?;
    let mut extra = [0u8; 1];
    let extra_len = input.read(&mut extra)?;
    wipe(&mut extra);
    if extra_len != 0 { return Err(invalid()); }
    let data_blob = CRYPT_INTEGER_BLOB { cbData: data_len as u32, pbData: data.0.as_mut_ptr() };
    let entropy_blob = CRYPT_INTEGER_BLOB { cbData: entropy_len as u32, pbData: entropy.0.as_mut_ptr() };
    let mut output = ProtectedOutput(CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() });
    // Omitting CRYPTPROTECT_LOCAL_MACHINE preserves CurrentUser scope and the
    // same entropy contract as .NET ProtectedData. Interactive UI is forbidden.
    let ok = unsafe {
        if header[4] == 1 {
            CryptProtectData(&data_blob, null(), &entropy_blob, null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output.0)
        } else {
            CryptUnprotectData(&data_blob, null_mut(), &entropy_blob, null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output.0)
        }
    };
    if ok == 0 { return Err(io::Error::last_os_error()); }
    if output.0.pbData.is_null() || output.0.cbData == 0 || output.0.cbData as usize > LIMIT { return Err(invalid()); }
    let mut stdout = io::stdout().lock();
    stdout.write_all(b"CNR1")?;
    stdout.write_all(&output.0.cbData.to_le_bytes())?;
    stdout.write_all(unsafe { std::slice::from_raw_parts(output.0.pbData, output.0.cbData as usize) })?;
    stdout.flush()
}
fn main() {
    if run().is_err() {
        // Do not render OS error text or request content in a credential path.
        std::process::exit(2);
    }
}
