// Native Windows system helper replacing repeated PowerShell 5.1 + WMI hot-path spawns (<5ms).
// Subcommands:
//   boot-info                   -> JSON { boot, machine, drives }
//   fixed-drives                -> JSON [{ DeviceID, FileSystem, Size, FreeSpace }]
//   preview-listeners <port>    -> JSON { listeners, processes }
//   process-identity <pid>      -> JSON { alive, pid, user_sid, start_ticks, created_at, executable }
//   acl-check <path...>         -> exit 0 if all paths are non-reparse private ACLs, else 1
//   ensure-private-dir <path>   -> create private dir if absent and verify ACL, exit 0/1
use std::{
    ffi::OsStr,
    fs,
    io::{self, Write},
    mem::{size_of, zeroed},
    net::{Ipv4Addr, Ipv6Addr},
    os::windows::ffi::OsStrExt,
    path::Path,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::*,
    NetworkManagement::IpHelper::*,
    Networking::WinSock::{AF_INET, AF_INET6},
    Security::{Authorization::*, *},
    Storage::FileSystem::*,
    System::{
        Diagnostics::ToolHelp::*,
        Registry::*,
        SystemInformation::GetSystemTimeAsFileTime,
        Threading::*,
    },
};

const FILETIME_UNIX_EPOCH_DIFF_100NS: u64 = 116_444_736_000_000_000;
const DRIVE_FIXED_TYPE: u32 = 3;

#[repr(C)]
struct SystemTimeOfDayInformation {
    boot_time: i64,
    current_time: i64,
    time_zone_bias: i64,
    time_zone_id: u32,
    reserved: u32,
    boot_time_bias: u64,
    sleep_time_bias: u64,
}

#[link(name = "ntdll")]
unsafe extern "system" {
    fn NtQuerySystemInformation(
        system_information_class: u32,
        system_information: *mut core::ffi::c_void,
        system_information_length: u32,
        return_length: *mut u32,
    ) -> i32;
}

struct Handle(HANDLE);
impl Drop for Handle {
    fn drop(&mut self) {
        if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}

struct LocalPtr(*mut core::ffi::c_void);
impl Drop for LocalPtr {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                LocalFree(self.0);
            }
        }
    }
}

fn wide(value: &OsStr) -> Vec<u16> {
    value.encode_wide().chain(Some(0)).collect()
}

fn wide_str(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(Some(0)).collect()
}

fn json_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 2);
    out.push('"');
    for ch in input.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn filetime_to_u64(ft: FILETIME) -> u64 {
    ((ft.dwHighDateTime as u64) << 32) | (ft.dwLowDateTime as u64)
}

/// Convert Windows FILETIME (100ns ticks since 1601-01-01 UTC) to exact ISO-8601 UTC string.
fn filetime_ticks_to_iso(ticks: u64) -> Option<String> {
    if ticks < FILETIME_UNIX_EPOCH_DIFF_100NS {
        return None;
    }
    let unix_100ns = ticks - FILETIME_UNIX_EPOCH_DIFF_100NS;
    let total_secs = unix_100ns / 10_000_000;
    let subsec_100ns = unix_100ns % 10_000_000;
    let days = (total_secs / 86_400) as i64;
    let secs_of_day = total_secs % 86_400;
    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    let second = secs_of_day % 60;

    // Howard Hinnant civil-from-days algorithm (UTC Gregorian calendar).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let mut year = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    if month <= 2 {
        year += 1;
    }
    Some(format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:07}Z",
        year, month, day, hour, minute, second, subsec_100ns
    ))
}

unsafe fn sid_to_string(sid: PSID) -> Option<String> {
    if sid.is_null() {
        return None;
    }
    let mut raw: *mut u16 = null_mut();
    if unsafe { ConvertSidToStringSidW(sid, &mut raw) } == 0 || raw.is_null() {
        return None;
    }
    let _guard = LocalPtr(raw.cast());
    let mut len = 0usize;
    unsafe {
        while *raw.add(len) != 0 {
            len += 1;
        }
        Some(String::from_utf16_lossy(std::slice::from_raw_parts(raw, len)))
    }
}

