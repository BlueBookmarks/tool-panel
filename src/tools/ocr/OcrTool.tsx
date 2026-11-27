import { useCallback, useEffect, useRef, useState } from 'react';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import {
  AlertTriangle,
  Check,
  ClipboardPaste,
  Copy,
  Image as ImageIcon,
  Languages,
  Loader2,
  RefreshCw,
  Settings,
  Upload,
} from 'lucide-react';
import type { ToolProps } from '../../core/registry';
import { isOcrLlmConfigured, type OcrProvider } from '../../core/settings';
import {
  checkLocalOcrSupport,
  isTauriRuntime,
  peekClipboard,
  pickImageFilesWithDialog,
  readClipboardImageBase64,
  recognizeOcr,
  type LocalOcrSupport,
} from '../../core/tauri';

interface OcrSource {
  fileName: string;
  sourcePath?: string;
  dataBase64?: string;
  previewUrl?: string;
}

const SUPPORTED_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif']);

const PROVIDER_OPTIONS: Array<{ value: OcrProvider; label: string }> = [
  { value: 'local', label: '本地识图' },
  { value: 'llm', label: '大模型' },
];

function isImageFilePath(path: string): boolean {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return SUPPORTED_EXTS.has(ext);
}

function getFileName(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  return normalized.split('/').pop() || 'image.png';
}

