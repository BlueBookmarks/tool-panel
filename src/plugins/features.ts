import type { ToolPayload, ToolPlugin } from '../core/registry';
import type { ClipboardSnapshot } from '../core/tauri';
import type { Feature, InstalledPlugin, InputRule } from './catalog';
import { PluginView } from './PluginView';

function matchesText(rule: Extract<InputRule, { type: 'text' }>, text: string) {
  return Boolean(text) && text.startsWith(rule.prefix || '') && text.endsWith(rule.suffix || '');
}

export function pluginTools(plugins: InstalledPlugin[]): ToolPlugin[] {
  return plugins.filter(p => p.enabled).flatMap(plugin => plugin.manifest.features.map(feature => ({
    id: 'plugin:' + plugin.manifest.id + ':' + feature.id,
    name: feature.name,
    subtitle: plugin.manifest.name,
    keywords: feature.keywords,
    icon: plugin.iconDataUrl,
    component: PluginView,
    external: { plugin, feature },
    matchInput: (query: string) => feature.inputs.some(rule => rule.type === 'text'
      && (rule.prefix || rule.suffix) && matchesText(rule, query)),
  })));
}

export function clipboardInput(feature: Feature, snap: ClipboardSnapshot): ToolPayload | undefined {
  for (const rule of feature.inputs) {
    if (rule.type === 'text' && snap.kind === 'text' && snap.text && matchesText(rule, snap.text)) {
      return { text: snap.text };
    }
    if (rule.type === 'image' && snap.kind === 'imageBitmap') {
      return { clipboardImage: true, clipboardSeq: snap.seq };
    }
    if (rule.type === 'files' && snap.filePaths.length && snap.filePaths.every(path => {
      const name = path.split(/[\\/]/).pop()!.toLowerCase();
      return !rule.extensions.length || rule.extensions.some(ext => name.endsWith('.' + ext.toLowerCase()));
    })) return { filePaths: snap.filePaths };
  }
}

