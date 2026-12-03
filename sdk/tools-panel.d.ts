interface PanelFile {
  id: string;
  name: string;
}

interface PanelInput {
  featureId: string;
  theme: 'light' | 'dark';
  text: string;
  image: Uint8Array | null;
  files: PanelFile[];
}

type PanelJson = null | boolean | number | string | PanelJson[] | { [key: string]: PanelJson };

interface ToolsPanelApi {
  onEnter(callback: (input: PanelInput) => void): () => void;
  onExit(callback: () => void): () => void;
  copyText(text: string): Promise<void>;
  /** Pick a desktop pixel as #RRGGBB, or null if the user cancels. */
  pickScreenColor(): Promise<string | null>;
  /** Opens this plugin's settings tab and resolves when the user returns. */
  openSettings(): Promise<void>;
  copyImage(png: Uint8Array): Promise<void>;
  downloadImage(url: string): Promise<Uint8Array>;
  pickFiles(): Promise<PanelFile[]>;
  readFile(file: PanelFile): Promise<Uint8Array>;
  saveFile(name: string, bytes: Uint8Array): Promise<boolean>;
  storage: {
    get(key: string): Promise<PanelJson>;
    set(key: string, value: PanelJson): Promise<void>;
    remove(key: string): Promise<void>;
  };
}

declare const toolsPanel: ToolsPanelApi;
interface Window { toolsPanel: ToolsPanelApi }

