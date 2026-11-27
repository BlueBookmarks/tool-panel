use serde::Serialize;
#[cfg(not(windows))]
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppEntry {
    pub name: String,
    pub path: String,
    pub icon_data_url: Option<String>,
}

static APP_CACHE: Mutex<Option<Vec<AppEntry>>> = Mutex::new(None);

fn should_skip(name: &str) -> bool {
    let lower = name.to_lowercase();
    let blocked = [
        "uninstall",
        "卸载",
        "readme",
        "help",
        "帮助",
        "documentation",
        "manual",
        "license",
        "website",
        "release notes",
        "更新日志",
    ];
    blocked.iter().any(|k| lower.contains(k))
}

fn collect_shortcuts(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_shortcuts(&path, out);
        } else if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
            if ext.eq_ignore_ascii_case("lnk") || ext.eq_ignore_ascii_case("appref-ms") {
                out.push(path);
            }
        }
    }
}

#[cfg(windows)]
mod win {
    use super::{should_skip, AppEntry};
    use base64::Engine;
    use image::{ImageEncoder, RgbaImage};
    use std::collections::HashSet;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use windows::core::{Interface, PCWSTR, PWSTR};
    use windows::Win32::Foundation::{MAX_PATH, SIZE};
    use windows::Win32::Graphics::Gdi::{
        DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO,
        BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP,
    };
    use windows::Win32::Storage::FileSystem::{FILE_FLAGS_AND_ATTRIBUTES, WIN32_FIND_DATAW};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IPersistFile,
        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READ,
    };
    use windows::Win32::System::Environment::ExpandEnvironmentStringsW;
    use windows::Win32::UI::Shell::{
        BHID_EnumItems, FOLDERID_AppsFolder, IEnumShellItems, IShellItem, IShellItemImageFactory,
        IShellLinkW, SHGetFileInfoW, SHGetKnownFolderItem, ShellLink, KF_FLAG_DEFAULT,
        SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON, SIGDN_NORMALDISPLAY, SIGDN_PARENTRELATIVEPARSING,
        SIIGBF_BIGGERSIZEOK, SIIGBF_ICONONLY, SLGP_RAWPATH,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        DestroyIcon, GetIconInfo, PrivateExtractIconsW, HICON, ICONINFO,
    };

    fn to_wide(s: &OsStr) -> Vec<u16> {
        s.encode_wide().chain(std::iter::once(0)).collect()
    }

    fn wide_buf_to_string(buf: &[u16]) -> String {
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..len])
    }

    unsafe fn pwstr_to_string_and_free(p: PWSTR) -> Option<String> {
        if p.is_null() {
            return None;
        }
        let s = p.to_string().ok();
        CoTaskMemFree(Some(p.0 as *const _));
        s
    }

    unsafe fn expand_env_vars(raw: &str) -> String {
        if !raw.contains('%') {
            return raw.to_string();
        }
        let wide = to_wide(OsStr::new(raw));
        let mut out = vec![0u16; 1024];
        let count = ExpandEnvironmentStringsW(PCWSTR(wide.as_ptr()), Some(&mut out));
        if count > 0 && (count as usize) <= out.len() {
            wide_buf_to_string(&out)
        } else {
            raw.to_string()
        }
    }

    unsafe fn hbitmap_to_png_data_url(hbm: HBITMAP) -> Option<String> {
        if hbm.is_invalid() {
            return None;
        }
        let mut bm: BITMAP = std::mem::zeroed();
        if GetObjectW(
            hbm.into(),
            std::mem::size_of::<BITMAP>() as i32,
            Some(&mut bm as *mut _ as *mut _),
        ) == 0
        {
            return None;
        }

        let width = bm.bmWidth as u32;
        let height = bm.bmHeight as u32;
        if width == 0 || height == 0 || width > 256 || height > 256 {
            return None;
        }

        let mut bmi: BITMAPINFO = std::mem::zeroed();
        bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        bmi.bmiHeader.biWidth = width as i32;
        bmi.bmiHeader.biHeight = -(height as i32); // top-down DIB
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmi.bmiHeader.biCompression = BI_RGB.0;

        let mut pixels = vec![0u8; (width * height * 4) as usize];
        let hdc = GetDC(None);
        let lines = GetDIBits(
            hdc,
            hbm,
            0,
            height,
            Some(pixels.as_mut_ptr() as *mut _),
            &mut bmi,
            DIB_RGB_COLORS,
        );
        ReleaseDC(None, hdc);
        if lines == 0 {
            return None;
        }

        // Convert BGRA -> RGBA and handle icons without alpha channel
        let mut has_alpha = false;
        for chunk in pixels.chunks_exact_mut(4) {
            chunk.swap(0, 2);
            if chunk[3] != 0 {
                has_alpha = true;
            }
        }
        if !has_alpha {
            for chunk in pixels.chunks_exact_mut(4) {
                if chunk[0] != 0 || chunk[1] != 0 || chunk[2] != 0 {
                    chunk[3] = 255;
                }
            }
        }

        let img = RgbaImage::from_raw(width, height, pixels)?;
        let mut png_bytes = Vec::new();
        image::codecs::png::PngEncoder::new(&mut png_bytes)
            .write_image(&img, width, height, image::ExtendedColorType::Rgba8)
            .ok()?;

        Some(format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(png_bytes)
        ))
    }

    unsafe fn hicon_to_png_data_url(hicon: HICON) -> Option<String> {
        if hicon.is_invalid() {
            return None;
        }
        let mut icon_info: ICONINFO = std::mem::zeroed();
        if GetIconInfo(hicon, &mut icon_info).is_err() {
            return None;
        }
        let res = if !icon_info.hbmColor.is_invalid() {
            hbitmap_to_png_data_url(icon_info.hbmColor)
        } else {
            None
        };
        if !icon_info.hbmColor.is_invalid() {
            let _ = DeleteObject(icon_info.hbmColor.into());
        }
        if !icon_info.hbmMask.is_invalid() {
            let _ = DeleteObject(icon_info.hbmMask.into());
        }
        res
    }

    /// Extracts a clean 64x64 icon directly from an .exe / .ico / .dll without shortcut arrow overlay.
    unsafe fn extract_clean_icon_from_binary(file_path: &str, icon_index: i32) -> Option<String> {
        let expanded = expand_env_vars(file_path.trim());
        if expanded.is_empty() || !Path::new(&expanded).exists() {
            return None;
        }

        let wide = to_wide(OsStr::new(&expanded));

        // PrivateExtractIconsW reads the raw icon resource directly from EXE/ICO/DLL (no shortcut overlay)
        if wide.len() <= 260 {
            let mut path_buf = [0u16; 260];
            path_buf[..wide.len()].copy_from_slice(&wide);
            let mut icons = [HICON::default()];
            let mut icon_id: u32 = 0;
            let extracted = PrivateExtractIconsW(
                &path_buf,
                icon_index,
                64,
                64,
                Some(&mut icons),
                Some(&mut icon_id),
                0,
            );
            if extracted > 0 && !icons[0].is_invalid() {
                let data_url = hicon_to_png_data_url(icons[0]);
                let _ = DestroyIcon(icons[0]);
                if data_url.is_some() {
                    return data_url;
                }
            }
        }

        // Fallback: SHGetFileInfoW on the resolved target binary (still no .lnk shortcut overlay)
        let mut shfi: SHFILEINFOW = std::mem::zeroed();
        let ok = SHGetFileInfoW(
            PCWSTR(wide.as_ptr()),
            FILE_FLAGS_AND_ATTRIBUTES(0),
            Some(&mut shfi),
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        );
        if ok != 0 && !shfi.hIcon.is_invalid() {
            let data_url = hicon_to_png_data_url(shfi.hIcon);
            let _ = DestroyIcon(shfi.hIcon);
            return data_url;
        }

        None
    }

    /// Resolves a .lnk shortcut's IconLocation or TargetPath via IShellLinkW so no shortcut arrow is drawn.
    unsafe fn extract_lnk_clean_icon(lnk_path: &Path) -> Option<String> {
        if let Ok(shell_link) =
            CoCreateInstance::<_, IShellLinkW>(&ShellLink, None, CLSCTX_INPROC_SERVER)
        {
            if let Ok(persist_file) = shell_link.cast::<IPersistFile>() {
                let wide_lnk = to_wide(lnk_path.as_os_str());
                if persist_file
                    .Load(PCWSTR(wide_lnk.as_ptr()), STGM_READ)
                    .is_ok()
                {
                    let mut icon_buf = vec![0u16; MAX_PATH as usize];
                    let mut icon_idx: i32 = 0;
                    if shell_link
                        .GetIconLocation(&mut icon_buf, &mut icon_idx)
                        .is_ok()
                    {
                        let icon_loc = wide_buf_to_string(&icon_buf);
                        if !icon_loc.trim().is_empty() {
                            if let Some(url) = extract_clean_icon_from_binary(&icon_loc, icon_idx)
                            {
                                return Some(url);
                            }
                        }
                    }

                    let mut target_buf = vec![0u16; MAX_PATH as usize];
                    let mut find_data: WIN32_FIND_DATAW = std::mem::zeroed();
                    if shell_link
                        .GetPath(&mut target_buf, &mut find_data, SLGP_RAWPATH.0 as u32)
                        .is_ok()
                    {
                        let target_path = wide_buf_to_string(&target_buf);
                        if !target_path.trim().is_empty() {
                            if let Some(url) = extract_clean_icon_from_binary(&target_path, 0) {
                                return Some(url);
                            }
                        }
                    }
                }
            }
        }

        // Last resort for unusual shortcuts (e.g. Store/ClickOnce .appref-ms)
        let wide = to_wide(lnk_path.as_os_str());
        let mut shfi: SHFILEINFOW = std::mem::zeroed();
        let ok = SHGetFileInfoW(
            PCWSTR(wide.as_ptr()),
            FILE_FLAGS_AND_ATTRIBUTES(0),
            Some(&mut shfi),
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        );
        if ok != 0 && !shfi.hIcon.is_invalid() {
            let data_url = hicon_to_png_data_url(shfi.hIcon);
            let _ = DestroyIcon(shfi.hIcon);
            return data_url;
        }
        None
    }

    unsafe fn extract_shell_item_icon(item: &IShellItem) -> Option<String> {
        let factory: IShellItemImageFactory = item.cast().ok()?;
        let hbm = factory
            .GetImage(
                SIZE { cx: 64, cy: 64 },
                SIIGBF_ICONONLY | SIIGBF_BIGGERSIZEOK,
            )
            .ok()?;
        let data_url = hbitmap_to_png_data_url(hbm);
        let _ = DeleteObject(hbm.into());
        data_url
    }

    pub fn scan_apps(shortcut_paths: Vec<std::path::PathBuf>) -> Vec<AppEntry> {
        unsafe {
            let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let should_uninit = hr.is_ok();

            let mut seen = HashSet::new();
            let mut apps = Vec::new();

            // 1. Scan Start Menu & Desktop .lnk / .appref-ms shortcuts with clean target icon extraction
            for path in shortcut_paths {
                let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                    continue;
                };
                let name = stem.trim().to_string();
                if name.is_empty() || should_skip(&name) {
                    continue;
                }
                let key = name.to_lowercase();
                if !seen.insert(key) {
                    continue;
                }
                let icon_data_url = extract_lnk_clean_icon(&path);
                apps.push(AppEntry {
                    name,
                    path: path.to_string_lossy().to_string(),
                    icon_data_url,
                });
            }

            // 2. Enumerate FOLDERID_AppsFolder to include Microsoft Store / UWP / MSIX apps (e.g. ChatGPT)
            if let Ok(apps_folder) =
                SHGetKnownFolderItem::<IShellItem>(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None)
            {
                if let Ok(enum_items) =
                    apps_folder.BindToHandler::<_, IEnumShellItems>(None, &BHID_EnumItems)
                {
                    let mut batch = [None; 1];
                    let mut fetched = 0u32;
                    while enum_items.Next(&mut batch, Some(&mut fetched)).is_ok() && fetched > 0 {
                        if let Some(item) = batch[0].take() {
                            let name = item
                                .GetDisplayName(SIGDN_NORMALDISPLAY)
                                .ok()
                                .and_then(|p| pwstr_to_string_and_free(p))
                                .unwrap_or_default();
                            let trimmed_name = name.trim().to_string();
                            if trimmed_name.is_empty() || should_skip(&trimmed_name) {
                                continue;
                            }

                            let parsing = item
                                .GetDisplayName(SIGDN_PARENTRELATIVEPARSING)
                                .ok()
                                .and_then(|p| pwstr_to_string_and_free(p))
                                .unwrap_or_default();
                            let trimmed_parsing = parsing.trim();
                            if trimmed_parsing.is_empty()
                                || trimmed_parsing.starts_with("http://")
                                || trimmed_parsing.starts_with("https://")
                            {
                                continue;
                            }

                            let key = trimmed_name.to_lowercase();
                            if !seen.insert(key) {
                                continue;
                            }

                            let icon_data_url = extract_shell_item_icon(&item);
                            apps.push(AppEntry {
                                name: trimmed_name,
                                path: format!("shell:AppsFolder\\{}", trimmed_parsing),
                                icon_data_url,
                            });
                        }
                    }
                }
            }

            if should_uninit {
                CoUninitialize();
            }

            apps.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
            apps
        }
    }
}

