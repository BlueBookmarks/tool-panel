use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslateRequest {
    pub text: String,
    pub target_lang: String,
    /// "volcengine" | "llm"
    pub provider: Option<String>,
    // OpenAI-compatible LLM fields
    pub api_base_url: String,
    pub api_key: String,
    pub model: String,
    // Volcengine Machine Translation fields
    pub volc_access_key_id: Option<String>,
    pub volc_secret_access_key: Option<String>,
    pub volc_region: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslateResponse {
    pub translated_text: String,
    pub detected_source_lang: Option<String>,
}

fn sha256_hex(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    hex::encode(hasher.finalize())
}

/// RFC 2104 HMAC-SHA256 implemented on top of sha2::Sha256.
fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    const BLOCK_SIZE: usize = 64;
    let mut normalized_key = [0u8; BLOCK_SIZE];
    if key.len() > BLOCK_SIZE {
        let digest = Sha256::digest(key);
        normalized_key[..32].copy_from_slice(&digest);
    } else {
        normalized_key[..key.len()].copy_from_slice(key);
    }

    let mut ipad = [0x36u8; BLOCK_SIZE];
    let mut opad = [0x5cu8; BLOCK_SIZE];
    for i in 0..BLOCK_SIZE {
        ipad[i] ^= normalized_key[i];
        opad[i] ^= normalized_key[i];
    }

    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(data);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_hash);
    outer.finalize().into()
}

/// Converts UNIX epoch seconds into UTC `(YYYYMMDDTHHMMSSZ, YYYYMMDD)` using Howard Hinnant's algorithm.
fn format_utc_timestamp(unix_secs: u64) -> (String, String) {
    let secs_of_day = (unix_secs % 86_400) as u32;
    let z = (unix_secs / 86_400) as i64 + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let mut year = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    if month <= 2 {
        year += 1;
    }

    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    let second = secs_of_day % 60;

    let short_date = format!("{:04}{:02}{:02}", year, month, day);
    let iso = format!("{}T{:02}{:02}{:02}Z", short_date, hour, minute, second);
    (iso, short_date)
}

/// Chooses target language for "auto" mode: Chinese -> "en", any other language -> "zh".
fn infer_auto_target_lang(text: &str) -> &'static str {
    let mut han_count = 0usize;
    let mut latin_count = 0usize;
    let mut has_other_script = false;

    for ch in text.chars() {
        if ('\u{3040}'..='\u{30ff}').contains(&ch)
            || ('\u{ac00}'..='\u{d7af}').contains(&ch)
            || ('\u{0400}'..='\u{04ff}').contains(&ch)
            || ('\u{0600}'..='\u{06ff}').contains(&ch)
        {
            has_other_script = true;
        } else if ('\u{4e00}'..='\u{9fff}').contains(&ch) {
            han_count += 1;
        } else if ch.is_ascii_alphabetic() {
            latin_count += 1;
        }
    }

    if has_other_script || han_count == 0 {
        return "zh";
    }
    if latin_count == 0 || han_count * 2 >= latin_count {
        "en"
    } else {
        "zh"
    }
}

fn build_volcengine_auth_header(
    ak: &str,
    sk: &str,
    region: &str,
    service: &str,
    host: &str,
    query: &str,
    body_str: &str,
    x_date: &str,
    short_date: &str,
) -> (String, String) {
    let x_content_sha256 = sha256_hex(body_str.as_bytes());
    let canonical_headers = format!(
        "content-type:application/json; charset=utf-8\nhost:{}\nx-content-sha256:{}\nx-date:{}\n",
        host, x_content_sha256, x_date
    );
    let signed_headers = "content-type;host;x-content-sha256;x-date";
    let canonical_request = format!(
        "POST\n/\n{}\n{}\n{}\n{}",
        query, canonical_headers, signed_headers, x_content_sha256
    );
    let credential_scope = format!("{}/{}/{}/request", short_date, region, service);
    let string_to_sign = format!(
        "HMAC-SHA256\n{}\n{}\n{}",
        x_date,
        credential_scope,
        sha256_hex(canonical_request.as_bytes())
    );

    let k_date = hmac_sha256(sk.as_bytes(), short_date.as_bytes());
    let k_region = hmac_sha256(&k_date, region.as_bytes());
    let k_service = hmac_sha256(&k_region, service.as_bytes());
    let k_signing = hmac_sha256(&k_service, b"request");
    let signature = hex::encode(hmac_sha256(&k_signing, string_to_sign.as_bytes()));

    let authorization = format!(
        "HMAC-SHA256 Credential={}/{}, SignedHeaders={}, Signature={}",
        ak, credential_scope, signed_headers, signature
    );
    (x_content_sha256, authorization)
}

