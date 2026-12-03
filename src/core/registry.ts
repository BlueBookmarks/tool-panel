import type { ComponentType } from 'react';
import type { DisplayIcon } from './ToolIcon';
import { pinyin } from 'pinyin-pro';
import type { AppSettings } from './settings';
import type { PluginEntry } from '../plugins/catalog';

export interface ToolPayload {
  filePaths?: string[];
  clipboardSeq?: number;
  text?: string;
  imagePaths?: string[];
  clipboardImage?: boolean;
}

export interface ToolProps {
  external?: PluginEntry;
  initialInput: string;
  initialPayload?: ToolPayload;
  settings: AppSettings;
  onUpdateSettings: (next: AppSettings) => void;
  onBack: () => void;
  onOpenPluginSettings?: () => Promise<void>;
  onOpenTool?: (toolId: string, initialInput?: string, payload?: ToolPayload) => void;
  onRefreshApps?: () => Promise<void>;
  appCount?: number;
  everythingAvailable?: boolean;
}

export interface ToolPlugin {
  external?: PluginEntry;
  id: string;
  name: string;
  subtitle: string;
  keywords: string[];
  icon: DisplayIcon;
  matchInput?: (query: string) => boolean;
  /** Optional for launcher-mode commands such as global search */
  component?: ComponentType<ToolProps>;
}

const pinyinCache = new Map<string, { full: string; initials: string }>();

export function getPinyinIndex(text: string): { full: string; initials: string } {
  const cached = pinyinCache.get(text);
  if (cached) return cached;
  const full = pinyin(text, { toneType: 'none', type: 'array' }).join('').toLowerCase();
  const initials = pinyin(text, { pattern: 'first', toneType: 'none', type: 'array' })
    .join('')
    .toLowerCase();
  const entry = { full, initials };
  pinyinCache.set(text, entry);
  return entry;
}

export function scoreMatch(query: string, target: string, extraKeywords: string[] = []): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;

  const lower = target.toLowerCase();
  if (lower === q) return 100;
  if (lower.startsWith(q)) return 90;
  if (lower.includes(q)) return 75;

  for (const kw of extraKeywords) {
    const k = kw.toLowerCase();
    if (k === q) return 95;
    if (k.startsWith(q)) return 85;
    if (k.includes(q)) return 70;
  }

  const py = getPinyinIndex(target);
  if (py.initials.startsWith(q)) return 80;
  if (py.full.startsWith(q)) return 78;
  if (py.initials.includes(q) || py.full.includes(q)) return 65;

  return 0;
}

export function matchTools(tools: ToolPlugin[], query: string): ToolPlugin[] {
  const q = query.trim();
  if (!q) return tools;

  return tools
    .map((tool) => {
      let score = scoreMatch(q, tool.name, [...tool.keywords, tool.subtitle]);
      if (tool.matchInput?.(q)) {
        score = Math.max(score, 98);
      }
      return { tool, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.tool);
}