fn scan_installed_apps() -> Vec<AppEntry> {
    let mut dirs = Vec::new();

    if let Ok(program_data) = std::env::var("ProgramData") {
        dirs.push(PathBuf::from(program_data).join("Microsoft\\Windows\\Start Menu\\Programs"));
    }
    if let Ok(appdata) = std::env::var("APPDATA") {
        dirs.push(PathBuf::from(appdata).join("Microsoft\\Windows\\Start Menu\\Programs"));
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        dirs.push(PathBuf::from(profile).join("Desktop"));
    }
    if let Ok(public) = std::env::var("PUBLIC") {
        dirs.push(PathBuf::from(public).join("Desktop"));
    }

    let mut shortcut_paths = Vec::new();
    for dir in dirs {
        if dir.exists() {
            collect_shortcuts(&dir, &mut shortcut_paths);
        }
    }

    #[cfg(windows)]
    {
        win::scan_apps(shortcut_paths)
    }

    #[cfg(not(windows))]
    {
        let mut seen = HashSet::new();
        let mut apps = Vec::new();
        for path in shortcut_paths {
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let name = stem.trim().to_string();
            if name.is_empty() || should_skip(&name) {
                continue;
            }
            let key = name.to_lowercase();
            if !seen.insert(key) {
                continue;
            }
            apps.push(AppEntry {
                name,
                path: path.to_string_lossy().to_string(),
                icon_data_url: None,
            });
        }
        apps.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        apps
    }
}

