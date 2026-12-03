import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { message } from '@tauri-apps/plugin-dialog';
import {
  AppWindow,
  ArrowLeft,
  FileText,
  Folder,
  FolderOpen,
  Globe,
  Pin,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { loadMru, mruKey, recordMru, type MruEntry } from '../core/mru';
import { matchTools, scoreMatch, type ToolPayload, type ToolPlugin } from '../core/registry';
import { ToolIcon } from '../core/ToolIcon';
import type { AppSettings } from '../core/settings';
import {
  checkEverythingStatus,
  hidePanel,
  listApps,
  openLocalPath,
  peekClipboard,
  pickScreenColor,
  resizePanel,
  searchEverything,
  setPanelMode,
  type AppEntry,
  type ClipboardSnapshot,
  type FileSearchItem,
} from '../core/tauri';
import { GLOBAL_SEARCH_TOOL_ID, REGISTERED_TOOLS } from '../tools';
import { SettingsTool } from '../tools/settings/SettingsTool';

import { usePlugins } from '../plugins/catalog';
import { clipboardInput, pluginTools } from '../plugins/features';

type SearchResultItem =
  | {
      kind: 'tool';
      id: string;
      tool: ToolPlugin;
      carryQuery?: boolean;
      clipboardBadge?: string;
      clipboardPayload?: ToolPayload;
      clipboardSeq?: number;
    }
  | { kind: 'app'; id: string; app: AppEntry }
  | { kind: 'file'; id: string; file: FileSearchItem };

interface ClipboardSuggestion {
  seq: number;
  toolId: string;
  label: string;
  payload: ToolPayload;
}

interface LauncherProps {
  settings: AppSettings;
  onUpdateSettings: (next: AppSettings) => void;
}

const SEARCH_WIDTH = 660;
const COMPACT_HEIGHT = 146;
const TOOL_WIDTH = 760;
const TOOL_HEIGHT = 520;
const QUICK_SLOTS = 8;

const GLOBAL_SEARCH_TOOL = REGISTERED_TOOLS.find((t) => t.id === GLOBAL_SEARCH_TOOL_ID)!;

function classifyClipboard(snap: ClipboardSnapshot): ClipboardSuggestion | null {
  if (!snap.seq || snap.kind === 'none') return null;

  if (snap.kind === 'imageFiles' && snap.imagePaths.length > 0) {
    const count = snap.imagePaths.length;
    return {
      seq: snap.seq,
      toolId: 'image-compress',
      label: count > 1 ? `已复制 ${count} 张图片` : '已复制图片文件',
      payload: { imagePaths: snap.imagePaths },
    };
  }

  if (snap.kind === 'imageBitmap') {
    return {
      seq: snap.seq,
      toolId: 'ocr',
      label: '已截图 · 可直接识图',
      payload: { clipboardImage: true },
    };
  }

  if (snap.kind === 'text' && snap.text) {
    const trimmed = snap.text.trim();
    if (!trimmed || trimmed.length > 50000) return null;

    if (
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    ) {
      try {
        JSON.parse(trimmed);
        return {
          seq: snap.seq,
          toolId: 'json',
          label: '已识别 JSON',
          payload: { text: trimmed },
        };
      } catch {
        // Not valid JSON
      }
    }

    // Suggest translation for non-URL, non-path natural text (both Chinese and foreign languages)
    const isUrl = /^https?:\/\/\S+$/i.test(trimmed);
    const isPath = /^[a-zA-Z]:\\/.test(trimmed) || trimmed.startsWith('\\\\');
    const hasWordChars = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7afa-zA-Z]/.test(trimmed);
    if (!isUrl && !isPath && trimmed.length >= 2 && trimmed.length <= 3000 && hasWordChars) {
      return {
        seq: snap.seq,
        toolId: 'translate',
        label: '已识别剪贴板文本',
        payload: { text: trimmed },
      };
    }
  }

  return null;
}

