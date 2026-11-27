use base64::Engine;
use image::codecs::jpeg::JpegEncoder;
use image::codecs::webp::WebPEncoder;
use image::ImageEncoder;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::File;
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageMetaInput {
    pub id: String,
    pub source_path: Option<String>,
    pub data_base64: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageMetaResult {
    pub id: String,
    pub original_size: usize,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressImageRequest {
    pub data_base64: Option<String>,
    pub source_path: Option<String>,
    pub file_name: String,
    /// "auto" | "png" | "jpeg" | "webp"
    pub format: String,
    /// "lossless" | "visual" | "custom"
    pub mode: Option<String>,
    /// 10..=100 (used when mode == "custom")
    pub quality: u8,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressImageResult {
    pub original_size: usize,
    pub compressed_size: usize,
    pub output_format: String,
    pub output_ext: String,
    pub suggested_name: String,
    pub width: u32,
    pub height: u32,
    pub data_base64: String,
    pub data_url: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceFileResult {
    pub final_path: String,
    pub replaced_in_place: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZipImageEntry {
    pub file_name: String,
    pub data_base64: String,
}

fn strip_data_url_prefix(input: &str) -> &str {
    match input.find("base64,") {
        Some(idx) => &input[idx + 7..],
        None => input,
    }
}

fn replace_extension(file_name: &str, new_ext: &str) -> String {
    let stem = Path::new(file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("image");
    format!("{}_compressed.{}", stem, new_ext)
}

fn sanitize_zip_entry_name(name: &str) -> String {
    let base = Path::new(name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("image.png");
    let cleaned: String = base
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            _ => c,
        })
        .collect();
    if cleaned.trim().is_empty() {
        "image.png".to_string()
    } else {
        cleaned
    }
}

fn deduplicate_zip_name(name: &str, used: &mut HashSet<String>) -> String {
    let safe = sanitize_zip_entry_name(name);
    if used.insert(safe.to_lowercase()) {
        return safe;
    }

    let path = Path::new(&safe);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("image");
    let ext = path.extension().and_then(|s| s.to_str());

    let mut idx = 2usize;
    loop {
        let candidate = match ext {
            Some(e) if !e.is_empty() => format!("{} ({}).{}", stem, idx, e),
            _ => format!("{} ({})", stem, idx),
        };
        if used.insert(candidate.to_lowercase()) {
            return candidate;
        }
        idx += 1;
    }
}

/// Reads image file size and header dimensions without decoding full pixel buffers.
#[tauri::command]
pub async fn inspect_images_meta(inputs: Vec<ImageMetaInput>) -> Vec<ImageMetaResult> {
    tauri::async_runtime::spawn_blocking(move || {
        inputs
            .into_iter()
            .map(|item| {
                if let Some(path) = item.source_path.as_deref().filter(|p| !p.trim().is_empty()) {
                    let size = std::fs::metadata(path).map(|m| m.len() as usize).unwrap_or(0);
                    let (width, height) = image::image_dimensions(path).unwrap_or((0, 0));
                    ImageMetaResult {
                        id: item.id,
                        original_size: size,
                        width,
                        height,
                    }
                } else if let Some(b64) = item.data_base64.as_deref() {
                    let raw = strip_data_url_prefix(b64.trim());
                    if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(raw) {
                        let size = bytes.len();
                        let (width, height) = image::ImageReader::new(Cursor::new(&bytes))
                            .with_guessed_format()
                            .ok()
                            .and_then(|r| r.into_dimensions().ok())
                            .unwrap_or((0, 0));
                        ImageMetaResult {
                            id: item.id,
                            original_size: size,
                            width,
                            height,
                        }
                    } else {
                        ImageMetaResult {
                            id: item.id,
                            original_size: 0,
                            width: 0,
                            height: 0,
                        }
                    }
                } else {
                    ImageMetaResult {
                        id: item.id,
                        original_size: 0,
                        width: 0,
                        height: 0,
                    }
                }
            })
            .collect()
    })
    .await
    .unwrap_or_default()
}

fn encode_png_lossless(
    img: &image::DynamicImage,
    original_png: Option<&[u8]>,
) -> Result<Vec<u8>, String> {
    let source_png = if let Some(bytes) = original_png {
        bytes.to_vec()
    } else {
        let mut buf = Vec::new();
        let rgba = img.to_rgba8();
        image::codecs::png::PngEncoder::new(&mut buf)
            .write_image(
                &rgba,
                img.width(),
                img.height(),
                image::ExtendedColorType::Rgba8,
            )
            .map_err(|e| format!("PNG 编码失败: {}", e))?;
        buf
    };

    let mut opts = oxipng::Options::from_preset(2);
    opts.strip = oxipng::StripChunks::Safe;
    let optimized = oxipng::optimize_from_memory(&source_png, &opts)
        .map_err(|e| format!("PNG 无损优化失败: {}", e))?;
    if optimized.len() < source_png.len() {
        Ok(optimized)
    } else {
        Ok(source_png)
    }
}

/// TinyPNG-style perceptual PNG compression via libimagequant (256-color RGBA palette) + oxipng.
fn encode_png_quantized(
    img: &image::DynamicImage,
    min_quality: u8,
    max_quality: u8,
) -> Result<Vec<u8>, String> {
    let width = img.width();
    let height = img.height();
    let rgba_img = img.to_rgba8();

    let pixels: Vec<imagequant::RGBA> = rgba_img
        .pixels()
        .map(|p| imagequant::RGBA::new(p[0], p[1], p[2], p[3]))
        .collect();

    let mut liq = imagequant::new();
    let _ = liq.set_speed(4);
    let _ = liq.set_quality(min_quality, max_quality);

    let mut liq_img = liq
        .new_image(pixels, width as usize, height as usize, 0.0)
        .map_err(|e| format!("初始化量化图像失败: {}", e))?;
    let mut quant_res = liq
        .quantize(&mut liq_img)
        .map_err(|e| format!("PNG 调色板量化失败: {}", e))?;
    let _ = quant_res.set_dithering_level(1.0);
    let (palette, indexed_pixels) = quant_res
        .remapped(&mut liq_img)
        .map_err(|e| format!("生成索引像素失败: {}", e))?;

    let mut raw_png = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut raw_png, width, height);
        encoder.set_color(png::ColorType::Indexed);
        encoder.set_depth(png::BitDepth::Eight);

        let mut plte = Vec::with_capacity(palette.len() * 3);
        let mut trns = Vec::with_capacity(palette.len());
        let mut has_alpha = false;
        for c in &palette {
            plte.push(c.r);
            plte.push(c.g);
            plte.push(c.b);
            trns.push(c.a);
            if c.a < 255 {
                has_alpha = true;
            }
        }
        encoder.set_palette(plte);
        if has_alpha {
            encoder.set_trns(trns);
        }

        let mut writer = encoder
            .write_header()
            .map_err(|e| format!("写入 PNG 文件头失败: {}", e))?;
        writer
            .write_image_data(&indexed_pixels)
            .map_err(|e| format!("写入 PNG 数据失败: {}", e))?;
    }

    let mut opts = oxipng::Options::from_preset(2);
    opts.strip = oxipng::StripChunks::Safe;
    Ok(oxipng::optimize_from_memory(&raw_png, &opts).unwrap_or(raw_png))
}

fn compress_image_sync(req: CompressImageRequest) -> Result<CompressImageResult, String> {
    let input_bytes =
        if let Some(path) = req.source_path.as_deref().filter(|p| !p.trim().is_empty()) {
            std::fs::read(path).map_err(|e| format!("读取原图失败: {}", e))?
        } else if let Some(b64) = req.data_base64.as_deref() {
            let raw_b64 = strip_data_url_prefix(b64.trim());
            base64::engine::general_purpose::STANDARD
                .decode(raw_b64)
                .map_err(|e| format!("图片数据解码失败: {}", e))?
        } else {
            return Err("缺少图片来源".to_string());
        };

    let original_size = input_bytes.len();
    let detected =
        image::guess_format(&input_bytes).map_err(|e| format!("无法识别图片格式: {}", e))?;

    let img =
        image::load_from_memory(&input_bytes).map_err(|e| format!("图片解析失败: {}", e))?;
    let width = img.width();
    let height = img.height();

    let target_fmt = match req.format.as_str() {
        "png" => "png",
        "jpeg" | "jpg" => "jpeg",
        "webp" => "webp",
        _ => match detected {
            image::ImageFormat::Png => "png",
            image::ImageFormat::WebP => "webp",
            _ => "jpeg",
        },
    };

    let mode = req.mode.as_deref().unwrap_or("visual");
    let custom_q = req.quality.clamp(10, 100);

    let mut output_bytes: Vec<u8> = Vec::new();
    let (mime, ext) = match target_fmt {
        "png" => {
            let orig_png = if detected == image::ImageFormat::Png {
                Some(input_bytes.as_slice())
            } else {
                None
            };

            let quantized = match mode {
                "lossless" => None,
                "custom" if custom_q >= 100 => None,
                "custom" => {
                    let min_q = custom_q.saturating_sub(15);
                    encode_png_quantized(&img, min_q, custom_q).ok()
                }
                _ => {
                    // "visual": TinyPNG-style perceptual quality sweet spot
                    encode_png_quantized(&img, 65, 85).ok()
                }
            };

            output_bytes = match quantized {
                Some(q_bytes) => {
                    if let Some(orig) = orig_png {
                        if q_bytes.len() < orig.len() {
                            q_bytes
                        } else {
                            encode_png_lossless(&img, Some(orig))?
                        }
                    } else {
                        q_bytes
                    }
                }
                None => encode_png_lossless(&img, orig_png)?,
            };

            ("image/png", "png")
        }
        "webp" => {
            let rgba = img.to_rgba8();
            WebPEncoder::new_lossless(&mut output_bytes)
                .encode(&rgba, width, height, image::ExtendedColorType::Rgba8)
                .map_err(|e| format!("WebP 编码失败: {}", e))?;
            if detected == image::ImageFormat::WebP && output_bytes.len() > input_bytes.len() {
                output_bytes = input_bytes;
            }
            ("image/webp", "webp")
        }
        _ => {
            let jpeg_q = match mode {
                "lossless" => 95,
                "custom" => custom_q,
                _ => 82,
            };
            let rgb = img.to_rgb8();
            let mut cursor = Cursor::new(&mut output_bytes);
            let mut encoder = JpegEncoder::new_with_quality(&mut cursor, jpeg_q);
            encoder
                .encode(&rgb, width, height, image::ExtendedColorType::Rgb8)
                .map_err(|e| format!("JPEG 压缩失败: {}", e))?;
            if detected == image::ImageFormat::Jpeg && output_bytes.len() > input_bytes.len() {
                output_bytes = input_bytes;
            }
            ("image/jpeg", "jpg")
        }
    };

    let compressed_size = output_bytes.len();
    let out_b64 = base64::engine::general_purpose::STANDARD.encode(&output_bytes);
    let data_url = format!("data:{};base64,{}", mime, out_b64);

    Ok(CompressImageResult {
        original_size,
        compressed_size,
        output_format: target_fmt.to_string(),
        output_ext: ext.to_string(),
        suggested_name: replace_extension(&req.file_name, ext),
        width,
        height,
        data_base64: out_b64,
        data_url,
    })
}

#[tauri::command]
pub async fn compress_image(req: CompressImageRequest) -> Result<CompressImageResult, String> {
    tauri::async_runtime::spawn_blocking(move || compress_image_sync(req))
        .await
        .map_err(|e| format!("压缩任务执行失败: {}", e))?
}

#[tauri::command]
pub fn save_base64_file(path: String, data_base64: String) -> Result<(), String> {
    let raw_b64 = strip_data_url_prefix(data_base64.trim());
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw_b64)
        .map_err(|e| format!("数据解码失败: {}", e))?;
    std::fs::write(&path, bytes).map_err(|e| format!("写入文件失败: {}", e))
}

#[tauri::command]
pub async fn save_images_as_zip(
    path: String,
    entries: Vec<ZipImageEntry>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if entries.is_empty() {
            return Err("没有可打包的图片".to_string());
        }

        let file = File::create(&path).map_err(|e| format!("创建压缩包失败: {}", e))?;
        let mut zip = ZipWriter::new(file);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        let mut used_names = HashSet::new();

        for entry in entries {
            let raw_b64 = strip_data_url_prefix(entry.data_base64.trim());
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(raw_b64)
                .map_err(|e| format!("图片数据解码失败: {}", e))?;

            let entry_name = deduplicate_zip_name(&entry.file_name, &mut used_names);
            zip.start_file(entry_name, options)
                .map_err(|e| format!("写入压缩包条目失败: {}", e))?;
            zip.write_all(&bytes)
                .map_err(|e| format!("写入压缩包数据失败: {}", e))?;
        }

        zip.finish()
            .map_err(|e| format!("完成压缩包写入失败: {}", e))?;
        Ok(())
    })
    .await
    .map_err(|e| format!("打包任务异常: {}", e))?
}

