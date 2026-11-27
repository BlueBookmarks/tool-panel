# Tools Panel

一个基于 **Tauri v2 + Rust + React 19 + TypeScript** 构建的轻量级 Windows 桌面效率启动器与工具面板。默认以紧凑搜索框 + 8 格快捷入口唤起，常用本地应用与内置工具按最近使用频率自动前置，并通过注册表机制支持方便扩展新工具。

---

## 核心功能

### 1. 极简启动器与双态窗口
- **紧凑形态**：默认唤起为搜索框 + 8 个常用图标，去掉 Windows 原生灰边与冗余状态提示；输入时默认在下方 8 格实时替换匹配的应用与工具。
- **双态窗口生命周期**：
  - **搜索态**：全局置顶、不占任务栏、失焦自动隐藏。
  - **工具态**：进入任意工具后自动解除失焦隐藏并允许拖边缩放，方便切出拖拽文件或对照文档；顶栏提供「置顶」图钉按钮与收起按钮，按 `Esc` 返回搜索态。
- **自定义全局快捷键**：默认 `Alt + Space`，可在「设置 → 通用」中录入任意组合键（如 `Ctrl + Q`）或**双击修饰键**（双击 `Alt` / `Ctrl` / `Shift`）。
- **剪贴板智能感知**：唤起面板时自动识别剪贴板内容（截图、复制的图片文件、合法 JSON 或文本），将对应工具置顶推荐；支持系统托盘常驻与极简暗色 / 亮色主题切换。

### 2. 本地应用快速启动
- 自动扫描开始菜单、桌面 `.lnk` / `.appref-ms` 快捷方式，并枚举 Windows `FOLDERID_AppsFolder`（覆盖 Microsoft Store / MSIX / UWP 应用，如 ChatGPT、计算器、记事本等）。
- 直接从目标程序/商店包提取原生图标，去除快捷方式箭头角标，无多余外框展示。
- 支持中文全拼与首字母模糊匹配（基于 `pinyin-pro`），按匹配度与最近打开顺序（MRU）排序。

### 3. 全局搜索（集成 Everything IPC）
- 选中「全局搜索」后，搜索框前进入 `全局` 标签模式（空输入按 `Backspace` 或 `Esc` 退出）。
- 通过 Windows `WM_COPYDATA` IPC 协议直连本机运行的 **Everything** 内存索引进行全盘文件毫秒级检索（无需拉起子进程）。
- 支持 `Enter` 直接打开、`Ctrl + Enter` 在资源管理器中定位文件。

### 4. OCR 识图
- **打开即识别**：截图（如 `Win + Shift + S` 或微信截图）后打开本工具，自动读取剪贴板图片在左侧预览，并在右侧输出可编辑文字；同时支持随时 `Ctrl + V` 粘贴、拖入或选择图片文件。
- **双引擎支持**：
  - **本地识图**：调用系统原生 `Windows.Media.Ocr`（纯离线免费，内置本机支持度与可用语言包检测，自动对小图 2x 放大、透明图叠白底并修正中文字符多余空格）。
  - **多模态大模型识图**：支持 OpenAI 兼容视觉接口（如 GPT-4o、Qwen-VL 等）。
- **快捷流转**：支持一键复制全部文本，或点击「翻译」直接携带识别文本跳转至翻译工具。

### 5. 图片压缩
- **延迟手动批量压缩**：支持单张/多张图片拖入、文件选择器多选或 `Ctrl + V` 粘贴；入队后先毫秒级读取尺寸与原始体积进入「待压缩」队列，点击底部 **「开始压缩」** 后在后台并发处理，避免切换参数时无效消耗。
- **3 种压缩模式**：
  - **视觉无损（默认）**：PNG 采用 TinyPNG 同款 `imagequant` 量化引擎配合 `oxipng` 二次优化，JPEG 按均衡质量压缩。
  - **严格无损**：PNG 仅做 `oxipng` 逐像素无损编码优化。
  - **自定义**：展开质量滑块（`40% – 100%`）精细调节；同时支持输出格式切换（原格式 / PNG / JPEG / WebP）。