#[tauri::command]
pub fn list_apps(force_refresh: Option<bool>) -> Vec<AppEntry> {
    let refresh = force_refresh.unwrap_or(false);
    if !refresh {
        if let Ok(guard) = APP_CACHE.lock() {
            if let Some(cached) = guard.as_ref() {
                return cached.clone();
            }
        }
    }

    let apps = scan_installed_apps();
    if let Ok(mut guard) = APP_CACHE.lock() {
        *guard = Some(apps.clone());
    }
    apps
}

#[cfg(all(test, windows))]
mod tests {
    use super::scan_installed_apps;

    #[test]
    fn scans_store_and_desktop_apps_with_clean_icons() {
        let apps = scan_installed_apps();
        println!("Total apps indexed: {}", apps.len());
        let chatgpt = apps.iter().find(|a| a.name.eq_ignore_ascii_case("ChatGPT"));
        println!("ChatGPT found: {:?}, has_icon={}", chatgpt.map(|a| &a.path), chatgpt.and_then(|a| a.icon_data_url.as_ref()).is_some());
        let wechat = apps.iter().find(|a| a.name == "微信");
        println!("WeChat found: {:?}, has_icon={}", wechat.map(|a| &a.path), wechat.and_then(|a| a.icon_data_url.as_ref()).is_some());
        assert!(chatgpt.is_some(), "ChatGPT should be discovered from AppsFolder");
        assert!(chatgpt.unwrap().icon_data_url.is_some(), "ChatGPT should have extracted icon");
    }
}