unsafe fn token_user_sid_string(token: HANDLE) -> Option<String> {
    let mut len: u32 = 0;
    unsafe {
        GetTokenInformation(token, TokenUser, null_mut(), 0, &mut len);
    }
    if len == 0 {
        return None;
    }
    let mut buf = vec![0u8; len as usize];
    if unsafe { GetTokenInformation(token, TokenUser, buf.as_mut_ptr().cast(), len, &mut len) } == 0
    {
        return None;
    }
    let user = unsafe { &*(buf.as_ptr() as *const TOKEN_USER) };
    unsafe { sid_to_string(user.User.Sid) }
}

unsafe fn current_user_sid_string() -> io::Result<String> {
    let mut tok: HANDLE = null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut tok) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let tok = Handle(tok);
    unsafe { token_user_sid_string(tok.0) }
        .ok_or_else(|| io::Error::from_raw_os_error(ERROR_INVALID_DATA as i32))
}

fn read_machine_guid() -> io::Result<String> {
    let subkey = wide_str("SOFTWARE\\Microsoft\\Cryptography");
    let value = wide_str("MachineGuid");
    let mut bytes: u32 = 0;
    let status = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            subkey.as_ptr(),
            value.as_ptr(),
            RRF_RT_REG_SZ,
            null_mut(),
            null_mut(),
            &mut bytes,
        )
    };
    if status != ERROR_SUCCESS || bytes < 2 || bytes > 512 {
        return Err(io::Error::from_raw_os_error(status as i32));
    }
    let mut buf = vec![0u16; (bytes as usize).div_ceil(2)];
    let status2 = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            subkey.as_ptr(),
            value.as_ptr(),
            RRF_RT_REG_SZ,
            null_mut(),
            buf.as_mut_ptr().cast(),
            &mut bytes,
        )
    };
    if status2 != ERROR_SUCCESS {
        return Err(io::Error::from_raw_os_error(status2 as i32));
    }
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    Ok(String::from_utf16_lossy(&buf[..end]).trim().to_string())
}

fn query_exact_boot_iso() -> io::Result<String> {
    let mut info: SystemTimeOfDayInformation = unsafe { zeroed() };
    let status = unsafe {
        NtQuerySystemInformation(
            3, // SystemTimeOfDayInformation
            &mut info as *mut _ as *mut _,
            size_of::<SystemTimeOfDayInformation>() as u32,
            null_mut(),
        )
    };
    if status == 0 && info.boot_time > 0 {
        if let Some(iso) = filetime_ticks_to_iso(info.boot_time as u64) {
            return Ok(iso);
        }
    }
    // Fallback if NtQuerySystemInformation ever declines.
    let mut now_ft: FILETIME = unsafe { zeroed() };
    unsafe { GetSystemTimeAsFileTime(&mut now_ft) };
    let now_ticks = filetime_to_u64(now_ft);
    filetime_ticks_to_iso(now_ticks)
        .ok_or_else(|| io::Error::from_raw_os_error(ERROR_INVALID_DATA as i32))
}

fn cmd_boot_info() -> io::Result<()> {
    let boot = query_exact_boot_iso()?;
    let machine = read_machine_guid()?;
    let mask = unsafe { GetLogicalDrives() };
    let mut drives = Vec::new();
    for i in 0..26u32 {
        if (mask & (1 << i)) == 0 {
            continue;
        }
        let letter = (b'A' + (i as u8)) as char;
        let root = format!("{}:\\", letter);
        let wroot = wide_str(&root);
        let dtype = unsafe { GetDriveTypeW(wroot.as_ptr()) };
        drives.push(format!(
            "{{\"DeviceID\":\"{}:\u{0000}\",\"DriveType\":{}}}",
            letter, dtype
        ).replace('\u{0000}', ""));
    }
    println!(
        "{{\"boot\":{},\"machine\":{},\"drives\":[{}]}}",
        json_escape(&boot),
        json_escape(&machine),
        drives.join(",")
    );
    Ok(())
}

