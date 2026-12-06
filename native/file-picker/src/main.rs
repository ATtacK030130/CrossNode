#![windows_subsystem = "windows"]
//! A file chooser only: never opens or executes the selected file.
use std::{io::{self, Write}, mem::{size_of, zeroed}};
use windows_sys::Win32::UI::Controls::Dialogs::*;
fn wide(s: &str) -> Vec<u16> { s.encode_utf16().chain(Some(0)).collect() }
fn run() -> io::Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("directory") {
        use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, CoCreateInstance, CoTaskMemFree, COINIT_APARTMENTTHREADED, CLSCTX_INPROC_SERVER};
        use windows::Win32::UI::Shell::{IFileOpenDialog, FileOpenDialog, FOS_PICKFOLDERS, FOS_FORCEFILESYSTEM, FOS_PATHMUSTEXIST, FOS_NOCHANGEDIR, FOS_DONTADDTORECENT, SIGDN_FILESYSPATH};
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().map_err(|_| io::Error::from_raw_os_error(125))?;
            let result = (|| -> windows::core::Result<String> {
                let dialog: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
                dialog.SetTitle(windows::core::w!("选择 Agent 安装文件夹"))?;
                dialog.SetOptions(dialog.GetOptions()? | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_NOCHANGEDIR | FOS_DONTADDTORECENT)?;
                dialog.Show(None)?;
                let selected = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
                let path = selected.to_string();
                CoTaskMemFree(Some(selected.0.cast()));
                Ok(path?)
            })();
            CoUninitialize();
            match result {
                Ok(path) => io::stdout().write_all(path.as_bytes())?,
                Err(error) if error.code().0 as u32 == 0x800704c7 => {},
                Err(_) => return Err(io::Error::from_raw_os_error(125)),
            }
        }
        return Ok(());
    }
    let filter = match args.first().map(String::as_str) {
        Some("agent") => "Agent 程序\0*.exe;*.cmd;*.bat;*.js;*.mjs;*.cjs\0\0",
        Some("script") => "Node 入口脚本\0*.js;*.mjs;*.cjs\0\0",
        Some("configuration") => "配置文件\0*.json;*.toml\0\0",
        _ => return Err(io::Error::from_raw_os_error(87)),
    };
    let title = wide("选择 Agent 文件");
    let filter = wide(filter);
    let mut file = vec![0u16; 32768];
    let mut dialog: OPENFILENAMEW = unsafe { zeroed() };
    dialog.lStructSize = size_of::<OPENFILENAMEW>() as u32;
    dialog.lpstrTitle = title.as_ptr();
    dialog.lpstrFilter = filter.as_ptr();
    dialog.lpstrFile = file.as_mut_ptr();
    dialog.nMaxFile = file.len() as u32;
    dialog.Flags = OFN_EXPLORER | OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR | OFN_DONTADDTORECENT;
    if unsafe { GetOpenFileNameW(&mut dialog) } != 0 {
        let end = file.iter().position(|c| *c == 0).unwrap_or(file.len());
        let selected = String::from_utf16(&file[..end]).map_err(|_| io::Error::from_raw_os_error(87))?;
        io::stdout().write_all(selected.as_bytes())?;
    } else if unsafe { CommDlgExtendedError() } != 0 {
        return Err(io::Error::from_raw_os_error(125));
    }
    Ok(())
}
fn main() { if run().is_err() { std::process::exit(2); } }
