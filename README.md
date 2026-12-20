# 🖼️ Gallery - 静态图片画廊生成器

[![License: Unlicense](https://img.shields.io/badge/license-Unlicense-blue.svg)](LICENSE)
[![Python 3.8+](https://img.shields.io/badge/python-3.8+-blue.svg)](https://www.python.org/)
[![GitHub Pages](https://img.shields.io/badge/GitHub%20Pages-ready-brightgreen.svg)](https://pages.github.com/)

一个零后端的静态图片 / 视频画廊生成器：把媒体文件放进带名字的文件夹，`build_gallery.py` 会生成纯静态 HTML、缩略图和可直接托管的站点，适合个人作品集与 GitHub Pages。

> 维护说明：**只维护 `main` 的代码**，个人相册与代码分离。
>
> - **`main`（默认分支 / 唯一代码分支 / 公开模板）**：只保存生成器、主题、测试、文档和一张示例图。别人 Fork / 克隆默认只拿到干净的模板，不包含作者的相册；作者原仓库推 `main` 只跑测试和模板构建校验，不部署。
> - **`albums`（作者自用纯内容分支）**：只保存个人相册目录、自用 `config.json` 和一个很小的触发工作流，不保存需要维护的生成器代码。向 `albums` 提交图片会自动**调用** `main` 上的可复用发布工作流，用 `main` 的生成器构建并部署 `image.gw124.com`。
> - 旧的 `master` 分支已删除，不再维护第二份代码。作者的相册从旧 `main` 移到了 `albums`，新 `main` 是干净模板。
>
> 这是“代码在 main、内容在 albums、发布时调用 main 生成器”的结构；相册在 `albums` 中仍是公开仓库内容，不是隐私存储。网页后台若要上传，只需把文件写入 `albums` 分支，不需要改 `main` 的代码或手动操作 GitHub。

## ✨ 功能

- **相册自动发现**：输入目录下的顶层文件夹就是一个相册，图片与视频可混合展示。
- **相册序号排序**：`01-精选`、`02-最新` 可按序号置顶，页面只显示 `精选`、`最新`。
- **一屏一页（全视口 App Shell）**：`html/body` 固定为一个视口（`100dvh`，`overflow:hidden`），页眉、内容区、分页与两行 Footer 始终同时可见，不再需要上下滚动整页。列表按当前视口自动选择“列 × 行”：桌面 3 列（高度 ≥800 三行=每页9项，600–799 两行=6项）；平板/手机 2 列（高度 ≥900 四行=8项，720–899 三行=6项，520–719 两行=4项）；<360px 1 列。页数变化或设备旋转时自动重算并保留当前首个可见项。页码很多时显示首尾 + 当前页附近窗口和省略号，控件不挤压内容。相册详情/媒体详情的图片视频也按剩余视口等比缩放，复制按钮、详情与 Footer 同一屏可见。**没有 JS 时**自动降级为原来的普通纵向滚动、完整列表，不会裁切内容；分页信息由 JS 按真实数据生成，无硬编码假数据。
- **缩略图**：构建时用 Pillow 为栅格图片生成最长边 800px 的 WebP 预览，列表页不再直接加载 8K 原图；详情页仍展示原图。
- **自定义封面**：每个相册可配置远程 URL 或相对输出目录的本地封面。
- **字体与 HomePage 风格两行页脚**：第一行 `Copyright © 年份 网站名 • Powered by Wen`；第二行公开社交链接（内置与 HomePage 相同的 Github / Blog / Email / Telegram 默认值，带 224 个同源 xicon 图标）。字体栈、页脚、版权年份在**构建期**直接写入 HTML，不再由浏览器读取 `config.json` 二次渲染；后台可增删、隐藏、排序第二行链接并选择图标。
第二行还是管理入口：未登录显示 `Login`，点击直接走 `/admin/?login=1` → GitHub OAuth；登录后自动切换为 `Settings`（进入后台）与 `Exit`（退出清除本地登录），与 HomePage 一致。
- **一键复制媒体链接**：使用 `document.baseURI` 解析相对路径，部署在 `https://user.github.io/Gallery/` 这类子路径下也能复制出正确地址。
- **安全输出**：配置、相册名、文件名写入 HTML 前统一转义；URL 中相册名和文件名逐段百分号编码；页面文件名只使用安全字符，重名 / 含特殊字符的相册自动改用稳定哈希命名。
- **HomePage 风格在线字体（后台可配）**：`header` 网站主标题、`cards` 相册卡片、`global` 全局正文、`footer` 页脚四个区域，每个区域独立「使用专用字体」开关 + 中文/主字体 `fontA` + 英文/数字 `fontB`。内置 5 个中文字体 / 7 个英文数字 Google Fonts 预设（Noto Sans SC、Orbitron、Inter、Roboto、JetBrains Mono 等），也支持已安装自定义字体名、Google Fonts CSS 链接、`.ttf/.woff/.woff2/.otf` 直链。后台实时预览；构建时把最终 font-family 栈、Google Fonts `<link>`、字体文件 `@font-face` 静态写入每个页面，访客无需 JS 拉字体配置。未配置 `fonts` 时全部沿用旧 `title-font/footer-font/global-font` 专用字体，保持原外观。
- **纯静态托管**：输出只有 HTML / CSS / JS / 字体 / 媒体 / 缩略图，可部署到 GitHub Pages、Netlify、Vercel、对象存储或任意静态服务器。
- **站内管理后台（可选，`/admin/`）**：参考 HomePage 的 GitHub OAuth Worker 方案，管理员在画廊自己的网页登录后可直接上传图片/视频、删除媒体、修改标题/页脚/版权/字体/相册封面并发布。上传通过 GitHub Git Data API 提交到 `albums` 内容分支，自动触发部署；不需要到 GitHub 网页上操作，也不改 `main`。

## 🧰 环境要求

- Python 3.8+
- Pillow 9.1+（`pip install -r requirements.txt`）
- Node.js 18+（仅运行后台 JS 测试时需要，Ubuntu GitHub Actions 自带）
- Git（部署用）

## 🚀 快速开始

```bash
git clone https://github.com/gw124/Gallery.git
cd Gallery

python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt

# 添加媒体文件（见下方目录约定）后构建
python build_gallery.py

# 本地预览
python -m http.server 8000 --directory build_output
# 打开 http://localhost:8000
```

运行回归测试：

```bash
python -m unittest discover -s tests -v
```

## 📁 目录约定

```text
Gallery/
├── 01-精选作品/              # 页面显示：精选作品，排在最前
│   ├── photo1.jpg
│   └── photo2.png
├── 02-最新更新/
│   ├── video1.mp4
│   └── photo3.jpg
├── Animation/               # 无序号：按显示名排序，排在有序号的相册之后
│   └── animation1.gif
├── themes/                  # 保留目录：主题源码，不作为相册
├── assets/                  # 保留目录：字体等资源，不作为相册
├── build_output/            # 构建产物（自动生成、已 gitignore）
├── build_gallery.py
└── config.json
```

- 只扫描输入目录中**顶层的非隐藏文件夹**，以及每个相册文件夹中**直接包含**的受支持媒体文件；不会递归子目录。
- 以 `.` 开头的目录（`.git`、`.github`、`.venv`…）、项目自身的 `themes/` 与 `assets/`、输出目录本身都会被跳过。
- 没有任何受支持媒体的文件夹会被忽略；一个相册都没有时仍会生成带“暂无相册”提示的合法首页。

### 相册排序序号

| 文件夹名 | 排序值 | 页面显示 |
|----------|--------|----------|
| `01-风景照片` | 1 | 风景照片 |
| `02_人物照片` | 2 | 人物照片 |
| `03.动物照片` | 3 | 动物照片 |
| `04 建筑照片` | 4 | 建筑照片 |
| `其他照片` | 无 | 其他照片 |

规则：开头的 `数字 + 分隔符（-、_、. 或空白）` 被当作排序序号并从显示名中隐藏；有序号的按数值升序排在前面，无序号的按显示名排序排在后面。序号不必连续。

⚠️ **注意数字开头的相册名**：因为任何“数字+分隔符”开头都会被当作序号，`2024-旅行记录` 会显示为 `旅行记录` 并排在序号 2024；`2024-10-01 活动` 会显示为 `10-01 活动`。如果年份要显示出来，请写成 `01-2024旅行记录` 或 `2024年旅行记录` 这类不会被识别成序号的名字。

`config.json` 的 `galleries` 键必须使用**完整文件夹名**（含序号前缀）。

## ⚙️ 配置说明（`config.json`）

```json
{
  "input": "./",
  "output": "./build_output",
  "title": "Image Gallery",
  "footer": "IMAGE.GW124.TOP",
  "footer-link": "https://image.gw124.com",
  "start-date": "2025-10-01",
  "title-font": "brand",
  "footer-font": "brand",
  "global-font": "brand",
  "galleries": {
    "01-精选作品": {
      "cover": "https://example.com/featured-cover.jpg"
    },
    "Animation": {
      "cover": "./Animation/custom-cover.gif"
    }
  }
}
```

| 参数 | 类型 | 说明 | 默认值 |
|------|------|------|--------|
| `input` | string | 媒体输入目录，相对配置文件所在目录 | `./` |
| `output` | string | 构建输出目录，相对配置文件所在目录；每次构建会整体重建 | `./build_output` |
| `title` | string | 网站标题 | `Image Gallery` |
| `footer` | string | 页脚显示名称 | `Gallery` |
| `footer-link` | string | 页脚链接；仅允许 `http(s)`、`mailto` 或无协议相对地址，其余回退 `#` | `#` |
| `start-date` | string / 数字 | 版权起始日期，支持 `YYYY-MM-DD`、`YYYY/MM/DD`、`YYYY.MM.DD`、`YYYY` | 空（仅当前年份） |
| `start-year` | 数字 / 数字字符串 | 版权起始年份；`start-date` 有效时优先使用它 | 空 |
| `title-font` / `footer-font` / `global-font` | string | `brand` 使用内置 Brand 字体；空值使用系统字体栈；其他值作为 CSS `font-family` 值原样输出 | 空（系统字体栈） |
| `fonts` | object | 在线字体四区域设置：`header` / `cards` / `global` / `footer`，每项 `{fontA, fontB, useDedicated}`；`useDedicated:true` 回退旧 `title-font` / `global-font`（卡片与全局）/ `footer-font`；`false` 使用 `fontB` 英文数字优先 + `fontA` 中文/主字体 + 系统中文字体回退 | 缺失时四区域全部专用字体 |
| `galleries` | object | 相册封面配置，键为完整文件夹名 | `{}` |
| `footer-social` | object | HomePage 风格页脚第二行：`{"secondLineEnabled": true, "links": [{"name","url","icon","enabled"}]}`，最多 50 条；未设置时使用内置默认社交链接，`links: []` 则不显示公开链接 | 默认启用 + HomePage 四个社交链接 |

说明：

- 字体、页脚、版权年份在构建时计算并写入 HTML；`config.json` 不再复制到输出目录，也不建议放进任何机密（将来即使加入上传配置，密钥也不要写在会被提交到仓库的文件里）。
- 旧式专用字体 `title-font/footer-font/global-font`：`brand` 使用内置 `assets/fonts/brand.ttf`；空值使用系统字体栈；其他值作为 CSS `font-family` 原样输出。它们是新版 `fonts` 各区域勾选「使用专用字体」时的后备（站点主标题→`title-font`，相册卡片/全局正文→`global-font`，页脚→`footer-font`）。
- 在线字体 `fonts`：预设名大小写不敏感规范化；`fontB` 英文/数字放在字体栈最前，随后 `fontA`，最后回退 PingFang SC / Microsoft YaHei 等系统字体。自定义已安装字体名只允许字母数字中文与空格 `_.-`；URL 只允许 `fonts.googleapis.com/css` 或扩展名为 `.ttf/.woff/.woff2/.otf` 的直链，拒绝引号、分号、大括号、空白、`< >`、反斜杠等注入字符；非法值生成器忽略并回退，后台保存会整体拒绝并提示。Google Fonts 与远程字体文件由访客浏览器加载，离线/被墙时自动回退系统字体；默认全专用字体不产生任何外部字体请求。
- 版权年份非法或晚于当前年份时只打印警告：非法值回退到下一个可用配置 / 当前年份，未来年份按当前年份显示。页面是静态的，跨年后重新构建即可更新范围。
- `cover` 为 `http(s)://` 时直接使用；以 `/` 开头的本地路径会去掉开头的 `/`；其他协议（如 `javascript:`）会被忽略。未配置封面时使用相册第一个媒体（视频或无可用图时显示占位图）。
- 配置的远程封面不会被缩略图化，默认配置里的封面仍指向线上原图；如果在意首屏体积，可把 `cover` 改成较小图片或移除该配置以使用自动生成的缩略图。
- Footer：`footer` / `footer-link` 用于第一行网站名与链接；`footer-social.secondLineEnabled` 控制第二行公开社交链接，`enabled: false` 的条目只在后台保留、不在前台显示。链接只允许 `http(s)` / `mailto`（不允许凭据或脚本协议），名称、URL 全部转义；图标名只在受信任的 xicon 数据里查找，未知名称回退 `Link`。只要配置了 Worker URL 或 Client ID，即使第二行公开链接被关闭，页脚仍保留管理入口：未登录显示 `Login`（OAuth 完整就绪时 href 为 `/admin/?login=1` 自动发起 GitHub 授权；只配了一半时仍指向 `/admin/` 方便查看配置提示）；本地检测到有效格式的管理员登录凭据后，`enhancements.js` 会显示 `Settings`（`/admin/`）与 `Exit`（清除 localStorage 登录并切回 Login）。未配置后台的模板/Fork 不显示这些入口。

## 🖼️ 媒体格式与缩略图

| 类型 | 支持的扩展名 | 说明 |
|------|--------------|------|
| 图片 | `.jpg` `.jpeg` `.png` `.gif` `.bmp` `.webp` `.tiff` `.svg` | JPEG/PNG/WebP/GIF/BMP/TIFF 原图复制并尝试生成 WebP 缩略图 |
| 视频 | `.mp4` `.webm` `.mov` `.avi` `.wmv` `.flv` `.mkv` `.m4v` | 原样复制，不转码；列表页使用占位图，详情页用 `<video>` 播放并保留下载回退 |

- **缩略图**输出在 `_thumbs/<相册哈希>/<文件哈希>.webp`，最长边 800px、按 EXIF 方向自动旋转、质量 82。相册网格与首页默认封面使用缩略图，媒体详情页使用原图。
- **GIF** 的缩略图取第一帧作为静态预览，详情页仍加载原始动图。
- **SVG** 不生成缩略图，直接引用原图；Pillow 无法解码的损坏图片只打印警告并回退原图，不会让整个构建失败。
- 视频容器支持取决于浏览器：MP4（H.264/AAC）与 WebM 兼容性最好；AVI / WMV / FLV / MKV 等多数浏览器不能直接播放，会在详情页显示下载回退。TIFF 等图片格式的原图展示同样取决于浏览器。
- 构建会**原样复制**原始媒体，不压缩、不转码、不剥离 EXIF（包括可能存在的 GPS 信息）。对体积或隐私敏感时，请在上传前自行处理。

## 📦 构建产物

```text
build_output/
├── index.html                      # 首页
├── album_<key>.html                # 相册页
├── media_<key>_<index>_<hash>.html # 媒体详情页
├── style.css
├── enhancements.js
├── admin/                          # 站内管理后台（index.html / admin.mjs / lib/ / config.js）
├── assets/fonts/brand.ttf
├── assets/icons/footer-icons.json  # HomePage 同源 224 个页脚图标（CC BY 4.0，构建时前台内联 / 后台上选择）
├── _thumbs/<group>/<hash>.webp     # 自动生成的缩略图
├── <相册文件夹>/<媒体文件>          # 原样复制的媒体
└── .gallery-build.json             # 构建标记，用于安全清理旧输出
```

`admin/config.js` 在构建时由公开环境变量生成，只含 OAuth Client ID、Worker URL、管理员用户名、仓库/分支名；**Client Secret 绝不会进入前端产物**。未配置登录时 `/admin/` 仍会生成，但只显示“后台登录尚未完成配置”，不影响前台。

- 常用名称（字母、数字、下划线、点、连字符、空格、中文等）沿用旧的 `album_名字.html` / `media_名字_索引_哈希.html` 形式（空格换成下划线），避免破坏已有分享链接。
- 含 `# ? % " < >` 等特殊字符或与其它相册重名（忽略大小写）的相册会改用 `album_g-<哈希>.html` 这类稳定、安全的文件名；URL 中的中文、空格、`#` 等始终逐段百分号编码。
- 每次构建都会**整体重建**输出目录：删除的媒体不会残留旧文件、旧页面。没有伪增量缓存；复制与缩略图生成分别并行执行。
- 复制媒体失败或生成页面失败会让构建以非零状态退出；单张损坏图片的缩略图失败只告警并回退原图。

### 输出目录安全

`build_gallery.py` 会拒绝把 `output` 配置为输入目录、脚本所在项目目录或它们的祖先目录（例如把 `output` 误写成 `./` 或 `..`），避免清理输出时删掉源码。对于已存在、非空、且既没有 `.gallery-build.json` 标记也不像旧版画廊输出的目录，同样会拒绝清空。若确实要清理历史缓存中的旧输出，新版能识别旧版脚本生成的 `index.html + style.css + enhancements.js` 结构。

## 🚀 部署

### GitHub Pages（GitHub Actions）

#### 普通使用者 / Fork 模板

1. 在 GitHub 上 **Fork** 本仓库：默认分支 `main` 只含示例图，是干净的模板；也可以直接克隆作为自己的新仓库。
2. 仓库 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**。
3. 推送到自己的 `main`，或在 Actions 页手动 `workflow_dispatch`。
4. `.github/workflows/Actions.yml` 依次执行：安装依赖 → 回归测试 → 用根目录 `config.json` 与示例/自己的媒体运行 `python build_gallery.py` → 检查输出 → 上传 Pages artifact → 部署。

`Actions.yml` 的部署守卫是 `if: github.repository != 'gw124/Gallery'`：Fork 仓库的 `main` 正常发布自己的站点；作者原仓库的 `main` 只做构建校验，不会用示例模板覆盖正式画廊。

#### 作者自用相册：`albums` 分支通过调用 `main` 发布

```text
向 albums 提交图片 / 修改自用 config.json
   │  push 触发 albums 分支上的 .github/workflows/publish-albums.yml
   ▼
GitHub Actions 可复用工作流（定义在 main）:
   .github/workflows/publish-from-albums.yml  @ main
   ├─ actions/checkout ref: main     -> app/     生成器代码、主题、测试
   ├─ actions/checkout ref: albums   -> content/ 相册、config.json
   ├─ 在 app/ 运行 main 的 18 个回归测试
   ├─ python app/build_gallery.py --config content/config.json
   └─ 部署 content/build_output 到 GitHub Pages → image.gw124.com
```

- **代码只维护 `main`**：修改生成器、主题、测试、发布流程都只改 `main`；`albums` 不需要合并代码、不需要同步第二份 `build_gallery.py`。
- **内容只在 `albums`**：相册目录和自用 `config.json` 平铺在 `albums` 根目录。发布时由 Actions 拉取内容后生成静态站；普通访客访问的是构建好的静态页面与图片，**不是每个访客都去调用 GitHub API**，因此没有匿名 API 限流问题。
- **自动发布**：`albums` 分支持久保留一个很小的 `.github/workflows/publish-albums.yml`，内容为 `uses: gw124/Gallery/.github/workflows/publish-from-albums.yml@main`。它只负责触发，生成器逻辑仍只在 `main` 维护。
- **部署守卫**：可复用发布流只在 `gw124/Gallery` 运行（`if: github.repository == 'gw124/Gallery'`）；即使 Fork 带有 `albums` 引用，也不会发布到作者站点。
- **安全阈值**：发布前会检查生成的 `album_*.html` 数量至少为 2，避免 `albums` 内容缺失/配置失效时把单图模板当成正式画廊发布。
- **并发**：`Actions.yml` 与 `publish-from-albums.yml` 共用 `concurrency: pages`、`cancel-in-progress: false`，后续提交排队，不打断进行中的部署。每张图都入 Git 历史，批量上传建议合并提交；仓库与 Pages 的容量边界见上传设计文档。
- 手动补发：在 Actions 页选择 **Publish production gallery from albums branch** 运行 `workflow_dispatch`，或在 `main` 本地用 `git worktree`/克隆 `albums` 到某个目录后执行 `python build_gallery.py --config <该目录>/config.json` 预览。

### Fork / 自定义域名注意事项

仓库带有 `CNAME`（`image.gw124.com`），`config.json` 的封面也引用了该线上域名。**Fork 后请删除或替换 `CNAME`，并把 `galleries` 里的封面改成本地路径或自己的地址**，否则 Pages 会尝试绑定原站点域名、封面也会指向别人的服务器。

### 其他静态托管

```bash
python build_gallery.py
# 将 build_output/ 目录整体部署
```

- **Netlify / Vercel / Cloudflare Pages**：构建命令 `pip install -r requirements.txt && python build_gallery.py`，发布目录 `build_output`。
- **自建服务器 / 对象存储**：上传 `build_output/` 内容即可；页面全部使用相对链接，可放在任意子路径。

## 🔐 站内管理后台：GitHub 登录、上传图片/视频并发布

后台代码已经实现。日常入口是前台 Footer 第二行的 `Login`（`/admin/?login=1`，自动发起 GitHub OAuth；登录后同一位置变为 `Settings` / `Exit`），也可以直接访问 `https://image.gw124.com/admin/`（本地构建为 `http://localhost:8000/admin/`）再点登录按钮。方案参考同作者的 [HomePage](https://github.com/GWen124/HomePage)：Cloudflare Worker 只负责 OAuth 换票、管理员白名单与续期，浏览器用管理员自己的 GitHub token 调 Git Data API；不引入 Vue/打包步骤，后台是原生 ES Modules 静态页面。

### 功能

- **GitHub 管理员登录**：从 Footer 第二行 `Login` 进入（或直接打开 `/admin/` 点登录）→ GitHub OAuth App → Cloudflare Worker `/callback` 用服务端 Client Secret 换 token → Worker 校验 `ADMIN_USERS` 白名单 → 回到 `/admin/` 后台。支持 refresh token 续期、退出清除本地登录；前端还会核对管理员用户名。已登录时前台 Footer 第二行显示 `Settings` 与 `Exit`，退出后恢复 `Login`；跨标签页通过 storage 事件同步。
- **上传图片 / 视频**：选已有相册或新建相册，点击或拖拽多个文件，点击「上传并发布」。后台把原文件通过 Git Data API 创建 blob → tree → commit → 更新 `albums` 分支引用，一次提交多个文件；同名自动追加 `-2`、`-3`，不会覆盖已有文件。视频/大图同样走 blob API（普通 Contents API 单文件限制更小）。
- **发布状态**：提交后页面轮询该提交触发的 Actions run，显示排队、构建部署中、已上线或失败；push 后自动调用 `main` 的发布流，通常 1–2 分钟。
- **画廊自定义设置**：编辑 `albums/config.json` 的网站标题、页脚名称/链接、版权起始日期或年份、标题/页脚/全局字体、每个相册的封面 URL / 相对路径，保存为一次提交并自动发布；`input` / `output` 与未知相册的旧封面保留。带校验：拒绝空标题、危险 URL 协议、CSS 注入字符、非法日期。
- **Footer 第二行设置（参考 HomePage）**：后台可开关第二行公开链接；每条可改名称、URL、xicon 图标（224 个图标弹窗，可按 `github`、`邮箱`、`音乐`、`rocket` 等中英文搜索），可显示/隐藏、上移/下移、删除、添加（最多 50 条），草稿操作与 HomePage 的 Footer 设置一致。保存后写入 `albums/config.json` 的 `footer-social`，前台所有页面页脚同步更新。
- **字体设置（参考 HomePage）**：后台四个字体区域卡片（网站主标题 / 相册卡片 / 全局正文 / 页脚），每区有「使用专用字体（不采用自定义在线字体）」开关、中文预设下拉、英文数字预设下拉、两个自定义输入框和即时预览。关闭开关后可选预设或输入字体名/Google CSS/字体文件直链；后台会即时加载预设/直链到当前浏览器预览。旧式三个专用字体输入框保留为后备；保存写入 `albums/config.json` 的 `fonts`，构建时输出静态字体栈和所需资源。
- **媒体管理**：按相册展开已有文件，勾选后删除并发布；只允许删除相册目录下的受支持媒体。
- **配额与边界**：单图 ≤ 50MB、单视频 ≤ 95MB、每批 ≤ 20 个文件且合计 ≤ 200MB；仅接受生成器支持的媒体扩展名，清理文件名/相册名中的路径分隔符、隐藏目录、保留名。原图仍进入公开 Git 历史，大视频长期建议对象存储。

### 一次性配置（必须完成才能登录）

1. 按 [`cloudflare-worker/gallery-oauth/README.md`](cloudflare-worker/gallery-oauth/README.md) 创建一个 **Gallery 专用 GitHub OAuth App**：Homepage URL `https://image.gw124.com/`，Authorization callback URL `https://image.gw124.com/admin/`。记下 Client ID，生成 Client Secret（只存 Cloudflare）。
2. 部署 Worker：`cloudflare-worker/gallery-oauth` 下的 `index.js` / `wrangler.toml` 已就绪；`GITHUB_CLIENT_SECRET` 用 `wrangler secret put ...`，普通变量 `GITHUB_CLIENT_ID`、`ALLOWED_ORIGINS=https://image.gw124.com,http://localhost:8000`、`ADMIN_USERS=GWen124`。当前活跃 Worker 为 `https://githb-gallery.gwen.workers.dev`（`/health` 正常，已配置 GitHub OAuth 凭据）；切换正式域名后，它的 `ALLOWED_ORIGINS` 必须包含 `https://image.gw124.com`，对应 GitHub OAuth App 的回调地址也必须改为 `https://image.gw124.com/admin/`。
3. 在 Gallery 仓库 **Settings → Secrets and variables → Actions → Variables** 配置公开值：`GALLERY_ADMIN_CLIENT_ID`（Gallery OAuth App 的 Client ID）、`GALLERY_ADMIN_WORKER_URL=https://githb-gallery.gwen.workers.dev`、`GALLERY_ADMIN_REDIRECT_URI=https://image.gw124.com/admin/`、`GALLERY_ADMIN_USERS=GWen124`、`GALLERY_CONTENT_BRANCH=albums`。其中 `GALLERY_ADMIN_WORKER_URL`、`GALLERY_ADMIN_REDIRECT_URI=https://image.gw124.com/admin/`、`GALLERY_ADMIN_USERS`、`GALLERY_CONTENT_BRANCH` 已设置；还需补上公开的 `GALLERY_ADMIN_CLIENT_ID`（与 Worker 的 `GITHUB_CLIENT_ID` 配对），并确认 Worker 的 `ALLOWED_ORIGINS` 与 OAuth App 回调均已切到 `.com`。
4. 重新运行 **Publish production gallery from albums branch**（或向 `albums` 推一次提交）。构建把公开配置注入 `admin/config.js`，登录按钮即可用。

> 安全：OAuth scope 为 `public_repo read:user`，允许该管理员 token 读写其账号下所有公开仓库；token 按 HomePage 同款模式存于管理员浏览器 `localStorage`（键 `gallery_admin_github_auth_v1`），退出时清除。Worker 不保存媒体、不持有写入 token。不要引入不可信第三方脚本，不要在不可信设备登录。OAuth 首次会短暂跳转 GitHub 授权页同意一次，回到画廊后台后上传/设置/发布全部在站内完成，无需到 GitHub 做任何文件操作。
> Fork 用户需配置自己的 OAuth App / Worker / Variables；未配置时后台自动禁用，不影响前台。旧的 PicList/PAT 手动上传仍可作为后备，只写 `albums` 分支。更详细架构与容量边界见 [docs/github-login-upload.md](docs/github-login-upload.md)。

## 🛠️ 开发

```bash
python build_gallery.py                    # 构建（本地默认后台未启用；可用环境变量配置公开 OAuth 参数）
python -m unittest discover -s tests -v    # 29 个 Python 回归测试
node --test tests/admin/*.test.mjs         # 28 个后台 JS 单元测试（Git Data API / 设置 / Footer / 字体 / 图标库）
node --check themes/simple/enhancements.js # 可选：校验前台脚本语法
node --check admin/admin.mjs               # 可选：校验后台脚本语法
```

- 生成器：`build_gallery.py`
- 主题：`themes/simple/style.css`、`themes/simple/enhancements.js`
- 站内后台：`admin/index.html`、`admin/admin.mjs`、`admin/lib/github.mjs`（Git Data API / 媒体路径）、`admin/lib/settings.mjs`（自定义设置校验）、`admin/lib/footer-settings.mjs`（Footer 链接校验 / 默认值 / 图标搜索）、`admin/lib/font-settings.mjs`（HomePage 同源字体预设/校验/字体栈/预览加载）；`admin/config.js` 只由构建生成，不在源码里保存真实配置。
- 页脚图标：`assets/icons/footer-icons.json`（HomePage 同源 @vicons/fa 224 个图标 + 220 组中文别名，CC BY 4.0；生成器内联到前台 HTML，后台弹窗读取同一份 JSON）。
- OAuth Worker：`cloudflare-worker/gallery-oauth/index.js`、`wrangler.toml`、`README.md`
- 测试：`tests/test_build_gallery.py`（版权年份、转义与 URL 编码、碰撞、空画廊、缩略图、失败传播、输出目录保护、分页标记、后台配置注入、HomePage 风格 Footer、在线字体预设链接/字体文件 @font-face/混合专用字体/注入防护/旧配置兼容等）；`tests/admin/*.test.mjs`（媒体类型/大小、路径清理、Git Data API 提交与重试、设置校验、Footer 校验/默认值/排序字段、224 图标库安全检查、字体预设/值校验/字体栈/FNV 命名/保存合并等）。

## ❓ 常见问题

**构建后网页没有更新？** 作者正式站点看 `albums` 推送触发的 **Publish production gallery from albums branch** 运行；推 `main` 只会做模板校验、不部署。Fork 用户看自己 `main` 的 Actions。浏览器 / CDN 可能有缓存，稍等或强刷；跨年后版权年份需要重新构建。

**可以只给部分相册加序号吗？** 可以。有序号的在前按数值排序，无序号的在后按显示名排序。序号可以跳号。

**为什么页面里的日期是构建当天？** 列表与详情页显示的日期取自文件 mtime。GitHub Actions 检出新副本时 mtime 会变成检出时间，因此 CI 部署后显示的是检出 / 构建时间而不是原始拍摄或上传时间；本地构建显示本地文件时间。需要保留真实日期时应以 EXIF、提交记录或单独元数据为准（当前版本未实现）。

**如何修改主题颜色 / 布局 / 字体？** 颜色与布局编辑 `themes/simple/style.css`；字体日常请在 `/admin/` 的字体设置里改（四个区域各自的专用字体开关与中英文在线字体），保存后自动发布。`enhancements.js` 负责一屏一页的自适应分页（`computePageLayout` / CSS 变量 `--gallery-cols`、`--gallery-rows-active`）、复制链接以及按本地登录状态切换 Footer 第二行 `Login / Settings / Exit`，不会重写字体或页脚内容。若要恢复整页纵向滚动，可去掉脚本添加的 `html.gallery-viewport-ready` 对应 CSS 覆盖层。

## 📄 许可证

项目代码采用 [LICENSE](LICENSE) 中的 **The Unlicense**（公有领域奉献）。此前 README 徽章写的是 MIT，与实际 LICENSE 文件不一致，已按仓库内许可证文本更正；如你本意是 MIT，请替换 LICENSE 文件并同步徽章。

内置字体 `assets/fonts/brand.ttf` 为第三方字体（字体内版权信息为 Astigmatic / Brian J. Bonislawsky），其授权条款未随仓库单独说明，再分发前请自行确认字体许可。

## 🙏 致谢

- 感谢 [Thumbsup](https://github.com/thumbsup/thumbsup) 项目的启发
- 感谢 Pillow、GitHub Pages 与开源社区