export function Launcher({ settings, onUpdateSettings }: LauncherProps) {
  const [query, setQuery] = useState('');
  const [globalMode, setGlobalMode] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [activeTool, setActiveTool] = useState<{
    tool: ToolPlugin;
    initialInput: string;
    initialPayload?: ToolPayload;
  } | null>(null);
  const [pluginSettings, setPluginSettings] = useState<{ tab: string; done: () => void } | null>(null);
  const [mru, setMru] = useState<MruEntry[]>(() => loadMru());
  const [apps, setApps] = useState<AppEntry[]>([]);
  const [files, setFiles] = useState<FileSearchItem[]>([]);
  const [everythingAvailable, setEverythingAvailable] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const { plugins } = usePlugins();
  const tools = useMemo(() => [...REGISTERED_TOOLS, ...pluginTools(plugins)], [plugins]);
  const [snapshot, setSnapshot] = useState<ClipboardSnapshot | null>(null);
  const suggestions = useMemo(() => {
    if (!snapshot) return [];
    const builtin = classifyClipboard(snapshot);
    const list: ClipboardSuggestion[] = builtin ? [builtin] : [];
    for (const tool of tools) {
      const payload = tool.external && clipboardInput(tool.external.feature, snapshot);
      if (payload) list.push({ toolId: tool.id, seq: snapshot.seq, label: '来自剪贴板', payload });
    }
    return list;
  }, [snapshot, tools]);
  const clipSuggestion = suggestions[0];

  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const searchSeqRef = useRef(0);
  const consumedClipSeqRef = useRef(0);
  const lastSizeRef = useRef<{ w: number; h: number }>({ w: SEARCH_WIDTH, h: COMPACT_HEIGHT });

  const refreshApps = useCallback(async (force = false) => {
    try {
      const list = await listApps(force);
      setApps(list);
    } catch {
      // Ignore outside Tauri
    }
  }, []);

  const inspectClipboard = useCallback(async () => {
    try {
      const snap = await peekClipboard();
      if (!snap.seq || snap.seq === consumedClipSeqRef.current) return;
      setSnapshot(snap);
    } catch {
      // Ignore outside Tauri
    }
  }, []);

  useEffect(() => {
    refreshApps(false);
    checkEverythingStatus()
      .then(setEverythingAvailable)
      .catch(() => setEverythingAvailable(false));
    inspectClipboard();
  }, [refreshApps, inspectClipboard]);

  // Sync window behavior between quick-launcher ("search") and working utility ("tool")
  useEffect(() => {
    setPanelMode(activeTool ? 'tool' : 'search', pinned).catch(() => {});
  }, [activeTool, pinned]);

  // Refocus search input & inspect clipboard whenever window wakes up in search mode
  useEffect(() => {
    const onFocus = () => {
      if (!activeTool) {
        inputRef.current?.focus();
        inputRef.current?.select();
        inspectClipboard();
      }
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [activeTool, inspectClipboard]);

  // Debounced Everything IPC file search ONLY in global search mode
  useEffect(() => {
    if (activeTool || !globalMode) {
      setFiles([]);
      return;
    }
    const trimmed = query.trim();
    if (!trimmed) {
      setFiles([]);
      return;
    }

    const seq = ++searchSeqRef.current;
    const timer = setTimeout(async () => {
      try {
        const res = await searchEverything(trimmed, 14);
        if (seq !== searchSeqRef.current) return;
        setEverythingAvailable(res.available);
        setFiles(res.items);
      } catch {
        if (seq !== searchSeqRef.current) return;
        setFiles([]);
      }
    }, 75);

    return () => clearTimeout(timer);
  }, [query, activeTool, globalMode]);

  const mruRankMap = useMemo(() => {
    const map = new Map<string, number>();
    mru.forEach((entry, idx) => map.set(mruKey(entry), idx));
    return map;
  }, [mru]);

  const toolsById = useMemo(
    () => new Map(tools.map((t) => [t.id, t])),
    [tools],
  );

  const appsByLowerPath = useMemo(
    () => new Map(apps.map((a) => [a.path.toLowerCase(), a])),
    [apps],
  );

  // Default compact 8-slot icon grid (idle = optional clipboard smart pick #1 + MRU; typing = matched apps & tools)
  const quickGridItems = useMemo<SearchResultItem[]>(() => {
    if (globalMode) return [];
    const q = query.trim();

    if (!q) {
      const result: SearchResultItem[] = [];
      const seen = new Set<string>();

      // Float clipboard-matched tool to slot #1 when fresh clipboard content is recognized
      const sharedImagePayload =
        clipSuggestion &&
        (clipSuggestion.payload.clipboardImage || clipSuggestion.payload.imagePaths?.length)
          ? clipSuggestion.payload
          : undefined;

      for (const suggestion of suggestions) {
        const suggestedTool = toolsById.get(suggestion.toolId);
        if (suggestedTool) {
          const key = mruKey({ kind: 'tool', id: suggestedTool.id });
          seen.add(key);
          result.push({
            kind: 'tool',
            id: `tool:${suggestedTool.id}`,
            tool: suggestedTool,
            clipboardBadge: suggestion.label,
            clipboardPayload: suggestion.payload,
            clipboardSeq: suggestion.seq,
          });
          if (result.length === QUICK_SLOTS) return result;
        }
      }

      for (const entry of mru) {
        const key = mruKey(entry);
        if (seen.has(key)) continue;
        if (entry.kind === 'tool') {
          const tool = toolsById.get(entry.id);
          if (tool) {
            seen.add(key);
            const passImgPayload =
              sharedImagePayload && (tool.id === 'ocr' || tool.id === 'image-compress')
                ? sharedImagePayload
                : undefined;
            result.push({
              kind: 'tool',
              id: `tool:${tool.id}`,
              tool,
              clipboardPayload: passImgPayload,
              clipboardSeq: passImgPayload ? clipSuggestion?.seq : undefined,
            });
          }
        } else {
          const app = appsByLowerPath.get(entry.path.toLowerCase());
          if (app) {
            seen.add(key);
            result.push({ kind: 'app', id: `app:${app.path}`, app });
          }
        }
        if (result.length >= QUICK_SLOTS) return result;
      }

      for (const tool of tools) {
        const key = mruKey({ kind: 'tool', id: tool.id });
        if (seen.has(key)) continue;
        seen.add(key);
        const passImgPayload =
          sharedImagePayload && (tool.id === 'ocr' || tool.id === 'image-compress')
            ? sharedImagePayload
            : undefined;
        result.push({
          kind: 'tool',
          id: `tool:${tool.id}`,
          tool,
          clipboardPayload: passImgPayload,
          clipboardSeq: passImgPayload ? clipSuggestion?.seq : undefined,
        });
        if (result.length >= QUICK_SLOTS) return result;
      }

      for (const app of apps) {
        const key = mruKey({ kind: 'app', path: app.path });
        if (seen.has(key)) continue;
        seen.add(key);
        result.push({ kind: 'app', id: `app:${app.path}`, app });
        if (result.length >= QUICK_SLOTS) return result;
      }

      return result;
    }

    // Typing in default mode: match both tools and local apps, ranked by score then MRU
    const scored: Array<{ item: SearchResultItem; score: number; rank: number }> = [];

    for (const tool of tools) {
      let score = scoreMatch(q, tool.name, [...tool.keywords, tool.subtitle]);
      if (tool.matchInput?.(q)) {
        score = Math.max(score, 98);
      }
      if (score > 0) {
        const rank = mruRankMap.get(mruKey({ kind: 'tool', id: tool.id })) ?? 9999;
        scored.push({
          item: { kind: 'tool', id: `tool:${tool.id}`, tool },
          score,
          rank,
        });
      }
    }

    for (const app of apps) {
      const score = scoreMatch(q, app.name);
      if (score > 0) {
        const rank = mruRankMap.get(mruKey({ kind: 'app', path: app.path })) ?? 9999;
        scored.push({
          item: { kind: 'app', id: `app:${app.path}`, app },
          score,
          rank,
        });
      }
    }

    scored.sort((a, b) => b.score - a.score || a.rank - b.rank);
    const top = scored.slice(0, QUICK_SLOTS).map((x) => x.item);

    if (top.length === 0) {
      return [
        {
          kind: 'tool',
          id: `tool:${GLOBAL_SEARCH_TOOL.id}:fallback`,
          tool: GLOBAL_SEARCH_TOOL,
          carryQuery: true,
        },
      ];
    }

    return top;
  }, [globalMode, query, clipSuggestion, suggestions, tools, mru, toolsById, appsByLowerPath, apps, mruRankMap]);

  // Global search mode grouped results (tools + apps + Everything files)
  const globalMatchedTools = useMemo(() => {
    if (!globalMode || !query.trim()) return [];
    const searchableTools = tools.filter((t) => t.id !== GLOBAL_SEARCH_TOOL_ID);
    return matchTools(searchableTools, query);
  }, [globalMode, query, tools]);

  const globalMatchedApps = useMemo(() => {
    if (!globalMode) return [];
    const q = query.trim();
    if (!q) return [];
    return apps
      .map((app) => ({
        app,
        score: scoreMatch(q, app.name),
        rank: mruRankMap.get(mruKey({ kind: 'app', path: app.path })) ?? 9999,
      }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.rank - b.rank)
      .slice(0, 6)
      .map((x) => x.app);
  }, [globalMode, apps, query, mruRankMap]);

  const flatItems = useMemo<SearchResultItem[]>(() => {
    if (!globalMode) return quickGridItems;
    const list: SearchResultItem[] = [];
    for (const tool of globalMatchedTools) {
      list.push({ kind: 'tool', id: `tool:${tool.id}`, tool });
    }
    for (const app of globalMatchedApps) {
      list.push({ kind: 'app', id: `app:${app.path}`, app });
    }
    for (const file of files) {
      list.push({ kind: 'file', id: `file:${file.fullPath}`, file });
    }
    return list;
  }, [globalMode, quickGridItems, globalMatchedTools, globalMatchedApps, files]);

  // Dynamically resize native window
  useEffect(() => {
    let targetW = SEARCH_WIDTH;
    let targetH = COMPACT_HEIGHT;

    if (activeTool) {
      targetW = TOOL_WIDTH;
      targetH = TOOL_HEIGHT;
    } else if (!globalMode) {
      targetW = SEARCH_WIDTH;
      targetH = COMPACT_HEIGHT;
    } else if (!query.trim()) {
      targetH = 52 + 56;
    } else if (flatItems.length === 0) {
      targetH = 52 + 56;
    } else {
      const sections =
        (globalMatchedTools.length > 0 ? 1 : 0) +
        (globalMatchedApps.length > 0 ? 1 : 0) +
        (files.length > 0 ? 1 : 0);
      const bodyH =
        16 +
        Math.max(0, sections - 1) * 8 +
        sections * 24 +
        globalMatchedTools.length * 48 +
        globalMatchedApps.length * 46 +
        files.length * 44;
      targetH = Math.max(120, Math.min(436, 52 + bodyH));
    }

    if (lastSizeRef.current.w !== targetW || lastSizeRef.current.h !== targetH) {
      lastSizeRef.current = { w: targetW, h: targetH };
      resizePanel(targetW, targetH).catch(() => {});
    }
  }, [
    activeTool,
    globalMode,
    query,
    flatItems.length,
    globalMatchedTools.length,
    globalMatchedApps.length,
    files.length,
  ]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query, globalMode, flatItems.length]);

  useEffect(() => {
    const el = itemRefs.current[selectedIndex];
    el?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex]);

  const dismissClipboardSuggestion = useCallback(() => {
    if (clipSuggestion) {
      consumedClipSeqRef.current = clipSuggestion.seq;
      setSnapshot(null);
    }
  }, [clipSuggestion]);

  const openToolById = useCallback((toolId: string, initialInput = '', payload?: ToolPayload) => {
    const found = toolsById.get(toolId);
    if (found && found.component) {
      setMru((prev) => recordMru(prev, { kind: 'tool', id: found.id }));
      setActiveTool({ tool: found, initialInput, initialPayload: payload });
    }
  }, [toolsById]);

  const activateItem = useCallback(
    async (item: SearchResultItem, revealInFolder = false) => {
      if (item.kind === 'tool') {
        setMru((prev) => recordMru(prev, { kind: 'tool', id: item.tool.id }));

        if (item.clipboardSeq) {
          consumedClipSeqRef.current = item.clipboardSeq;
          setSnapshot(null);
        } else if (clipSuggestion) {
          consumedClipSeqRef.current = clipSuggestion.seq;
          setSnapshot(null);
        }

        if (item.tool.id === GLOBAL_SEARCH_TOOL_ID) {
          setGlobalMode(true);
          if (!item.carryQuery) {
            setQuery('');
          }
          setTimeout(() => inputRef.current?.focus(), 0);
          return;
        }

        if (item.tool.component) {
          if (item.tool.external?.feature.pickColorOnLaunch) {
            try {
              const color = await pickScreenColor();
              if (color) setActiveTool({ tool: item.tool, initialInput: color });
            } catch (error) {
              await message(String(error), { title: '屏幕取色失败', kind: 'error' });
            }
            return;
          }
          const passInput = item.tool.matchInput?.(query) ? query : '';
          setActiveTool({
            tool: item.tool,
            initialInput: passInput,
            initialPayload: item.clipboardPayload ?? (item.tool.external && !passInput
              ? suggestions.find(s => s.toolId === item.tool.id)?.payload : undefined),
          });
        }
        return;
      }

      if (clipSuggestion) {
        consumedClipSeqRef.current = clipSuggestion.seq;
        setSnapshot(null);
      }

      if (item.kind === 'app') {
        await hidePanel();
        setQuery('');
        setGlobalMode(false);
        try {
          await openLocalPath(item.app.path, false);
          setMru((prev) => recordMru(prev, { kind: 'app', path: item.app.path }));
        } catch (error) {
          await message(String(error), { title: `无法打开 ${item.app.name}`, kind: 'error' });
        }
        return;
      }

      await openLocalPath(item.file.fullPath, revealInFolder);
      setQuery('');
      await hidePanel();
    },
    [query, clipSuggestion, suggestions],
  );

  const goBack = useCallback(() => {
    if (pluginSettings) {
      setPluginSettings(null);
      pluginSettings.done();
      if (activeTool && toolsById.get(activeTool.tool.id)?.external?.plugin.revision === activeTool.tool.external?.plugin.revision) return;
    }
    setActiveTool(null);
    setPinned(false);
    setTimeout(() => inputRef.current?.focus(), 0);
  }, [activeTool, pluginSettings, toolsById]);

  // Global keyboard handler
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (activeTool) {
          goBack();
        } else if (query) {
          setQuery('');
        } else if (globalMode) {
          setGlobalMode(false);
        } else {
          dismissClipboardSuggestion();
          hidePanel();
        }
        return;
      }

      if (activeTool) return;

      if (!globalMode) {
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
          e.preventDefault();
          setSelectedIndex((idx) => (flatItems.length ? (idx + 1) % flatItems.length : 0));
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
          e.preventDefault();
          setSelectedIndex((idx) =>
            flatItems.length ? (idx - 1 + flatItems.length) % flatItems.length : 0,
          );
        } else if (e.key === 'Enter' && flatItems[selectedIndex]) {
          e.preventDefault();
          activateItem(flatItems[selectedIndex], false);
        }
        return;
      }

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((idx) => (flatItems.length ? (idx + 1) % flatItems.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((idx) =>
          flatItems.length ? (idx - 1 + flatItems.length) % flatItems.length : 0,
        );
      } else if (e.key === 'Enter' && flatItems[selectedIndex]) {
        e.preventDefault();
        activateItem(flatItems[selectedIndex], e.ctrlKey || e.metaKey);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeTool,
    globalMode,
    query,
    flatItems,
    selectedIndex,
    activateItem,
    dismissClipboardSuggestion,
    goBack,
  ]);

  if (activeTool && activeTool.tool.component) {
    const ActiveComponent = activeTool.tool.component;
    const heading = pluginSettings ? REGISTERED_TOOLS.find(tool => tool.id === 'settings')! : activeTool.tool;
    const sharedProps = {
      settings, onUpdateSettings, onBack: goBack,
      onRefreshApps: () => refreshApps(true), appCount: apps.length, everythingAvailable,
    };
    const external = activeTool.tool.external;
    const currentRevision = toolsById.get(activeTool.tool.id)?.external?.plugin.revision;
    return (
      <div
        className="w-full h-full flex flex-col overflow-hidden"
        style={{ background: 'var(--bg-panel)' }}
      >
        <header
          data-tauri-drag-region
          className="h-11 px-3 flex items-center justify-between border-b shrink-0"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={goBack}
              className="p-1.5 rounded-md transition cursor-pointer hover:opacity-80"
              style={{ background: 'var(--bg-surface)' }}
              title={pluginSettings ? '返回工具 (Esc)' : '返回搜索 (Esc)'}
            >
              <ArrowLeft size={14} />
            </button>
            <ToolIcon icon={heading.icon} size={15} style={{ color: 'var(--text-secondary)' }} />
            <span className="text-sm font-medium">{heading.name}</span>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setPinned((p) => !p)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] transition cursor-pointer"
              style={{
                background: pinned ? 'var(--bg-active)' : 'transparent',
                color: pinned ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
              title={pinned ? '取消窗口置顶' : '窗口置顶（方便拖拽文件或边看边操作）'}
            >
              <Pin size={13} className={pinned ? 'rotate-45 transition-transform' : 'transition-transform'} />
              {pinned ? '已置顶' : '置顶'}
            </button>
            <button
              type="button"
              onClick={() => {
                setPluginSettings(null);
                setActiveTool(null);
                setPinned(false);
                hidePanel();
              }}
              className="p-1.5 rounded-md transition cursor-pointer hover:opacity-80"
              style={{ color: 'var(--text-muted)' }}
              title="收起面板"
            >
              <X size={14} />
            </button>
          </div>
        </header>

        <main key={activeTool.tool.id} hidden={!!pluginSettings} className="panel-page-enter flex-1 min-h-0">
          {(!external || currentRevision === external.plugin.revision) && <ActiveComponent
            {...sharedProps}
            external={activeTool.tool.external}
            initialInput={activeTool.initialInput}
            initialPayload={activeTool.initialPayload}
            onOpenPluginSettings={external?.plugin.manifest.settingsPage ? () => new Promise<void>((done) => {
              setPluginSettings({ tab: 'plugin:' + external.plugin.manifest.id, done });
            }) : undefined}
            onOpenTool={openToolById}
          />}
        </main>
        {pluginSettings && <main className="panel-page-enter flex-1 min-h-0">
          <SettingsTool {...sharedProps} initialInput={pluginSettings.tab} />
        </main>}
      </div>
    );
  }

  let runningIdx = 0;

  return (
    <div
      className="panel-page-enter w-full h-full flex flex-col overflow-hidden"
      style={{ background: 'var(--bg-panel)' }}
    >
      {/* Top command input */}
      <div
        data-tauri-drag-region
        className="h-[52px] px-4 flex items-center gap-2.5 border-b shrink-0"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <Search size={17} style={{ color: 'var(--text-muted)' }} className="shrink-0" />

        {globalMode && (
          <span
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium shrink-0 border"
            style={{
              background: 'var(--bg-active)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            <Globe size={11} />
            全局
            <button
              type="button"
              onClick={() => {
                setGlobalMode(false);
                setTimeout(() => inputRef.current?.focus(), 0);
              }}
              className="ml-0.5 hover:opacity-70 cursor-pointer"
              title="退出全局搜索 (Backspace)"
            >
              <X size={11} />
            </button>
          </span>
        )}

        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Backspace' && !query && globalMode) {
              e.preventDefault();
              setGlobalMode(false);
            }
          }}
          placeholder={globalMode ? '搜索全盘文件、应用或工具...' : '搜索应用或工具...'}
          autoFocus
          spellCheck={false}
          className="flex-1 bg-transparent text-[15px] outline-none min-w-0"
          style={{ color: 'var(--text-primary)' }}
        />

        {!query && !globalMode && clipSuggestion && (
          <span
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] shrink-0 border"
            style={{
              background: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            <Sparkles size={11} style={{ color: 'var(--status-ok)' }} />
            {clipSuggestion.label}
            <button
              type="button"
              onClick={dismissClipboardSuggestion}
              className="ml-0.5 hover:opacity-70 cursor-pointer"
              title="忽略本次剪贴板识别"
            >
              <X size={11} />
            </button>
          </span>
        )}

        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              inputRef.current?.focus();
            }}
            className="p-1 rounded hover:opacity-80 cursor-pointer shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            <X size={14} />
          </button>
        )}
      </div>

      {/* Default mode: compact 8-slot icon grid | Global mode: full grouped list */}
      {!globalMode ? (
        <div className="flex-1 min-h-0 px-3 py-2.5 flex items-center">
          <div className="grid grid-cols-8 gap-1.5 w-full">
            {quickGridItems.map((item, idx) => {
              const active = idx === selectedIndex;
              if (item.kind === 'tool') {
                return (
                  <button
                    key={item.id}
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => activateItem(item)}
                    title={
                      item.clipboardBadge
                        ? `${item.clipboardBadge} · 回车立即处理`
                        : item.carryQuery
                          ? `全局搜索 “${query}”`
                          : item.tool.subtitle
                    }
                    className="h-[74px] px-1 rounded-xl flex flex-col items-center justify-center gap-1 transition cursor-pointer"
                    style={{
                      background: active ? 'var(--bg-active)' : 'transparent',
                    }}
                  >
                    <div
                      className="relative w-9 h-9 rounded-xl flex items-center justify-center border shrink-0"
                      style={{
                        background: 'var(--bg-surface)',
                        borderColor: item.clipboardBadge
                          ? 'var(--status-ok)'
                          : active
                            ? 'var(--border-strong)'
                            : 'var(--border-subtle)',
                      }}
                    >
                      <ToolIcon icon={item.tool.icon} size={17} />
                      {item.clipboardBadge && (
                        <span
                          className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full border-2"
                          style={{
                            background: 'var(--status-ok)',
                            borderColor: 'var(--bg-panel)',
                          }}
                        />
                      )}
                    </div>
                    <span
                      className="text-[11px] leading-[1.4] truncate w-full text-center"
                      style={{ color: active ? 'var(--text-primary)' : 'var(--text-secondary)' }}
                    >
                      {item.tool.name}
                    </span>
                  </button>
                );
              }

              if (item.kind === 'app') {
                return (
                  <button
                    key={item.id}
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => activateItem(item)}
                    title={item.app.path}
                    className="h-[74px] px-1 rounded-xl flex flex-col items-center justify-center gap-1 transition cursor-pointer"
                    style={{
                      background: active ? 'var(--bg-active)' : 'transparent',
                    }}
                  >
                    {item.app.iconDataUrl ? (
                      <img
                        src={item.app.iconDataUrl}
                        alt=""
                        className="w-9 h-9 object-contain shrink-0"
                      />
                    ) : (
                      <div
                        className="w-9 h-9 rounded-xl flex items-center justify-center border shrink-0"
                        style={{
                          background: 'var(--bg-surface)',
                          borderColor: active ? 'var(--border-strong)' : 'var(--border-subtle)',
                        }}
                      >
                        <AppWindow size={16} style={{ color: 'var(--text-secondary)' }} />
                      </div>
                    )}
                    <span
                      className="text-[11px] leading-[1.4] truncate w-full text-center"
                      style={{ color: active ? 'var(--text-primary)' : 'var(--text-secondary)' }}
                    >
                      {item.app.name}
                    </span>
                  </button>
                );
              }

              return null;
            })}
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto px-2 py-2 space-y-2">
          {!query.trim() ? (
            <div
              className="h-full flex items-center justify-center text-xs"
              style={{ color: 'var(--text-muted)' }}
            >
              输入关键词以搜索 Everything 全盘文件、应用与工具（按 Backspace 退出全局）
            </div>
          ) : flatItems.length === 0 ? (
            <div
              className="h-full flex items-center justify-center text-xs"
              style={{ color: 'var(--text-muted)' }}
            >
              未找到与 “{query}” 匹配的结果
            </div>
          ) : (
            <>
              {globalMatchedTools.length > 0 && (
                <div>
                  <div
                    className="px-2.5 h-6 flex items-center text-[11px] font-medium tracking-wide"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    工具
                  </div>
                  <div className="space-y-0.5">
                    {globalMatchedTools.map((tool) => {
                      const idx = runningIdx++;
                      const active = idx === selectedIndex;
                      return (
                        <button
                          key={tool.id}
                          ref={(el) => {
                            itemRefs.current[idx] = el;
                          }}
                          type="button"
                          onMouseEnter={() => setSelectedIndex(idx)}
                          onClick={() => activateItem({ kind: 'tool', id: tool.id, tool })}
                          className="w-full h-12 px-2.5 rounded-lg flex items-center justify-between text-left transition cursor-pointer"
                          style={{
                            background: active ? 'var(--bg-active)' : 'transparent',
                          }}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div
                              className="w-7 h-7 rounded-md flex items-center justify-center shrink-0 border"
                              style={{
                                background: 'var(--bg-surface)',
                                borderColor: 'var(--border-subtle)',
                              }}
                            >
                              <ToolIcon icon={tool.icon} size={14} />
                            </div>
                            <div className="min-w-0">
                              <div className="text-sm font-medium truncate">{tool.name}</div>
                              <div
                                className="text-xs truncate"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                {tool.subtitle}
                              </div>
                            </div>
                          </div>
                          {active && (
                            <span
                              className="text-[11px] shrink-0"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              Enter
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {globalMatchedApps.length > 0 && (
                <div>
                  <div
                    className="px-2.5 h-6 flex items-center text-[11px] font-medium tracking-wide"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    应用
                  </div>
                  <div className="space-y-0.5">
                    {globalMatchedApps.map((app) => {
                      const idx = runningIdx++;
                      const active = idx === selectedIndex;
                      return (
                        <button
                          key={app.path}
                          ref={(el) => {
                            itemRefs.current[idx] = el;
                          }}
                          type="button"
                          onMouseEnter={() => setSelectedIndex(idx)}
                          onClick={() => activateItem({ kind: 'app', id: app.path, app })}
                          className="w-full h-[46px] px-2.5 rounded-lg flex items-center justify-between text-left transition cursor-pointer"
                          style={{
                            background: active ? 'var(--bg-active)' : 'transparent',
                          }}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            {app.iconDataUrl ? (
                              <img
                                src={app.iconDataUrl}
                                alt=""
                                className="w-7 h-7 object-contain shrink-0"
                              />
                            ) : (
                              <div
                                className="w-7 h-7 rounded-md flex items-center justify-center shrink-0"
                                style={{ background: 'var(--bg-surface)' }}
                              >
                                <AppWindow size={14} style={{ color: 'var(--text-secondary)' }} />
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="text-sm truncate">{app.name}</div>
                              <div
                                className="text-[11px] truncate"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                {app.path}
                              </div>
                            </div>
                          </div>
                          {active && (
                            <span
                              className="text-[11px] shrink-0"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              打开
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {files.length > 0 && (
                <div>
                  <div
                    className="px-2.5 h-6 flex items-center text-[11px] font-medium tracking-wide"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    文件 · Everything
                  </div>
                  <div className="space-y-0.5">
                    {files.map((file) => {
                      const idx = runningIdx++;
                      const active = idx === selectedIndex;
                      return (
                        <button
                          key={file.fullPath}
                          ref={(el) => {
                            itemRefs.current[idx] = el;
                          }}
                          type="button"
                          onMouseEnter={() => setSelectedIndex(idx)}
                          onClick={(e) =>
                            activateItem(
                              { kind: 'file', id: file.fullPath, file },
                              e.ctrlKey || e.metaKey,
                            )
                          }
                          className="w-full h-11 px-2.5 rounded-lg flex items-center justify-between gap-2 text-left transition cursor-pointer"
                          style={{
                            background: active ? 'var(--bg-active)' : 'transparent',
                          }}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            {file.isDir ? (
                              <Folder
                                size={15}
                                className="shrink-0"
                                style={{ color: 'var(--text-secondary)' }}
                              />
                            ) : (
                              <FileText
                                size={15}
                                className="shrink-0"
                                style={{ color: 'var(--text-muted)' }}
                              />
                            )}
                            <div className="min-w-0">
                              <div className="text-sm truncate">{file.name}</div>
                              <div
                                className="text-[11px] truncate"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                {file.path}
                              </div>
                            </div>
                          </div>
                          {active && (
                            <span
                              onClick={(e) => {
                                e.stopPropagation();
                                activateItem({ kind: 'file', id: file.fullPath, file }, true);
                              }}
                              title="在资源管理器中定位 (Ctrl+Enter)"
                              className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded shrink-0 hover:opacity-80"
                              style={{
                                color: 'var(--text-muted)',
                                background: 'var(--bg-surface)',
                              }}
                            >
                              <FolderOpen size={11} /> Ctrl+↵
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