#[tauri::command]
pub async fn translate_text(req: TranslateRequest) -> Result<TranslateResponse, String> {
    let text = req.text.trim();
    if text.is_empty() {
        return Ok(TranslateResponse {
            translated_text: String::new(),
            detected_source_lang: None,
        });
    }

    let provider = req.provider.as_deref().unwrap_or("llm");
    if provider == "volcengine" {
        return request_volcengine_translate(&req, text).await;
    }

    let base_url = req.api_base_url.trim().trim_end_matches('/');
    if base_url.is_empty() {
        return Err("请先配置大模型 API Base URL".to_string());
    }
    if req.api_key.trim().is_empty() {
        return Err("请先配置大模型 API Key".to_string());
    }

    let endpoint = if base_url.ends_with("/chat/completions") {
        base_url.to_string()
    } else {
        format!("{}/chat/completions", base_url)
    };

    let system_prompt = match req.target_lang.as_str() {
        "auto" => "You are a precise translator. If the input text is in Chinese (Simplified or Traditional), translate it into natural idiomatic English. For ANY other language (English, Japanese, Korean, French, etc.), translate it into natural idiomatic Simplified Chinese. Output ONLY the translated text with no explanations or quotes.",
        "zh" => "You are a precise translator. Translate the user input into natural idiomatic Simplified Chinese. Output ONLY the translated text with no explanations.",
        "en" => "You are a precise translator. Translate the user input into natural idiomatic English. Output ONLY the translated text with no explanations.",
        "ja" => "You are a precise translator. Translate the user input into natural idiomatic Japanese. Output ONLY the translated text with no explanations.",
        other => {
            return translate_with_custom_lang(&endpoint, &req.api_key, &req.model, text, other)
                .await;
        }
    };

    request_openai_compatible(&endpoint, &req.api_key, &req.model, system_prompt, text).await
}

async fn request_volcengine_translate(
    req: &TranslateRequest,
    text: &str,
) -> Result<TranslateResponse, String> {
    let ak = req
        .volc_access_key_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "请先配置火山引擎 AccessKeyID".to_string())?;
    let sk = req
        .volc_secret_access_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "请先配置火山引擎 SecretAccessKey".to_string())?;
    let region = req
        .volc_region
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("cn-north-1");

    let target_language = match req.target_lang.as_str() {
        "auto" => infer_auto_target_lang(text),
        other if !other.trim().is_empty() => other,
        _ => "zh",
    };

    let host = "open.volcengineapi.com";
    let service = "translate";
    let query = "Action=TranslateText&Version=2020-06-01";
    let body_str = json!({
        "TargetLanguage": target_language,
        "TextList": [text],
    })
    .to_string();

    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| format!("系统时间异常: {}", e))?
        .as_secs();
    let (x_date, short_date) = format_utc_timestamp(now_secs);

    let (x_content_sha256, authorization) =
        build_volcengine_auth_header(ak, sk, region, service, host, query, &body_str, &x_date, &short_date);

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| format!("HTTP 客户端初始化失败: {}", e))?;

    let url = format!("https://{}/?{}", host, query);
    let resp = client
        .post(&url)
        .header("Content-Type", "application/json; charset=utf-8")
        .header("Host", host)
        .header("X-Date", &x_date)
        .header("X-Content-Sha256", &x_content_sha256)
        .header("Authorization", &authorization)
        .body(body_str)
        .send()
        .await
        .map_err(|e| format!("请求火山翻译接口失败: {}", e))?;

    let status = resp.status();
    let payload: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("解析火山翻译响应失败 (HTTP {}): {}", status, e))?;

    if let Some(err_obj) = payload.pointer("/ResponseMetadata/Error") {
        let code = err_obj.get("Code").and_then(|v| v.as_str()).unwrap_or("Error");
        let msg = err_obj
            .get("Message")
            .and_then(|v| v.as_str())
            .unwrap_or("接口返回错误");
        return Err(format!("火山翻译错误 ({}): {}", code, msg));
    }

    if !status.is_success() {
        return Err(format!("火山翻译 HTTP {}", status.as_u16()));
    }

    let item = payload
        .pointer("/TranslationList/0")
        .or_else(|| payload.pointer("/Result/TranslationList/0"))
        .ok_or_else(|| "火山翻译响应中未找到结果".to_string())?;

    let translation = item
        .get("Translation")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "火山翻译响应缺少 Translation 字段".to_string())?;

    let detected_source_lang = item
        .get("DetectedSourceLanguage")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    Ok(TranslateResponse {
        translated_text: translation.to_string(),
        detected_source_lang,
    })
}

