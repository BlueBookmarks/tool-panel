mod apps;
#[cfg(windows)]
mod autostart;
mod clipboard;
#[cfg(windows)]
mod color_picker;
mod everything;
mod image_compress;
mod ocr;
mod plugins;
mod translate;

use std::str::FromStr;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, LogicalSize, Manager, PhysicalPosition, WebviewWindow, WindowEvent};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

static AUTO_HIDE_ENABLED: AtomicBool = AtomicBool::new(true);
static IN_TOOL_MODE: AtomicBool = AtomicBool::new(false);
static CURRENT_SHORTCUT: Mutex<Option<Shortcut>> = Mutex::new(None);
/// 0 = none, 1 = Alt+Alt, 2 = Control+Control, 3 = Shift+Shift
static DOUBLE_TAP_MODE: AtomicU8 = AtomicU8::new(0);
static HOOK_APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();
static HOOK_STARTED: AtomicBool = AtomicBool::new(false);

fn parse_double_tap_mode(shortcut: &str) -> Option<u8> {
    match shortcut.trim().to_lowercase().as_str() {
        "alt+alt" | "doublealt" => Some(1),
        "control+control" | "ctrl+ctrl" | "doublectrl" | "doublecontrol" => Some(2),
        "shift+shift" | "doubleshift" => Some(3),
        _ => None,
    }
}

#[cfg(windows)]
fn ensure_double_tap_hook(app: &AppHandle) {
    let _ = HOOK_APP_HANDLE.set(app.clone());
    if HOOK_STARTED
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }

    std::thread::spawn(|| {
        use std::ptr::{null, null_mut};
        use std::time::{Duration, Instant};
        use windows_sys::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
        use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            CallNextHookEx, DispatchMessageW, GetMessageW, SetWindowsHookExW, TranslateMessage,
            KBDLLHOOKSTRUCT, MSG, WH_KEYBOARD_LL, WM_KEYDOWN, WM_KEYUP, WM_SYSKEYDOWN,
            WM_SYSKEYUP,
        };

        const VK_SHIFT: u32 = 0x10;
        const VK_CONTROL: u32 = 0x11;
        const VK_MENU: u32 = 0x12;
        const VK_LSHIFT: u32 = 0xA0;
        const VK_RSHIFT: u32 = 0xA1;
        const VK_LCONTROL: u32 = 0xA2;
        const VK_RCONTROL: u32 = 0xA3;
        const VK_LMENU: u32 = 0xA4;
        const VK_RMENU: u32 = 0xA5;

        #[derive(Default)]
        struct TapState {
            mode: u8,
            is_down: bool,
            other_key_pressed: bool,
            down_at: Option<Instant>,
            last_tap_at: Option<Instant>,
        }

        static TAP_STATE: Mutex<Option<TapState>> = Mutex::new(None);

        fn matches_mode(mode: u8, vk: u32) -> bool {
            match mode {
                1 => vk == VK_MENU || vk == VK_LMENU || vk == VK_RMENU,
                2 => vk == VK_CONTROL || vk == VK_LCONTROL || vk == VK_RCONTROL,
                3 => vk == VK_SHIFT || vk == VK_LSHIFT || vk == VK_RSHIFT,
                _ => false,
            }
        }

        unsafe extern "system" fn ll_keyboard_proc(
            code: i32,
            wparam: WPARAM,
            lparam: LPARAM,
        ) -> LRESULT {
            if code >= 0 {
                let mode = DOUBLE_TAP_MODE.load(Ordering::Relaxed);
                if mode != 0 {
                    let kb = &*(lparam as *const KBDLLHOOKSTRUCT);
                    let msg = wparam as u32;
                    let is_down_msg = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
                    let is_up_msg = msg == WM_KEYUP || msg == WM_SYSKEYUP;

                    if is_down_msg || is_up_msg {
                        let mut triggered = false;
                        if let Ok(mut guard) = TAP_STATE.lock() {
                            let state = guard.get_or_insert_with(TapState::default);
                            if state.mode != mode {
                                *state = TapState {
                                    mode,
                                    ..TapState::default()
                                };
                            }

                            let now = Instant::now();
                            let is_target = matches_mode(mode, kb.vkCode);

                            if is_down_msg {
                                if is_target {
                                    if !state.is_down {
                                        state.is_down = true;
                                        state.other_key_pressed = false;
                                        state.down_at = Some(now);
                                    }
                                } else {
                                    state.other_key_pressed = true;
                                    state.last_tap_at = None;
                                }
                            } else if is_up_msg && is_target {
                                let clean_tap = state.is_down
                                    && !state.other_key_pressed
                                    && state
                                        .down_at
                                        .map(|t| now.duration_since(t) <= Duration::from_millis(320))
                                        .unwrap_or(false);
                                state.is_down = false;
                                state.down_at = None;

                                if clean_tap {
                                    if let Some(prev) = state.last_tap_at {
                                        if now.duration_since(prev) <= Duration::from_millis(420) {
                                            state.last_tap_at = None;
                                            triggered = true;
                                        } else {
                                            state.last_tap_at = Some(now);
                                        }
                                    } else {
                                        state.last_tap_at = Some(now);
                                    }
                                } else {
                                    state.last_tap_at = None;
                                }
                            }
                        }

                        if triggered {
                            if let Some(app) = HOOK_APP_HANDLE.get() {
                                let app_clone = app.clone();
                                let _ = app.run_on_main_thread(move || {
                                    if let Some(window) = app_clone.get_webview_window("main") {
                                        toggle_window(&window);
                                    }
                                });
                            }
                        }
                    }
                }
            }

            CallNextHookEx(null_mut(), code, wparam, lparam)
        }

        unsafe {
            let hmod = GetModuleHandleW(null());
            let hook = SetWindowsHookExW(WH_KEYBOARD_LL, Some(ll_keyboard_proc), hmod, 0);
            if hook.is_null() {
                HOOK_STARTED.store(false, Ordering::SeqCst);
                return;
            }
            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    });
}

