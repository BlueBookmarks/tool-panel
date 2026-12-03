use std::ptr::{null, null_mut};
use std::sync::Mutex;
use tauri::WebviewWindow;
use windows_sys::Win32::Foundation::{
    GetLastError, ERROR_CLASS_ALREADY_EXISTS, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM,
};
use windows_sys::Win32::Graphics::Dwm::{DwmFlush, DwmSetWindowAttribute, DWMWA_CLOAK};
use windows_sys::Win32::Graphics::Gdi::*;
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

static PICKER: Mutex<()> = Mutex::new(());

const CELLS: i32 = 9;
const CELL: i32 = 15;
const DIAMETER: i32 = CELLS * CELL;

// Keep the source pixels separate from the overlay so grid lines never enter a sample.
struct Desktop {
    dc: HDC,
    bitmap: HBITMAP,
    previous: HGDIOBJ,
    left: i32,
    top: i32,
}

impl Drop for Desktop {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.dc, self.previous);
            DeleteObject(self.bitmap);
            DeleteDC(self.dc);
        }
    }
}

impl Desktop {
    unsafe fn capture(bounds: RECT) -> Result<Self, String> {
        let screen = GetDC(null_mut());
        if screen.is_null() {
            return Err("无法读取桌面".into());
        }
        let width = bounds.right - bounds.left;
        let height = bounds.bottom - bounds.top;
        let dc = CreateCompatibleDC(screen);
        let bitmap = CreateCompatibleBitmap(screen, width, height);
        let previous = SelectObject(dc, bitmap);
        let desktop = Self {
            dc,
            bitmap,
            previous,
            left: bounds.left,
            top: bounds.top,
        };
        let ok = !previous.is_null()
            && BitBlt(
                dc,
                0,
                0,
                width,
                height,
                screen,
                bounds.left,
                bounds.top,
                SRCCOPY | CAPTUREBLT,
            ) != 0;
        ReleaseDC(null_mut(), screen);
        if !ok {
            return Err("无法采集屏幕像素".into());
        }
        Ok(desktop)
    }

    unsafe fn color(&self, point: POINT) -> Result<String, String> {
        let color = GetPixel(self.dc, point.x - self.left, point.y - self.top);
        if color == u32::MAX {
            return Err("无法读取该位置的颜色".into());
        }
        Ok(format!(
            "#{:02X}{:02X}{:02X}",
            color & 255,
            (color >> 8) & 255,
            (color >> 16) & 255
        ))
    }

    fn lens(&self, point: POINT) -> RECT {
        let left = point.x - self.left - DIAMETER / 2;
        let top = point.y - self.top - DIAMETER / 2;
        RECT {
            left,
            top,
            right: left + DIAMETER,
            bottom: top + DIAMETER,
        }
    }

    unsafe fn paint(&self, overlay: HWND, point: POINT) {
        let mut paint: PAINTSTRUCT = std::mem::zeroed();
        let dc = BeginPaint(overlay, &mut paint);
        let dirty = paint.rcPaint;
        BitBlt(
            dc,
            dirty.left,
            dirty.top,
            dirty.right - dirty.left,
            dirty.bottom - dirty.top,
            self.dc,
            dirty.left,
            dirty.top,
            SRCCOPY,
        );
        let lens = self.lens(point);
        let saved = SaveDC(dc);
        let circle = CreateEllipticRgnIndirect(&lens);
        SelectClipRgn(dc, circle);
        DeleteObject(circle);
        // Outside the desktop there is no source pixel (e.g. at a monitor edge).
        FillRect(dc, &lens, GetStockObject(LTGRAY_BRUSH));
        SetStretchBltMode(dc, COLORONCOLOR);
        StretchBlt(
            dc,
            lens.left,
            lens.top,
            DIAMETER,
            DIAMETER,
            self.dc,
            point.x - self.left - CELLS / 2,
            point.y - self.top - CELLS / 2,
            CELLS,
            CELLS,
            SRCCOPY,
        );
        SelectObject(dc, GetStockObject(DC_PEN));
        SetDCPenColor(dc, 0x888888);
        for i in 1..CELLS {
            let x = lens.left + i * CELL;
            let y = lens.top + i * CELL;
            MoveToEx(dc, x, lens.top, null_mut());
            LineTo(dc, x, lens.bottom);
            MoveToEx(dc, lens.left, y, null_mut());
            LineTo(dc, lens.right, y);
        }
        let left = lens.left + CELLS / 2 * CELL;
        let top = lens.top + CELLS / 2 * CELL;
        let mut center = RECT {
            left,
            top,
            right: left + CELL + 1,
            bottom: top + CELL + 1,
        };
        FrameRect(dc, &center, GetStockObject(BLACK_BRUSH));
        InflateRect(&mut center, -1, -1);
        FrameRect(dc, &center, GetStockObject(WHITE_BRUSH));
        RestoreDC(dc, saved);
        SelectObject(dc, GetStockObject(NULL_BRUSH));
        SelectObject(dc, GetStockObject(BLACK_PEN));
        Ellipse(dc, lens.left, lens.top, lens.right, lens.bottom);
        EndPaint(overlay, &paint);
    }
}

