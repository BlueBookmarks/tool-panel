import { useEffect, useRef, useState } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import { peekClipboard, pickScreenColor, readClipboardImageBase64 } from '../core/tauri';
import type { ToolPayload, ToolProps } from '../core/registry';
import type { InstalledPlugin, Feature } from './catalog';
import sdk from './sdk.js?raw';

function bytes(value: unknown): Uint8Array<ArrayBuffer> {
  if (!(value instanceof Uint8Array) || !(value.buffer instanceof ArrayBuffer)) {
    throw new Error('参数需要 Uint8Array');
  }
  return value as Uint8Array<ArrayBuffer>;
}

function toBase64(data: Uint8Array) {
  const chunks: string[] = [];
  for (let i = 0; i < data.length; i += 8192) {
    chunks.push(String.fromCharCode(...data.subarray(i, i + 8192)));
  }
  return btoa(chunks.join(''));
}

function sessionBridge(pluginId: string) {
  const paths = new Map<string, string>();
  function grant(path: string) {
    const id = crypto.randomUUID();
    paths.set(id, path);
    return { id, name: path.split(/[\\/]/).pop()! };
  }

  async function dispatch(method: string, args: unknown[]) {
    const [first, second] = args;
    switch (method) {
      case 'pickScreenColor':
        return pickScreenColor();
      case 'downloadImage': {
        if (typeof first !== 'string') throw new Error('需要图片下载地址');
        return new Uint8Array(await invoke<ArrayBuffer>('download_plugin_image', { url: first }));
      }
      case 'pickFiles': {
        const picked = await open({ multiple: true });
        return (picked || []).map(grant);
      }
      case 'readFile': {
        const path = typeof first === 'string' && paths.get(first);
        if (!path) throw new Error('文件未在本次打开时选中');
        return new Uint8Array(await invoke<ArrayBuffer>('read_plugin_input', { path }));
      }
      case 'saveFile': {
        if (typeof first !== 'string' || !first || /[\\/:]/.test(first)) throw new Error('请提供文件名');
        const data = bytes(second);
        const path = await save({ defaultPath: first });
        if (!path) return false;
        await invoke('save_base64_file', { path, dataBase64: toBase64(data) });
        return true;
      }
      case 'copyText':
        if (typeof first !== 'string') throw new Error('请传入文本');
        return navigator.clipboard.writeText(first);
      case 'copyImage':
        return navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([bytes(first)], { type: 'image/png' }) })]);
      case 'get':
      case 'set':
      case 'remove': {
        if (typeof first !== 'string') throw new Error('存储键需要字符串');
        const key = 'plugin-data:' + pluginId + ':' + first;
        if (method === 'get') return JSON.parse(localStorage.getItem(key) ?? 'null');
        if (method === 'remove') return localStorage.removeItem(key);
        const json = JSON.stringify(second);
        if (json === undefined) throw new Error('存储值需要 JSON 数据');
        return localStorage.setItem(key, json);
      }
      default:
        throw new Error('未知插件 API');
    }
  }
  return { grant, dispatch };
}

interface PluginFrameProps {
  plugin: InstalledPlugin;
  feature?: Feature;
  initialInput?: string;
  initialPayload?: ToolPayload;
  theme: ToolProps['settings']['theme'];
  onBack: () => void;
  onOpenPluginSettings?: () => Promise<void>;
}

export function PluginView({ external, settings, ...props }: ToolProps) {
  return <PluginFrame {...props} {...external!} theme={settings.theme} />;
}

export function PluginFrame({ plugin, feature, initialInput = '', initialPayload, theme, onBack, onOpenPluginSettings }: PluginFrameProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const back = useRef(onBack);
  back.current = onBack;
  const openSettings = useRef(onOpenPluginSettings);
  openSettings.current = onOpenPluginSettings;
  const currentTheme = useRef(theme);
  const sessionPort = useRef<MessagePort | undefined>(undefined);
  const [documentHtml, setDocumentHtml] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    currentTheme.current = theme;
    sessionPort.current?.postMessage({ event: 'theme', theme });
  }, [theme]);

  useEffect(() => {
    let active = true;
    let port: MessagePort | undefined;
    const token = crypto.randomUUID();
    const bridge = sessionBridge(plugin.manifest.id);
    const assetOrigin = new URL(convertFileSrc('', 'panelpkg')).origin;
    const root = assetOrigin + '/' + plugin.revision + '/';
    const page = feature ? plugin.manifest.main : plugin.manifest.settingsPage!;
    const main = page.split('/').map(encodeURIComponent).join('/');
    const base = new URL('.', root + main).href;

    async function enter() {
      const input = {
        featureId: feature?.id ?? '', theme: currentTheme.current, text: initialPayload?.text ?? initialInput,
        files: (initialPayload?.filePaths ?? []).map(bridge.grant), image: null as Uint8Array | null,
      };
      if (initialPayload?.clipboardImage) {
        const b64 = await readClipboardImageBase64();
        if ((await peekClipboard()).seq !== initialPayload.clipboardSeq) throw new Error('剪贴板图片已更换，请返回重新选择');
        input.image = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
      }
      if (active) {
        frame.current?.focus();
        port?.postMessage({ event: 'enter', input });
      }
    }

    function connect(event: MessageEvent) {
      if (port || event.source !== frame.current?.contentWindow || event.data?.ready !== token || !event.ports[0]) return;
      port = event.ports[0];
      sessionPort.current = port;
      port.onmessage = async ({ data }) => {
        if (!active || !data) return;
        if (data.event === 'back') return back.current();
        if (data.event === 'error') {
          setError([data.file, data.line, data.message].filter(Boolean).join(' · '));
          return;
        }
        const { id, method, args } = data;
        if (!Number.isInteger(id) || !Array.isArray(args)) return;
        try {
          let value;
          if (method === 'openSettings') {
            if (!feature || !plugin.manifest.settingsPage || !openSettings.current) throw new Error('没有可打开的插件设置');
            await openSettings.current();
            await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
            if (active) frame.current?.focus();
          } else {
            value = await bridge.dispatch(method, args);
          }
          if (active) port?.postMessage({ id, value });
        } catch (err) {
          if (active) port?.postMessage({ id, error: String(err) });
        }
      };
      enter().catch(err => { if (active) setError(String(err)); });
    }

    window.addEventListener('message', connect);
    invoke<string>('plugin_html', { id: plugin.manifest.id, revision: plugin.revision, settings: !feature })
      .then(html => {
        if (!active) return;
        const policy = "default-src 'none'; script-src 'unsafe-inline' " + root +
          "; style-src 'unsafe-inline' " + root + "; img-src data: blob: " + root +
          "; font-src " + root + "; connect-src https: " + root + "; base-uri " + root + "; form-action 'none'";
        setDocumentHtml('<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
          policy + '"><base href="' + base + '"><script data-session="' + token + '">' + sdk + '</script>' + html);
      })
      .catch(err => { if (active) setError(String(err)); });
    return () => {
      active = false;
      sessionPort.current = undefined;
      window.removeEventListener('message', connect);
      port?.close();
    };
  }, [plugin, feature, initialPayload, initialInput]);

  return <div className="h-full flex flex-col">
    {error && <div role="alert" className="px-3 py-2 text-xs break-all" style={{ color: 'var(--status-err)' }}>{error}</div>}
    {documentHtml && <iframe ref={frame} sandbox="allow-scripts" srcDoc={documentHtml}
      title={feature?.name ?? plugin.manifest.name + '设置'} className="flex-1 w-full min-h-0 border-0" />}
  </div>;
}