/// Safely replaces an original image file on disk via a temporary sibling file.
/// If the user converted format (e.g. PNG -> JPG), writes the new extension file and removes the old one.
#[tauri::command]
pub fn replace_original_image(
    source_path: String,
    output_ext: String,
    data_base64: String,
) -> Result<ReplaceFileResult, String> {
    let orig = PathBuf::from(&source_path);
    if !orig.is_file() {
        return Err(format!("原文件不存在: {}", source_path));
    }
    let parent = orig
        .parent()
        .ok_or_else(|| "无法定位原文件所在目录".to_string())?;
    let stem = orig
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "原文件名无效".to_string())?;

    let raw_b64 = strip_data_url_prefix(data_base64.trim());
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw_b64)
        .map_err(|e| format!("数据解码失败: {}", e))?;

    let orig_ext = orig
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let norm_out = output_ext.trim_start_matches('.').to_lowercase();

    let same_format = orig_ext == norm_out
        || (orig_ext == "jpeg" && norm_out == "jpg")
        || (orig_ext == "jpg" && norm_out == "jpeg");

    let target_path = if same_format {
        orig.clone()
    } else {
        parent.join(format!("{}.{}", stem, norm_out))
    };

    // Write to a sibling temp file first so a crash/failure never corrupts the original file
    let tmp_path = parent.join(format!(".{}.toolspanel.tmp", stem));
    std::fs::write(&tmp_path, &bytes).map_err(|e| format!("写入临时文件失败: {}", e))?;

    if let Err(err) = std::fs::rename(&tmp_path, &target_path) {
        if let Err(write_err) = std::fs::write(&target_path, &bytes) {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(format!("替换文件失败: {} / {}", err, write_err));
        }
        let _ = std::fs::remove_file(&tmp_path);
    }

    if !same_format && target_path != orig {
        let _ = std::fs::remove_file(&orig);
    }

    Ok(ReplaceFileResult {
        final_path: target_path.to_string_lossy().to_string(),
        replaced_in_place: same_format,
    })
}
