use std::io;
use winreg::{enums::HKEY_CURRENT_USER, RegKey};

const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const ENTRY: &str = "Tools Panel";
pub const ARG: &str = "--autostart";

#[tauri::command]
pub fn get_autostart() -> Result<bool, String> {
    let entry = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(RUN_KEY)
        .and_then(|key| key.get_value::<String, _>(ENTRY));
    match entry {
        Ok(command) => Ok(!command.is_empty()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("读取开机自启动设置失败：{e}")),
    }
}

#[tauri::command]
pub fn set_autostart(enabled: bool) -> Result<(), String> {
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(RUN_KEY)
        .map_err(|e| format!("打开启动项失败：{e}"))?;
    let result = if enabled {
        let exe = std::env::current_exe().map_err(|e| format!("获取程序路径失败：{e}"))?;
        key.set_value(ENTRY, &format!(r#""{}" {ARG}"#, exe.display()))
    } else {
        key.delete_value(ENTRY)
    };
    match result {
        Err(e) if !enabled && e.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other.map_err(|e| format!("修改开机自启动设置失败：{e}")),
    }
}