unsafe extern "system" fn picker_proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    if msg == WM_SETCURSOR {
        SetCursor(null_mut());
        return 1;
    }
    if msg == WM_ACTIVATE && w & 0xffff == WA_INACTIVE as usize {
        PostMessageW(hwnd, WM_CANCELMODE, 0, 0);
    }
    DefWindowProcW(hwnd, msg, w, l)
}

unsafe fn cloak_panel(panel: HWND, cloak: bool) -> Result<(), String> {
    let value = i32::from(cloak);
    let hr = DwmSetWindowAttribute(panel, DWMWA_CLOAK as u32, (&value as *const i32).cast(), 4);
    if hr < 0 {
        return Err(format!("无法切换面板显示状态 ({hr:#x})"));
    }
    Ok(())
}

unsafe fn select_point(panel: HWND) -> Result<Option<String>, String> {
    let class = windows_sys::w!("ToolsPanelColorPicker");
    let instance = GetModuleHandleW(null());
    let definition = WNDCLASSW {
        lpfnWndProc: Some(picker_proc),
        hInstance: instance,
        lpszClassName: class,
        ..std::mem::zeroed()
    };
    if RegisterClassW(&definition) == 0 && GetLastError() != ERROR_CLASS_ALREADY_EXISTS {
        return Err(std::io::Error::last_os_error().to_string());
    }
    let overlay = CreateWindowExW(
        WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
        class,
        class,
        WS_POPUP,
        GetSystemMetrics(SM_XVIRTUALSCREEN),
        GetSystemMetrics(SM_YVIRTUALSCREEN),
        GetSystemMetrics(SM_CXVIRTUALSCREEN),
        GetSystemMetrics(SM_CYVIRTUALSCREEN),
        null_mut(),
        null_mut(),
        instance,
        null(),
    );
    if overlay.is_null() {
        return Err(std::io::Error::last_os_error().to_string());
    }
    let result = (|| {
        if SetLayeredWindowAttributes(overlay, 0, 0, LWA_ALPHA) == 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        ShowWindow(overlay, SW_SHOW);
        SetForegroundWindow(overlay);
        if GetForegroundWindow() != overlay {
            return Err("取色器未获得焦点，请再次点击屏幕取色".into());
        }
        // Exclude the panel at the compositor, including when it is pinned.
        cloak_panel(panel, true)?;
        if DwmFlush() < 0 {
            return Err("等待桌面重绘失败".into());
        }
        let mut bounds = std::mem::zeroed();
        GetWindowRect(overlay, &mut bounds);
        let desktop = Desktop::capture(bounds)?;
        let mut point: POINT = std::mem::zeroed();
        GetCursorPos(&mut point);
        InvalidateRect(overlay, null(), 0);
        desktop.paint(overlay, point);
        if SetLayeredWindowAttributes(overlay, 0, 255, LWA_ALPHA) == 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        SetCursor(null_mut());
        let mut msg: MSG = std::mem::zeroed();
        loop {
            let status = GetMessageW(&mut msg, null_mut(), 0, 0);
            if status == -1 {
                return Err(std::io::Error::last_os_error().to_string());
            }
            if status == 0 {
                return Ok(None);
            }
            if msg.hwnd == overlay {
                match msg.message {
                    WM_PAINT => {
                        desktop.paint(overlay, point);
                        continue;
                    }
                    WM_MOUSEMOVE => {
                        InvalidateRect(overlay, &desktop.lens(point), 0);
                        point = msg.pt;
                        InvalidateRect(overlay, &desktop.lens(point), 0);
                        continue;
                    }
                    WM_LBUTTONUP => return desktop.color(msg.pt).map(Some),
                    WM_KEYDOWN if (0x25..=0x28).contains(&msg.wParam) => {
                        let (dx, dy) = match msg.wParam {
                            0x25 => (-1, 0),
                            0x26 => (0, -1),
                            0x27 => (1, 0),
                            _ => (0, 1),
                        };
                        SetCursorPos(point.x + dx, point.y + dy);
                    }
                    WM_KEYDOWN if msg.wParam == 0x0d => {
                        GetCursorPos(&mut point);
                        return desktop.color(point).map(Some);
                    }
                    WM_KEYDOWN if msg.wParam == 0x1b => return Ok(None),
                    WM_RBUTTONUP | WM_CLOSE | WM_CANCELMODE => return Ok(None),
                    _ => {}
                }
            }
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    })();
    DestroyWindow(overlay);
    cloak_panel(panel, false)?;
    result
}

#[tauri::command]
pub async fn pick_screen_color(window: WebviewWindow) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _session = PICKER.try_lock().map_err(|_| "已有取色器正在使用")?;
        // WebView2 can hold keyboard focus while the panel is the foreground window.
        let panel_hwnd = window.hwnd().map_err(|err| err.to_string())?.0;
        if unsafe { GetForegroundWindow() } != panel_hwnd {
            return Err("请先激活 Tools Panel 再取色".into());
        }
        let result = unsafe { select_point(panel_hwnd) };
        window.show().map_err(|err| err.to_string())?;
        window.set_focus().map_err(|err| err.to_string())?;
        result
    })
    .await
    .map_err(|err| err.to_string())?
}