export function OcrTool({
  initialPayload,
  settings,
  onUpdateSettings,
  onOpenTool,
}: ToolProps) {
  const [source, setSource] = useState<OcrSource | null>(null);
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [localSupport, setLocalSupport] = useState<LocalOcrSupport | null>(null);
  const [recognizedMeta, setRecognizedMeta] = useState<{
    width: number;
    height: number;
    languageTag: string;
  } | null>(null);

  const reqEpochRef = useRef(0);
  const ocrSettingsRef = useRef(settings.ocr);
  ocrSettingsRef.current = settings.ocr;
  const sourceRef = useRef(source);
  sourceRef.current = source;

  const llmConfigured = isOcrLlmConfigured(settings.ocr);

  useEffect(() => {
    checkLocalOcrSupport()
      .then(setLocalSupport)
      .catch(() => {});
  }, []);

  const runOcr = useCallback(async (target: OcrSource) => {
    const cfg = ocrSettingsRef.current;
    const epoch = ++reqEpochRef.current;
    setLoading(true);
    setError(null);
    setRecognizedMeta(null);

    try {
      const res = await recognizeOcr({
        sourcePath: target.sourcePath,
        dataBase64: target.dataBase64,
        provider: cfg.provider,
        language: cfg.language,
        apiBaseUrl: cfg.apiBaseUrl,
        apiKey: cfg.apiKey,
        model: cfg.model,
      });
      if (epoch !== reqEpochRef.current) return;

      setText(res.text);
      setRecognizedMeta({
        width: res.width,
        height: res.height,
        languageTag: res.languageTag,
      });
      if (res.previewDataUrl) {
        setSource((prev) => (prev ? { ...prev, previewUrl: res.previewDataUrl! } : prev));
      }
    } catch (err) {
      if (epoch !== reqEpochRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (epoch === reqEpochRef.current) {
        setLoading(false);
      }
    }
  }, []);

  const loadPathAndRecognize = useCallback(
    (path: string) => {
      if (!isImageFilePath(path)) return;
      const next: OcrSource = {
        fileName: getFileName(path),
        sourcePath: path,
      };
      setSource(next);
      setText('');
      void runOcr(next);
    },
    [runOcr],
  );

  const loadBase64AndRecognize = useCallback(
    (fileName: string, dataBase64: string) => {
      const previewUrl = dataBase64.startsWith('data:')
        ? dataBase64
        : `data:image/png;base64,${dataBase64}`;
      const next: OcrSource = {
        fileName,
        dataBase64,
        previewUrl,
      };
      setSource(next);
      setText('');
      void runOcr(next);
    },
    [runOcr],
  );

  const loadFromClipboard = useCallback(
    async (silentIfEmpty: boolean) => {
      if (!isTauriRuntime()) return;
      try {
        const snap = await peekClipboard();
        if (snap.kind === 'imageFiles' && snap.imagePaths.length > 0) {
          loadPathAndRecognize(snap.imagePaths[0]);
          return;
        }
        if (snap.kind === 'imageBitmap') {
          const b64 = await readClipboardImageBase64();
          loadBase64AndRecognize('剪贴板截图', b64);
          return;
        }
        if (!silentIfEmpty) {
          setError('当前剪贴板中没有图片');
        }
      } catch (err) {
        if (!silentIfEmpty) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }
    },
    [loadPathAndRecognize, loadBase64AndRecognize],
  );

  // Auto-recognize clipboard image when OCR tool is opened
  const initializedRef = useRef(false);
  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;

    if (initialPayload?.imagePaths && initialPayload.imagePaths.length > 0) {
      loadPathAndRecognize(initialPayload.imagePaths[0]);
    } else if (initialPayload?.clipboardImage) {
      readClipboardImageBase64()
        .then((b64) => loadBase64AndRecognize('剪贴板截图', b64))
        .catch(() => {});
    } else {
      void loadFromClipboard(true);
    }
  }, [initialPayload, loadPathAndRecognize, loadBase64AndRecognize, loadFromClipboard]);

  // Listen to native Tauri drag-and-drop
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;

    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (disposed) return;
        const payload = event.payload;
        if (payload.type === 'enter' || payload.type === 'over') {
          setDragging(true);
        } else if (payload.type === 'leave') {
          setDragging(false);
        } else if (payload.type === 'drop') {
          setDragging(false);
          if (payload.paths && payload.paths.length > 0) {
            const firstImg = payload.paths.find(isImageFilePath);
            if (firstImg) {
              loadPathAndRecognize(firstImg);
            }
          }
        }
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {});

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [loadPathAndRecognize]);

  // Support Ctrl+V image paste anywhere in OCR tool
  useEffect(() => {
    const onKeyDown = async (e: KeyboardEvent) => {
      if (!((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v')) return;
      if (!isTauriRuntime()) return;
      try {
        const snap = await peekClipboard();
        if (snap.kind === 'imageFiles' && snap.imagePaths.length > 0) {
          e.preventDefault();
          loadPathAndRecognize(snap.imagePaths[0]);
        } else if (snap.kind === 'imageBitmap') {
          e.preventDefault();
          const b64 = await readClipboardImageBase64();
          loadBase64AndRecognize('剪贴板截图', b64);
        }
      } catch {
        // Ignore if clipboard holds text
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [loadPathAndRecognize, loadBase64AndRecognize]);

  // Re-run OCR when user switches provider or recognition language
  const isFirstConfigRef = useRef(true);
  useEffect(() => {
    if (isFirstConfigRef.current) {
      isFirstConfigRef.current = false;
      return;
    }
    if (sourceRef.current) {
      void runOcr(sourceRef.current);
    }
  }, [settings.ocr.provider, settings.ocr.language, runOcr]);

  const handlePickFile = async () => {
    const paths = await pickImageFilesWithDialog();
    if (paths.length > 0) {
      loadPathAndRecognize(paths[0]);
    }
  };

  const handleCopy = async () => {
    if (!text) return;
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  const handleSendToTranslate = () => {
    if (!text.trim()) return;
    onOpenTool?.('translate', '', { text: text.trim(), autoRun: true });
  };

  const openOcrSettings = () => {
    onOpenTool?.('settings', 'ocr');
  };

  const localUnsupported =
    settings.ocr.provider === 'local' && localSupport !== null && !localSupport.supported;

  return (
    <div className="flex flex-col h-full">
      {/* Top toolbar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 border-b text-xs shrink-0"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void loadFromClipboard(false)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border transition cursor-pointer"
            style={{
              borderColor: 'var(--border-subtle)',
              background: 'var(--bg-surface)',
            }}
          >
            <ClipboardPaste size={12} /> 读取剪贴板
          </button>
          <button
            type="button"
            onClick={handlePickFile}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border transition cursor-pointer"
            style={{
              borderColor: 'var(--border-subtle)',
              background: 'var(--bg-surface)',
            }}
          >
            <Upload size={12} /> 选择图片
          </button>

          {settings.ocr.provider === 'local' &&
            localSupport?.supported &&
            localSupport.languages.length > 0 && (
              <select
                value={settings.ocr.language}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    ocr: { ...settings.ocr, language: e.target.value },
                  })
                }
                className="px-2 py-1 rounded-md border outline-none cursor-pointer"
                style={{
                  borderColor: 'var(--border-subtle)',
                  background: 'var(--bg-surface)',
                  color: 'var(--text-primary)',
                }}
                title="本地 OCR 识别语言"
              >
                <option value="auto">自动 (中英混合)</option>
                {localSupport.languages.map((l) => (
                  <option key={l.tag} value={l.tag}>
                    {l.displayName || l.tag}
                  </option>
                ))}
              </select>
            )}
        </div>

        <div className="flex items-center gap-1.5">
          {/* Quick provider toggle */}
          <div
            className="inline-flex rounded-md border p-0.5"
            style={{
              borderColor: 'var(--border-subtle)',
              background: 'var(--bg-surface)',
            }}
          >
            {PROVIDER_OPTIONS.map((p) => {
              const active = settings.ocr.provider === p.value;
              const showWarn =
                p.value === 'local' && localSupport !== null && !localSupport.supported;
              return (
                <button
                  key={p.value}
                  type="button"
                  onClick={() =>
                    onUpdateSettings({
                      ...settings,
                      ocr: { ...settings.ocr, provider: p.value },
                    })
                  }
                  title={
                    showWarn
                      ? localSupport?.reason || '当前系统不支持本地识图'
                      : undefined
                  }
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded transition cursor-pointer"
                  style={{
                    background: active ? 'var(--bg-active)' : 'transparent',
                    color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                  }}
                >
                  {showWarn && (
                    <span
                      className="w-1.5 h-1.5 rounded-full"
                      style={{ background: 'var(--status-warn)' }}
                    />
                  )}
                  {p.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={openOcrSettings}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border transition cursor-pointer"
            style={{
              borderColor: 'var(--border-subtle)',
              background: 'var(--bg-surface)',
              color: 'var(--text-secondary)',
            }}
          >
            <Settings size={12} /> 设置
          </button>

          {source && (
            <button
              type="button"
              onClick={() => void runOcr(source)}
              disabled={loading}
              className="p-1.5 rounded-md border transition disabled:opacity-40 cursor-pointer"
              style={{
                borderColor: 'var(--border-subtle)',
                background: 'var(--bg-surface)',
                color: 'var(--text-secondary)',
              }}
              title="重新识别"
            >
              <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
            </button>
          )}
          <button
            type="button"
            onClick={handleSendToTranslate}
            disabled={!text.trim() || loading}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border transition disabled:opacity-40 cursor-pointer"
            style={{
              borderColor: 'var(--border-subtle)',
              background: 'var(--bg-surface)',
              color: 'var(--text-secondary)',
            }}
          >
            <Languages size={12} /> 翻译
          </button>
          <button
            type="button"
            onClick={handleCopy}
            disabled={!text}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-medium transition disabled:opacity-40 cursor-pointer"
            style={{
              background: 'var(--accent)',
              color: 'var(--accent-contrast)',
            }}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            {copied ? '已复制' : '复制'}
          </button>
        </div>
      </div>

      {/* Left image preview / Right recognized text */}
      <div className="relative flex-1 min-h-0 p-3 grid grid-cols-2 gap-3">
        {dragging && (
          <div
            className="absolute inset-3 z-10 rounded-xl border-2 border-dashed flex flex-col items-center justify-center gap-1.5 pointer-events-none"
            style={{
              borderColor: 'var(--accent)',
              background: 'var(--bg-hover)',
            }}
          >
            <Upload size={22} />
            <span className="text-sm font-medium">松开即可自动识别图中文字</span>
          </div>
        )}

        {/* Left pane: Image preview */}
        {!source ? (
          <div
            onClick={handlePickFile}
            className="rounded-lg border border-dashed flex flex-col items-center justify-center gap-2 p-4 text-center cursor-pointer transition"
            style={{
              borderColor: 'var(--border-strong)',
              background: 'var(--bg-surface)',
            }}
          >
            <ImageIcon size={24} style={{ color: 'var(--text-secondary)' }} />
            <div className="text-xs font-medium">等待截图或图片</div>
            <div className="text-[11px] leading-5" style={{ color: 'var(--text-muted)' }}>
              截图后打开本工具会自动识别，也可直接 Ctrl+V 粘贴、拖入或点击选择图片
            </div>
          </div>
        ) : (
          <div
            className="rounded-lg border p-2.5 flex flex-col min-h-0"
            style={{
              borderColor: 'var(--border-subtle)',
              background: 'var(--bg-surface)',
            }}
          >
            <div className="flex-1 min-h-0 flex items-center justify-center overflow-hidden rounded">
              {source.previewUrl ? (
                <img
                  src={source.previewUrl}
                  alt={source.fileName}
                  className="max-w-full max-h-full object-contain rounded"
                />
              ) : (
                <Loader2 size={20} className="animate-spin" style={{ color: 'var(--text-muted)' }} />
              )}
            </div>
            <div
              className="mt-2 pt-2 border-t flex items-center justify-between text-[11px] shrink-0"
              style={{
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-muted)',
              }}
            >
              <span className="truncate">{source.fileName}</span>
              {recognizedMeta && (
                <span className="shrink-0 ml-2">
                  {recognizedMeta.width}×{recognizedMeta.height}
                </span>
              )}
            </div>
          </div>
        )}

        {/* Right pane: Recognized text */}
        <div
          className="rounded-lg border p-3 flex flex-col min-h-0"
          style={{
            borderColor: 'var(--border-subtle)',
            background: 'var(--bg-surface)',
          }}
        >
          {loading ? (
            <div
              className="flex-1 flex flex-col items-center justify-center gap-2 text-xs"
              style={{ color: 'var(--text-secondary)' }}
            >
              <Loader2 size={18} className="animate-spin" />
              <span>
                {settings.ocr.provider === 'llm'
                  ? `正在调用 ${settings.ocr.model || '多模态模型'} 识图...`
                  : '正在离线识别文字...'}
              </span>
            </div>
          ) : error ? (
            <div className="flex-1 space-y-2.5 text-xs leading-6">
              <div style={{ color: 'var(--status-err)' }}>{error}</div>
              {settings.ocr.provider === 'llm' && !llmConfigured && (
                <button
                  type="button"
                  onClick={openOcrSettings}
                  className="px-2.5 py-1 rounded-md border cursor-pointer"
                  style={{
                    borderColor: 'var(--border-strong)',
                    background: 'var(--bg-panel)',
                    color: 'var(--text-primary)',
                  }}
                >
                  前往「设置 → OCR 识图」配置模型
                </button>
              )}
              {localUnsupported && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateSettings({
                        ...settings,
                        ocr: { ...settings.ocr, provider: 'llm' },
                      })
                    }
                    className="px-2.5 py-1 rounded-md border cursor-pointer"
                    style={{
                      borderColor: 'var(--border-strong)',
                      background: 'var(--bg-panel)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    切换为大模型识图
                  </button>
                  <button
                    type="button"
                    onClick={openOcrSettings}
                    className="px-2.5 py-1 rounded-md border cursor-pointer"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      background: 'var(--bg-panel)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    查看检测详情
                  </button>
                </div>
              )}
            </div>
          ) : localUnsupported && !source ? (
            <div className="flex-1 space-y-2.5 text-xs leading-6">
              <div
                className="inline-flex items-center gap-1.5 font-medium"
                style={{ color: 'var(--status-warn)' }}
              >
                <AlertTriangle size={14} /> 当前设备不支持本地离线识图
              </div>
              <div style={{ color: 'var(--text-muted)' }}>{localSupport?.reason}</div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    onUpdateSettings({
                      ...settings,
                      ocr: { ...settings.ocr, provider: 'llm' },
                    })
                  }
                  className="px-2.5 py-1 rounded-md border cursor-pointer"
                  style={{
                    borderColor: 'var(--border-strong)',
                    background: 'var(--bg-panel)',
                    color: 'var(--text-primary)',
                  }}
                >
                  切换为多模态大模型
                </button>
                <button
                  type="button"
                  onClick={openOcrSettings}
                  className="px-2.5 py-1 rounded-md border cursor-pointer"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    background: 'var(--bg-panel)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  前往设置
                </button>
              </div>
            </div>
          ) : settings.ocr.provider === 'llm' && !llmConfigured && !source ? (
            <div className="flex-1 space-y-2 text-xs" style={{ color: 'var(--text-muted)' }}>
              <div>尚未配置多模态大模型 API Key</div>
              <button
                type="button"
                onClick={openOcrSettings}
                className="px-2.5 py-1 rounded-md border cursor-pointer"
                style={{
                  borderColor: 'var(--border-strong)',
                  background: 'var(--bg-panel)',
                  color: 'var(--text-primary)',
                }}
              >
                前往「设置 → OCR 识图」配置
              </button>
            </div>
          ) : (
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={
                source
                  ? '未识别到文字，可切换引擎/语言或更换清晰截图重试'
                  : '识别出的文字将显示在这里...'
              }
              spellCheck={false}
              className="flex-1 w-full resize-none bg-transparent text-sm leading-6 outline-none"
              style={{ color: 'var(--text-primary)' }}
            />
          )}

          <div
            className="mt-2 pt-2 border-t flex items-center justify-between text-[11px] shrink-0"
            style={{
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-muted)',
            }}
          >
            <span>
              {recognizedMeta
                ? `${settings.ocr.provider === 'llm' ? '多模态大模型' : '本地离线 OCR'} (${recognizedMeta.languageTag})`
                : settings.ocr.provider === 'llm'
                  ? `多模态大模型 (${settings.ocr.model || '未配置'})`
                  : localSupport
                    ? localSupport.supported
                      ? '本地离线 OCR · 已就绪'
                      : '本地离线 OCR · 不支持'
                    : '正在检测本地 OCR...'}
            </span>
            <span>{text ? `${text.length} 字符` : ''}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
