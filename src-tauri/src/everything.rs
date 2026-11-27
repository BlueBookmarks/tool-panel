use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSearchItem {
    pub name: String,
    pub path: String,
    pub full_path: String,
    pub is_dir: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EverythingSearchResponse {
    pub available: bool,
    pub items: Vec<FileSearchItem>,
}

#[cfg(windows)]
mod win {
    use super::{EverythingSearchResponse, FileSearchItem};
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::{null, null_mut};
    use std::sync::atomic::{AtomicU64, Ordering};
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::System::DataExchange::COPYDATASTRUCT;
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, FindWindowW,
        GetMessageW, GetWindowLongPtrW, KillTimer, PostQuitMessage, RegisterClassExW,
        SendMessageW, SetTimer, SetWindowLongPtrW, TranslateMessage, UnregisterClassW,
        GWLP_USERDATA, MSG, SW_SHOWNORMAL, WM_COPYDATA, WM_TIMER, WNDCLASSEXW,
    };

    const EVERYTHING_IPC_COPYDATAQUERYW: usize = 2;
    const REPLY_ID: u32 = 0x5450_4556; // "TPEV"
    const EVERYTHING_IPC_FOLDER: u32 = 0x0000_0001;
    const TIMEOUT_TIMER_ID: usize = 1;

    static CLASS_SEQ: AtomicU64 = AtomicU64::new(1);

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    fn find_everything_hwnd() -> HWND {
        let classes = [
            "EVERYTHING_TASKBAR_NOTIFICATION",
            "EVERYTHING_TASKBAR_NOTIFICATION_(1.5a)",
        ];
        for cls in classes {
            let wide = to_wide(cls);
            let hwnd = unsafe { FindWindowW(wide.as_ptr(), null()) };
            if !hwnd.is_null() {
                return hwnd;
            }
        }
        null_mut()
    }

    unsafe fn read_utf16_z(base: *const u8, offset: usize, total_len: usize) -> String {
        if offset >= total_len {
            return String::new();
        }
        let max_u16 = (total_len - offset) / 2;
        let ptr = base.add(offset) as *const u16;
        let mut len = 0;
        while len < max_u16 && *ptr.add(len) != 0 {
            len += 1;
        }
        let slice = std::slice::from_raw_parts(ptr, len);
        String::from_utf16_lossy(slice)
    }

    struct ReplyState {
        items: Vec<FileSearchItem>,
        received: bool,
    }

    unsafe extern "system" fn reply_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if msg == WM_COPYDATA {
            let cds = &*(lparam as *const COPYDATASTRUCT);
            if cds.dwData == REPLY_ID as usize && !cds.lpData.is_null() && cds.cbData >= 28 {
                let state_ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut ReplyState;
                if !state_ptr.is_null() {
                    let base = cds.lpData as *const u8;
                    let total_len = cds.cbData as usize;
                    // EVERYTHING_IPC_LISTW header: 7 x u32 = 28 bytes
                    // [0] totfolders, [1] totfiles, [2] totitems,
                    // [3] numfolders, [4] numfiles, [5] numitems, [6] offset
                    let header = std::slice::from_raw_parts(base as *const u32, 7);
                    let num_items = header[5] as usize;
                    let items_start = 28usize;
                    let item_size = 12usize; // flags(u32), filename_offset(u32), path_offset(u32)

                    let state = &mut *state_ptr;
                    for i in 0..num_items {
                        let entry_off = items_start + i * item_size;
                        if entry_off + item_size > total_len {
                            break;
                        }
                        let entry = std::slice::from_raw_parts(base.add(entry_off) as *const u32, 3);
                        let flags = entry[0];
                        let filename_offset = entry[1] as usize;
                        let path_offset = entry[2] as usize;

                        let name = read_utf16_z(base, filename_offset, total_len);
                        let dir = read_utf16_z(base, path_offset, total_len);
                        let full_path = if dir.is_empty() {
                            name.clone()
                        } else if dir.ends_with('\\') {
                            format!("{}{}", dir, name)
                        } else {
                            format!("{}\\{}", dir, name)
                        };

                        state.items.push(FileSearchItem {
                            name,
                            path: dir,
                            full_path,
                            is_dir: (flags & EVERYTHING_IPC_FOLDER) != 0,
                        });
                    }
                    state.received = true;
                    PostQuitMessage(0);
                }
                return 1;
            }
        } else if msg == WM_TIMER && wparam == TIMEOUT_TIMER_ID {
            PostQuitMessage(0);
            return 0;
        }
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    pub fn is_available() -> bool {
        !find_everything_hwnd().is_null()
    }

    pub fn search(query: &str, max_results: u32) -> EverythingSearchResponse {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return EverythingSearchResponse {
                available: is_available(),
                items: Vec::new(),
            };
        }

        let target_hwnd = find_everything_hwnd();
        if target_hwnd.is_null() {
            return EverythingSearchResponse {
                available: false,
                items: Vec::new(),
            };
        }

        unsafe {
            let hinstance = GetModuleHandleW(null());
            let seq = CLASS_SEQ.fetch_add(1, Ordering::Relaxed);
            let class_name = to_wide(&format!("ToolsPanelEverythingIPC_{}", seq));

            let wc = WNDCLASSEXW {
                cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                style: 0,
                lpfnWndProc: Some(reply_wnd_proc),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: hinstance,
                hIcon: null_mut(),
                hCursor: null_mut(),
                hbrBackground: null_mut(),
                lpszMenuName: null(),
                lpszClassName: class_name.as_ptr(),
                hIconSm: null_mut(),
            };

            if RegisterClassExW(&wc) == 0 {
                return EverythingSearchResponse {
                    available: true,
                    items: Vec::new(),
                };
            }

            let reply_hwnd = CreateWindowExW(
                0,
                class_name.as_ptr(),
                null(),
                0,
                0,
                0,
                0,
                0,
                null_mut(),
                null_mut(),
                hinstance,
                null(),
            );

            if reply_hwnd.is_null() {
                UnregisterClassW(class_name.as_ptr(), hinstance);
                return EverythingSearchResponse {
                    available: true,
                    items: Vec::new(),
                };
            }

            let mut state = ReplyState {
                items: Vec::with_capacity(max_results as usize),
                received: false,
            };
            SetWindowLongPtrW(
                reply_hwnd,
                GWLP_USERDATA,
                &mut state as *mut ReplyState as isize,
            );

            // Build EVERYTHING_IPC_QUERYW packet:
            // [0..4]   reply_hwnd (u32)
            // [4..8]   reply_copydata_message (u32)
            // [8..12]  search_flags (u32)
            // [12..16] offset (u32)
            // [16..20] max_results (u32)
            // [20..]   UTF-16LE null-terminated search_string
            let wide_query = to_wide(trimmed);
            let mut packet: Vec<u8> = Vec::with_capacity(20 + wide_query.len() * 2);
            packet.extend_from_slice(&(reply_hwnd as usize as u32).to_le_bytes());
            packet.extend_from_slice(&REPLY_ID.to_le_bytes());
            packet.extend_from_slice(&0u32.to_le_bytes()); // search_flags
            packet.extend_from_slice(&0u32.to_le_bytes()); // offset
            packet.extend_from_slice(&max_results.to_le_bytes());
            for ch in &wide_query {
                packet.extend_from_slice(&ch.to_le_bytes());
            }

            let cds = COPYDATASTRUCT {
                dwData: EVERYTHING_IPC_COPYDATAQUERYW,
                cbData: packet.len() as u32,
                lpData: packet.as_mut_ptr() as *mut _,
            };

            let sent = SendMessageW(
                target_hwnd,
                WM_COPYDATA,
                reply_hwnd as usize,
                &cds as *const COPYDATASTRUCT as isize,
            );

            // Handle both synchronous and asynchronous Everything IPC replies
            if sent != 0 && !state.received {
                SetTimer(reply_hwnd, TIMEOUT_TIMER_ID, 1500, None);
                let mut msg: MSG = std::mem::zeroed();
                while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                    if state.received {
                        break;
                    }
                }
                KillTimer(reply_hwnd, TIMEOUT_TIMER_ID);
            }

            SetWindowLongPtrW(reply_hwnd, GWLP_USERDATA, 0);
            DestroyWindow(reply_hwnd);
            UnregisterClassW(class_name.as_ptr(), hinstance);

            EverythingSearchResponse {
                available: true,
                items: state.items,
            }
        }
    }

    pub fn open_path(path: &str, reveal_in_folder: bool) -> Result<(), String> {
        if reveal_in_folder {
            let exe = to_wide("explorer.exe");
            let args = to_wide(&format!("/select,\"{}\"", path));
            let res = unsafe {
                ShellExecuteW(
                    null_mut(),
                    null(),
                    exe.as_ptr(),
                    args.as_ptr(),
                    null(),
                    SW_SHOWNORMAL,
                )
            };
            if (res as isize) <= 32 {
                return Err(format!("无法在资源管理器中定位: {}", path));
            }
            return Ok(());
        }

        if path.starts_with("shell:") {
            let exe = to_wide("explorer.exe");
            let args = to_wide(path);
            let res = unsafe {
                ShellExecuteW(
                    null_mut(),
                    null(),
                    exe.as_ptr(),
                    args.as_ptr(),
                    null(),
                    SW_SHOWNORMAL,
                )
            };
            if (res as isize) <= 32 {
                return Err(format!("无法启动应用: {}", path));
            }
            return Ok(());
        }

        let op = to_wide("open");
        let file = to_wide(path);
        let res = unsafe {
            ShellExecuteW(
                null_mut(),
                op.as_ptr(),
                file.as_ptr(),
                null(),
                null(),
                SW_SHOWNORMAL,
            )
        };
        if (res as isize) <= 32 {
            return Err(format!("无法打开路径: {}", path));
        }
        Ok(())
    }
}

#[tauri::command]
pub fn search_everything(query: String, max_results: Option<u32>) -> EverythingSearchResponse {
    #[cfg(windows)]
    {
        win::search(&query, max_results.unwrap_or(20).clamp(1, 50))
    }
    #[cfg(not(windows))]
    {
        let _ = (query, max_results);
        EverythingSearchResponse {
            available: false,
            items: Vec::new(),
        }
    }
}

#[tauri::command]
pub fn check_everything_status() -> bool {
    #[cfg(windows)]
    {
        win::is_available()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[tauri::command]
pub fn open_local_path(path: String, reveal_in_folder: Option<bool>) -> Result<(), String> {
    #[cfg(windows)]
    {
        win::open_path(&path, reveal_in_folder.unwrap_or(false))
    }
    #[cfg(not(windows))]
    {
        let _ = (path, reveal_in_folder);
        Err("仅支持 Windows".to_string())
    }
}

