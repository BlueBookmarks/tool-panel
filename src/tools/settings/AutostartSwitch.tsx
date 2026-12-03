import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '../../core/tauri';

export function AutostartSwitch() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isTauriRuntime()) return;
    invoke<boolean>('get_autostart').then(setEnabled, err => setError(String(err)));
  }, []);

  async function toggle() {
    const next = !enabled;
    setSaving(true);
    setError('');
    try {
      await invoke('set_autostart', { enabled: next });
      setEnabled(next);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }

  return <section className="space-y-2">
    <label className="flex items-center justify-between gap-3">
      <span>
        <span className="block font-medium text-sm">开机自启动</span>
        <span style={{ color: 'var(--text-muted)' }}>登录 Windows 后在系统托盘运行</span>
      </span>
      <input type="checkbox" role="switch" aria-label="开机自启动"
        checked={enabled === true} disabled={enabled === null || saving} onChange={toggle}
        className="appearance-none relative h-5 w-9 rounded-full border cursor-pointer disabled:opacity-50
          after:absolute after:left-0.5 after:top-0.5 after:size-3.5 after:rounded-full after:bg-current
          after:transition-transform checked:after:translate-x-4"
        style={{ background: enabled ? 'var(--accent)' : 'var(--bg-surface)', borderColor: 'var(--border-strong)', color: enabled ? 'var(--accent-contrast)' : 'var(--text-muted)' }} />
    </label>
    {error && <p role="alert">{error}</p>}
  </section>;
}
