import { useEffect, useState } from 'react';
import {
  applyTheme,
  DEFAULT_SHORTCUT,
  loadSettings,
  saveSettings,
  type AppSettings,
} from './core/settings';
import { updateGlobalShortcut } from './core/tauri';
import { Launcher } from './shell/Launcher';
import { PluginProvider } from './plugins/catalog';

export function App() {
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());

  useEffect(() => {
    applyTheme(settings.theme);
    saveSettings(settings);
  }, [settings]);

  useEffect(() => {
    if (settings.shortcut && settings.shortcut !== DEFAULT_SHORTCUT) {
      updateGlobalShortcut(settings.shortcut).catch(() => {});
    }
    // Sync persisted custom shortcut once on app startup
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return <PluginProvider><Launcher settings={settings} onUpdateSettings={setSettings} /></PluginProvider>;
}

export default App;
