use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use uuid::Uuid;
use zip::ZipArchive;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const PACKAGE_LIMIT: u64 = 128 * 1024 * 1024;
static EDIT: Mutex<()> = Mutex::new(());

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    id: String,
    name: String,
    version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    icon: Option<String>,
    api_version: u32,
    main: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    settings_page: Option<String>,
    features: Vec<Feature>,
}

#[derive(Deserialize, Serialize)]
struct Feature {
    id: String,
    name: String,
    #[serde(default, rename = "pickColorOnLaunch", skip_serializing_if = "std::ops::Not::not")]
    pick_color_on_launch: bool,
    #[serde(default)]
    keywords: Vec<String>,
    #[serde(default)]
    inputs: Vec<Input>,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
enum Input {
    Text {
        prefix: Option<String>,
        suffix: Option<String>,
    },
    Image,
    Files {
        #[serde(default)]
        extensions: Vec<String>,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Installed {
    manifest: Manifest,
    #[serde(skip_serializing_if = "Option::is_none")]
    icon_data_url: Option<String>,
    enabled: bool,
    revision: Uuid,
    dev_dir: Option<PathBuf>,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 100
        && id
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

fn safe_path(name: &str) -> Result<&Path> {
    for part in name.split('/') {
        let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        let reserved = matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        ) || ["COM", "LPT"].iter().any(|p| {
            stem.strip_prefix(p).is_some_and(|n| {
                n.len() == 1 && n.as_bytes()[0].is_ascii_digit() || matches!(n, "¹" | "²" | "³")
            })
        });
        if part.is_empty()
            || part.ends_with(['.', ' '])
            || reserved
            || part
                .chars()
                .any(|c| c.is_control() || r#"\:*?"<>|"#.contains(c))
        {
            return Err(format!("无效的插件资源路径：{name}").into());
        }
    }
    Ok(Path::new(name))
}

fn validate(dir: &Path) -> Result<Manifest> {
    let json = fs::read_to_string(dir.join("plugin.json"))?;
    let manifest: Manifest = serde_json::from_str(json.trim_start_matches('\u{feff}'))?;
    if manifest.api_version != 1 {
        return Err(format!("需要插件 API v{}，当前支持 v1", manifest.api_version).into());
    }
    if !valid_id(&manifest.id)
        || manifest.name.trim().is_empty()
        || manifest.version.trim().is_empty()
    {
        return Err("请检查 plugin.json 中的 id、name 和 version".into());
    }
    for page in std::iter::once(&manifest.main).chain(manifest.settings_page.iter()) {
        let path = safe_path(page)?;
        if !page.ends_with(".html") {
            return Err(format!("插件页面必须是包内的 HTML 文件：{page}").into());
        }
        fs::read_to_string(dir.join(path)).map_err(|e| format!("{page}：{e}"))?;
    }
    let mut ids = HashSet::new();
    if manifest.features.is_empty()
        || manifest
            .features
            .iter()
            .any(|f| !valid_id(&f.id) || !ids.insert(&f.id) || f.name.trim().is_empty())
    {
        return Err("features 需要至少一个入口，每个入口应有名称和唯一的有效 id".into());
    }
    Ok(manifest)
}

fn read_icon(dir: &Path, name: &str) -> Result<Option<String>> {
    let path = safe_path(name)?;
    let extension = path.extension().and_then(|ext| ext.to_str()).unwrap_or("");
    let mime = match extension.to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "svg" => "image/svg+xml",
        "webp" => "image/webp",
        "jpg" | "jpeg" => "image/jpeg",
        // Earlier manifests used built-in icon names instead of file paths.
        "" => return Ok(None),
        _ => return Err(format!("不支持的插件图标格式：{name}").into()),
    };
    let file = File::open(dir.join(path)).map_err(|e| format!("读取插件图标 {name} 失败：{e}"))?;
    if file.metadata()?.len() > 256 * 1024 {
        return Err(format!("插件图标超过 256 KiB：{name}").into());
    }
    let mut bytes = Vec::new();
    io::BufReader::new(file).read_to_end(&mut bytes)?;
    Ok(Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes))))
}

