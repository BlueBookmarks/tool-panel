use base64::Engine;
use image::{DynamicImage, GenericImageView, ImageEncoder};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::time::Duration;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrRequest {
    pub data_base64: Option<String>,
    pub source_path: Option<String>,
    /// "local" | "llm"
    pub provider: Option<String>,
    /// "auto" or BCP-47 tag such as "zh-Hans-CN", "en-US" (for local OCR)
    pub language: Option<String>,
    // OpenAI-compatible multimodal LLM fields
    pub api_base_url: Option<String>,
    pub api_key: Option<String>,
    pub model: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrLanguageInfo {
    pub tag: String,
    pub display_name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalOcrSupport {
    pub supported: bool,
    pub has_chinese: bool,
    pub has_english: bool,
    pub languages: Vec<OcrLanguageInfo>,
    pub reason: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrResponse {
    pub text: String,
    pub width: u32,
    pub height: u32,
    pub language_tag: String,
    pub preview_data_url: Option<String>,
}

fn strip_data_url_prefix(input: &str) -> &str {
    match input.find("base64,") {
        Some(idx) => &input[idx + 7..],
        None => input,
    }
}

fn is_cjk_or_fullwidth(ch: char) -> bool {
    matches!(
        ch as u32,
        0x3000..=0x303F // CJK symbols & punctuation
        | 0x3040..=0x30FF // Hiragana & Katakana
        | 0x3400..=0x4DBF // CJK Ext A
        | 0x4E00..=0x9FFF // CJK Unified Ideographs
        | 0xF900..=0xFAFF // CJK Compatibility Ideographs
        | 0xFF00..=0xFFEF // Fullwidth ASCII & punctuation
    )
}

/// Joins WinRT OcrWord tokens cleanly: avoids inserting spaces between adjacent CJK characters
/// while preserving spaces between Latin/numeric words.
pub fn join_ocr_words(words: &[String]) -> String {
    let mut out = String::new();
    for raw in words {
        let word = raw.trim();
        if word.is_empty() {
            continue;
        }
        if let (Some(prev_ch), Some(curr_ch)) = (out.chars().last(), word.chars().next()) {
            let both_cjk = is_cjk_or_fullwidth(prev_ch) && is_cjk_or_fullwidth(curr_ch);
            let punct_glue = matches!(
                curr_ch,
                '，' | '。' | '、' | '；' | '：' | '？' | '！' | '）' | '】' | '》' | '」' | ',' | '.' | ';' | ':' | '?' | '!' | ')'
            ) || matches!(
                prev_ch,
                '，' | '。' | '、' | '；' | '：' | '？' | '！' | '（' | '【' | '《' | '「' | '('
            );
            if !both_cjk && !punct_glue {
                out.push(' ');
            }
        }
        out.push_str(word);
    }
    out
}

fn encode_png_data_url(img: &DynamicImage, max_dim: u32) -> Option<String> {
    let (w, h) = img.dimensions();
    let prepared = if w > max_dim || h > max_dim {
        img.resize(max_dim, max_dim, image::imageops::FilterType::Triangle)
    } else {
        img.clone()
    };
    let rgba = prepared.to_rgba8();
    let mut png_bytes = Vec::new();
    image::codecs::png::PngEncoder::new(&mut png_bytes)
        .write_image(
            &rgba,
            prepared.width(),
            prepared.height(),
            image::ExtendedColorType::Rgba8,
        )
        .ok()?;
    Some(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(png_bytes)
    ))
}

#[cfg(windows)]
mod win {
    use super::{join_ocr_words, LocalOcrSupport, OcrLanguageInfo, OcrResponse};
    use image::imageops::FilterType;
    use image::DynamicImage;
    use windows::core::HSTRING;
    use windows::Globalization::Language;
    use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Security::Cryptography::CryptographicBuffer;

    pub fn list_languages() -> Vec<OcrLanguageInfo> {
        let Ok(langs) = OcrEngine::AvailableRecognizerLanguages() else {
            return Vec::new();
        };
        let count = langs.Size().unwrap_or(0);
        let mut out = Vec::new();
        for i in 0..count {
            if let Ok(lang) = langs.GetAt(i) {
                let tag = lang.LanguageTag().map(|s| s.to_string()).unwrap_or_default();
                let display_name = lang.DisplayName().map(|s| s.to_string()).unwrap_or_default();
                if !tag.is_empty() {
                    out.push(OcrLanguageInfo { tag, display_name });
                }
            }
        }
        out
    }

    pub fn check_support() -> LocalOcrSupport {
        let languages = list_languages();
        if languages.is_empty() {
            return LocalOcrSupport {
                supported: false,
                has_chinese: false,
                has_english: false,
                languages,
                reason: Some(
                    "系统未检测到可用的 Windows OCR 语言包，请在 Windows「设置 → 时间和语言 → 语言和区域」安装中文或英文语言包，或切换为大模型识图。"
                        .to_string(),
                ),
            };
        }

        let has_chinese = languages.iter().any(|l| l.tag.starts_with("zh"));
        let has_english = languages.iter().any(|l| l.tag.starts_with("en"));

        // Verify that an OcrEngine instance can actually be initialized on this system
        let can_init = OcrEngine::TryCreateFromUserProfileLanguages().is_ok()
            || languages.iter().any(|info| {
                Language::CreateLanguage(&HSTRING::from(&info.tag))
                    .ok()
                    .and_then(|lang| OcrEngine::TryCreateFromLanguage(&lang).ok())
                    .is_some()
            });

        if !can_init {
            return LocalOcrSupport {
                supported: false,
                has_chinese,
                has_english,
                languages,
                reason: Some(
                    "Windows OCR 引擎初始化失败，请检查系统语言功能包是否完整，或切换为大模型识图。"
                        .to_string(),
                ),
            };
        }

        LocalOcrSupport {
            supported: true,
            has_chinese,
            has_english,
            languages,
            reason: None,
        }
    }

    fn create_engine(preferred_tag: Option<&str>) -> Result<OcrEngine, String> {
        if let Some(tag) = preferred_tag.filter(|t| !t.is_empty() && *t != "auto") {
            let htag = HSTRING::from(tag);
            let lang = Language::CreateLanguage(&htag)
                .map_err(|e| format!("无法识别语言标签 {}: {}", tag, e))?;
            return OcrEngine::TryCreateFromLanguage(&lang)
                .map_err(|_| format!("系统未安装 {} OCR 语言包", tag));
        }

        // Auto mode: prefer zh-Hans if installed (handles Chinese + English), else user profile languages
        if let Ok(langs) = OcrEngine::AvailableRecognizerLanguages() {
            let count = langs.Size().unwrap_or(0);
            for i in 0..count {
                if let Ok(lang) = langs.GetAt(i) {
                    if let Ok(tag) = lang.LanguageTag() {
                        let tag_str = tag.to_string();
                        if tag_str.starts_with("zh-Hans") {
                            if let Ok(engine) = OcrEngine::TryCreateFromLanguage(&lang) {
                                return Ok(engine);
                            }
                        }
                    }
                }
            }
        }

        OcrEngine::TryCreateFromUserProfileLanguages()
            .map_err(|_| "未找到可用的 Windows OCR 语言包，请在系统语言设置中添加中文或英文".to_string())
    }

    pub fn recognize(
        img: DynamicImage,
        language: Option<&str>,
        preview_data_url: Option<String>,
    ) -> Result<OcrResponse, String> {
        let orig_w = img.width();
        let orig_h = img.height();

        let max_dim = OcrEngine::MaxImageDimension().unwrap_or(4096).max(256);
        let prepared = if orig_w > max_dim || orig_h > max_dim {
            img.resize(max_dim, max_dim, FilterType::Lanczos3)
        } else if (orig_w < 220 || orig_h < 70) && orig_w * 2 <= max_dim && orig_h * 2 <= max_dim
        {
            // Small single-line UI screenshots recognize noticeably better when upscaled 2x
            img.resize_exact(orig_w * 2, orig_h * 2, FilterType::CatmullRom)
        } else {
            img
        };

        let w = prepared.width();
        let h = prepared.height();
        let rgba = prepared.to_rgba8();

        // Convert RGBA -> BGRA composited over opaque white so transparent PNG text reads cleanly
        let mut bgra = Vec::with_capacity((w * h * 4) as usize);
        for px in rgba.pixels() {
            let [r, g, b, a] = px.0;
            if a == 255 {
                bgra.push(b);
                bgra.push(g);
                bgra.push(r);
                bgra.push(255);
            } else {
                let alpha = a as u16;
                let inv = 255 - alpha;
                let out_b = ((b as u16 * alpha + 255 * inv) / 255) as u8;
                let out_g = ((g as u16 * alpha + 255 * inv) / 255) as u8;
                let out_r = ((r as u16 * alpha + 255 * inv) / 255) as u8;
                bgra.push(out_b);
                bgra.push(out_g);
                bgra.push(out_r);
                bgra.push(255);
            }
        }

        let ibuffer = CryptographicBuffer::CreateFromByteArray(&bgra)
            .map_err(|e| format!("创建图像缓冲区失败: {}", e))?;
        let bitmap = SoftwareBitmap::CreateCopyWithAlphaFromBuffer(
            &ibuffer,
            BitmapPixelFormat::Bgra8,
            w as i32,
            h as i32,
            BitmapAlphaMode::Premultiplied,
        )
        .map_err(|e| format!("构建 OCR 位图失败: {}", e))?;

        let engine = create_engine(language)?;
        let language_tag = engine
            .RecognizerLanguage()
            .and_then(|l| l.LanguageTag())
            .map(|s| s.to_string())
            .unwrap_or_else(|_| "auto".to_string());

        let ocr_result = engine
            .RecognizeAsync(&bitmap)
            .map_err(|e| format!("启动 OCR 识别失败: {}", e))?
            .join()
            .map_err(|e| format!("OCR 识别执行失败: {}", e))?;

        let lines_view = ocr_result
            .Lines()
            .map_err(|e| format!("读取识别结果行失败: {}", e))?;
        let line_count = lines_view.Size().unwrap_or(0);
        let mut line_texts = Vec::with_capacity(line_count as usize);

        for i in 0..line_count {
            if let Ok(line) = lines_view.GetAt(i) {
                if let Ok(words_view) = line.Words() {
                    let word_count = words_view.Size().unwrap_or(0);
                    let mut words = Vec::with_capacity(word_count as usize);
                    for j in 0..word_count {
                        if let Ok(word) = words_view.GetAt(j) {
                            if let Ok(text) = word.Text() {
                                words.push(text.to_string());
                            }
                        }
                    }
                    let joined = join_ocr_words(&words);
                    if !joined.is_empty() {
                        line_texts.push(joined);
                    }
                } else if let Ok(text) = line.Text() {
                    let t = text.to_string();
                    if !t.trim().is_empty() {
                        line_texts.push(t);
                    }
                }
            }
        }

        Ok(OcrResponse {
            text: line_texts.join("\n"),
            width: orig_w,
            height: orig_h,
            language_tag,
            preview_data_url,
        })
    }
}

fn extract_openai_message_text(payload: &serde_json::Value) -> Option<String> {
    let content = payload.pointer("/choices/0/message/content")?;
    if let Some(s) = content.as_str() {
        return Some(s.trim().to_string());
    }
    if let Some(parts) = content.as_array() {
        let joined: Vec<&str> = parts
            .iter()
            .filter_map(|part| part.get("text").and_then(|v| v.as_str()))
            .collect();
        if !joined.is_empty() {
            return Some(joined.join("\n").trim().to_string());
        }
    }
    None
}

async fn request_llm_ocr(
    req: &OcrRequest,
    img: DynamicImage,
    preview_data_url: Option<String>,
) -> Result<OcrResponse, String> {
    let base_url = req
        .api_base_url
        .as_deref()
        .map(|s| s.trim().trim_end_matches('/'))
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "请先配置多模态大模型 Base URL".to_string())?;
    let api_key = req
        .api_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "请先配置多模态大模型 API Key".to_string())?;
    let model = req
        .model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "请先配置多模态视觉模型名称".to_string())?;

    let endpoint = if base_url.ends_with("/chat/completions") {
        base_url.to_string()
    } else {
        format!("{}/chat/completions", base_url)
    };

    let (orig_w, orig_h) = img.dimensions();
    let image_data_url = encode_png_data_url(&img, 2048)
        .ok_or_else(|| "编码图片数据失败".to_string())?;

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(|e| format!("HTTP 客户端初始化失败: {}", e))?;

    let body = json!({
        "model": model,
        "temperature": 0.1,
        "messages": [
            {
                "role": "system",
                "content": "You are a precise OCR engine. Extract all visible text from the image faithfully, preserving original line breaks and structure. Output ONLY the extracted text without markdown fences, explanations, or extra commentary."
            },
            {
                "role": "user",
                "content": [
                    { "type": "text", "text": "Extract all text from this image." },
                    { "type": "image_url", "image_url": { "url": image_data_url } }
                ]
            }
        ]
    });

    let resp = client
        .post(&endpoint)
        .bearer_auth(api_key)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("请求多模态识图接口失败: {}", e))?;

    let status = resp.status();
    let payload: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("解析多模态识图响应失败 (HTTP {}): {}", status, e))?;

    if !status.is_success() {
        let msg = payload
            .pointer("/error/message")
            .and_then(|v| v.as_str())
            .unwrap_or("接口返回错误");
        return Err(format!("HTTP {}: {}", status.as_u16(), msg));
    }

    let extracted = extract_openai_message_text(&payload)
        .ok_or_else(|| "响应中未找到识别文本".to_string())?;

    Ok(OcrResponse {
        text: extracted,
        width: orig_w,
        height: orig_h,
        language_tag: format!("LLM · {}", model),
        preview_data_url,
    })
}

