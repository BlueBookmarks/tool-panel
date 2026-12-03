import type { CSSProperties } from 'react';
import { Puzzle, type LucideIcon } from 'lucide-react';

export type DisplayIcon = LucideIcon | string | undefined;

export function ToolIcon({ icon, size, style }: { icon: DisplayIcon; size: number; style?: CSSProperties }) {
  if (typeof icon === 'string') {
    return <img src={icon} alt="" width={size} height={size} className="shrink-0 object-contain" style={style} />;
  }
  const Icon = icon ?? Puzzle;
  return <Icon size={size} style={style} />;
}
