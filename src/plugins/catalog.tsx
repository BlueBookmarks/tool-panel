import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '../core/tauri';

export type InputRule =
  | { type: 'text'; prefix?: string; suffix?: string }
  | { type: 'image' }
  | { type: 'files'; extensions: string[] };

export interface Feature {
  id: string;
  name: string;
  pickColorOnLaunch?: boolean;
  keywords: string[];
  inputs: InputRule[];
}

export interface InstalledPlugin {
  iconDataUrl?: string;
  manifest: { id: string; name: string; version: string; icon?: string; apiVersion: number; main: string; settingsPage?: string; features: Feature[] };
  revision: string;
  enabled: boolean;
  devDir: string | null;
}

export interface PluginEntry {
  plugin: InstalledPlugin;
  feature: Feature;
}

type EditAction = 'install' | 'enable' | 'disable' | 'uninstall' | 'reload';
interface Catalog {
  plugins: InstalledPlugin[];
  error: string;
  edit: (action: EditAction, value: string) => Promise<void>;
}

const PluginContext = createContext<Catalog | null>(null);

export function PluginProvider({ children }: { children: ReactNode }) {
  const [plugins, setPlugins] = useState<InstalledPlugin[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    if (isTauriRuntime()) {
      invoke<InstalledPlugin[]>('list_plugins').then(
        list => { if (active) setPlugins(list); },
        err => { if (active) setError(String(err)); },
      );
    }
    return () => { active = false; };
  }, []);

  async function edit(action: EditAction, value: string) {
    const next = await invoke<InstalledPlugin[]>('edit_plugins', { action, value });
    setPlugins(next);
    setError('');
  }

  return <PluginContext.Provider value={{ plugins, error, edit }}>{children}</PluginContext.Provider>;
}

export function usePlugins() {
  const catalog = useContext(PluginContext);
  if (!catalog) throw new Error('缺少插件目录');
  return catalog;
}

