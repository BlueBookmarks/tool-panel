import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  Keyboard,
  Languages,
  Loader2,
  Moon,
  Puzzle,
  RefreshCw,
  RotateCcw,
  ScanText,
  Sliders,
  Sun,
} from 'lucide-react';
import type { ToolProps } from '../../core/registry';
import { PluginManager } from '../../plugins/PluginManager';
import { ToolIcon } from '../../core/ToolIcon';
import { AutostartSwitch } from './AutostartSwitch';
import { PluginFrame } from '../../plugins/PluginView';
import { usePlugins } from '../../plugins/catalog';
import { DEFAULT_SHORTCUT, type OcrProvider, type TranslateProvider } from '../../core/settings';
import {
  checkLocalOcrSupport,
  translateText,
  updateGlobalShortcut,
  type LocalOcrSupport,
} from '../../core/tauri';

interface SettingsTab {
  id: string;
  label: string;
  icon: typeof Sliders;
}

/**
 * 后续新增可配置的工具时，只需在此追加一个独立 Tab 即可。
 */
const SETTINGS_TABS: SettingsTab[] = [
  { id: 'general', label: '通用', icon: Sliders },
  { id: 'plugins', label: '插件', icon: Puzzle },
  { id: 'translate', label: '翻译', icon: Languages },
  { id: 'ocr', label: 'OCR 识图', icon: ScanText },
];

const LANG_OPTIONS = [
  { value: 'auto', label: '自动检测', hint: '中文译为英文，其他语言译为中文' },
  { value: 'zh', label: '中文', hint: '统一译为简体中文' },
  { value: 'en', label: 'English', hint: '统一译为英文' },
  { value: 'ja', label: '日本語', hint: '统一译为日文' },
] as const;

const MODIFIER_CODES = new Set([
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'ShiftLeft',
  'ShiftRight',
  'MetaLeft',
  'MetaRight',
]);

type DoubleTapKind = 'Alt' | 'Control' | 'Shift';

function codeToDoubleTapKind(code: string): DoubleTapKind | null {
  if (code === 'AltLeft' || code === 'AltRight') return 'Alt';
  if (code === 'ControlLeft' || code === 'ControlRight') return 'Control';
  if (code === 'ShiftLeft' || code === 'ShiftRight') return 'Shift';
  return null;
}

function keyEventToShortcut(e: KeyboardEvent): string | null {
  if (MODIFIER_CODES.has(e.code)) return null;

  const mods: string[] = [];
  if (e.ctrlKey) mods.push('Control');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) mods.push('Super');

  // Require at least one modifier unless it's a function key F1-F12
  const isFunctionKey = /^F([1-9]|1[0-2])$/.test(e.code);
  if (mods.length === 0 && !isFunctionKey) return null;

  let keyPart = e.code;
  if (/^Key[A-Z]$/.test(e.code)) {
    keyPart = e.code.slice(3);
  } else if (/^Digit[0-9]$/.test(e.code)) {
    keyPart = e.code.slice(5);
  }

  return [...mods, keyPart].join('+');
}

function formatShortcutDisplay(shortcut: string): string {
  if (shortcut === 'Alt+Alt') return '双击 Alt';
  if (shortcut === 'Control+Control') return '双击 Ctrl';
  if (shortcut === 'Shift+Shift') return '双击 Shift';
  return shortcut
    .split('+')
    .map((part) => {
      if (part === 'Control') return 'Ctrl';
      if (part === 'Super') return 'Win';
      return part;
    })
    .join(' + ');
}

