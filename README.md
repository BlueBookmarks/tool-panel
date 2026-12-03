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
- 在「设置 → 翻译」可选择即时翻译、不主动翻译或自定义延迟。默认在停止输入 1000 毫秒后翻译。外部复制的文本同步到原文框后也遵循此设置，点击「翻译」或按 `Ctrl+Enter` 可立即提交。
- **默认互译规则**：「自动检测」模式下中文译为英文，其余语言（英、日、韩等）均自动译为简体中文；也可手动指定目标语言。

### 7. JSON 解析
- 支持合法 JSON 校验、一键格式化、压缩、字符串转义 / 去转义以及树形结构折叠查看；在主搜索框粘贴 JSON 时会自动推荐并直接格式化展示。

---

## 独立插件

在「设置 → 插件」里选择「安装或更新 ZIP」。同一 ID 的包会更新已有插件，搜索入口立即生效。可以随时停用、启用或卸载。安装数量不限，启动器只读取清单，选中功能时才创建插件页面，返回搜索时释放页面。插件设置按 ID 独立保存在本机，更新或卸载后重装均保留。

### 试用文本工具包

1. 选择「加载开发目录」，打开仓库中的 `examples/text-tools`。
2. 复制几行文字后唤起面板，选择「统计字数」或「去除重复行」。也可以按名称或拼音搜索入口。
3. 修改示例后，在插件列表点「重新加载」。加载错误会显示在面板里，清单不兼容时仍可使用之前安装的版本。
4. 分发时把目录**里面的文件**压成 ZIP，让 `plugin.json` 位于压缩包根目录。可在仓库根目录运行以下命令。

```powershell
pnpm package:text-tools
```

### 色卡与配色

在 Tools Panel 0.1.7 及以上版本的「设置 → 插件」安装 `plugins/color-studio-1.0.1.zip`。搜索「屏幕取色」即可打开吸管，按 Esc 回到搜索。点击颜色后才打开配色页、复制 HEX 并生成三组配色。搜索「色卡配色」可以浏览常用颜色、输入 HEX、收藏主色，以及按 HEX 或 RGB 复制单色或整组。运行 `pnpm package:color-studio` 可重新打包。

从 0.1.6 开始，取色时会定格桌面，用圆形放大镜显示鼠标周围 9 × 9 个像素。黑白双框中的像素就是选中的颜色。方向键每次移动一个像素，单击或按 Enter 确认。

色卡采用常见的 [CSS 命名颜色](https://developer.mozilla.org/en-US/docs/Web/CSS/named-color)，推荐组合参考 [Adobe Color 的色轮配色方法](https://color.adobe.com/create/color-wheel)，预览中的背景和文字按 [WCAG 对比度](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) 计算。三种方案均在本地生成。

### 编写插件

「快速生图」插件源码位于 `examples/quick-image`。运行 `pnpm package:quick-image` 将脚本和样式打入页面。从「设置 → 插件」安装 `plugins/quick-image-<版本>.zip`，也可加载`src-tauri/target/plugin-examples/quick-image` 开发目录。点击插件列表里的「设置」，添加服务商的 HTTPS 基础地址、API Key 和模型 ID，为每个模型勾选文生图、图生图。支持从网关的 `GET /v1/models` 选择模型。两种模式都调用 `POST /v1/images/generations`，参考图按模型配置通过 `image` 字符串或数组传入。生图网关需允许插件页面跨域访问。结果图片无法由页面读取时，桌面端会从原链接下载。

插件由 UTF-8 编码的 `plugin.json`、HTML 入口和本地静态资源组成。原生 JS 可直接使用，React 或 Vue 项目请加载构建输出目录，Vite 的 `base` 设为 `'./'`。每个包解包后最多 128 MiB。清单示例见 [文本工具包](examples/text-tools/plugin.json)。

| 字段 | 用途 |
| --- | --- |
| `id`、`name`、`version` | 稳定的插件 ID、显示名和版本字符串。插件及功能 ID 使用小写字母、数字和短横线。 |
| `apiVersion`、`main` | 当前 API 版本为数字 `1`。入口填写包内 HTML 相对路径。 |
| `icon` | 插件包内图标文件的相对路径，例如 `assets/icon.png`。支持 PNG、SVG、WebP 和 JPEG，最大 256 KiB。省略时显示拼图。 |
| `settingsPage` | 可选的包内 HTML 相对路径。启用后，设置中心以插件名显示独立标签页，与功能页共用该插件的存储。 |
| `features` | 一个或多个功能，每项有独立的 `id`、`name`，可选 `keywords` 和 `inputs`。 |

每项功能可以声明多条输入规则，命中任意一条即可推荐。相同内容可以匹配多个插件。

- `{"type":"text"}` 接收复制的文本。可加 `prefix`、`suffix` 限定前缀和后缀，有这些条件时也匹配搜索框输入。
- `{"type":"image"}` 接收剪贴板截图，进入功能后取得 PNG 字节。
- `{"type":"files","extensions":["txt","md"]}` 接收从资源管理器复制的文件。列表中的每个文件都应符合扩展名，省略扩展名表示接受所有文件。

页面启动时会获得 `window.toolsPanel`。下面的代码可放入插件自己的 JS 文件。

```js
toolsPanel.onEnter(({ featureId, text }) => {
  document.querySelector('textarea').value = text;
});
```

| API | 用途 |
| --- | --- |
| `onEnter(fn)`、`onExit(fn)` | 进入时获得功能 ID、主题、文本、PNG 字节和文件列表。页面离开时可执行同步清理。两者均返回取消订阅函数。 |
| `copyText(text)`、`copyImage(png)` | 将文字或 PNG 字节复制到系统剪贴板。 |
| `pickScreenColor()` | Windows 桌面取色，点击返回 `#RRGGBB`，Esc 或右键取消并返回 `null`。需要 Tools Panel 0.1.4。 |
| `downloadImage(url)` | 从 HTTPS 地址下载 PNG、JPEG 或 WebP，返回图片字节，单张上限 64 MiB。 |
| `openSettings()` | 从功能页打开当前插件的设置标签，返回时 Promise 完成，原功能页保留。 |
| `pickFiles()`、`readFile(file)` | 打开多选文件对话框，使用本次会话中交给插件的文件句柄读取字节。 |
| `saveFile(name, bytes)` | 打开另存为对话框，保存返回 `true`，取消返回 `false`。 |
| `storage.get/set/remove` | 按字符串键保存插件自己的 JSON 值。读取不存在的键返回 `null`。 |

复制、文件和存储 API 均返回 Promise。插件运行于隔离的网页内，可使用浏览器 API，HTTPS 请求遵循浏览器跨域规则。桌面能力由上表提供。开发者可将 [TypeScript 类型定义](sdk/tools-panel.d.ts) 放入自己的项目，参考[完整示例](examples/text-tools/main.js)。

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

# 构建 Windows 安装包并归档到 apps/，插件 ZIP 按版本归档到 plugins/
pnpm package:app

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
│   ├── plugins/                  # 独立插件管理、搜索匹配与运行页面
│   └── tools/                    # 随主程序发布的内置工具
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
    ├── plugins.rs                # 插件清单、版本切换与包内静态资源
    ├── translate.rs              # 火山引擎机器翻译签名与 OpenAI 兼容翻译
    └── lib.rs                    # 窗口双态切换、全局热键（含双击修饰键）与系统托盘
```
