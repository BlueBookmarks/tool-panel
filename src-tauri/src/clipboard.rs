use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardSnapshot {
    pub seq: u32,
    pub unchanged: bool,
    /// "none" | "imageFiles" | "imageBitmap" | "text"
    pub kind: String,
    pub image_paths: Vec<String>,
    pub file_paths: Vec<String>,
    pub text: Option<String>,
}

const IMAGE_EXTS: &[&str] = &["png", "jpg", "jpeg", "webp", "bmp", "gif"];

pub fn is_supported_image_path(path: &str) -> bool {
    std::path::Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|ext| IMAGE_EXTS.iter().any(|allowed| ext.eq_ignore_ascii_case(allowed)))
        .unwrap_or(false)
}

#[cfg(windows)]
mod win {
    use super::{is_supported_image_path, ClipboardSnapshot};
    use base64::Engine;
    use image::ImageEncoder;
    use std::ptr::null_mut;
    use windows_sys::Win32::Graphics::Gdi::BITMAPINFOHEADER;
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, GetClipboardData, GetClipboardSequenceNumber, IsClipboardFormatAvailable,
        OpenClipboard,
    };
    use windows_sys::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
    use windows_sys::Win32::UI::Shell::{DragQueryFileW, HDROP};

    const CF_DIB: u32 = 8;
    const CF_UNICODETEXT: u32 = 13;
    const CF_HDROP: u32 = 15;

    pub fn peek_clipboard(since_seq: Option<u32>) -> ClipboardSnapshot {
        unsafe {
            let seq = GetClipboardSequenceNumber();
            if since_seq == Some(seq) {
                return ClipboardSnapshot {
                    seq,
                    unchanged: true,
                    kind: "none".to_string(),
                    image_paths: Vec::new(),
                    file_paths: Vec::new(),
                    text: None,
                };
            }

            let has_hdrop = IsClipboardFormatAvailable(CF_HDROP) != 0;
            let has_dib = IsClipboardFormatAvailable(CF_DIB) != 0;
            let has_text = IsClipboardFormatAvailable(CF_UNICODETEXT) != 0;

            if !has_hdrop && !has_dib && !has_text {
                return ClipboardSnapshot {
                    seq,
                    unchanged: false,
                    kind: "none".to_string(),
                    image_paths: Vec::new(),
                    file_paths: Vec::new(),
                    text: None,
                };
            }

            if OpenClipboard(null_mut()) == 0 {
                return ClipboardSnapshot {
                    seq,
                    unchanged: false,
                    kind: "none".to_string(),
                    image_paths: Vec::new(),
                    file_paths: Vec::new(),
                    text: None,
                };
            }

            let snapshot = (|| -> ClipboardSnapshot {
                if has_hdrop {
                    let handle = GetClipboardData(CF_HDROP);
                    if !handle.is_null() {
                        let hdrop = handle as HDROP;
                        let count = DragQueryFileW(hdrop, 0xFFFF_FFFF, null_mut(), 0);
                        let mut paths = Vec::new();
                        for i in 0..count {
                            let len = DragQueryFileW(hdrop, i, null_mut(), 0);
                            if len > 0 {
                                let mut buf = vec![0u16; (len + 1) as usize];
                                DragQueryFileW(hdrop, i, buf.as_mut_ptr(), len + 1);
                                let p = String::from_utf16_lossy(&buf[..len as usize]);
                                if std::path::Path::new(&p).is_file() {
                                    paths.push(p);
                                }
                            }
                        }
                        if !paths.is_empty() {
                            let image_paths: Vec<_> = paths.iter().filter(|p| is_supported_image_path(p)).cloned().collect();
                            return ClipboardSnapshot {
                                seq,
                                unchanged: false,
                                kind: if image_paths.is_empty() { "files" } else { "imageFiles" }.to_string(),
                                image_paths,
                                file_paths: paths,
                                text: None,
                            };
                        }
                    }
                }

                if has_dib {
                    return ClipboardSnapshot {
                        seq,
                        unchanged: false,
                        kind: "imageBitmap".to_string(),
                        image_paths: Vec::new(),
                        file_paths: Vec::new(),
                        text: None,
                    };
                }

                if has_text {
                    let handle = GetClipboardData(CF_UNICODETEXT);
                    if !handle.is_null() {
                        let ptr = GlobalLock(handle) as *const u16;
                        if !ptr.is_null() {
                            let max_bytes = GlobalSize(handle);
                            let max_u16 = (max_bytes / 2).min(65536);
                            let mut len = 0usize;
                            while len < max_u16 && *ptr.add(len) != 0 {
                                len += 1;
                            }
                            let text = String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len));
                            GlobalUnlock(handle);
                            if !text.trim().is_empty() {
                                return ClipboardSnapshot {
                                    seq,
                                    unchanged: false,
                                    kind: "text".to_string(),
                                    image_paths: Vec::new(),
                                    file_paths: Vec::new(),
                                    text: Some(text),
                                };
                            }
                        }
                    }
                }

                ClipboardSnapshot {
                    seq,
                    unchanged: false,
                    kind: "none".to_string(),
                    image_paths: Vec::new(),
                    file_paths: Vec::new(),
                    text: None,
                }
            })();

            CloseClipboard();
            snapshot
        }
    }

    /// Reads CF_DIB bitmap from Windows clipboard and encodes it as PNG base64.
    pub fn read_clipboard_image_png_base64() -> Result<String, String> {
        unsafe {
            if IsClipboardFormatAvailable(CF_DIB) == 0 {
                return Err("剪贴板中没有图片数据".to_string());
            }
            if OpenClipboard(null_mut()) == 0 {
                return Err("无法打开系统剪贴板".to_string());
            }

            let res = (|| -> Result<String, String> {
                let handle = GetClipboardData(CF_DIB);
                if handle.is_null() {
                    return Err("读取剪贴板位图失败".to_string());
                }
                let size = GlobalSize(handle);
                if size < std::mem::size_of::<BITMAPINFOHEADER>() {
                    return Err("剪贴板位图格式无效".to_string());
                }
                let ptr = GlobalLock(handle) as *const u8;
                if ptr.is_null() {
                    return Err("锁定剪贴板内存失败".to_string());
                }

                let dib_bytes = std::slice::from_raw_parts(ptr, size).to_vec();
                GlobalUnlock(handle);

                // Wrap raw DIB with a 14-byte BITMAPFILEHEADER so `image` crate decodes all bit depths cleanly
                let header = &*(dib_bytes.as_ptr() as *const BITMAPINFOHEADER);
                let header_size = header.biSize as usize;
                let color_table_entries = if header.biClrUsed > 0 {
                    header.biClrUsed as usize
                } else if header.biBitCount <= 8 {
                    1usize << header.biBitCount
                } else if header.biCompression == 3 && header_size == 40 {
                    // BI_BITFIELDS has 3 DWORD color masks after 40-byte BITMAPINFOHEADER
                    3
                } else {
                    0
                };
                let pixel_offset = (14 + header_size + color_table_entries * 4) as u32;
                let file_size = (14 + dib_bytes.len()) as u32;

                let mut bmp = Vec::with_capacity(14 + dib_bytes.len());
                bmp.extend_from_slice(b"BM");
                bmp.extend_from_slice(&file_size.to_le_bytes());
                bmp.extend_from_slice(&0u32.to_le_bytes());
                bmp.extend_from_slice(&pixel_offset.to_le_bytes());
                bmp.extend_from_slice(&dib_bytes);

                let img = image::load_from_memory_with_format(&bmp, image::ImageFormat::Bmp)
                    .map_err(|e| format!("解析剪贴板图片失败: {}", e))?;
                let rgba = img.to_rgba8();
                let mut png_bytes = Vec::new();
                image::codecs::png::PngEncoder::new(&mut png_bytes)
                    .write_image(&rgba, img.width(), img.height(), image::ExtendedColorType::Rgba8)
                    .map_err(|e| format!("PNG 编码失败: {}", e))?;

                Ok(base64::engine::general_purpose::STANDARD.encode(png_bytes))
            })();

            CloseClipboard();
            res
        }
    }
}

#[tauri::command]
pub fn peek_clipboard(since_seq: Option<u32>) -> ClipboardSnapshot {
    #[cfg(windows)]
    {
        win::peek_clipboard(since_seq)
    }
    #[cfg(not(windows))]
    {
        let _ = since_seq;
        ClipboardSnapshot {
            seq: 0,
            unchanged: false,
            kind: "none".to_string(),
            image_paths: Vec::new(),
            file_paths: Vec::new(),
            text: None,
        }
    }
}

#[tauri::command]
pub fn read_clipboard_image_base64() -> Result<String, String> {
    #[cfg(windows)]
    {
        win::read_clipboard_image_png_base64()
    }
    #[cfg(not(windows))]
    {
        Err("仅支持 Windows".to_string())
    }
}