fn copy_resource(src: impl Read, dest: &Path, remaining: &mut u64) -> Result<()> {
    fs::create_dir_all(dest.parent().ok_or("缺少资源目录")?)?;
    let mut file = File::create_new(dest)?;
    let size = io::copy(&mut src.take(*remaining + 1), &mut file)?;
    *remaining = remaining
        .checked_sub(size)
        .ok_or("插件解包后超过 128 MiB")?;
    Ok(())
}

fn unpack(path: &Path, dest: &Path) -> Result<()> {
    let mut zip = ZipArchive::new(File::open(path)?)?;
    let mut remaining = PACKAGE_LIMIT;
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i)?;
        let name = entry.name().replace('\\', "/");
        let relative = safe_path(name.trim_end_matches('/'))?;
        if !name.ends_with('/') {
            copy_resource(&mut entry, &dest.join(relative), &mut remaining)?;
        }
    }
    Ok(())
}

fn copy_directory(src: &Path, dest: &Path, remaining: &mut u64) -> Result<()> {
    for item in fs::read_dir(src)? {
        let item = item?;
        let kind = item.file_type()?;
        let name = item
            .file_name()
            .into_string()
            .map_err(|_| "无效的资源文件名")?;
        let target = dest.join(safe_path(&name)?);
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if item.metadata()?.file_attributes() & 0x400 != 0 {
                return Err(format!("开发目录含链接：{name}").into());
            }
        }
        if kind.is_dir() {
            copy_directory(&item.path(), &target, remaining)?;
        } else if kind.is_file() {
            copy_resource(File::open(item.path())?, &target, remaining)?;
        } else {
            return Err(format!("不支持的资源：{name}").into());
        }
    }
    Ok(())
}

struct Store(PathBuf);

impl Store {
    fn from_app(app: &AppHandle) -> Result<Self> {
        Ok(Self(app.path().app_local_data_dir()?.join("plugins")))
    }

    fn record_path(&self, id: &str) -> Result<PathBuf> {
        if !valid_id(id) {
            return Err("无效的插件 ID".into());
        }
        // The prefix also avoids Windows device names such as "con".
        Ok(self.0.join("catalog").join(format!("plugin-{id}.json")))
    }

    fn assets(&self, revision: Uuid) -> PathBuf {
        self.0.join("packages").join(revision.to_string())
    }

    fn get(&self, id: &str) -> Result<Installed> {
        Ok(serde_json::from_slice(&fs::read(self.record_path(id)?)?)?)
    }

    fn list(&self) -> Result<Vec<Installed>> {
        let catalog = self.0.join("catalog");
        if !catalog.exists() {
            return Ok(vec![]);
        }
        let mut plugins = Vec::<Installed>::new();
        for entry in fs::read_dir(catalog)? {
            let path = entry?.path();
            if path.extension().is_some_and(|v| v == "json") {
                plugins.push(serde_json::from_slice(&fs::read(path)?)?);
            }
        }
        plugins.sort_by(|a, b| a.manifest.id.cmp(&b.manifest.id));
        Ok(plugins)
    }