export function SettingsTool({
  initialInput,
  settings,
  onBack,
  onUpdateSettings,
  onRefreshApps,
  appCount = 0,
  everythingAvailable,
}: ToolProps) {
  const { plugins } = usePlugins();
  const configurable = plugins.filter(plugin => plugin.enabled && plugin.manifest.settingsPage);
  const tabs = [...SETTINGS_TABS, ...configurable.map(({ manifest, iconDataUrl }) => ({
    id: 'plugin:' + manifest.id, label: manifest.name, icon: iconDataUrl,
  }))];
  const [selectedTab, setActiveTab] = useState(initialInput);
  const activeTab = tabs.some(tab => tab.id === selectedTab) ? selectedTab : 'general';
  const selectedPlugin = configurable.find(plugin => 'plugin:' + plugin.manifest.id === activeTab);
  const [refreshing, setRefreshing] = useState(false);
  const [recording, setRecording] = useState(false);
  const [pendingDouble, setPendingDouble] = useState<DoubleTapKind | null>(null);
  const [shortcutFeedback, setShortcutFeedback] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [showVolcSecret, setShowVolcSecret] = useState(false);
  const [showLlmKey, setShowLlmKey] = useState(false);
  const [showOcrKey, setShowOcrKey] = useState(false);
  const [testingVolc, setTestingVolc] = useState(false);
  const [volcTestResult, setVolcTestResult] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [checkingOcr, setCheckingOcr] = useState(false);
  const [ocrSupport, setOcrSupport] = useState<LocalOcrSupport | null>(null);

  const runCheckOcrSupport = async () => {
    setCheckingOcr(true);
    try {
      const res = await checkLocalOcrSupport();
      setOcrSupport(res);
    } finally {
      setCheckingOcr(false);
    }
  };

  useEffect(() => {
    void runCheckOcrSupport();
  }, []);

  useEffect(() => {
    setActiveTab(initialInput);
  }, [initialInput]);

  useEffect(() => {
    if (!recording) {
      setPendingDouble(null);
      return;
    }

    let lastTap: { kind: DoubleTapKind; time: number } | null = null;
    let activeModDown: DoubleTapKind | null = null;
    let dirtyCombo = false;

    const applyShortcut = async (candidate: string) => {
      setRecording(false);
      setPendingDouble(null);
      try {
        const applied = await updateGlobalShortcut(candidate);
        onUpdateSettings({ ...settings, shortcut: applied });
        setShortcutFeedback({ type: 'ok', text: `已生效：${formatShortcutDisplay(applied)}` });
      } catch (err) {
        setShortcutFeedback({
          type: 'err',
          text: err instanceof Error ? err.message : String(err),
        });
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === 'Escape') {
        setRecording(false);
        setPendingDouble(null);
        return;
      }

      const doubleKind = codeToDoubleTapKind(e.code);
      if (doubleKind) {
        if (!e.repeat) {
          activeModDown = doubleKind;
          dirtyCombo = false;
        }
        return;
      }

      dirtyCombo = true;
      lastTap = null;
      setPendingDouble(null);

      const candidate = keyEventToShortcut(e);
      if (candidate) {
        void applyShortcut(candidate);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      const doubleKind = codeToDoubleTapKind(e.code);
      if (!doubleKind) return;

      if (activeModDown === doubleKind && !dirtyCombo) {
        const now = Date.now();
        if (lastTap && lastTap.kind === doubleKind && now - lastTap.time <= 600) {
          lastTap = null;
          void applyShortcut(`${doubleKind}+${doubleKind}`);
        } else {
          lastTap = { kind: doubleKind, time: now };
          setPendingDouble(doubleKind);
        }
      }
      activeModDown = null;
    };

    // Capture phase so Launcher's Escape listener does not close Settings while recording
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, [recording, settings, onUpdateSettings]);

  const handleResetShortcut = async () => {
    setRecording(false);
    try {
      const applied = await updateGlobalShortcut(DEFAULT_SHORTCUT);
      onUpdateSettings({ ...settings, shortcut: applied });
      setShortcutFeedback({ type: 'ok', text: `已恢复默认：${formatShortcutDisplay(applied)}` });
    } catch (err) {
      setShortcutFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleRefresh = async () => {
    if (!onRefreshApps || refreshing) return;
    setRefreshing(true);
    try {
      await onRefreshApps();
    } finally {
      setRefreshing(false);
    }
  };

  const handleTestVolc = async () => {
    if (testingVolc) return;
    setTestingVolc(true);
    setVolcTestResult(null);
    try {
      const res = await translateText({
        text: '你好，世界',
        targetLang: 'en',
        provider: 'volcengine',
        apiBaseUrl: settings.translate.apiBaseUrl,
        apiKey: settings.translate.apiKey,
        model: settings.translate.model,
        volcAccessKeyId: settings.translate.volcAccessKeyId,
        volcSecretAccessKey: settings.translate.volcSecretAccessKey,
        volcRegion: settings.translate.volcRegion,
      });
      setVolcTestResult({ type: 'ok', text: `连接成功：你好，世界 → ${res.translatedText}` });
    } catch (err) {
      setVolcTestResult({
        type: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTestingVolc(false);
    }
  };

  return (
    <div className="h-full flex min-h-0 text-xs">
      {/* Left vertical tab sidebar */}
      <aside
        className="w-36 shrink-0 border-r p-2.5 space-y-1 overflow-y-auto"
        style={{
          borderColor: 'var(--border-subtle)',
          background: 'var(--bg-surface)',
        }}
      >
        {tabs.map((tab) => {
          const active = tab.id === activeTab;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className="w-full px-2.5 py-2 rounded-lg flex items-center gap-2 text-left transition cursor-pointer"
              style={{
                background: active ? 'var(--bg-active)' : 'transparent',
                color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
              }}
            >
              <ToolIcon icon={tab.icon} size={14} />
              <span className="font-medium">{tab.label}</span>
            </button>
          );
        })}
      </aside>

      {/* Right tab panel */}
      <div className={'flex-1 min-w-0 overflow-y-auto' + (selectedPlugin ? '' : ' p-5')}>
        {selectedPlugin && <PluginFrame key={selectedPlugin.revision} plugin={selectedPlugin} theme={settings.theme} onBack={onBack} />}
        {activeTab === 'plugins' && <PluginManager onOpenSettings={id => setActiveTab('plugin:' + id)} />}
        {activeTab === 'general' && (
          <div className="space-y-6 max-w-lg">
            <AutostartSwitch />
            <section className="space-y-2.5">
              <div className="font-medium text-sm">外观主题</div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onUpdateSettings({ ...settings, theme: 'dark' })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border cursor-pointer"
                  style={{
                    borderColor:
                      settings.theme === 'dark' ? 'var(--accent)' : 'var(--border-subtle)',
                    background:
                      settings.theme === 'dark' ? 'var(--bg-active)' : 'var(--bg-surface)',
                  }}
                >
                  <Moon size={13} /> 极简暗色
                </button>
                <button
                  type="button"
                  onClick={() => onUpdateSettings({ ...settings, theme: 'light' })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border cursor-pointer"
                  style={{
                    borderColor:
                      settings.theme === 'light' ? 'var(--accent)' : 'var(--border-subtle)',
                    background:
                      settings.theme === 'light' ? 'var(--bg-active)' : 'var(--bg-surface)',
                  }}
                >
                  <Sun size={13} /> 极简亮色
                </button>
              </div>
            </section>

            <section className="space-y-2.5">
              <div className="font-medium text-sm">快捷唤起</div>
              <div
                className="rounded-lg border p-3.5 space-y-2.5"
                style={{
                  borderColor: 'var(--border-subtle)',
                  background: 'var(--bg-surface)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span style={{ color: 'var(--text-secondary)' }}>全局唤起快捷键</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setShortcutFeedback(null);
                        setRecording((r) => !r);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md border font-mono-code transition cursor-pointer"
                      style={{
                        borderColor: recording ? 'var(--accent)' : 'var(--border-strong)',
                        background: recording ? 'var(--bg-active)' : 'var(--bg-panel)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <Keyboard size={12} />
                      {recording
                        ? pendingDouble
                          ? `再按一次 ${pendingDouble === 'Control' ? 'Ctrl' : pendingDouble}...`
                          : '请按下组合键或双击 Alt...'
                        : formatShortcutDisplay(settings.shortcut)}
                    </button>
                    {settings.shortcut !== DEFAULT_SHORTCUT && (
                      <button
                        type="button"
                        onClick={handleResetShortcut}
                        className="p-1.5 rounded-md border cursor-pointer hover:opacity-80"
                        style={{
                          borderColor: 'var(--border-subtle)',
                          background: 'var(--bg-panel)',
                          color: 'var(--text-secondary)',
                        }}
                        title="恢复默认 (Alt + Space)"
                      >
                        <RotateCcw size={12} />
                      </button>
                    )}
                  </div>
                </div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  支持组合键（如 Alt+Space、Ctrl+Q）及双击修饰键（双击 Alt / Ctrl / Shift），按 Esc 取消录入。
                </div>
                {shortcutFeedback && (
                  <div
                    className="text-[11px]"
                    style={{
                      color:
                        shortcutFeedback.type === 'ok' ? 'var(--status-ok)' : 'var(--status-err)',
                    }}
                  >
                    {shortcutFeedback.text}
                  </div>
                )}
              </div>
            </section>

            <section className="space-y-2.5">
              <div className="font-medium text-sm">系统与索引</div>
              <div
                className="rounded-lg border p-3.5 space-y-2.5"
                style={{
                  borderColor: 'var(--border-subtle)',
                  background: 'var(--bg-surface)',
                }}
              >
                <div className="flex items-center justify-between">
                  <span style={{ color: 'var(--text-secondary)' }}>Everything IPC 状态</span>
                  <span
                    style={{
                      color: everythingAvailable ? 'var(--status-ok)' : 'var(--status-warn)',
                    }}
                  >
                    {everythingAvailable ? '已连接（全盘文件秒搜就绪）' : '未检测到 Everything 运行'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span style={{ color: 'var(--text-secondary)' }}>本地应用索引</span>
                  <div className="flex items-center gap-2.5">
                    <span style={{ color: 'var(--text-muted)' }}>已索引 {appCount} 个应用</span>
                    <button
                      type="button"
                      onClick={handleRefresh}
                      disabled={refreshing}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border cursor-pointer"
                      style={{
                        borderColor: 'var(--border-subtle)',
                        background: 'var(--bg-panel)',
                      }}
                    >
                      <RefreshCw size={11} className={refreshing ? 'animate-spin' : ''} /> 重新扫描
                    </button>
                  </div>
                </div>
              </div>
            </section>
          </div>
        )}

        {activeTab === 'translate' && (
          <div className="space-y-5 max-w-lg">
            <fieldset className="space-y-2">
              <legend className="font-medium text-sm">翻译触发方式</legend>
              <div className="flex flex-wrap gap-3">
                {([['instant', '即时翻译'], ['manual', '不主动翻译'], ['delayed', '自定义延迟']] as const).map(([mode, label]) => (
                  <label key={mode} className="flex items-center gap-1.5 cursor-pointer">
                    <input type="radio" name="translation-trigger" checked={settings.translate.triggerMode === mode}
                      onChange={() => onUpdateSettings({ ...settings, translate: { ...settings.translate, triggerMode: mode } })} />
                    {label}
                  </label>
                ))}
              </div>
              {settings.translate.triggerMode === 'delayed' && (
                <label className="flex items-center gap-2">停止输入后等待
                  <input type="number" min={1} max={2147483647} step={1} required defaultValue={settings.translate.delayMs}
                    onChange={e => {
                      if (e.currentTarget.validity.valid) {
                        onUpdateSettings({ ...settings, translate: { ...settings.translate, delayMs: e.currentTarget.valueAsNumber } });
                      }
                    }}
                    onBlur={e => { e.currentTarget.value = String(settings.translate.delayMs); }}
                    className="w-24 rounded-md border px-2 py-1"
                    style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }} />
                  毫秒
                </label>
              )}
            </fieldset>
            {/* Engine selector */}
            <section className="space-y-2">
              <div className="font-medium text-sm">默认翻译引擎</div>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    {
                      id: 'volcengine' as TranslateProvider,
                      title: '机器翻译（火山引擎）',
                      desc: '毫秒级响应 · 每月 200 万字符免费额度',
                    },
                    {
                      id: 'llm' as TranslateProvider,
                      title: '大模型翻译',
                      desc: 'OpenAI 兼容接口 · 语境更自然',
                    },
                  ] as const
                ).map((item) => {
                  const active = settings.translate.provider === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() =>
                        onUpdateSettings({
                          ...settings,
                          translate: { ...settings.translate, provider: item.id },
                        })
                      }
                      className="p-3 rounded-lg border text-left transition cursor-pointer"
                      style={{
                        borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
                        background: active ? 'var(--bg-active)' : 'var(--bg-surface)',
                      }}
                    >
                      <div className="font-medium text-xs">{item.title}</div>
                      <div className="text-[11px] mt-1" style={{ color: 'var(--text-muted)' }}>
                        {item.desc}
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Volcengine Machine Translation config */}
            <section
              className="rounded-lg border p-3.5 space-y-3"
              style={{
                borderColor:
                  settings.translate.provider === 'volcengine'
                    ? 'var(--border-strong)'
                    : 'var(--border-subtle)',
                background: 'var(--bg-surface)',
              }}
            >
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-medium text-xs">机器翻译配置（火山引擎）</div>
                  <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    调用 open.volcengineapi.com · 仅保存在本地
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleTestVolc}
                  disabled={testingVolc}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border cursor-pointer disabled:opacity-50"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    background: 'var(--bg-panel)',
                  }}
                >
                  {testingVolc ? (
                    <Loader2 size={11} className="animate-spin" />
                  ) : (
                    <CheckCircle2 size={11} />
                  )}
                  测试连接
                </button>
              </div>

              <label className="flex flex-col gap-1">
                <span style={{ color: 'var(--text-secondary)' }}>AccessKeyID</span>
                <input
                  value={settings.translate.volcAccessKeyId}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      translate: { ...settings.translate, volcAccessKeyId: e.target.value },
                    })
                  }
                  placeholder="AKLT..."
                  className="px-2.5 py-1.5 rounded-lg border outline-none font-mono-code"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    background: 'var(--bg-panel)',
                    color: 'var(--text-primary)',
                  }}
                />
              </label>

              <label className="flex flex-col gap-1">
                <span style={{ color: 'var(--text-secondary)' }}>SecretAccessKey</span>
                <div className="relative flex items-center">
                  <input
                    type={showVolcSecret ? 'text' : 'password'}
                    value={settings.translate.volcSecretAccessKey}
                    onChange={(e) =>
                      onUpdateSettings({
                        ...settings,
                        translate: {
                          ...settings.translate,
                          volcSecretAccessKey: e.target.value,
                        },
                      })
                    }
                    placeholder="输入 SecretAccessKey"
                    className="w-full px-2.5 py-1.5 pr-8 rounded-lg border outline-none font-mono-code"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      background: 'var(--bg-panel)',
                      color: 'var(--text-primary)',
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => setShowVolcSecret((v) => !v)}
                    className="absolute right-2 p-1 cursor-pointer hover:opacity-80"
                    style={{ color: 'var(--text-muted)' }}
                    title={showVolcSecret ? '隐藏' : '显示'}
                  >
                    {showVolcSecret ? <EyeOff size={13} /> : <Eye size={13} />}
                  </button>
                </div>
              </label>

              <label className="flex flex-col gap-1">
                <span style={{ color: 'var(--text-secondary)' }}>Region</span>
                <input
                  value={settings.translate.volcRegion}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      translate: { ...settings.translate, volcRegion: e.target.value },
                    })
                  }
                  placeholder="cn-north-1"
                  className="px-2.5 py-1.5 rounded-lg border outline-none font-mono-code"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    background: 'var(--bg-panel)',
                    color: 'var(--text-primary)',
                  }}
                />
              </label>

              {volcTestResult && (
                <div
                  className="text-[11px]"
                  style={{
                    color:
                      volcTestResult.type === 'ok' ? 'var(--status-ok)' : 'var(--status-err)',
                  }}
                >
                  {volcTestResult.text}
                </div>
              )}
            </section>

            {/* OpenAI-compatible LLM Translation config */}
            <section
              className="rounded-lg border p-3.5 space-y-3"
              style={{
                borderColor:
                  settings.translate.provider === 'llm'
                    ? 'var(--border-strong)'
                    : 'var(--border-subtle)',
                background: 'var(--bg-surface)',
              }}
            >
              <div>
                <div className="font-medium text-xs">大模型翻译配置（OpenAI 兼容）</div>
                <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  支持 DeepSeek、OpenAI、硅基流动、中转站等，仅保存在本地
                </div>
              </div>

              <label className="flex flex-col gap-1">
                <span style={{ color: 'var(--text-secondary)' }}>Base URL</span>
                <input
                  value={settings.translate.apiBaseUrl}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      translate: { ...settings.translate, apiBaseUrl: e.target.value },
                    })
                  }
                  placeholder="https://api.deepseek.com/v1"
                  className="px-2.5 py-1.5 rounded-lg border outline-none"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    background: 'var(--bg-panel)',
                    color: 'var(--text-primary)',
                  }}
                />
              </label>

              <label className="flex flex-col gap-1">
                <span style={{ color: 'var(--text-secondary)' }}>API Key</span>
                <div className="relative flex items-center">
                  <input
                    type={showLlmKey ? 'text' : 'password'}
                    value={settings.translate.apiKey}
                    onChange={(e) =>
                      onUpdateSettings({
                        ...settings,
                        translate: { ...settings.translate, apiKey: e.target.value },
                      })
                    }
                    placeholder="sk-..."
                    className="w-full px-2.5 py-1.5 pr-8 rounded-lg border outline-none"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      background: 'var(--bg-panel)',
                      color: 'var(--text-primary)',
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => setShowLlmKey((v) => !v)}
                    className="absolute right-2 p-1 cursor-pointer hover:opacity-80"
                    style={{ color: 'var(--text-muted)' }}
                    title={showLlmKey ? '隐藏' : '显示'}
                  >
                    {showLlmKey ? <EyeOff size={13} /> : <Eye size={13} />}
                  </button>
                </div>
              </label>

              <label className="flex flex-col gap-1">
                <span style={{ color: 'var(--text-secondary)' }}>Model</span>
                <input
                  value={settings.translate.model}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      translate: { ...settings.translate, model: e.target.value },
                    })
                  }
                  placeholder="deepseek-chat"
                  className="px-2.5 py-1.5 rounded-lg border outline-none"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    background: 'var(--bg-panel)',
                    color: 'var(--text-primary)',
                  }}
                />
              </label>
            </section>

            {/* Default target language */}
            <section className="space-y-1.5">
              <span className="block font-medium text-xs" style={{ color: 'var(--text-secondary)' }}>
                默认目标语言
              </span>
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
            </section>
          </div>
        )}

        {activeTab === 'ocr' && (
          <div className="space-y-5 max-w-lg">
            {/* OCR Engine selector */}
            <section className="space-y-2">
              <div className="font-medium text-sm">默认识图引擎</div>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    {
                      id: 'local' as OcrProvider,
                      title: '本地识图（Windows 离线）',
                      desc: ocrSupport
                        ? ocrSupport.supported
                          ? `支持 · 已检测到 ${ocrSupport.languages.length} 个语言包`
                          : '当前系统不支持，请检查语言包'
                        : '正在检测本地支持情况...',
                    },
                    {
                      id: 'llm' as OcrProvider,
                      title: '多模态大模型识图',
                      desc: 'OpenAI 兼容视觉模型 · 复杂排版/公式更准',
                    },
                  ] as const
                ).map((item) => {
                  const active = settings.ocr.provider === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() =>
                        onUpdateSettings({
                          ...settings,
                          ocr: { ...settings.ocr, provider: item.id },
                        })
                      }
                      className="p-3 rounded-lg border text-left transition cursor-pointer"
                      style={{
                        borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
                        background: active ? 'var(--bg-active)' : 'var(--bg-surface)',
                      }}
                    >
                      <div className="font-medium text-xs">{item.title}</div>
                      <div className="text-[11px] mt-1" style={{ color: 'var(--text-muted)' }}>
                        {item.desc}
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Local OCR check & language settings */}
            <section
              className="rounded-lg border p-3.5 space-y-3"
              style={{
                borderColor:
                  settings.ocr.provider === 'local'
                    ? 'var(--border-strong)'
                    : 'var(--border-subtle)',
                background: 'var(--bg-surface)',
              }}
            >
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-medium text-xs">本地识图支持检测</div>
                  <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    基于系统内置 Windows.Media.Ocr，纯离线免费使用
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void runCheckOcrSupport()}
                  disabled={checkingOcr}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border cursor-pointer disabled:opacity-50"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    background: 'var(--bg-panel)',
                  }}
                >
                  <RefreshCw size={11} className={checkingOcr ? 'animate-spin' : ''} /> 重新检测
                </button>
              </div>

              {ocrSupport && (
                <div
                  className="rounded-md border p-2.5 space-y-1.5 text-[11px]"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    background: 'var(--bg-panel)',
                  }}
                >
                  <div className="flex items-center justify-between">
                    <span style={{ color: 'var(--text-secondary)' }}>当前设备状态</span>
                    <span
                      className="inline-flex items-center gap-1 font-medium"
                      style={{
                        color: ocrSupport.supported ? 'var(--status-ok)' : 'var(--status-err)',
                      }}
                    >
                      {ocrSupport.supported ? (
                        <>
                          <CheckCircle2 size={12} /> 支持本地识图
                        </>
                      ) : (
                        <>
                          <AlertTriangle size={12} /> 不支持本地识图
                        </>
                      )}
                    </span>
                  </div>

                  {ocrSupport.languages.length > 0 && (
                    <div className="flex items-center justify-between gap-2">
                      <span style={{ color: 'var(--text-secondary)' }}>可用语言包</span>
                      <span className="truncate" style={{ color: 'var(--text-primary)' }}>
                        {ocrSupport.languages
                          .map((l) => `${l.displayName || l.tag} (${l.tag})`)
                          .join('、')}
                      </span>
                    </div>
                  )}

                  {ocrSupport.reason && (
                    <div className="pt-1 leading-5" style={{ color: 'var(--status-warn)' }}>
                      {ocrSupport.reason}
                    </div>
                  )}

                  {ocrSupport.supported && !ocrSupport.hasChinese && (
                    <div className="pt-1 leading-5" style={{ color: 'var(--status-warn)' }}>
                      提示：未检测到中文 OCR 语言包，识别中文截图建议在系统语言设置中添加简体中文或改用多模态大模型。
                    </div>
                  )}
                </div>
              )}

              {ocrSupport?.supported && ocrSupport.languages.length > 0 && (
                <label className="flex flex-col gap-1">
                  <span style={{ color: 'var(--text-secondary)' }}>默认识别语言</span>
                  <select
                    value={settings.ocr.language}
                    onChange={(e) =>
                      onUpdateSettings({
                        ...settings,
                        ocr: { ...settings.ocr, language: e.target.value },
                      })
                    }
                    className="px-2.5 py-1.5 rounded-lg border outline-none cursor-pointer"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      background: 'var(--bg-panel)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <option value="auto">自动 (优先中英混合)</option>
                    {ocrSupport.languages.map((l) => (
                      <option key={l.tag} value={l.tag}>
                        {l.displayName || l.tag} ({l.tag})
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </section>

            {/* Multimodal LLM OCR config */}
            <section
              className="rounded-lg border p-3.5 space-y-3"
              style={{
                borderColor:
                  settings.ocr.provider === 'llm'
                    ? 'var(--border-strong)'
                    : 'var(--border-subtle)',
                background: 'var(--bg-surface)',
              }}
            >
              <div>
                <div className="font-medium text-xs">多模态大模型识图配置（OpenAI 兼容）</div>
                <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  支持 GPT-4o、Qwen-VL、GLM-4V、Gemini 等支持图片输入的 OpenAI 兼容接口
                </div>
              </div>

              <label className="flex flex-col gap-1">
                <span style={{ color: 'var(--text-secondary)' }}>Base URL</span>
                <input
                  value={settings.ocr.apiBaseUrl}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      ocr: { ...settings.ocr, apiBaseUrl: e.target.value },
                    })
                  }
                  placeholder="https://api.openai.com/v1"
                  className="px-2.5 py-1.5 rounded-lg border outline-none"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    background: 'var(--bg-panel)',
                    color: 'var(--text-primary)',
                  }}
                />
              </label>

              <label className="flex flex-col gap-1">
                <span style={{ color: 'var(--text-secondary)' }}>API Key</span>
                <div className="relative flex items-center">
                  <input
                    type={showOcrKey ? 'text' : 'password'}
                    value={settings.ocr.apiKey}
                    onChange={(e) =>
                      onUpdateSettings({
                        ...settings,
                        ocr: { ...settings.ocr, apiKey: e.target.value },
                      })
                    }
                    placeholder="sk-..."
                    className="w-full px-2.5 py-1.5 pr-8 rounded-lg border outline-none"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      background: 'var(--bg-panel)',
                      color: 'var(--text-primary)',
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => setShowOcrKey((v) => !v)}
                    className="absolute right-2 p-1 cursor-pointer hover:opacity-80"
                    style={{ color: 'var(--text-muted)' }}
                    title={showOcrKey ? '隐藏' : '显示'}
                  >
                    {showOcrKey ? <EyeOff size={13} /> : <Eye size={13} />}
                  </button>
                </div>
              </label>

              <label className="flex flex-col gap-1">
                <span style={{ color: 'var(--text-secondary)' }}>Model（需支持视觉输入）</span>
                <input
                  value={settings.ocr.model}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      ocr: { ...settings.ocr, model: e.target.value },
                    })
                  }
                  placeholder="gpt-4o-mini / Qwen/Qwen2.5-VL-72B-Instruct"
                  className="px-2.5 py-1.5 rounded-lg border outline-none"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    background: 'var(--bg-panel)',
                    color: 'var(--text-primary)',
                  }}
                />
              </label>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
