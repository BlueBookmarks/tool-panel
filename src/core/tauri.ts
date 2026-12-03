import { invoke } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';

export interface FileSearchItem {
  name: string;
  path: string;
  fullPath: string;
  isDir: boolean;
}

export interface EverythingSearchResponse {
  available: boolean;
  items: FileSearchItem[];
}

export interface AppEntry {
  name: string;
  path: string;
  iconDataUrl: string | null;
}

export interface ClipboardSnapshot {
  seq: number;
  unchanged?: boolean;
  kind: 'none' | 'files' | 'imageFiles' | 'imageBitmap' | 'text';
  filePaths: string[];
  imagePaths: string[];
  text: string | null;
}

export type CompressionMode = 'lossless' | 'visual' | 'custom';

export interface ImageMetaInput {
  id: string;
  sourcePath?: string;
  dataBase64?: string;
}

export interface ImageMetaResult {
  id: string;
  originalSize: number;
  width: number;
  height: number;
}

export interface CompressImageRequest {
  dataBase64?: string;
  sourcePath?: string;
  fileName: string;
  format: 'auto' | 'png' | 'jpeg' | 'webp';
  mode: CompressionMode;
  quality: number;
}

export interface CompressImageResult {
  originalSize: number;
  compressedSize: number;
  outputFormat: string;
  outputExt: string;
  suggestedName: string;
  width: number;
  height: number;
  dataBase64: string;
  dataUrl: string;
}

export interface ReplaceFileResult {
  finalPath: string;
  replacedInPlace: boolean;
}

export interface ZipImageEntry {
  fileName: string;
  dataBase64: string;
}

export interface TranslateRequest {
  text: string;
  targetLang: string;
  provider: 'volcengine' | 'llm';
  apiBaseUrl: string;
  apiKey: string;
  model: string;
  volcAccessKeyId: string;
  volcSecretAccessKey: string;
  volcRegion: string;
}

export interface TranslateResponse {
  translatedText: string;
  detectedSourceLang?: string | null;
}

export interface OcrLanguageInfo {
  tag: string;
  displayName: string;
}

export interface LocalOcrSupport {
  supported: boolean;
  hasChinese: boolean;
  hasEnglish: boolean;
  languages: OcrLanguageInfo[];
  reason: string | null;
}

export interface OcrRequest {
  dataBase64?: string;
  sourcePath?: string;
  provider?: 'local' | 'llm';
  language?: string;
  apiBaseUrl?: string;
  apiKey?: string;
  model?: string;
}

export interface OcrResponse {
  text: string;
  width: number;
  height: number;
  languageTag: string;
  previewDataUrl?: string | null;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export async function peekClipboard(sinceSeq?: number): Promise<ClipboardSnapshot> {
  if (!isTauriRuntime()) {
    return { seq: 0, unchanged: false, kind: 'none', filePaths: [], imagePaths: [], text: null };
  }
  return invoke<ClipboardSnapshot>('peek_clipboard', { sinceSeq });
}

export async function readClipboardImageBase64(): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error('读取剪贴板图片需在桌面端运行');
  }
  return invoke<string>('read_clipboard_image_base64');
}

export async function searchEverything(
  query: string,
  maxResults = 16,
): Promise<EverythingSearchResponse> {
  if (!isTauriRuntime()) {
    return { available: false, items: [] };
  }
  return invoke<EverythingSearchResponse>('search_everything', { query, maxResults });
}

export async function checkEverythingStatus(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>('check_everything_status');
}

export function pickScreenColor(): Promise<string | null> {
  return invoke('pick_screen_color');
}

export async function openLocalPath(path: string, revealInFolder = false): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('open_local_path', { path, revealInFolder });
}

export async function listApps(forceRefresh = false): Promise<AppEntry[]> {
  if (!isTauriRuntime()) return [];
  return invoke<AppEntry[]>('list_apps', { forceRefresh });
}

export async function inspectImagesMeta(inputs: ImageMetaInput[]): Promise<ImageMetaResult[]> {
  if (!isTauriRuntime() || inputs.length === 0) return [];
  return invoke<ImageMetaResult[]>('inspect_images_meta', { inputs });
}