    fn publish(&self, plugin: &Installed) -> Result<()> {
        let path = self.record_path(&plugin.manifest.id)?;
        fs::create_dir_all(path.parent().unwrap())?;
        let tmp = path.with_extension(format!("{}.tmp", Uuid::new_v4()));
        let result = (|| -> Result<()> {
            let mut file = File::create_new(&tmp)?;
            file.write_all(&serde_json::to_vec(plugin)?)?;
            file.sync_all()?;
            drop(file);
            fs::rename(&tmp, &path)?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(tmp);
        }
        result
    }

    fn install(&self, source: &Path, expected: Option<&str>) -> Result<()> {
        let revision = Uuid::new_v4();
        let dest = self.assets(revision);
        fs::create_dir_all(&dest)?;
        let result = (|| -> Result<()> {
            let dev_dir = if source.is_dir() {
                let src = source.canonicalize()?;
                if dest.canonicalize()?.starts_with(&src) {
                    return Err("请选择插件构建输出目录".into());
                }
                if !src.join("plugin.json").is_file() {
                    return Err("所选目录缺少 plugin.json".into());
                }
                let mut remaining = PACKAGE_LIMIT;
                copy_directory(&src, &dest, &mut remaining)?;
                Some(src)
            } else {
                unpack(source, &dest)?;
                None
            };
            let manifest = validate(&dest)?;
            if expected.is_some_and(|id| id != manifest.id) {
                return Err("重新加载时插件 ID 已改变".into());
            }
            let previous = if self.record_path(&manifest.id)?.exists() {
                Some(self.get(&manifest.id)?)
            } else {
                None
            };
            let enabled = previous.as_ref().is_none_or(|old| old.enabled);
            let icon_data_url = match &manifest.icon {
                Some(name) => read_icon(&dest, name)?,
                None => None,
            };
            self.publish(&Installed {
                manifest,
                icon_data_url,
                enabled,
                revision,
                dev_dir,
            })?;
            if let Some(old) = previous {
                let _ = fs::remove_dir_all(self.assets(old.revision));
            }
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_dir_all(dest);
        }
        result
    }

    fn edit(&self, action: &str, value: &str) -> Result<Vec<Installed>> {
        match action {
            "install" => self.install(Path::new(value), None)?,
            "reload" => {
                let old = self.get(value)?;
                self.install(&old.dev_dir.ok_or("此插件未关联开发目录")?, Some(value))?;
            }
            "enable" | "disable" => {
                let mut plugin = self.get(value)?;
                plugin.enabled = action == "enable";
                self.publish(&plugin)?;
            }
            "uninstall" => {
                let old = self.get(value)?;
                fs::remove_file(self.record_path(value)?)?;
                let _ = fs::remove_dir_all(self.assets(old.revision));
            }
            _ => return Err("未知插件管理操作".into()),
        }
        self.list()
    }
}

#[tauri::command]
pub fn list_plugins(app: AppHandle) -> std::result::Result<Vec<Installed>, String> {
    Store::from_app(&app)
        .and_then(|s| s.list())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn edit_plugins(
    app: AppHandle,
    action: String,
    value: String,
) -> std::result::Result<Vec<Installed>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = EDIT.lock().map_err(|e| e.to_string())?;
        Store::from_app(&app)
            .and_then(|s| s.edit(&action, &value))
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn plugin_html(
    app: AppHandle,
    id: String,
    revision: Uuid,
    settings: Option<bool>,
) -> std::result::Result<String, String> {
    (|| -> Result<String> {
        let store = Store::from_app(&app)?;
        let record = store.get(&id)?;
        if !record.enabled || record.revision != revision {
            return Err("插件已停用或更新".into());
        }
        let page = if settings == Some(true) {
            record.manifest.settings_page.as_deref().ok_or("插件没有设置页")?
        } else {
            &record.manifest.main
        };
        Ok(fs::read_to_string(store.assets(revision).join(safe_path(page)?))?)
    })()
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn read_plugin_input(path: PathBuf) -> std::result::Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        fs::read(path)
            .map(tauri::ipc::Response::new)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn download_plugin_image(url: String) -> std::result::Result<tauri::ipc::Response, String> {
    const MAX_BYTES: usize = 64 * 1024 * 1024;
    let url = reqwest::Url::parse(&url).map_err(|_| "图片下载地址无效")?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return Err("图片下载需要不含登录信息的 HTTPS 地址".into());
    }
    let client = reqwest::Client::builder()
        .https_only(true)
        .referer(false)
        .timeout(Duration::from_secs(90))
        .build()
        .map_err(|e| e.to_string())?;
    let mut response = client.get(url).send().await.map_err(download_error)?;
    if !response.status().is_success() {
        return Err(format!("图片服务器返回 HTTP {}", response.status()));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(download_error)? {
        if chunk.len() > MAX_BYTES - bytes.len() {
            return Err("图片文件超过 64 MiB".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    match image::guess_format(&bytes) {
        Ok(image::ImageFormat::Png | image::ImageFormat::Jpeg | image::ImageFormat::WebP) => {
            Ok(tauri::ipc::Response::new(bytes))
        }
        _ => Err("图片服务器未返回 PNG、JPEG 或 WebP 图片".into()),
    }
}

fn download_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "下载图片超时".into()
    } else if error.is_connect() {
        "桌面程序无法连接图片服务器，请检查网络、代理或 HTTPS 证书".into()
    } else {
        format!("读取图片失败：{}", error.without_url())
    }
}

pub fn asset(app: &AppHandle, uri_path: &str) -> tauri::http::Response<Vec<u8>> {
    let result = (|| -> Result<(Vec<u8>, &'static str)> {
        let path = percent_encoding::percent_decode_str(uri_path).decode_utf8()?;
        let (rev, name) = path
            .trim_start_matches('/')
            .split_once('/')
            .ok_or("缺少资源路径")?;
        let path = Store::from_app(app)?
            .assets(Uuid::parse_str(rev)?)
            .join(safe_path(name)?);
        let mime = match path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str()
        {
            "js" | "mjs" => "text/javascript",
            "css" => "text/css",
            "json" => "application/json",
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "svg" => "image/svg+xml",
            "webp" => "image/webp",
            "gif" => "image/gif",
            "ico" => "image/x-icon",
            "woff2" => "font/woff2",
            "woff" => "font/woff",
            "wasm" => "application/wasm",
            _ => "application/octet-stream",
        };
        Ok((fs::read(path)?, mime))
    })();
    let (status, bytes, mime) = match result {
        Ok((bytes, mime)) => (200, bytes, mime),
        Err(_) => (404, vec![], "text/plain"),
    };
    tauri::http::Response::builder()
        .status(status)
        .header("Content-Type", mime)
        .header("Access-Control-Allow-Origin", "*")
        .header("X-Content-Type-Options", "nosniff")
        .header(
            "Content-Security-Policy",
            "sandbox; default-src 'none'; frame-ancestors 'none'",
        )
        .body(bytes)
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use zip::write::SimpleFileOptions;

    #[test]
    fn install_update_incompatible_reload_and_uninstall() -> Result<()> {
        let root = std::env::temp_dir().join(format!("panel-plugin-test-{}", Uuid::new_v4()));
        let store = Store(root.join("store"));
        let dev = root.join("dev");
        fs::create_dir_all(&dev)?;
        let example = include_str!("../../examples/text-tools/plugin.json");
        fs::write(dev.join("plugin.json"), example)?;
        fs::write(dev.join("index.html"), "<p>first</p>")?;
        let run = (|| -> Result<()> {
            store.install(&dev, None)?;
            let old = store.get("text-tools")?;
            assert!(old.enabled && old.dev_dir.is_some());
            assert!(old.manifest.settings_page.is_none());
            store.edit("disable", "text-tools")?;
            fs::write(
                dev.join("plugin.json"),
                example.replace("\"apiVersion\": 1", "\"apiVersion\": 2"),
            )?;
            assert!(store.edit("reload", "text-tools").is_err());
            assert_eq!(store.get("text-tools")?.revision, old.revision);
            fs::write(dev.join("plugin.json"), example)?;
            store.edit("reload", "text-tools")?;
            let path = root.join("update.zip");
            let mut zip = zip::ZipWriter::new(File::create(&path)?);
            let opts =
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
            zip.start_file("plugin.json", opts)?;
            let mut updated_manifest: serde_json::Value = serde_json::from_str(example)?;
            updated_manifest["version"] = "2.0.0".into();
            updated_manifest["settingsPage"] = "config/settings.html".into();
            updated_manifest["icon"] = "assets/icon.svg".into();
            zip.write_all(&serde_json::to_vec(&updated_manifest)?)?;
            zip.start_file("index.html", opts)?;
            zip.write_all(b"<p>updated</p>")?;
            zip.start_file("config/settings.html", opts)?;
            zip.write_all(b"<p>settings</p>")?;
            zip.start_file("assets/icon.svg", opts)?;
            let icon = include_bytes!("../../examples/quick-image/icon.svg");
            zip.write_all(icon)?;
            zip.finish()?;
            store.install(&path, None)?;
            let new = store.get("text-tools")?;
            assert!(!new.enabled && new.dev_dir.is_none());
            assert_eq!(new.manifest.version, "2.0.0");
            assert_eq!(new.icon_data_url, Some(format!("data:image/svg+xml;base64,{}", STANDARD.encode(icon))));
            assert_eq!(new.manifest.settings_page.as_deref(), Some("config/settings.html"));
            assert_ne!(new.revision, old.revision);
            assert_eq!(
                fs::read_to_string(store.assets(new.revision).join("index.html"))?,
                "<p>updated</p>"
            );
            assert!(store.edit("enable", "text-tools")?[0].enabled);
            assert!(store.edit("uninstall", "text-tools")?.is_empty());
            assert!(!store.assets(new.revision).exists());
            Ok(())
        })();
        fs::remove_dir_all(&root)?;
        run
    }
}