fn load_image_and_preview(
    source_path: Option<&str>,
    data_base64: Option<&str>,
) -> Result<(DynamicImage, Option<String>), String> {
    let (input_bytes, needs_preview) =
        if let Some(path) = source_path.filter(|p| !p.trim().is_empty()) {
            let bytes = std::fs::read(path).map_err(|e| format!("读取图片文件失败: {}", e))?;
            (bytes, true)
        } else if let Some(b64) = data_base64 {
            let raw = strip_data_url_prefix(b64.trim());
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(raw)
                .map_err(|e| format!("图片数据解码失败: {}", e))?;
            (bytes, false)
        } else {
            return Err("缺少待识别的图片".to_string());
        };

    let img =
        image::load_from_memory(&input_bytes).map_err(|e| format!("图片解析失败: {}", e))?;
    let preview_data_url = if needs_preview {
        encode_png_data_url(&img, 1200)
    } else {
        None
    };
    Ok((img, preview_data_url))
}

#[tauri::command]
pub fn list_ocr_languages() -> Vec<OcrLanguageInfo> {
    #[cfg(windows)]
    {
        win::list_languages()
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

#[tauri::command]
pub fn check_local_ocr_support() -> LocalOcrSupport {
    #[cfg(windows)]
    {
        win::check_support()
    }
    #[cfg(not(windows))]
    {
        LocalOcrSupport {
            supported: false,
            has_chinese: false,
            has_english: false,
            languages: Vec::new(),
            reason: Some("本地离线 OCR 仅支持 Windows 10/11".to_string()),
        }
    }
}

#[tauri::command]
pub async fn recognize_ocr(req: OcrRequest) -> Result<OcrResponse, String> {
    let source_path = req.source_path.clone();
    let data_base64 = req.data_base64.clone();

    let (img, preview_data_url) = tauri::async_runtime::spawn_blocking(move || {
        load_image_and_preview(source_path.as_deref(), data_base64.as_deref())
    })
    .await
    .map_err(|e| format!("加载图片失败: {}", e))??;

    let provider = req.provider.as_deref().unwrap_or("local");
    if provider == "llm" {
        return request_llm_ocr(&req, img, preview_data_url).await;
    }

    #[cfg(windows)]
    {
        let language = req.language.clone();
        tauri::async_runtime::spawn_blocking(move || {
            win::recognize(img, language.as_deref(), preview_data_url)
        })
        .await
        .map_err(|e| format!("OCR 任务执行失败: {}", e))?
    }
    #[cfg(not(windows))]
    {
        Err("离线 OCR 仅支持 Windows 10/11，请切换为多模态大模型识图".to_string())
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use image::RgbaImage;

    #[test]
    fn joins_cjk_and_latin_words_cleanly() {
        let words = vec![
            "你".into(),
            "好".into(),
            "，".into(),
            "Hello".into(),
            "world".into(),
            "测".into(),
            "试".into(),
        ];
        assert_eq!(join_ocr_words(&words), "你好，Hello world 测试");
    }

    #[test]
    fn checks_local_ocr_support_and_runs_smoke_test() {
        let support = check_local_ocr_support();
        println!("Local OCR support: {:?}", support);
        assert!(support.supported, "Expected local Windows OCR to be supported");
        assert!(!support.languages.is_empty());

        let blank = DynamicImage::ImageRgba8(RgbaImage::from_pixel(
            120,
            40,
            image::Rgba([255, 255, 255, 255]),
        ));
        let res = win::recognize(blank, Some("auto"), None).expect("OCR engine should run cleanly");
        assert_eq!(res.width, 120);
        assert_eq!(res.height, 40);
    }
}
