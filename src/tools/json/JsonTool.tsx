import { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Copy, Minimize2, Sparkles, Trash2 } from 'lucide-react';
import type { ToolProps } from '../../core/registry';

function JsonNode({
  name,
  value,
  depth = 0,
}: {
  name?: string;
  value: unknown;
  depth?: number;
}) {
  const [collapsed, setCollapsed] = useState(depth >= 2);
  const isObj = value !== null && typeof value === 'object';
  const isArr = Array.isArray(value);

  if (!isObj) {
    let color = 'var(--text-primary)';
    let display = String(value);
    if (typeof value === 'string') {
      color = 'var(--status-ok)';
      display = JSON.stringify(value);
    } else if (typeof value === 'number') {
      color = '#60a5fa';
    } else if (typeof value === 'boolean') {
      color = 'var(--status-warn)';
    } else if (value === null) {
      color = 'var(--text-muted)';
      display = 'null';
    }
    return (
      <div className="leading-6 font-mono-code text-xs" style={{ paddingLeft: depth * 14 }}>
        {name !== undefined && (
          <span style={{ color: 'var(--text-secondary)' }}>"{name}": </span>
        )}
        <span style={{ color }}>{display}</span>
      </div>
    );
  }

  const entries = isArr
    ? (value as unknown[]).map((v, i) => [String(i), v] as const)
    : Object.entries(value as Record<string, unknown>);
  const openBracket = isArr ? '[' : '{';
  const closeBracket = isArr ? ']' : '}';

  return (
    <div className="font-mono-code text-xs leading-6">
      <button
        type="button"
        onClick={() => setCollapsed((c) => !c)}
        className="inline-flex items-center gap-1 hover:opacity-80 cursor-pointer text-left"
        style={{ paddingLeft: depth * 14, color: 'var(--text-primary)' }}
      >
        {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
        {name !== undefined && (
          <span style={{ color: 'var(--text-secondary)' }}>"{name}": </span>
        )}
        <span style={{ color: 'var(--text-muted)' }}>
          {openBracket}
          {collapsed ? ` ${entries.length} ${isArr ? 'items' : 'keys'} ${closeBracket}` : ''}
        </span>
      </button>
      {!collapsed && (
        <div>
          {entries.map(([k, v]) => (
            <JsonNode key={k} name={isArr ? undefined : k} value={v} depth={depth + 1} />
          ))}
          <div style={{ paddingLeft: depth * 14 + 16, color: 'var(--text-muted)' }}>
            {closeBracket}
          </div>
        </div>
      )}
    </div>
  );
}

export function JsonTool({ initialInput, initialPayload }: ToolProps) {
  const [text, setText] = useState('');
  const [viewMode, setViewMode] = useState<'code' | 'tree'>('code');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const raw = (initialPayload?.text ?? initialInput).trim();
    if (!raw) return;
    if (raw.startsWith('{') || raw.startsWith('[')) {
      try {
        setText(JSON.stringify(JSON.parse(raw), null, 2));
      } catch {
        setText(raw);
      }
    }
  }, [initialInput, initialPayload]);

  const parsed = useMemo(() => {
    if (!text.trim()) return { ok: true as const, value: null, empty: true };
    try {
      return { ok: true as const, value: JSON.parse(text), empty: false };
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : 'JSON 解析失败',
      };
    }
  }, [text]);

  const formatJson = () => {
    if (!parsed.ok || parsed.empty) return;
    setText(JSON.stringify(parsed.value, null, 2));
  };

  const minifyJson = () => {
    if (!parsed.ok || parsed.empty) return;
    setText(JSON.stringify(parsed.value));
  };

  const toggleEscape = () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    try {
      const unescaped = JSON.parse(trimmed);
      if (typeof unescaped === 'string') {
        setText(unescaped);
        return;
      }
    } catch {
      // Fall through to escape string
    }
    setText(JSON.stringify(text));
  };

  const handleCopy = async () => {
    if (!text) return;
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  return (
    <div className="flex flex-col h-full">
      <div
        className="flex items-center justify-between px-4 py-2 border-b text-xs"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={formatJson}
            disabled={!parsed.ok || parsed.empty}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border transition disabled:opacity-40 cursor-pointer"
            style={{
              borderColor: 'var(--border-subtle)',
              background: 'var(--bg-surface)',
            }}
          >
            <Sparkles size={12} /> 格式化
          </button>
          <button
            type="button"
            onClick={minifyJson}
            disabled={!parsed.ok || parsed.empty}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border transition disabled:opacity-40 cursor-pointer"
            style={{
              borderColor: 'var(--border-subtle)',
              background: 'var(--bg-surface)',
            }}
          >
            <Minimize2 size={12} /> 压缩
          </button>
          <button
            type="button"
            onClick={toggleEscape}
            disabled={!text.trim()}
            className="px-2.5 py-1 rounded-md border transition disabled:opacity-40 cursor-pointer"
            style={{
              borderColor: 'var(--border-subtle)',
              background: 'var(--bg-surface)',
            }}
          >
            转义 / 去转义
          </button>
          <button
            type="button"
            onClick={() => setViewMode((m) => (m === 'code' ? 'tree' : 'code'))}
            disabled={!parsed.ok || parsed.empty}
            className="px-2.5 py-1 rounded-md border transition disabled:opacity-40 cursor-pointer"
            style={{
              borderColor: viewMode === 'tree' ? 'var(--accent)' : 'var(--border-subtle)',
              background: 'var(--bg-surface)',
            }}
          >
            {viewMode === 'code' ? '树形视图' : '编辑源码'}
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleCopy}
            disabled={!text}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border transition disabled:opacity-40 cursor-pointer"
            style={{
              borderColor: 'var(--border-subtle)',
              background: 'var(--bg-surface)',
            }}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            {copied ? '已复制' : '复制'}
          </button>
          <button
            type="button"
            onClick={() => {
              setText('');
              setViewMode('code');
            }}
            disabled={!text}
            className="p-1.5 rounded-md border transition disabled:opacity-40 cursor-pointer"
            style={{
              borderColor: 'var(--border-subtle)',
              background: 'var(--bg-surface)',
            }}
            title="清空"
          >
            <Trash2 size={12} />
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 p-3 flex flex-col gap-2">
        {viewMode === 'code' ? (
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="粘贴或输入 JSON 文本..."
            spellCheck={false}
            autoFocus
            className="flex-1 w-full resize-none rounded-lg border p-3 text-xs leading-6 font-mono-code outline-none"
            style={{
              background: 'var(--bg-surface)',
              borderColor: parsed.ok ? 'var(--border-subtle)' : 'var(--status-err)',
              color: 'var(--text-primary)',
            }}
          />
        ) : (
          <div
            className="flex-1 overflow-auto rounded-lg border p-3"
            style={{
              background: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            {parsed.ok && !parsed.empty && <JsonNode value={parsed.value} />}
          </div>
        )}

        <div className="flex items-center justify-between text-[11px] px-1">
          {!parsed.ok ? (
            <span style={{ color: 'var(--status-err)' }}>语法错误：{parsed.error}</span>
          ) : parsed.empty ? (
            <span style={{ color: 'var(--text-muted)' }}>支持直接粘贴 JSON 自动校验与格式化</span>
          ) : (
            <span style={{ color: 'var(--status-ok)' }}>JSON 格式有效 · {text.length} 字符</span>
          )}
          <span style={{ color: 'var(--text-muted)' }}>Esc 返回</span>
        </div>
      </div>
    </div>
  );
}
