export type ThemeMode = 'dark' | 'light';
export type TranslateProvider = 'volcengine' | 'llm';
export type OcrProvider = 'local' | 'llm';

export interface TranslateSettings {
  triggerMode: 'instant' | 'manual' | 'delayed';
  delayMs: number;
  provider: TranslateProvider;
  apiBaseUrl: string;
  apiKey: string;
  model: string;
  volcAccessKeyId: string;
  volcSecretAccessKey: string;
  volcRegion: string;
  targetLang: 'auto' | 'zh' | 'en' | 'ja';
}

export interface OcrSettings {
  provider: OcrProvider;
  language: string;
  apiBaseUrl: string;
  apiKey: string;
  model: string;
}

export interface AppSettings {
  theme: ThemeMode;
  shortcut: string;
  translate: TranslateSettings;
  ocr: OcrSettings;
}

const STORAGE_KEY = 'tools-panel:settings:v1';

export const DEFAULT_SHORTCUT = 'Alt+Space';

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  shortcut: DEFAULT_SHORTCUT,
  translate: {
    triggerMode: 'delayed',
    delayMs: 1000,
    provider: 'volcengine',
    apiBaseUrl: 'https://api.deepseek.com/v1',
    apiKey: '',
    model: 'deepseek-chat',
    volcAccessKeyId: '',
    volcSecretAccessKey: '',
    volcRegion: 'cn-north-1',
    targetLang: 'auto',
  },
  ocr: {
    provider: 'local',
    language: 'auto',
    apiBaseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
  },
};

export function isTranslateProviderConfigured(t: TranslateSettings): boolean {
  if (t.provider === 'volcengine') {
    return Boolean(t.volcAccessKeyId.trim() && t.volcSecretAccessKey.trim());
  }
  return Boolean(t.apiKey.trim());
}

export function isOcrLlmConfigured(o: OcrSettings): boolean {
  return Boolean(o.apiBaseUrl.trim() && o.apiKey.trim() && o.model.trim());
}

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const rawTranslate: Partial<TranslateSettings> = parsed.translate ?? {};
    const rawOcr: Partial<OcrSettings> = parsed.ocr ?? {};

    // Preserve existing LLM setup if user saved settings before provider toggle existed
    let provider: TranslateProvider = DEFAULT_SETTINGS.translate.provider;
    if (rawTranslate.provider === 'llm' || rawTranslate.provider === 'volcengine') {
      provider = rawTranslate.provider;
    } else if (rawTranslate.apiKey?.trim()) {
      provider = 'llm';
    }

    const ocrProvider: OcrProvider =
      rawOcr.provider === 'llm' || rawOcr.provider === 'local'
        ? rawOcr.provider
        : DEFAULT_SETTINGS.ocr.provider;

    return {
      theme: parsed.theme === 'light' ? 'light' : 'dark',
      shortcut:
        typeof parsed.shortcut === 'string' && parsed.shortcut.trim()
          ? parsed.shortcut.trim()
          : DEFAULT_SHORTCUT,
      translate: {
        ...DEFAULT_SETTINGS.translate,
        ...rawTranslate,
        triggerMode: rawTranslate.triggerMode === 'instant' || rawTranslate.triggerMode === 'manual'
          ? rawTranslate.triggerMode : 'delayed',
        delayMs: typeof rawTranslate.delayMs === 'number' && Number.isInteger(rawTranslate.delayMs)
          && rawTranslate.delayMs > 0 && rawTranslate.delayMs <= 2147483647
          ? rawTranslate.delayMs : DEFAULT_SETTINGS.translate.delayMs,
        provider,
      },
      ocr: {
        ...DEFAULT_SETTINGS.ocr,
        ...rawOcr,
        provider: ocrProvider,
      },
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: AppSettings): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
}

export function applyTheme(theme: ThemeMode): void {
  document.documentElement.setAttribute('data-theme', theme);
}