export async function compressImage(req: CompressImageRequest): Promise<CompressImageResult> {
  if (!isTauriRuntime()) {
    throw new Error('图片原生压缩需在 Tauri 桌面端运行');
  }
  return invoke<CompressImageResult>('compress_image', { req });
}

export async function replaceOriginalImage(
  sourcePath: string,
  outputExt: string,
  dataBase64: string,
): Promise<ReplaceFileResult> {
  if (!isTauriRuntime()) {
    throw new Error('替换原文件需在桌面端运行');
  }
  return invoke<ReplaceFileResult>('replace_original_image', {
    sourcePath,
    outputExt,
    dataBase64,
  });
}

export async function saveCompressedImagesAsZipWithDialog(
  entries: ZipImageEntry[],
): Promise<string | null> {
  if (!isTauriRuntime()) {
    throw new Error('打包下载需在桌面端运行');
  }
  if (entries.length === 0) return null;

  await setAutoHideEnabled(false);
  try {
    const targetPath = await save({
      defaultPath: 'compressed_images.zip',
      filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
    });
    if (!targetPath) return null;
    await invoke('save_images_as_zip', { path: targetPath, entries });
    return targetPath;
  } finally {
    await setAutoHideEnabled(true);
  }
}

export async function pickImageFilesWithDialog(): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  await setAutoHideEnabled(false);
  try {
    const selected = await open({
      multiple: true,
      filters: [
        {
          name: '图片文件',
          extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'],
        },
      ],
    });
    if (!selected) return [];
    return Array.isArray(selected) ? selected : [selected];
  } finally {
    await setAutoHideEnabled(true);
  }
}

export async function saveCompressedImageWithDialog(
  suggestedName: string,
  dataBase64: string,
): Promise<string | null> {
  if (!isTauriRuntime()) {
    const link = document.createElement('a');
    link.href = `data:application/octet-stream;base64,${dataBase64}`;
    link.download = suggestedName;
    link.click();
    return suggestedName;
  }

  await setAutoHideEnabled(false);
  try {
    const ext = suggestedName.split('.').pop() || 'png';
    const targetPath = await save({
      defaultPath: suggestedName,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (!targetPath) return null;
    await invoke('save_base64_file', { path: targetPath, dataBase64 });
    return targetPath;
  } finally {
    await setAutoHideEnabled(true);
  }
}

export async function translateText(req: TranslateRequest): Promise<TranslateResponse> {
  if (!isTauriRuntime()) {
    throw new Error('翻译请求需在 Tauri 桌面端运行以避免 CORS 限制');
  }
  return invoke<TranslateResponse>('translate_text', { req });
}

export async function listOcrLanguages(): Promise<OcrLanguageInfo[]> {
  if (!isTauriRuntime()) return [];
  return invoke<OcrLanguageInfo[]>('list_ocr_languages');
}

export async function checkLocalOcrSupport(): Promise<LocalOcrSupport> {
  if (!isTauriRuntime()) {
    return {
      supported: false,
      hasChinese: false,
      hasEnglish: false,
      languages: [],
      reason: '需在 Tauri 桌面端检测本地 OCR 支持情况',
    };
  }
  return invoke<LocalOcrSupport>('check_local_ocr_support');
}

export async function recognizeOcr(req: OcrRequest): Promise<OcrResponse> {
  if (!isTauriRuntime()) {
    throw new Error('离线 OCR 识别需在桌面端运行');
  }
  return invoke<OcrResponse>('recognize_ocr', { req });
}

export async function setAutoHideEnabled(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('set_auto_hide_enabled', { enabled });
}

export async function setPanelMode(mode: 'search' | 'tool', pinned: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('set_panel_mode', { mode, pinned });
}

export async function hidePanel(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('hide_panel');
}

export async function resizePanel(width: number, height: number): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('resize_panel', { width, height });
}

export async function updateGlobalShortcut(shortcut: string): Promise<string> {
  if (!isTauriRuntime()) return shortcut;
  return invoke<string>('update_global_shortcut', { shortcut });
}
