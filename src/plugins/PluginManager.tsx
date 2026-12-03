import { useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { usePlugins } from './catalog';
import { ToolIcon } from '../core/ToolIcon';

interface PluginManagerProps {
  onOpenSettings: (pluginId: string) => void;
}

export function PluginManager({ onOpenSettings }: PluginManagerProps) {
  const { plugins, edit, error } = usePlugins();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const buttonClass = 'rounded-md border px-2 py-1 cursor-pointer disabled:opacity-50';
  async function run(job: () => Promise<void>) {
    setBusy(true);
    setFeedback('');
    try { await job(); } catch (err) { setFeedback(String(err)); }
    finally { setBusy(false); }
  }
  async function install(directory: boolean) {
    const path = await open(directory ? { directory: true } : { filters: [{ name: '插件包', extensions: ['zip'] }] });
    if (path) await edit('install', path);
  }
  return <section className="space-y-4">
    <div className="flex flex-wrap gap-2">
      <button className={buttonClass} disabled={busy} onClick={() => run(() => install(false))}>安装或更新 ZIP</button>
      <button className={buttonClass} disabled={busy} onClick={() => run(() => install(true))}>加载开发目录</button>
    </div>
    {(feedback || error) && <p role="alert" className="break-all">{feedback || error}</p>}
    {!plugins.length && <p style={{ color: 'var(--text-muted)' }}>尚未安装插件</p>}
    {plugins.map(({ manifest, enabled, devDir, iconDataUrl }) => <div key={manifest.id} className="space-y-2 border-b pb-3" style={{ borderColor: 'var(--border-subtle)' }}>
      <div className="flex items-center gap-2"><ToolIcon icon={iconDataUrl} size={16} /><strong>{manifest.name}</strong> <span style={{ color: 'var(--text-muted)' }}>v{manifest.version} · {enabled ? '已启用' : '已停用'}</span></div>
      <p>{manifest.features.map(f => f.name).join('、')}</p>
      <div className="flex gap-2">
        {enabled && manifest.settingsPage && <button type="button" className={buttonClass} disabled={busy} onClick={() => onOpenSettings(manifest.id)}>设置</button>}
        <button className={buttonClass} disabled={busy} onClick={() => run(() => edit(enabled ? 'disable' : 'enable', manifest.id))}>{enabled ? '停用' : '启用'}</button>
        {devDir && <button className={buttonClass} disabled={busy} title={devDir} onClick={() => run(() => edit('reload', manifest.id))}>重新加载</button>}
        <button className={buttonClass} disabled={busy} onClick={() => run(() => edit('uninstall', manifest.id))}>卸载</button>
      </div>
    </div>)}
  </section>;
}

