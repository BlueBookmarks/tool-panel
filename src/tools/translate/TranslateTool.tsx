import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, Loader2, Send, Settings } from 'lucide-react';
import type { ToolProps } from '../../core/registry';
import { isTranslateProviderConfigured, type TranslateProvider } from '../../core/settings';
import { isTauriRuntime, peekClipboard, translateText } from '../../core/tauri';

const LANG_OPTIONS = [
  { value: 'auto', label: '自动检测', hint: '中文译为英文，其他语言译为中文' },
  { value: 'zh', label: '中文', hint: '统一译为简体中文' },
  { value: 'en', label: 'English', hint: '统一译为英文' },
  { value: 'ja', label: '日本語', hint: '统一译为日文' },
] as const;

const PROVIDER_OPTIONS: Array<{ value: TranslateProvider; label: string }> = [
  { value: 'volcengine', label: '火山机器翻译' },
  { value: 'llm', label: '大模型' },
];

export function TranslateTool({
  initialInput,
  initialPayload,
  settings,
  onUpdateSettings,
  onOpenTool,
}: ToolProps) {
  const [source, setSource] = useState(initialPayload?.text ?? initialInput);
  const [output, setOutput] = useState('');
  const [detectedLang, setDetectedLang] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [waitingAuto, setWaitingAuto] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const configured = isTranslateProviderConfigured(settings.translate);
  const requestSeqRef = useRef(0);
  const debounceTimerRef = useRef<number | null>(null);
  const lastClipSeqRef = useRef<number | undefined>(undefined);
  const suppressClipSyncRef = useRef(false);
  const skipNextDebounceRef = useRef(Boolean((initialPayload?.text ?? initialInput).trim()));

  const translateConfigRef = useRef(settings.translate);
  translateConfigRef.current = settings.translate;
  const outputRef = useRef(output);
  outputRef.current = output;
  const sourceRef = useRef(source);
  sourceRef.current = source;

  const clearPendingTimer = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    setWaitingAuto(false);
  }, []);

  const executeTranslate = useCallback(async (inputText: string) => {
    const trimmed = inputText.trim();
    const cfg = translateConfigRef.current;
    if (!trimmed) {
      requestSeqRef.current += 1;
      setOutput('');
      setDetectedLang(null);
      setError(null);
      setLoading(false);
      return;
    }
    if (!isTranslateProviderConfigured(cfg)) {
      return;
    }

    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);

    try {
      const res = await translateText({
        text: trimmed,
        targetLang: cfg.targetLang,
        provider: cfg.provider,
        apiBaseUrl: cfg.apiBaseUrl,
        apiKey: cfg.apiKey,
        model: cfg.model,
        volcAccessKeyId: cfg.volcAccessKeyId,
        volcSecretAccessKey: cfg.volcSecretAccessKey,
        volcRegion: cfg.volcRegion,
      });
      if (seq !== requestSeqRef.current) return;
      setOutput(res.translatedText);
      setDetectedLang(res.detectedSourceLang ?? null);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  // Immediate translation when opened with clipboard payload from Launcher
  useEffect(() => {
    const incoming = (initialPayload?.text ?? initialInput).trim();
    if (!incoming) return;
    skipNextDebounceRef.current = true;
    setSource(incoming);
    if (initialPayload?.autoRun && isTranslateProviderConfigured(translateConfigRef.current)) {
      clearPendingTimer();
      void executeTranslate(incoming);
    }
  }, [initialInput, initialPayload, clearPendingTimer, executeTranslate]);

  // Auto-translate 1 second after source text changes (typing, Ctrl+V paste, or external copy)
  useEffect(() => {
    if (skipNextDebounceRef.current) {
      skipNextDebounceRef.current = false;
      return;
    }

    clearPendingTimer();
    const trimmed = source.trim();
    if (!trimmed) {
      requestSeqRef.current += 1;
      setOutput('');
      setDetectedLang(null);
      setError(null);
      setLoading(false);
      return;
    }

    if (!configured) return;

    setWaitingAuto(true);
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      setWaitingAuto(false);
      void executeTranslate(trimmed);
    }, 1000);

    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [source, configured, clearPendingTimer, executeTranslate]);

  // Re-translate immediately when user switches target language or translation engine
  const isFirstConfigRef = useRef(true);
  useEffect(() => {
    if (isFirstConfigRef.current) {
      isFirstConfigRef.current = false;
      return;
    }
    const trimmed = sourceRef.current.trim();
    if (!trimmed || !configured) return;
    clearPendingTimer();
    void executeTranslate(trimmed);
  }, [settings.translate.targetLang, settings.translate.provider, configured, clearPendingTimer, executeTranslate]);

  // Monitor external clipboard copies while TranslateTool is open (supports pinned side-by-side workflow)
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;

    const refreshSeqOnly = async () => {
      try {
        const snap = await peekClipboard();
        if (!disposed) {
          lastClipSeqRef.current = snap.seq;
        }
      } catch {
        // Ignore
      }
    };
    void refreshSeqOnly();

    const syncExternalClipboard = async (allowWhenFocused: boolean) => {
      if (disposed || suppressClipSyncRef.current) return;
      if (!allowWhenFocused && document.hasFocus()) return;
      try {
        const snap = await peekClipboard(lastClipSeqRef.current);
        if (disposed || snap.unchanged) return;
        lastClipSeqRef.current = snap.seq;

        if (snap.kind === 'text' && snap.text) {
          const nextText = snap.text.trim();
          if (
            nextText &&
            nextText !== sourceRef.current.trim() &&
            nextText !== outputRef.current.trim()
          ) {
            setSource(nextText);
          }
        }
      } catch {
        // Ignore
      }
    };

    const timer = window.setInterval(() => {
      void syncExternalClipboard(false);
    }, 450);

    const onWindowFocus = () => {
      void syncExternalClipboard(true);
    };

    const onInternalCopy = () => {
      window.setTimeout(() => {
        void refreshSeqOnly();
      }, 30);
    };

    window.addEventListener('focus', onWindowFocus);
    window.addEventListener('copy', onInternalCopy);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', onWindowFocus);
      window.removeEventListener('copy', onInternalCopy);
    };
  }, []);

  const handleManualTranslate = () => {
    clearPendingTimer();
    void executeTranslate(source);
  };

  const handleCopyOutput = async () => {
    if (!output) return;
    suppressClipSyncRef.current = true;
    try {
      await navigator.clipboard.writeText(output);
      if (isTauriRuntime()) {
        const snap = await peekClipboard().catch(() => null);
        if (snap) lastClipSeqRef.current = snap.seq;
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } finally {
      setTimeout(() => {
        suppressClipSyncRef.current = false;
      }, 200);
    }
  };

  const openTranslateSettings = () => {
    onOpenTool?.('settings', 'translate');
  };

  return (
    <div className="flex flex-col h-full">
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 border-b text-xs"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center gap-1.5">
          {LANG_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              title={opt.hint}
              onClick={() =>
                onUpdateSettings({
                  ...settings,
                  translate: { ...settings.translate, targetLang: opt.value },
                })
              }
              className="px-2.5 py-1 rounded-md border transition cursor-pointer"
              style={{
                borderColor:
                  settings.translate.targetLang === opt.value
                    ? 'var(--accent)'
                    : 'var(--border-subtle)',
                background:
                  settings.translate.targetLang === opt.value
                    ? 'var(--bg-active)'
                    : 'var(--bg-surface)',
              }}
            >
              {opt.label}
            </button>
          ))}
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
              const active = settings.translate.provider === p.value;
              return (
                <button
                  key={p.value}
                  type="button"
                  onClick={() =>
                    onUpdateSettings({
                      ...settings,
                      translate: { ...settings.translate, provider: p.value },
                    })
                  }
                  className="px-2 py-0.5 rounded transition cursor-pointer"
                  style={{
                    background: active ? 'var(--bg-active)' : 'transparent',
                    color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                  }}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={openTranslateSettings}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border transition cursor-pointer"
            style={{
              borderColor: 'var(--border-subtle)',
              background: 'var(--bg-surface)',
              color: 'var(--text-secondary)',
            }}
          >
            <Settings size={12} /> 翻译设置
          </button>
          <button
            type="button"
            onClick={handleManualTranslate}
            disabled={!source.trim() || loading}
            className="inline-flex items-center gap-1 px-3 py-1 rounded-md font-medium transition disabled:opacity-40 cursor-pointer"
            style={{
              background: 'var(--accent)',
              color: 'var(--accent-contrast)',
            }}
          >
            {loading ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
            翻译
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 p-3 grid grid-cols-2 gap-3">
        <textarea
          value={source}
          onChange={(e) => setSource(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault();
              handleManualTranslate();
            }
          }}
          placeholder="输入或粘贴文本，停顿 1 秒自动翻译（外部复制也会自动同步）..."
          autoFocus
          className="w-full h-full resize-none rounded-lg border p-3 text-sm leading-6 outline-none"
          style={{
            background: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-primary)',
          }}
        />

        <div
          className="relative rounded-lg border p-3 flex flex-col min-h-0"
          style={{
            background: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex-1 overflow-auto text-sm leading-6 whitespace-pre-wrap select-text">
            {error ? (
              <div className="space-y-2">
                <div style={{ color: 'var(--status-err)' }}>{error}</div>
                {!configured && (
                  <button
                    type="button"
                    onClick={openTranslateSettings}
                    className="px-2.5 py-1 rounded-md border text-xs cursor-pointer"
                    style={{
                      borderColor: 'var(--border-strong)',
                      background: 'var(--bg-panel)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    前往设置配置密钥
                  </button>
                )}
              </div>
            ) : output ? (
              output
            ) : !configured ? (
              <div className="space-y-2 text-xs" style={{ color: 'var(--text-muted)' }}>
                <div>
                  {settings.translate.provider === 'volcengine'
                    ? '尚未配置火山引擎 AccessKeyID / SecretAccessKey'
                    : '尚未配置大模型 API Key'}
                </div>
                <button
                  type="button"
                  onClick={openTranslateSettings}
                  className="px-2.5 py-1 rounded-md border cursor-pointer"
                  style={{
                    borderColor: 'var(--border-strong)',
                    background: 'var(--bg-panel)',
                    color: 'var(--text-primary)',
                  }}
                >
                  前往「设置 → 翻译」配置
                </button>
              </div>
            ) : (
              <span style={{ color: 'var(--text-muted)' }}>
                {loading
                  ? '正在翻译...'
                  : waitingAuto
                    ? '1 秒后自动翻译...'
                    : '译文将显示在这里（中文→英文，其余语言→中文）'}
              </span>
            )}
          </div>

          {(output || detectedLang || waitingAuto || loading) && (
            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {loading
                  ? '翻译中...'
                  : waitingAuto
                    ? '1 秒后自动翻译...'
                    : detectedLang
                      ? `识别源语言: ${detectedLang}`
                      : ''}
              </span>
              {output && (
                <button
                  type="button"
                  onClick={handleCopyOutput}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-xs cursor-pointer"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    background: 'var(--bg-panel)',
                  }}
                >
                  {copied ? <Check size={12} /> : <Copy size={12} />}
                  {copied ? '已复制' : '复制译文'}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
