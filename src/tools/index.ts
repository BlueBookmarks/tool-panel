import { Braces, Globe, ImageDown, Languages, ScanText, Settings } from 'lucide-react';
import type { ToolPlugin } from '../core/registry';
import { JsonTool } from './json/JsonTool';
import { ImageCompressTool } from './image-compress/ImageCompressTool';
import { OcrTool } from './ocr/OcrTool';
import { TranslateTool } from './translate/TranslateTool';
import { SettingsTool } from './settings/SettingsTool';

export const GLOBAL_SEARCH_TOOL_ID = 'global-search';

/**
 * 扩展新工具只需在 src/tools/ 下新建目录，并在此注册一项即可。
 */
export const REGISTERED_TOOLS: ToolPlugin[] = [
  {
    id: GLOBAL_SEARCH_TOOL_ID,
    name: '全局搜索',
    subtitle: '通过 Everything 毫秒级搜索全盘文件、应用与工具',
    keywords: ['global', 'search', 'file', 'everything', 'qj', 'qjss', '全局', '全局搜索', '文件'],
    icon: Globe,
  },
  {
    id: 'ocr',
    name: 'OCR 识图',
    subtitle: '打开自动识别剪贴板截图文字，离线提取并支持一键复制/翻译',
    keywords: ['ocr', 'text', 'scan', 'capture', '识图', '识别', '文字识别', '截图', 'sb', 'st'],
    icon: ScanText,
    component: OcrTool,
  },
  {
    id: 'json',
    name: 'JSON 解析',
    subtitle: '格式化、校验、树形折叠、压缩与转义',
    keywords: ['json', 'format', 'parse', '格式化', '解析', 'js'],
    icon: Braces,
    matchInput: (q) => {
      const t = q.trim();
      return (t.startsWith('{') && t.includes(':')) || (t.startsWith('[') && t.length > 2);
    },
    component: JsonTool,
  },
  {
    id: 'image-compress',
    name: '图片压缩',
    subtitle: '本地离线压缩 PNG / JPEG / WebP，支持粘贴与拖拽',
    keywords: ['image', 'img', 'compress', 'png', 'jpg', 'webp', '图片', '压缩', 'tpys'],
    icon: ImageDown,
    component: ImageCompressTool,
  },
  {
    id: 'translate',
    name: '翻译',
    subtitle: '支持火山机器翻译与大模型接口的中英日互译',
    keywords: ['translate', 'fanyi', 'fy', 'tr', '翻译', '英文', '中文'],
    icon: Languages,
    component: TranslateTool,
  },
  {
    id: 'settings',
    name: '设置',
    subtitle: '通用外观、全局快捷键与各工具独立配置',
    keywords: ['settings', 'config', 'theme', 'shortcut', '设置', '配置', '主题', '快捷键', 'sz'],
    icon: Settings,
    component: SettingsTool,
  },
];
