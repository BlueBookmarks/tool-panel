import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import {
  Check,
  Download,
  FileArchive,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  Play,
  Plus,
  Replace,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { ToolProps } from '../../core/registry';
import {
  compressImage,
  inspectImagesMeta,
  isTauriRuntime,
  openLocalPath,
  peekClipboard,
  pickImageFilesWithDialog,
  readClipboardImageBase64,
  replaceOriginalImage,
  saveCompressedImageWithDialog,
  saveCompressedImagesAsZipWithDialog,
  type CompressImageResult,
  type CompressionMode,
} from '../../core/tauri';

type OutputFormat = 'auto' | 'png' | 'jpeg' | 'webp';

const MODE_OPTIONS: Array<{ value: CompressionMode; label: string; hint: string }> = [
  { value: 'lossless', label: '严格无损', hint: '逐像素一致，仅优化编码' },
  { value: 'visual', label: '视觉无损', hint: 'TinyPNG 同款引擎，体积通常降 60%~80%' },
  { value: 'custom', label: '自定义', hint: '手动调节压缩质量滑块' },
];

interface BatchItem {
  id: string;
  fileName: string;
  sourcePath?: string;
  sourceBase64?: string;
  originalSize?: number;
  width?: number;
  height?: number;
  status: 'pending' | 'compressing' | 'done' | 'error';
  result?: CompressImageResult;
  error?: string;
  replaced?: boolean;
  replacing?: boolean;
  saved?: boolean;
}

const SUPPORTED_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif']);

function isImageFilePath(path: string): boolean {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return SUPPORTED_EXTS.has(ext);
}

function getFileName(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  return normalized.split('/').pop() || 'image.png';
}

function buildArchiveFileName(originalName: string, outputExt: string): string {
  const dotIdx = originalName.lastIndexOf('.');
  const stem = dotIdx > 0 ? originalName.slice(0, dotIdx) : originalName;
  return `${stem || 'image'}.${outputExt}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function makeId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function ImageCompressTool({ initialPayload }: ToolProps) {
  const [items, setItems] = useState<BatchItem[]>([]);
  const [format, setFormat] = useState<OutputFormat>('auto');
  const [mode, setMode] = useState<CompressionMode>('visual');
  const [quality, setQuality] = useState(80);
  const [dragging, setDragging] = useState(false);
  const [isCompressing, setIsCompressing] = useState(false);
  const [batchReplacing, setBatchReplacing] = useState(false);
  const [zipSaving, setZipSaving] = useState(false);
  const [zipSaved, setZipSaved] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const itemsRef = useRef(items);
  itemsRef.current = items;
  const runEpochRef = useRef(0);

  const enqueuePaths = useCallback((paths: string[]) => {
    const valid = paths.filter(isImageFilePath);
    if (valid.length === 0) return;

    const existingPaths = new Set(
      itemsRef.current.map((x) => x.sourcePath?.toLowerCase()).filter(Boolean),
    );

    const accepted: BatchItem[] = [];
    for (const p of valid) {
      const lower = p.toLowerCase();
      if (!existingPaths.has(lower)) {
        existingPaths.add(lower);
        accepted.push({
          id: makeId(),
          fileName: getFileName(p),
          sourcePath: p,
          status: 'pending',
        });
      }
    }
    if (accepted.length === 0) return;

    setActionError(null);
    setZipSaved(false);
    setItems((prev) => [...prev, ...accepted]);

    // Inspect lightweight metadata (file size + header dimensions) without running compression
    void inspectImagesMeta(
      accepted.map((it) => ({ id: it.id, sourcePath: it.sourcePath })),
    ).then((metas) => {
      const metaMap = new Map(metas.map((m) => [m.id, m]));
      setItems((prev) =>
        prev.map((it) => {
          const meta = metaMap.get(it.id);
          if (!meta) return it;
          return {
            ...it,
            originalSize: meta.originalSize || it.originalSize,
            width: meta.width || it.width,
            height: meta.height || it.height,
          };
        }),
      );
    });
  }, []);

  const enqueueBase64 = useCallback((fileName: string, dataBase64: string) => {
    const item: BatchItem = {
      id: makeId(),
      fileName,
      sourceBase64: dataBase64,
      status: 'pending',
    };
    setItems((prev) => [...prev, item]);

    void inspectImagesMeta([{ id: item.id, dataBase64 }]).then((metas) => {
      const meta = metas[0];
      if (!meta) return;
      setItems((prev) =>
        prev.map((it) =>
          it.id === item.id
            ? {
                ...it,
                originalSize: meta.originalSize || it.originalSize,
                width: meta.width || it.width,
                height: meta.height || it.height,
              }
            : it,
        ),
      );
    });
  }, []);

  // Load initial clipboard payload into pending queue when opened via smart clipboard recognition
  const consumedInitRef = useRef(false);
  useEffect(() => {
    if (consumedInitRef.current || !initialPayload) return;
    consumedInitRef.current = true;

    if (initialPayload.imagePaths && initialPayload.imagePaths.length > 0) {
      enqueuePaths(initialPayload.imagePaths);
    } else if (initialPayload.clipboardImage) {
      readClipboardImageBase64()
        .then((b64) => enqueueBase64('clipboard.png', b64))
        .catch(() => {});
    }
  }, [initialPayload, enqueuePaths, enqueueBase64]);

  // Listen to native Tauri file drag-and-drop (provides full local paths for direct replace!)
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
            enqueuePaths(payload.paths);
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
  }, [enqueuePaths]);

  // Support Ctrl+V inside the tool (prefers native CF_HDROP paths so replace-original works!)
  useEffect(() => {
    const onKeyDown = async (e: KeyboardEvent) => {
      if (!((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v')) return;
      if (!isTauriRuntime()) return;
      try {
        const snap = await peekClipboard();
        if (snap.kind === 'imageFiles' && snap.imagePaths.length > 0) {
          e.preventDefault();
          enqueuePaths(snap.imagePaths);
        } else if (snap.kind === 'imageBitmap') {
          e.preventDefault();
          const b64 = await readClipboardImageBase64();
          enqueueBase64(`clipboard_${Date.now().toString().slice(-4)}.png`, b64);
        }
      } catch {
        // Fallback to browser paste event
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enqueuePaths, enqueueBase64]);

  // When compression settings change, reset unreplaced items back to pending without wasting CPU
  const isFirstConfigRef = useRef(true);
  useEffect(() => {
    if (isFirstConfigRef.current) {
      isFirstConfigRef.current = false;
      return;
    }
    runEpochRef.current += 1;
    setIsCompressing(false);
    setZipSaved(false);
    setItems((prev) =>
      prev.map((it) => {
        if (it.replaced) return it;
        if (it.status === 'pending') return it;
        return {
          ...it,
          status: 'pending',
          result: undefined,
          error: undefined,
          saved: false,
        };
      }),
    );
  }, [format, mode, quality]);

  const handlePickFiles = async () => {
    const paths = await pickImageFilesWithDialog();
    if (paths.length > 0) {
      enqueuePaths(paths);
    }
  };

  const handleStartCompress = async () => {
    if (isCompressing) return;
    const targets = items.filter((it) => it.status === 'pending' || it.status === 'error');
    if (targets.length === 0) return;

    const epoch = ++runEpochRef.current;
    const targetIds = new Set(targets.map((t) => t.id));

    setIsCompressing(true);
    setZipSaved(false);
    setItems((prev) =>
      prev.map((it) =>
        targetIds.has(it.id)
          ? { ...it, status: 'compressing', error: undefined, replaced: false, saved: false }
          : it,
      ),
    );

    const queue = [...targets];
    const workerCount = Math.min(3, queue.length);

    const runWorker = async () => {
      while (queue.length > 0) {
        if (epoch !== runEpochRef.current) return;
        const current = queue.shift();
        if (!current) return;
        try {
          const res = await compressImage({
            fileName: current.fileName,
            sourcePath: current.sourcePath,
            dataBase64: current.sourceBase64,
            format,
            mode,
            quality,
          });
          if (epoch !== runEpochRef.current) return;
          setItems((prev) =>
            prev.map((it) =>
              it.id === current.id
                ? {
                    ...it,
                    status: 'done',
                    originalSize: res.originalSize,
                    width: res.width,
                    height: res.height,
                    result: res,
                    error: undefined,
                  }
                : it,
            ),
          );
        } catch (err) {
          if (epoch !== runEpochRef.current) return;
          setItems((prev) =>
            prev.map((it) =>
              it.id === current.id
                ? {
                    ...it,
                    status: 'error',
                    error: err instanceof Error ? err.message : String(err),
                  }
                : it,
            ),
          );
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    } finally {
      if (epoch === runEpochRef.current) {
        setIsCompressing(false);
      }
    }
  };

  const handleReplaceOne = async (item: BatchItem) => {
    if (!item.sourcePath || !item.result || item.replaced || item.replacing) return;
    setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, replacing: true } : x)));
    try {
      const res = await replaceOriginalImage(
        item.sourcePath,
        item.result.outputExt,
        item.result.dataBase64,
      );
      setItems((prev) =>
        prev.map((x) =>
          x.id === item.id
            ? {
                ...x,
                replacing: false,
                replaced: true,
                sourcePath: res.finalPath,
                fileName: getFileName(res.finalPath),
              }
            : x,
        ),
      );
    } catch (err) {
      setItems((prev) =>
        prev.map((x) =>
          x.id === item.id
            ? {
                ...x,
                replacing: false,
                error: err instanceof Error ? err.message : String(err),
              }
            : x,
        ),
      );
    }
  };

  const pendingOrErrorItems = useMemo(
    () => items.filter((it) => it.status === 'pending' || it.status === 'error'),
    [items],
  );

  const doneItems = useMemo(
    () => items.filter((it) => it.status === 'done' && !!it.result),
    [items],
  );

  const replaceableItems = useMemo(
    () =>
      items.filter(
        (it) =>
          it.status === 'done' &&
          !!it.sourcePath &&
          !!it.result &&
          !it.replaced &&
          (it.result.compressedSize < it.result.originalSize || format !== 'auto'),
      ),
    [items, format],
  );

  const handleReplaceAll = async () => {
    if (batchReplacing || replaceableItems.length === 0) return;
    setBatchReplacing(true);
    try {
      for (const item of replaceableItems) {
        await handleReplaceOne(item);
      }
    } finally {
      setBatchReplacing(false);
    }
  };

  const handleDownloadAllZip = async () => {
    if (zipSaving || doneItems.length === 0) return;
    setZipSaving(true);
    setActionError(null);
    try {
      const entries = doneItems.map((it) => ({
        fileName: buildArchiveFileName(it.fileName, it.result!.outputExt),
        dataBase64: it.result!.dataBase64,
      }));
      const savedPath = await saveCompressedImagesAsZipWithDialog(entries);
      if (savedPath) {
        setZipSaved(true);
        setTimeout(() => setZipSaved(false), 2000);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setZipSaving(false);
    }
  };

  const handleSaveOne = async (item: BatchItem) => {
    if (!item.result) return;
    setActionError(null);
    try {
      const savedPath = await saveCompressedImageWithDialog(
        item.result.suggestedName,
        item.result.dataBase64,
      );
      if (savedPath) {
        setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, saved: true } : x)));
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleClearAll = () => {
    runEpochRef.current += 1;
    setIsCompressing(false);
    setZipSaved(false);
    setActionError(null);
    setItems([]);
  };

  const stats = useMemo(() => {
    let totalRawOrig = 0;
    let doneOrig = 0;
    let doneComp = 0;
    let doneCount = 0;
    for (const it of items) {
      if (it.originalSize) {
        totalRawOrig += it.originalSize;
      }
      if (it.status === 'done' && it.result) {
        doneOrig += it.result.originalSize;
        doneComp += it.result.compressedSize;
        doneCount += 1;
      }
    }
    const savedPct = doneOrig > 0 ? Math.round(((doneOrig - doneComp) / doneOrig) * 100) : 0;
    return { totalRawOrig, doneOrig, doneComp, doneCount, savedPct };
  }, [items]);

  const startPrimary = pendingOrErrorItems.length > 0;
  const replacePrimary = !startPrimary && !isCompressing && replaceableItems.length > 0;

  return (
    <div className="flex flex-col h-full">
      {/* Top toolbar: compression parameters + Add / Clear */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 border-b text-xs shrink-0"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Compression mode segmented control */}
          <div className="flex items-center gap-1">
            {MODE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setMode(opt.value)}
                title={opt.hint}
                className="px-2 py-0.5 rounded border transition cursor-pointer"
                style={{
                  borderColor: mode === opt.value ? 'var(--accent)' : 'var(--border-subtle)',
                  background: mode === opt.value ? 'var(--bg-active)' : 'var(--bg-surface)',
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {mode === 'custom' && (
            <div className="flex items-center gap-1.5">
              <span style={{ color: 'var(--text-muted)' }}>{quality}%</span>
              <input
                type="range"
                min={40}
                max={100}
                step={5}
                value={quality}
                onChange={(e) => setQuality(Number(e.target.value))}
                className="w-20 accent-zinc-400 cursor-pointer"
              />
            </div>
          )}

          <span className="h-3.5 w-px" style={{ background: 'var(--border-subtle)' }} />

          {/* Output format selector */}
          <div className="flex items-center gap-1">
            {(['auto', 'png', 'jpeg', 'webp'] as OutputFormat[]).map((fmt) => (
              <button
                key={fmt}
                type="button"
                onClick={() => setFormat(fmt)}
                className="px-2 py-0.5 rounded border uppercase transition cursor-pointer"
                style={{
                  borderColor: format === fmt ? 'var(--accent)' : 'var(--border-subtle)',
                  background: format === fmt ? 'var(--bg-active)' : 'var(--bg-surface)',
                }}
              >
                {fmt === 'auto' ? '原格式' : fmt}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handlePickFiles}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border transition cursor-pointer"
            style={{
              borderColor: 'var(--border-subtle)',
              background: 'var(--bg-surface)',
            }}
          >
            <Plus size={12} /> 添加
          </button>

          {items.length > 0 && (
            <button
              type="button"
              onClick={handleClearAll}
              className="p-1.5 rounded-md border transition cursor-pointer"
              style={{
                borderColor: 'var(--border-subtle)',
                background: 'var(--bg-surface)',
                color: 'var(--text-muted)',
              }}
              title="清空列表"
            >
              <Trash2 size={12} />
            </button>
          )}
        </div>
      </div>

      {/* Main drop area / batch queue */}
      <div className="relative flex-1 min-h-0 p-3 flex flex-col">
        {dragging && (
          <div
            className="absolute inset-3 z-10 rounded-xl border-2 border-dashed flex flex-col items-center justify-center gap-1.5 pointer-events-none"
            style={{
              borderColor: 'var(--accent)',
              background: 'var(--bg-hover)',
            }}
          >
            <Upload size={22} />
            <span className="text-sm font-medium">松开鼠标添加到待压缩列表</span>
          </div>
        )}

        {items.length === 0 ? (
          <div
            onClick={handlePickFiles}
            className="flex-1 rounded-xl border border-dashed flex flex-col items-center justify-center gap-2 cursor-pointer transition"
            style={{
              borderColor: 'var(--border-strong)',
              background: 'var(--bg-surface)',
            }}
          >
            <Upload size={22} style={{ color: 'var(--text-secondary)' }} />
            <div className="text-sm">拖入单张或多张图片、点击选择，或直接 Ctrl+V 粘贴</div>
            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
              拖入后先预览队列，确认无损/格式选项后再点击底部「开始压缩」
            </div>
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-0.5">
            {items.map((item) => {
              const ratio =
                item.result && item.result.originalSize > 0
                  ? Math.round(
                      ((item.result.originalSize - item.result.compressedSize) /
                        item.result.originalSize) *
                        100,
                    )
                  : 0;
              const smaller = item.result
                ? item.result.compressedSize < item.result.originalSize
                : false;
              const previewSrc = item.result?.dataUrl || (item.sourceBase64 ? `data:image/png;base64,${item.sourceBase64}` : undefined);

              return (
                <div
                  key={item.id}
                  className="rounded-lg border px-3 py-2 flex items-center justify-between gap-3 text-xs"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    background: 'var(--bg-surface)',
                  }}
                >
                  {/* Thumbnail + Info */}
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div
                      className="w-10 h-10 rounded-md border overflow-hidden flex items-center justify-center shrink-0"
                      style={{
                        borderColor: 'var(--border-subtle)',
                        background: 'var(--bg-panel)',
                      }}
                    >
                      {previewSrc ? (
                        <img
                          src={previewSrc}
                          alt=""
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <ImageIcon size={16} style={{ color: 'var(--text-muted)' }} />
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="font-medium truncate" title={item.sourcePath || item.fileName}>
                        {item.fileName}
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 text-[11px]">
                        {item.status === 'pending' ? (
                          <>
                            {item.width && item.height ? (
                              <span style={{ color: 'var(--text-muted)' }}>
                                {item.width}×{item.height}
                              </span>
                            ) : null}
                            {item.originalSize ? (
                              <span style={{ color: 'var(--text-secondary)' }}>
                                {formatBytes(item.originalSize)}
                              </span>
                            ) : null}
                            <span style={{ color: 'var(--text-muted)' }}>待压缩</span>
                          </>
                        ) : item.status === 'compressing' ? (
                          <span
                            className="inline-flex items-center gap-1"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            <Loader2 size={11} className="animate-spin" /> 压缩中...
                          </span>
                        ) : item.status === 'error' ? (
                          <span style={{ color: 'var(--status-err)' }}>{item.error}</span>
                        ) : item.result ? (
                          <>
                            <span style={{ color: 'var(--text-muted)' }}>
                              {item.result.width}×{item.result.height}
                            </span>
                            <span style={{ color: 'var(--text-secondary)' }}>
                              {formatBytes(item.result.originalSize)} →{' '}
                              <strong style={{ color: 'var(--text-primary)' }}>
                                {formatBytes(item.result.compressedSize)}
                              </strong>
                            </span>
                            <span
                              className="font-medium"
                              style={{
                                color: smaller ? 'var(--status-ok)' : 'var(--text-muted)',
                              }}
                            >
                              {smaller ? `-${ratio}%` : '已是最小'}
                            </span>
                          </>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  {/* Per-item actions */}
                  <div className="flex items-center gap-1.5 shrink-0">
                    {item.status === 'done' && item.result && (
                      <>
                        {item.sourcePath && (
                          <button
                            type="button"
                            onClick={() => handleReplaceOne(item)}
                            disabled={
                              item.replaced ||
                              item.replacing ||
                              (!smaller && format === 'auto')
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border transition disabled:opacity-45 cursor-pointer"
                            style={{
                              borderColor: item.replaced
                                ? 'var(--status-ok)'
                                : 'var(--border-strong)',
                              background: 'var(--bg-panel)',
                              color: item.replaced ? 'var(--status-ok)' : 'var(--text-primary)',
                            }}
                            title={
                              item.replaced
                                ? '已替换原文件'
                                : !smaller && format === 'auto'
                                  ? '体积未减小，无需替换'
                                  : '直接覆盖原文件'
                            }
                          >
                            {item.replacing ? (
                              <Loader2 size={11} className="animate-spin" />
                            ) : item.replaced ? (
                              <Check size={11} />
                            ) : (
                              <Replace size={11} />
                            )}
                            {item.replaced ? '已替换' : '替换原文件'}
                          </button>
                        )}

                        {item.sourcePath && (
                          <button
                            type="button"
                            onClick={() => openLocalPath(item.sourcePath!, true)}
                            className="p-1.5 rounded-md border cursor-pointer hover:opacity-80"
                            style={{
                              borderColor: 'var(--border-subtle)',
                              background: 'var(--bg-panel)',
                              color: 'var(--text-secondary)',
                            }}
                            title="在资源管理器中定位"
                          >
                            <FolderOpen size={12} />
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => handleSaveOne(item)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border cursor-pointer hover:opacity-80"
                          style={{
                            borderColor: 'var(--border-subtle)',
                            background: 'var(--bg-panel)',
                            color: item.saved ? 'var(--status-ok)' : 'var(--text-secondary)',
                          }}
                          title="另存为"
                        >
                          {item.saved ? <Check size={12} /> : <Download size={12} />}
                          {!item.sourcePath && (item.saved ? '已保存' : '另存为')}
                        </button>
                      </>
                    )}

                    <button
                      type="button"
                      onClick={() => setItems((prev) => prev.filter((x) => x.id !== item.id))}
                      className="p-1 rounded hover:opacity-75 cursor-pointer"
                      style={{ color: 'var(--text-muted)' }}
                      title="移除"
                    >
                      <X size={13} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Bottom action bar: stats + Start Compress / Download Zip / Replace All */}
      {items.length > 0 && (
        <div
          className="px-4 py-2.5 border-t flex items-center justify-between gap-3 text-xs shrink-0"
          style={{
            borderColor: 'var(--border-subtle)',
            background: 'var(--bg-surface)',
          }}
        >
          <div className="min-w-0 truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {actionError ? (
              <span style={{ color: 'var(--status-err)' }}>{actionError}</span>
            ) : (
              <>
                <span>共 {items.length} 张</span>
                {stats.doneCount > 0 ? (
                  <span className="ml-2">
                    · {formatBytes(stats.doneOrig)} →{' '}
                    <strong style={{ color: 'var(--text-primary)' }}>
                      {formatBytes(stats.doneComp)}
                    </strong>
                    {stats.savedPct > 0 ? (
                      <span style={{ color: 'var(--status-ok)' }}>（节省 {stats.savedPct}%）</span>
                    ) : null}
                  </span>
                ) : stats.totalRawOrig > 0 ? (
                  <span className="ml-2">· 原体积 {formatBytes(stats.totalRawOrig)}</span>
                ) : null}
              </>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {doneItems.length > 0 && (
              <button
                type="button"
                onClick={handleDownloadAllZip}
                disabled={zipSaving || isCompressing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border font-medium transition disabled:opacity-45 cursor-pointer"
                style={{
                  borderColor: zipSaved ? 'var(--status-ok)' : 'var(--border-strong)',
                  background:
                    !startPrimary && !replacePrimary && !isCompressing
                      ? 'var(--accent)'
                      : 'var(--bg-panel)',
                  color:
                    zipSaved
                      ? 'var(--status-ok)'
                      : !startPrimary && !replacePrimary && !isCompressing
                        ? 'var(--accent-contrast)'
                        : 'var(--text-primary)',
                }}
                title="将全部已压缩图片打包为 ZIP 压缩包另存为"
              >
                {zipSaving ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : zipSaved ? (
                  <Check size={12} />
                ) : (
                  <FileArchive size={12} />
                )}
                {zipSaved ? '已保存压缩包' : '全部下载'}
              </button>
            )}

            {replaceableItems.length > 0 && (
              <button
                type="button"
                onClick={handleReplaceAll}
                disabled={batchReplacing || isCompressing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border font-medium transition disabled:opacity-45 cursor-pointer"
                style={{
                  borderColor: replacePrimary ? 'transparent' : 'var(--border-strong)',
                  background: replacePrimary ? 'var(--accent)' : 'var(--bg-panel)',
                  color: replacePrimary ? 'var(--accent-contrast)' : 'var(--text-primary)',
                }}
              >
                {batchReplacing ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Replace size={12} />
                )}
                全部替换 ({replaceableItems.length})
              </button>
            )}

            {(pendingOrErrorItems.length > 0 || isCompressing) && (
              <button
                type="button"
                onClick={handleStartCompress}
                disabled={isCompressing || pendingOrErrorItems.length === 0}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md font-medium transition disabled:opacity-55 cursor-pointer"
                style={{
                  background: 'var(--accent)',
                  color: 'var(--accent-contrast)',
                }}
              >
                {isCompressing ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Play size={12} />
                )}
                {isCompressing
                  ? `压缩中 (${stats.doneCount}/${items.length})`
                  : `开始压缩 (${pendingOrErrorItems.length})`}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