fn cmd_fixed_drives() -> io::Result<()> {
    let mask = unsafe { GetLogicalDrives() };
    let mut items = Vec::new();
    for i in 0..26u32 {
        if (mask & (1 << i)) == 0 {
            continue;
        }
        let letter = (b'A' + (i as u8)) as char;
        let root = format!("{}:\\", letter);
        let wroot = wide_str(&root);
        if unsafe { GetDriveTypeW(wroot.as_ptr()) } != DRIVE_FIXED_TYPE {
            continue;
        }
        let mut total_bytes: u64 = 0;
        let mut free_bytes: u64 = 0;
        if unsafe {
            GetDiskFreeSpaceExW(wroot.as_ptr(), null_mut(), &mut total_bytes, &mut free_bytes)
        } == 0
        {
            continue;
        }
        let mut fs_buf = [0u16; 64];
        let fs_name = if unsafe {
            GetVolumeInformationW(
                wroot.as_ptr(),
                null_mut(),
                0,
                null_mut(),
                null_mut(),
                null_mut(),
                fs_buf.as_mut_ptr(),
                fs_buf.len() as u32,
            )
        } != 0
        {
            let end = fs_buf.iter().position(|&c| c == 0).unwrap_or(fs_buf.len());
            String::from_utf16_lossy(&fs_buf[..end])
        } else {
            "Unknown".to_string()
        };
        items.push(format!(
            "{{\"DeviceID\":\"{}:\u{0000}\",\"FileSystem\":{},\"Size\":{},\"FreeSpace\":{}}}",
            letter,
            json_escape(&fs_name),
            total_bytes,
            free_bytes
        ).replace('\u{0000}', ""));
    }
    println!("[{}]", items.join(","));
    Ok(())
}