async fn translate_with_custom_lang(
    endpoint: &str,
    api_key: &str,
    model: &str,
    text: &str,
    target_lang: &str,
) -> Result<TranslateResponse, String> {
    let prompt = format!(
        "You are a precise translator. Translate the user input into {}. Output ONLY the translated text with no explanations.",
        target_lang
    );
    request_openai_compatible(endpoint, api_key, model, &prompt, text).await
}

async fn request_openai_compatible(
    endpoint: &str,
    api_key: &str,
    model: &str,
    system_prompt: &str,
    text: &str,
) -> Result<TranslateResponse, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("HTTP 客户端初始化失败: {}", e))?;

    let body = json!({
        "model": model,
        "temperature": 0.2,
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": text }
        ]
    });

    let resp = client
        .post(endpoint)
        .bearer_auth(api_key.trim())
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("请求翻译接口失败: {}", e))?;

    let status = resp.status();
    let payload: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("解析响应失败 (HTTP {}): {}", status, e))?;

    if !status.is_success() {
        let msg = payload
            .pointer("/error/message")
            .and_then(|v| v.as_str())
            .unwrap_or("接口返回错误");
        return Err(format!("HTTP {}: {}", status.as_u16(), msg));
    }

    let content = payload
        .pointer("/choices/0/message/content")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "响应中未找到翻译文本".to_string())?;

    Ok(TranslateResponse {
        translated_text: content.trim().to_string(),
        detected_source_lang: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utc_timestamp_formatting_matches_epoch_and_modern_date() {
        assert_eq!(
            format_utc_timestamp(0),
            ("19700101T000000Z".to_string(), "19700101".to_string())
        );
        // 2023-11-14T22:13:20Z
        assert_eq!(
            format_utc_timestamp(1_700_000_000),
            ("20231114T221320Z".to_string(), "20231114".to_string())
        );
    }

    #[test]
    fn hmac_sha256_matches_rfc4231_test_vector() {
        let key = [0x0bu8; 20];
        let data = b"Hi There";
        let mac = hmac_sha256(&key, data);
        assert_eq!(
            hex::encode(mac),
            "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
        );
    }

    #[test]
    fn auto_target_language_detection_works() {
        assert_eq!(infer_auto_target_lang("你好，世界"), "en");
        assert_eq!(infer_auto_target_lang("使用 React 开发工具"), "en");
        assert_eq!(infer_auto_target_lang("Hello world"), "zh");
        assert_eq!(infer_auto_target_lang("What does 你好 mean in English?"), "zh");
        assert_eq!(infer_auto_target_lang("こんにちは世界"), "zh");
        assert_eq!(infer_auto_target_lang("안녕하세요"), "zh");
    }
}