#[cfg(not(windows))]
fn ensure_double_tap_hook(_app: &AppHandle) {}

#[cfg(windows)]
fn remove_native_window_border(window: &WebviewWindow) {
    use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_BORDER_COLOR};
    const DWMWA_COLOR_NONE: u32 = 0xFFFF_FFFE;
    if let Ok(hwnd) = window.hwnd() {
        unsafe {
            let color = DWMWA_COLOR_NONE;
            let _ = DwmSetWindowAttribute(
                hwnd.0 as _,
                DWMWA_BORDER_COLOR as u32,
                &color as *const u32 as *const _,
                std::mem::size_of::<u32>() as u32,
            );
        }
    }
}

#[cfg(not(windows))]
fn remove_native_window_border(_window: &WebviewWindow) {}

fn position_top_center(window: &WebviewWindow) {
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten());

    if let (Some(mon), Ok(win_size)) = (monitor, window.outer_size()) {
        let mon_pos = mon.position();
        let mon_size = mon.size();
        let x = mon_pos.x + (mon_size.width as i32 - win_size.width as i32) / 2;
        let y = mon_pos.y + ((mon_size.height as f64) * 0.22).round() as i32;
        let _ = window.set_position(PhysicalPosition::new(x, y));
    }
}

fn toggle_window(window: &WebviewWindow) {
    let is_visible = window.is_visible().unwrap_or(false);
    let is_focused = window.is_focused().unwrap_or(false);
    if is_visible && is_focused {
        let _ = window.hide();
    } else {
        if !IN_TOOL_MODE.load(Ordering::Relaxed) {
            position_top_center(window);
        }
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if !IN_TOOL_MODE.load(Ordering::Relaxed) {
            position_top_center(&window);
        }
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[tauri::command]
fn set_auto_hide_enabled(enabled: bool) {
    AUTO_HIDE_ENABLED.store(enabled, Ordering::Relaxed);
}

/// Switches window behavior between quick-launcher ("search") and working utility ("tool") mode.
#[tauri::command]
fn set_panel_mode(window: WebviewWindow, mode: String, pinned: bool) {
    let is_tool = mode == "tool";
    IN_TOOL_MODE.store(is_tool, Ordering::Relaxed);

    if is_tool {
        let _ = window.set_always_on_top(pinned);
        let _ = window.set_skip_taskbar(false);
        let _ = window.set_resizable(true);
    } else {
        let _ = window.set_always_on_top(true);
        let _ = window.set_skip_taskbar(true);
        let _ = window.set_resizable(false);
    }
}

#[tauri::command]
fn hide_panel(window: WebviewWindow) {
    let _ = window.hide();
}

#[tauri::command]
fn resize_panel(window: WebviewWindow, width: f64, height: f64) {
    let prev_pos = window.outer_position().ok();
    let prev_outer = window.outer_size().ok();

    let _ = window.set_size(LogicalSize::new(width, height));

    // Compare actual outer widths before & after so DWM frame/shadow borders cancel out
    if let (Some(pos), Some(old_outer), Ok(new_outer)) =
        (prev_pos, prev_outer, window.outer_size())
    {
        let delta_x = (old_outer.width as i32 - new_outer.width as i32) / 2;
        if delta_x != 0 {
            let _ = window.set_position(PhysicalPosition::new(pos.x + delta_x, pos.y));
        }
    }
}

#[tauri::command]
fn update_global_shortcut(app: AppHandle, shortcut: String) -> Result<String, String> {
    let trimmed = shortcut.trim();
    if trimmed.is_empty() {
        return Err("快捷键不能为空".to_string());
    }

    // Handle double-tap modifier shortcuts (Alt+Alt, Control+Control, Shift+Shift)
    if let Some(mode) = parse_double_tap_mode(trimmed) {
        if let Ok(mut guard) = CURRENT_SHORTCUT.lock() {
            if let Some(old) = guard.take() {
                let _ = app.global_shortcut().unregister(old);
            }
        }
        ensure_double_tap_hook(&app);
        DOUBLE_TAP_MODE.store(mode, Ordering::Relaxed);
        let canonical = match mode {
            1 => "Alt+Alt",
            2 => "Control+Control",
            _ => "Shift+Shift",
        };
        return Ok(canonical.to_string());
    }

    let new_shortcut = Shortcut::from_str(trimmed)
        .map_err(|_| format!("不支持的快捷键格式: {}", trimmed))?;

    let mut guard = CURRENT_SHORTCUT
        .lock()
        .map_err(|_| "快捷键状态锁定失败".to_string())?;

    let prev_double = DOUBLE_TAP_MODE.swap(0, Ordering::Relaxed);

    if guard.as_ref() == Some(&new_shortcut) {
        return Ok(trimmed.to_string());
    }

    let previous = *guard;
    if let Some(old) = previous {
        let _ = app.global_shortcut().unregister(old);
    }

    match app.global_shortcut().register(new_shortcut) {
        Ok(()) => {
            *guard = Some(new_shortcut);
            Ok(trimmed.to_string())
        }
        Err(err) => {
            // Roll back to previous working shortcut if new one fails
            if let Some(old) = previous {
                let _ = app.global_shortcut().register(old);
            } else if prev_double != 0 {
                DOUBLE_TAP_MODE.store(prev_double, Ordering::Relaxed);
            }
            Err(format!("注册快捷键失败（可能已被其他程序占用）: {}", err))
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    let autostart = std::env::args_os().any(|arg| arg == autostart::ARG);
    #[cfg(not(windows))]
    let autostart = false;

    let mut context = tauri::generate_context!();
    if autostart {
        if let Some(main) = context
            .config_mut()
            .app
            .windows
            .iter_mut()
            .find(|w| w.label == "main")
        {
            // Keep visible=true during WebView2 creation so wry's DragDropController registers
            // IDropTarget on all child HWNDs; start off-screen and unfocused to avoid flashing.
            main.center = false;
            main.x = Some(-32000.0);
            main.y = Some(-32000.0);
            main.focus = false;
        }
    }
    tauri::Builder::default()
        .register_uri_scheme_protocol("panelpkg", |ctx, req| {
            plugins::asset(ctx.app_handle(), req.uri().path())
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        if let Some(window) = app.get_webview_window("main") {
                            toggle_window(&window);
                        }
                    }
                })
                .build(),
        )
        .setup(move |app| {
            // Register default Alt+Space shortcut
            let shortcut = Shortcut::new(Some(Modifiers::ALT), Code::Space);
            match app.global_shortcut().register(shortcut) {
                Ok(()) => {
                    if let Ok(mut guard) = CURRENT_SHORTCUT.lock() {
                        *guard = Some(shortcut);
                    }
                }
                Err(err) => {
                    eprintln!("Failed to register Alt+Space shortcut: {}", err);
                }
            }

            // Setup system tray
            let show_item = MenuItem::with_id(app, "toggle", "显示 / 隐藏面板", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Tools Panel (Alt + Space)")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "toggle" => {
                        if let Some(window) = app.get_webview_window("main") {
                            toggle_window(&window);
                        }
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            tray_builder.build(app)?;

            // Remove Win11 native grey hairline border, position at upper-center, and auto-hide on blur
            if let Some(window) = app.get_webview_window("main") {
                remove_native_window_border(&window);
                if autostart {
                    let _ = window.hide();
                }
                position_top_center(&window);
                let win_clone = window.clone();
                window.on_window_event(move |event| {
                    if let WindowEvent::Focused(false) = event {
                        if !IN_TOOL_MODE.load(Ordering::Relaxed)
                            && AUTO_HIDE_ENABLED.load(Ordering::Relaxed)
                        {
                            let _ = win_clone.hide();
                        }
                    }
                });
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            #[cfg(windows)]
            autostart::get_autostart,
            #[cfg(windows)]
            autostart::set_autostart,
            plugins::list_plugins,
            plugins::edit_plugins,
            plugins::plugin_html,
            plugins::read_plugin_input,
            plugins::download_plugin_image,
            #[cfg(windows)]
            color_picker::pick_screen_color,
            set_auto_hide_enabled,
            set_panel_mode,
            hide_panel,
            resize_panel,
            update_global_shortcut,
            clipboard::peek_clipboard,
            clipboard::read_clipboard_image_base64,
            everything::search_everything,
            everything::check_everything_status,
            everything::open_local_path,
            apps::list_apps,
            image_compress::inspect_images_meta,
            image_compress::compress_image,
            image_compress::save_base64_file,
            image_compress::save_images_as_zip,
            image_compress::replace_original_image,
            ocr::list_ocr_languages,
            ocr::check_local_ocr_support,
            ocr::recognize_ocr,
            translate::translate_text,
        ])
        .run(context)
        .expect("error while running Tools Panel");
}