fn collect_tcp_listeners(target_port: u16) -> io::Result<Vec<(u32, String)>> {
    let mut listeners = Vec::new();

    // IPv4 listeners
    let mut size: u32 = 0;
    let first = unsafe {
        GetExtendedTcpTable(
            null_mut(),
            &mut size,
            0,
            AF_INET as u32,
            TCP_TABLE_OWNER_PID_LISTENER,
            0,
        )
    };
    if first == ERROR_INSUFFICIENT_BUFFER && size > 0 {
        let mut buf = vec![0u8; size as usize];
        let res = unsafe {
            GetExtendedTcpTable(
                buf.as_mut_ptr().cast(),
                &mut size,
                0,
                AF_INET as u32,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        if res == NO_ERROR {
            let table = unsafe { &*(buf.as_ptr() as *const MIB_TCPTABLE_OWNER_PID) };
            let rows = unsafe {
                std::slice::from_raw_parts(table.table.as_ptr(), table.dwNumEntries as usize)
            };
            for row in rows {
                let port = u16::from_be((row.dwLocalPort & 0xFFFF) as u16);
                if port == target_port && row.dwOwningPid > 0 {
                    let ip = Ipv4Addr::from(row.dwLocalAddr.to_ne_bytes()).to_string();
                    listeners.push((row.dwOwningPid, ip));
                }
            }
        }
    }

    // IPv6 listeners
    let mut size6: u32 = 0;
    let first6 = unsafe {
        GetExtendedTcpTable(
            null_mut(),
            &mut size6,
            0,
            AF_INET6 as u32,
            TCP_TABLE_OWNER_PID_LISTENER,
            0,
        )
    };
    if first6 == ERROR_INSUFFICIENT_BUFFER && size6 > 0 {
        let mut buf = vec![0u8; size6 as usize];
        let res = unsafe {
            GetExtendedTcpTable(
                buf.as_mut_ptr().cast(),
                &mut size6,
                0,
                AF_INET6 as u32,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        if res == NO_ERROR {
            let table = unsafe { &*(buf.as_ptr() as *const MIB_TCP6TABLE_OWNER_PID) };
            let rows = unsafe {
                std::slice::from_raw_parts(table.table.as_ptr(), table.dwNumEntries as usize)
            };
            for row in rows {
                let port = u16::from_be((row.dwLocalPort & 0xFFFF) as u16);
                if port == target_port && row.dwOwningPid > 0 {
                    let ip = Ipv6Addr::from(row.ucLocalAddr).to_string();
                    listeners.push((row.dwOwningPid, ip));
                }
            }
        }
    }

    Ok(listeners)
}

fn cmd_preview_listeners(port_arg: &str) -> io::Result<()> {
    let port: u16 = port_arg
        .parse()
        .map_err(|_| io::Error::from_raw_os_error(87))?;
    if port == 0 {
        return Err(io::Error::from_raw_os_error(87));
    }
    let listeners = collect_tcp_listeners(port)?;
    let snap = Handle(unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) });
    if snap.0 == INVALID_HANDLE_VALUE || snap.0.is_null() {
        return Err(io::Error::last_os_error());
    }
    let mut entry: PROCESSENTRY32W = unsafe { zeroed() };
    entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
    let mut processes = Vec::new();
    if unsafe { Process32FirstW(snap.0, &mut entry) } != 0 {
        loop {
            let pid = entry.th32ProcessID;
            let parent_pid = entry.th32ParentProcessID;
            if pid > 0 {
                let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
                if !handle.is_null() {
                    let _h = Handle(handle);
                    let mut creation: FILETIME = unsafe { zeroed() };
                    let mut exit_ft: FILETIME = unsafe { zeroed() };
                    let mut kernel_ft: FILETIME = unsafe { zeroed() };
                    let mut user_ft: FILETIME = unsafe { zeroed() };
                    if unsafe {
                        GetProcessTimes(
                            handle,
                            &mut creation,
                            &mut exit_ft,
                            &mut kernel_ft,
                            &mut user_ft,
                        )
                    } != 0
                    {
                        if let Some(created_at) = filetime_ticks_to_iso(filetime_to_u64(creation)) {
                            processes.push(format!(
                                "{{\"pid\":{},\"parent_pid\":{},\"created_at\":{}}}",
                                pid,
                                parent_pid,
                                json_escape(&created_at)
                            ));
                        }
                    }
                }
            }
            if unsafe { Process32NextW(snap.0, &mut entry) } == 0 {
                break;
            }
        }
    }
    let listener_json: Vec<String> = listeners
        .iter()
        .map(|(pid, addr)| format!("{{\"pid\":{},\"address\":{}}}", pid, json_escape(addr)))
        .collect();
    println!(
        "{{\"listeners\":[{}],\"processes\":[{}]}}",
        listener_json.join(","),
        processes.join(",")
    );
    Ok(())
}

fn cmd_process_identity(pid_arg: &str) -> io::Result<()> {
    let pid: u32 = pid_arg
        .parse()
        .map_err(|_| io::Error::from_raw_os_error(87))?;
    if pid == 0 {
        return Err(io::Error::from_raw_os_error(87));
    }
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        let err = io::Error::last_os_error();
        if err.raw_os_error() == Some(ERROR_INVALID_PARAMETER as i32) {
            println!("{{\"alive\":false,\"pid\":{}}}", pid);
            return Ok(());
        }
        return Err(err);
    }
    let h = Handle(handle);
    let mut exit_code: u32 = 0;
    if unsafe { GetExitCodeProcess(h.0, &mut exit_code) } != 0 && exit_code != STILL_ACTIVE as u32 {
        println!("{{\"alive\":false,\"pid\":{}}}", pid);
        return Ok(());
    }
    let mut creation: FILETIME = unsafe { zeroed() };
    let mut exit_ft: FILETIME = unsafe { zeroed() };
    let mut kernel_ft: FILETIME = unsafe { zeroed() };
    let mut user_ft: FILETIME = unsafe { zeroed() };
    if unsafe { GetProcessTimes(h.0, &mut creation, &mut exit_ft, &mut kernel_ft, &mut user_ft) }
        == 0
    {
        return Err(io::Error::last_os_error());
    }
    let start_ticks = filetime_to_u64(creation);
    let created_at = filetime_ticks_to_iso(start_ticks).unwrap_or_default();

    let mut tok: HANDLE = null_mut();
    let user_sid = if unsafe { OpenProcessToken(h.0, TOKEN_QUERY, &mut tok) } != 0 {
        let t = Handle(tok);
        unsafe { token_user_sid_string(t.0) }
    } else {
        None
    };

    let mut path_buf = vec![0u16; 1024];
    let mut path_len = path_buf.len() as u32;
    let executable = if unsafe {
        QueryFullProcessImageNameW(h.0, 0, path_buf.as_mut_ptr(), &mut path_len)
    } != 0
    {
        Some(String::from_utf16_lossy(&path_buf[..path_len as usize]))
    } else {
        None
    };

    let sid_json = user_sid.as_deref().map(json_escape).unwrap_or_else(|| "null".to_string());
    let exe_json = executable.as_deref().map(json_escape).unwrap_or_else(|| "null".to_string());
    println!(
        "{{\"alive\":true,\"pid\":{},\"user_sid\":{},\"start_ticks\":\"{}\",\"created_at\":{},\"executable\":{}}}",
        pid,
        sid_json,
        start_ticks,
        json_escape(&created_at),
        exe_json
    );
    Ok(())
}

fn is_allowed_private_sid(sid: &str, current_user_sid: &str) -> bool {
    sid.eq_ignore_ascii_case(current_user_sid)
        || sid.eq_ignore_ascii_case("S-1-5-18")
        || sid.eq_ignore_ascii_case("S-1-5-32-544")
}

unsafe fn check_private_acl_single(target: &OsStr, current_user_sid: &str) -> bool {
    let wpath = wide(target);
    let attrs = unsafe { GetFileAttributesW(wpath.as_ptr()) };
    if attrs == INVALID_FILE_ATTRIBUTES || (attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
        return false;
    }
    let mut owner_sid: PSID = null_mut();
    let mut dacl: *mut ACL = null_mut();
    let mut sd: PSECURITY_DESCRIPTOR = null_mut();
    let status = unsafe {
        GetNamedSecurityInfoW(
            wpath.as_ptr(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner_sid,
            null_mut(),
            &mut dacl,
            null_mut(),
            &mut sd,
        )
    };
    if status != ERROR_SUCCESS || sd.is_null() {
        return false;
    }
    let _sd_guard = LocalPtr(sd);
    let owner_str = match unsafe { sid_to_string(owner_sid) } {
        Some(s) => s,
        None => return false,
    };
    if !is_allowed_private_sid(&owner_str, current_user_sid) {
        return false;
    }
    // Null DACL grants Everyone full access -> unsafe!
    if dacl.is_null() {
        return false;
    }
    let mut info: ACL_SIZE_INFORMATION = unsafe { zeroed() };
    if unsafe {
        GetAclInformation(
            dacl,
            &mut info as *mut _ as *mut _,
            size_of::<ACL_SIZE_INFORMATION>() as u32,
            AclSizeInformation,
        )
    } == 0
    {
        return false;
    }
    for i in 0..info.AceCount {
        let mut ace_ptr: *mut core::ffi::c_void = null_mut();
        if unsafe { GetAce(dacl, i, &mut ace_ptr) } == 0 || ace_ptr.is_null() {
            return false;
        }
        let header = unsafe { &*(ace_ptr as *const ACE_HEADER) };
        if header.AceType != 0 {
            continue;
        }
        let allowed = unsafe { &*(ace_ptr as *const ACCESS_ALLOWED_ACE) };
        let ace_sid = (&allowed.SidStart as *const u32) as PSID;
        let sid_str = match unsafe { sid_to_string(ace_sid) } {
            Some(s) => s,
            None => return false,
        };
        if !is_allowed_private_sid(&sid_str, current_user_sid) {
            return false;
        }
    }
    true
}

fn cmd_acl_check(paths: &[std::ffi::OsString]) -> i32 {
    if paths.is_empty() {
        return 1;
    }
    let user_sid = match unsafe { current_user_sid_string() } {
        Ok(s) => s,
        Err(_) => return 1,
    };
    for p in paths {
        if !unsafe { check_private_acl_single(p, &user_sid) } {
            return 1;
        }
    }
    0
}

unsafe fn string_to_sid(sddl: &str) -> io::Result<LocalPtr> {
    let w = wide_str(sddl);
    let mut sid: PSID = null_mut();
    if unsafe { ConvertStringSidToSidW(w.as_ptr(), &mut sid) } == 0 || sid.is_null() {
        return Err(io::Error::last_os_error());
    }
    Ok(LocalPtr(sid))
}

fn cmd_ensure_private_dir(target: &OsStr) -> i32 {
    let user_sid = match unsafe { current_user_sid_string() } {
        Ok(s) => s,
        Err(_) => return 1,
    };
    let wpath = wide(target);
    let mut attrs = unsafe { GetFileAttributesW(wpath.as_ptr()) };
    if attrs == INVALID_FILE_ATTRIBUTES {
        if fs::create_dir_all(Path::new(target)).is_err() {
            return 1;
        }
        let sid_user = match unsafe { string_to_sid(&user_sid) } {
            Ok(s) => s,
            Err(_) => return 1,
        };
        let sid_system = match unsafe { string_to_sid("S-1-5-18") } {
            Ok(s) => s,
            Err(_) => return 1,
        };
        let sid_admins = match unsafe { string_to_sid("S-1-5-32-544") } {
            Ok(s) => s,
            Err(_) => return 1,
        };
        let make_ea = |sid: PSID| EXPLICIT_ACCESS_W {
            grfAccessPermissions: FILE_ALL_ACCESS,
            grfAccessMode: GRANT_ACCESS,
            grfInheritance: SUB_CONTAINERS_AND_OBJECTS_INHERIT,
            Trustee: TRUSTEE_W {
                pMultipleTrustee: null_mut(),
                MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: TRUSTEE_IS_UNKNOWN,
                ptstrName: sid as *mut u16,
            },
        };
        let eas = [make_ea(sid_user.0), make_ea(sid_system.0), make_ea(sid_admins.0)];
        let mut new_dacl: *mut ACL = null_mut();
        let status = unsafe { SetEntriesInAclW(eas.len() as u32, eas.as_ptr(), null(), &mut new_dacl) };
        if status != ERROR_SUCCESS || new_dacl.is_null() {
            return 1;
        }
        let _acl_guard = LocalPtr(new_dacl.cast());
        let set_status = unsafe {
            SetNamedSecurityInfoW(
                wpath.as_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                new_dacl,
                null(),
            )
        };
        if set_status != ERROR_SUCCESS {
            return 1;
        }
        attrs = unsafe { GetFileAttributesW(wpath.as_ptr()) };
    }
    if attrs == INVALID_FILE_ATTRIBUTES
        || (attrs & FILE_ATTRIBUTE_DIRECTORY) == 0
        || (attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0
    {
        return 1;
    }
    if unsafe { check_private_acl_single(target, &user_sid) } {
        0
    } else {
        1
    }
}

fn main() {
    let args: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    let Some(cmd) = args.first().and_then(|s| s.to_str()) else {
        let _ = writeln!(io::stderr(), "Usage: crossnode-syshelper <boot-info|fixed-drives|preview-listeners|process-identity|acl-check|ensure-private-dir>");
        std::process::exit(2);
    };
    let code = match cmd {
        "boot-info" => match cmd_boot_info() {
            Ok(()) => 0,
            Err(e) => {
                let _ = writeln!(io::stderr(), "boot-info failed: {e}");
                1
            }
        },
        "fixed-drives" => match cmd_fixed_drives() {
            Ok(()) => 0,
            Err(e) => {
                let _ = writeln!(io::stderr(), "fixed-drives failed: {e}");
                1
            }
        },
        "preview-listeners" => match args.get(1).and_then(|s| s.to_str()) {
            Some(port) => match cmd_preview_listeners(port) {
                Ok(()) => 0,
                Err(e) => {
                    let _ = writeln!(io::stderr(), "preview-listeners failed: {e}");
                    1
                }
            },
            None => 2,
        },
        "process-identity" => match args.get(1).and_then(|s| s.to_str()) {
            Some(pid) => match cmd_process_identity(pid) {
                Ok(()) => 0,
                Err(e) => {
                    let _ = writeln!(io::stderr(), "process-identity failed: {e}");
                    1
                }
            },
            None => 2,
        },
        "acl-check" => cmd_acl_check(&args[1..]),
        "ensure-private-dir" => match args.get(1) {
            Some(dir) => cmd_ensure_private_dir(dir),
            None => 2,
        },
        _ => 2,
    };
    std::process::exit(code);
}
