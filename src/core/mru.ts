export type MruEntry =
  | { kind: 'tool'; id: string }
  | { kind: 'app'; path: string };

const MRU_STORAGE_KEY = 'tools-panel:mru:v1';
const MAX_MRU_ITEMS = 60;

export function mruKey(entry: MruEntry): string {
  return entry.kind === 'tool' ? `tool:${entry.id}` : `app:${entry.path.toLowerCase()}`;
}

export function loadMru(): MruEntry[] {
  try {
    const raw = localStorage.getItem(MRU_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is MruEntry =>
        item &&
        ((item.kind === 'tool' && typeof item.id === 'string') ||
          (item.kind === 'app' && typeof item.path === 'string')),
    );
  } catch {
    return [];
  }
}

export function recordMru(current: MruEntry[], entry: MruEntry): MruEntry[] {
  const key = mruKey(entry);
  const next = [entry, ...current.filter((item) => mruKey(item) !== key)].slice(
    0,
    MAX_MRU_ITEMS,
  );
  try {
    localStorage.setItem(MRU_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota issues
  }
  return next;
}