- **结果处理**：支持单张/批量 **「替换原文件」**（同目录临时文件安全写入替换）、定位原文件、单张另存为，以及 **「全部下载」** 打包导出为 `compressed_images.zip`。

### 6. 翻译
- **双引擎配置与切换**：支持 **火山引擎机器翻译**（官方 `TranslateText` V4 `HMAC-SHA256` 签名直连，享受每月免费额度）与 **大模型翻译**（任意 OpenAI 兼容接口），可在「设置 → 翻译」独立配置，并在翻译页顶栏快速切换。
- **自动停顿翻译 & 外部复制同步**：在原文框输入/粘贴停顿 **1 秒** 后自动翻译；打开翻译页时也会监听外部 `Ctrl + C` 复制内容并自动同步翻译（自动屏蔽面板内自身复制，避免覆盖原文）。
- **默认互译规则**：「自动检测」模式下中文译为英文，其余语言（英、日、韩等）均自动译为简体中文；也可手动指定目标语言。

### 7. JSON 解析
- 支持合法 JSON 校验、一键格式化、压缩、字符串转义 / 去转义以及树形结构折叠查看；在主搜索框粘贴 JSON 时会自动推荐并直接格式化展示。

---

## 技术栈

- **桌面壳子与原生能力**：Tauri v2、Rust（`windows` / `windows-sys`、`image`、`imagequant`、`oxipng`、`zip`、`reqwest`、`sha2`）
- **前端界面**：React 19、TypeScript、Tailwind CSS v4、Vite 6、`lucide-react`、`pinyin-pro`

---

## 本地开发与构建

### 环境要求
- Node.js & pnpm
- Rust 工具链（`rustc` / `cargo`，MSVC target）与 Visual Studio C++ Build Tools（Windows）
- 可选：本机运行 [Everything](https://www.voidtools.com/)（用于全局文件搜索）

### 常用命令

```powershell
# 安装前端依赖
pnpm install

# 启动桌面端开发调试
pnpm tauri dev

# 构建生产安装包
pnpm tauri build

# 前端类型检查与构建
pnpm run build

# 运行 Rust 后端单元测试
cargo test --manifest-path src-tauri\Cargo.toml
```

---

## 目录结构

```text
tools-panel/
├── src/
│   ├── core/
│   │   ├── mru.ts                # 最近打开排序持久化
│   │   ├── registry.ts           # 工具注册协议与拼音匹配
│   │   ├── settings.ts           # 主题、快捷键、翻译与 OCR 设置
│   │   └── tauri.ts              # Tauri IPC 调用封装
│   ├── shell/
│   │   └── Launcher.tsx          # 紧凑启动器与工具态容器
│   ├── styles/
│   │   └── tokens.css            # 极简暗色/亮色主题变量
│   └── tools/                    # 工具插件目录（新增工具在此目录扩展并注册）
│       ├── index.ts              # 工具注册表
│       ├── image-compress/       # 图片批量压缩
│       ├── json/                 # JSON 解析
│       ├── ocr/                  # OCR 识图
│       ├── settings/             # Tab 化设置中心（通用 / 翻译 / OCR）
│       └── translate/            # 翻译
└── src-tauri/src/
    ├── apps.rs                   # 本地应用与 Store/UWP 应用扫描及无角标图标提取
    ├── clipboard.rs              # Win32 剪贴板序列号检测与图片/文本读取
    ├── everything.rs             # Everything WM_COPYDATA IPC 查询与路径启动
    ├── image_compress.rs         # 离线图片压缩、安全替换与 ZIP 打包
    ├── ocr.rs                    # Windows.Media.Ocr 离线识别与多模态模型调用
    ├── translate.rs              # 火山引擎机器翻译签名与 OpenAI 兼容翻译
    └── lib.rs                    # 窗口双态切换、全局热键（含双击修饰键）与系统托盘
```
