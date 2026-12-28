# 🖼️ Gallery - 静态图片画廊生成器

[![License: Unlicense](https://img.shields.io/badge/license-Unlicense-blue.svg)](LICENSE)
[![Python 3.8+](https://img.shields.io/badge/python-3.8+-blue.svg)](https://www.python.org/)
[![GitHub Pages](https://img.shields.io/badge/GitHub%20Pages-ready-brightgreen.svg)](https://pages.github.com/)

一个零后端的静态图片 / 视频画廊生成器：把媒体文件放进带名字的文件夹，`build_gallery.py` 会生成纯静态 HTML、缩略图和可直接托管的站点，适合个人作品集与 GitHub Pages。

> 维护说明：**这是 `gw124/Gallery` 正式画廊仓库，长期只维护 `main` 一个分支**。
>
> - `main` 同时保存生成器、主题、测试、文档、正式相册目录和自用 `config.json`。
> - 每次 push / 手动触发 `.github/workflows/Actions.yml`：运行 Python + Node 回归测试 → 构建正式画廊与后台 → 部署到 GitHub Pages。
> - 线上地址 **https://image.gw124.com/**；站内后台为 `/admin/`，上传或保存设置会提交到当前内容分支（本仓库配置为 `main`）并自动重新构建。
> - 相册仍保存在公开 Git 仓库中，不是隐私存储；其他人 Fork 时请替换 `CNAME`、封面 URL 与自己的 OAuth 配置。

## ✨ 功能

- **相册自动发现**：输入目录下的顶层文件夹就是一个相册，图片与视频可混合展示。
- **相册序号排序**：`01-精选`、`02-最新` 可按序号置顶，页面只显示 `精选`、`最新`。
- **相册手动排序（后台）**：在「站点设置 → 相册排序」直接看到全部相册，可拖动左侧点阵手柄或点 ↑ / ↓ 手动调整，从上到下就是首页、相册导航中的展示顺序。手动顺序保存到 `config.json` 的 `album-order`；未配置时回退默认「数字序号优先 + 名称升序」。后台新增/上传相册后列表自动追加该相册并标记「新增」，保存前按默认规则排最后；已删除相册自动移除，重命名相册会同步更新这里与封面引用。
- **一屏一页 · 每页固定 6 个相册（全视口 App Shell）**：`html/body` 固定为一个视口（`100dvh`，`overflow:hidden`），页眉、内容区、分页与两行 Footer 始终同时可见，不再整页上下滚动。列表每页固定 **6 项**：桌面宽度 ≥1000px 为 **3 列 × 2 行**，平板/手机为 **2 列 × 3 行**，内容区最大宽度 1320px、卡片更大，缩略图和文字随卡片等比缩放；不足 6 项时保持同样的卡片尺寸，不拉伸。窗口缩放或旋转时自动重算列数并保留当前首个可见项；页码很多时显示首尾 + 当前页附近窗口和省略号。相册详情/媒体详情的图片视频也按剩余视口等比缩放，复制按钮、详情与 Footer 同一屏可见。**没有 JS 时**自动降级为原来的普通纵向滚动、完整列表，不会裁切内容；分页信息由 JS 按真实数据生成，无硬编码假数据。
- **缩略图**：构建时用 Pillow 为栅格图片生成最长边 800px 的 WebP 预览，列表页不再直接加载 8K 原图；详情页仍展示原图。
- **自定义封面**：每个相册可配置远程 URL 或相对输出目录的本地封面。
- **可更换网页标签图标（Favicon）**：默认自动输出内置的蓝色画廊 SVG 图标（`assets/favicon.svg`）到每个前台页面与后台；后台「站点设置 → 网页标签图标」可填写 `https://` 图片链接、`//cdn...` 协议相对地址或站内相对路径（`.ico/.png/.svg/.gif/.webp` 等），带即时小图标预览与协议校验。保存到 `config.json` 的 `favicon`，留空或非法配置安全回退内置图标。
- **字体与 HomePage 风格两行页脚**：第一行 `Copyright © 年份 网站名 • Powered by Wen`；第二行公开社交链接（内置与 HomePage 相同的 Github / Blog / Email / Telegram 默认值，带 224 个同源 xicon 图标）。字体栈、页脚、版权年份在**构建期**直接写入 HTML，不再由浏览器读取 `config.json` 二次渲染；后台可增删、隐藏、排序第二行链接并选择图标。
第二行还是管理入口：未登录显示 `Login`，点击直接走 `/admin/?login=1` → GitHub OAuth；登录后自动切换为 `Settings`（进入后台）与 `Exit`（退出清除本地登录），与 HomePage 一致。
- **一键复制媒体链接**：使用 `document.baseURI` 解析相对路径，部署在 `https://user.github.io/Gallery/` 这类子路径下也能复制出正确地址。
- **安全输出**：配置、相册名、文件名写入 HTML 前统一转义；URL 中相册名和文件名逐段百分号编码；页面文件名只使用安全字符，重名 / 含特殊字符的相册自动改用稳定哈希命名。
- **全部使用新版在线字体（后台可配）**：`header` 网站主标题、`cards` 相册卡片、`global` 全局正文、`footer` 页脚四个区域全部使用新版在线/自定义字体，每个区域独立配置中文/主字体 `fontA` + 英文/数字 `fontB`。默认组合为 **Noto Sans SC + Orbitron**；内置 5 个中文字体 / 7 个英文数字 Google Fonts 预设（Noto Sans SC、Orbitron、Inter、Roboto、JetBrains Mono 等），也支持已安装自定义字体名、Google Fonts CSS 链接、`.ttf/.woff/.woff2/.otf` 直链。后台实时预览；构建时把最终 font-family 栈、Google Fonts `<link>`、字体文件 `@font-face` 静态写入每个页面，访客无需 JS 拉字体配置。旧版内置 Brand 字体、专用字体开关和 `title-font/footer-font/global-font` 字段已彻底废弃并忽略。
- **纯静态托管**：输出只有 HTML / CSS / JS / 字体 / 媒体 / 缩略图，可部署到 GitHub Pages、Netlify、Vercel、对象存储或任意静态服务器。
- **站内管理后台（可选，`/admin/`）**：参考 HomePage 的 GitHub OAuth Worker 方案，管理员在画廊自己的网页登录后可直接上传图片/视频、删除媒体、修改标题/页脚/版权/字体/相册封面并发布。上传通过 GitHub Git Data API 提交到配置的内容分支，自动触发部署；本仓库直接提交到 `main`，不需要到 GitHub 网页上操作。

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
  "footer": "IMAGE.GW124.COM",
  "footer-link": "https://image.gw124.com",
  "favicon": "./assets/favicon.svg",
  "start-date": "2025-10-01",
  "fonts": {
    "header": { "fontA": "Noto Sans SC", "fontB": "Orbitron" },
    "cards": { "fontA": "Noto Sans SC", "fontB": "Orbitron" },
    "global": { "fontA": "Noto Sans SC", "fontB": "Orbitron" },
    "footer": { "fontA": "Noto Sans SC", "fontB": "Orbitron" }
  },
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
| `favicon` | string | 浏览器标签页图标链接：`http(s)`、`//` 协议相对地址或站内相对路径；拒绝 `javascript:` / `data:` / `ftp:`、带账号密码的 URL、空白/引号/尖括号/反引号/反斜杠和超长值。留空、缺失或非法时回退内置 `./assets/favicon.svg` | `./assets/favicon.svg` |
| `guest-upload` | object | 免登录上传相册表：键为实际相册文件夹名，值为 `""`（开放且无需密码）或 `pbkdf2-sha256$迭代次数$盐$哈希` 验证串。只能由后台生成；非法/未知条目被生成器忽略且不会当成无密码开放。相册重命名时后台自动迁移键名 | `{}`（全部关闭） |
| `start-date` | string / 数字 | 版权起始年份，支持 `YYYY`、`YYYY-MM-DD`、`YYYY/MM/DD`、`YYYY.MM.DD`；旧 `start-year` 已移除，读取时忽略并在后台保存时清理 | 空（仅当前年份） |
| `album-order` | string[] | 手动相册顺序，元素为相册文件夹名（如 `["Video","Animation","01-精选"]`）；列出的按数组顺序排前，未列出的新相册按默认规则排最后；忽略非法/重复项。旧试验性 `album-sort` 字段已废弃并在后台保存时清理 | `[]`（回退默认顺序） |
| `fonts` | object | 新版在线字体四区域设置：`header` / `cards` / `global` / `footer`，每项 `{fontA, fontB}`；始终使用 `fontB` 英文/数字优先 + `fontA` 中文/主字体 + 系统中文字体回退。旧 `useDedicated` 与 `title-font/footer-font/global-font` 已废弃并被忽略 | 四区域均为 Noto Sans SC + Orbitron |
| `galleries` | object | 相册封面配置，键为完整文件夹名 | `{}` |
| `footer-social` | object | HomePage 风格页脚第二行：`{"secondLineEnabled": true, "links": [{"name","url","icon","enabled"}]}`，最多 50 条；未设置时使用内置默认社交链接，`links: []` 则不显示公开链接 | 默认启用 + HomePage 四个社交链接 |

说明：

- 字体、页脚、版权年份在构建时计算并写入 HTML；`config.json` 不再复制到输出目录，也不建议放进任何机密（将来即使加入上传配置，密钥也不要写在会被提交到仓库的文件里）。
- 旧版 `title-font/footer-font/global-font` 与 `useDedicated` 已彻底移除：生成器不再读取这些字段，后台保存时会从 `config.json` 清理，内置 `assets/fonts/brand.ttf` 已从仓库和构建输出删除。
- 在线字体 `fonts`：预设名大小写不敏感规范化；`fontB` 英文/数字放在字体栈最前，随后 `fontA`，最后回退 PingFang SC / Microsoft YaHei 等系统字体。自定义已安装字体名只允许字母数字中文与空格 `_.-`；URL 只允许 `fonts.googleapis.com/css` 或扩展名为 `.ttf/.woff/.woff2/.otf` 的直链，拒绝引号、分号、大括号、空白、`< >`、反斜杠等注入字符；非法值生成器忽略并回退，后台保存会整体拒绝并提示。Google Fonts 与远程字体文件由访客浏览器加载；默认四区域为 Noto Sans SC + Orbitron，因此正常构建会包含这两个 Google Fonts 样式表链接，离线或被墙时仍由字体栈中的系统中文字体/通用无衬线自动回退。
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

#### 单分支自动发布（本仓库为 `gw124/Gallery`）

1. 仓库 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**，自定义域名 `image.gw124.com`。
2. 生成器代码、相册目录与 `config.json` 都在 `main`。向 `main` 提交后自动运行 `.github/workflows/Actions.yml`。
3. 流程：Checkout → 安装 Python 依赖 → Python/Node 回归测试 → `python build_gallery.py` → 验证 `build_output` → Upload Pages artifact → Deploy GitHub Pages。
4. 只有 CI 构建产物 `build_output` 对外托管；源仓库根目录的 `config.json`、脚本和测试不进入构建输出（后台只输出公开的 `admin/config.js`）。
5. 也可在 Actions 页手动 `workflow_dispatch` 补发。后台管理员每次上传/删除/保存设置会通过 Git Data API 合并为一次 `main` 提交并自动触发同一套构建部署。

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

后台代码已经实现。日常入口是前台 Footer 第二行的 `Login`（`/admin/?login=1`，自动发起 GitHub OAuth；登录后同一位置变为 `Settings` / `Exit`），也可以直接访问 `https://image.gw124.com/admin/`（本地构建为 `http://localhost:8000/admin/`），未登录时会自动跳转 GitHub 授权，不再显示单独的登录落地页。方案参考同作者的 [HomePage](https://github.com/GWen124/HomePage)：Cloudflare Worker 只负责 OAuth 换票、管理员白名单与续期，浏览器用管理员自己的 GitHub token 调 Git Data API；不引入 Vue/打包步骤，后台是原生 ES Modules 静态页面。

### 功能

- **GitHub 管理员登录**：从 Footer 第二行 `Login` 进入（直接打开 `/admin/` 也会自动开始授权，没有独立登录页）→ GitHub OAuth App → Cloudflare Worker `/callback` 用服务端 Client Secret 换 token → Worker 校验 `ADMIN_USERS` 白名单 → 回到 `/admin/` 后台。支持 refresh token 续期、退出清除本地登录；前端还会核对管理员用户名。已登录时前台 Footer 第二行显示 `Settings` 与 `Exit`，退出后恢复 `Login`；跨标签页通过 storage 事件同步。
- **顶栏返回首页**：后台顶栏右侧始终有带左箭头的「返回首页」按钮（未登录的配置提示页也可用），点击直接回到画廊首页；已登录时与管理员信息、退出登录并排，移动端自动换行。
- **全站草稿箱（参考 IconsHub）**：上传、相册重命名、媒体重命名/跨相册移动/删除，以及站点、字体、页脚、封面与手动排序设置全部先进入本地草稿，可逐项撤销；草稿约 180ms 防抖后自动暂存到浏览器 IndexedDB（按仓库/分支/登录账号隔离，支持上传 File/Blob，刷新或暂时断网不丢），但不会上云。点击底部「统一保存并发布」一次确认后，才用一个 Git 提交推送全部更改并触发 Actions；成功后清空本机草稿，失败则保留可重试。
- **上传图片 / 视频（逐文件记住目标相册）**：点击或拖拽多个文件，文件先加入上传草稿（每次最多 200 个、合计 ≤ 200MB）。上方相册下拉只决定“接下来添加的文件默认去哪个相册”；每个队列项会记住添加时的目标并持久化，可在该行单独改选任意相册，所以先加 A 再加 B 不会把 A 的文件一起带去 B。统一发布时后台按每个文件自己的目标通过 Git Data API 创建 blob → tree → commit；同名自动追加 `-2`、`-3`，不覆盖已有文件。
- **发布状态**：提交后页面轮询该提交触发的 Actions run，显示排队、构建部署中、已上线或失败；push 后自动触发 `main` 的发布流，通常 1–2 分钟。
- **画廊自定义设置**：编辑内容分支根目录 `config.json` 的网站标题、页脚名称/链接、网页标签图标（Favicon，带即时预览）、版权起始年份、相册手动顺序（拖拽或 ↑ / ↓ 调整）、四个区域的在线字体、每个相册的封面 URL / 相对路径，修改先进入草稿箱，统一发布时写入 `config.json` 并自动构建；`input` / `output` 与未知相册的旧封面保留。带校验：拒绝空标题、危险 URL 协议、CSS 注入字符、非法日期；旧字体字段保存时自动清理。
- **Footer 第二行设置（参考 HomePage）**：后台可开关第二行公开链接；每条可改名称、URL、xicon 图标（224 个图标弹窗，可按 `github`、`邮箱`、`音乐`、`rocket` 等中英文搜索），可显示/隐藏、上移/下移、删除、添加（最多 50 条），草稿操作与 HomePage 的 Footer 设置一致。修改先进入草稿箱，统一发布时写入 `config.json` 的 `footer-social`，前台所有页面页脚同步更新。
- **字体设置（参考 HomePage）**：后台四个字体区域卡片（网站主标题 / 相册卡片 / 全局正文 / 页脚）全部使用新版在线/自定义字体，每区有中文预设下拉、英文数字预设下拉、两个自定义输入框和即时预览；没有旧式专用字体开关或后备字段。默认 Noto Sans SC + Orbitron，可选预设或输入字体名/Google CSS/字体文件直链；后台会即时加载预设/直链到当前浏览器预览。修改先进入草稿箱，统一发布时写入 `config.json` 的 `fonts`（仅 `fontA`、`fontB`），构建时输出静态字体栈和所需资源。
- **内容管理 / 移动分类（参考 IconsHub）**：按相册展开已有文件，支持全选、重命名相册或单个媒体、标记删除、跨相册批量移动，全部只先记入草稿并可逐项撤销。移动时同名策略可选「追加名称移动（`_A`/`_B`/`_C`，默认）」「覆盖移动」「放弃同名移动」；覆盖与重命名目标在同一批中被占用时会在发布前整体校验并明确报错。相册重命名会整体移动该相册全部媒体，并同步迁移 `config.json` 的相册键、封面路径与手动排序；媒体重命名/移动保留原内容与扩展名，引用旧路径的封面同步更新。发布时复用已有 blob SHA（不下载/不重新上传大图），一次 Git 树提交完成全部内容更改。
- **媒体命名整理记录**：已将相册内 224 个机器生成的无序文件名（UUID、长哈希与明显的随机商品/素材 ID）统一改为 `<相册前缀>-三位序号.扩展名`，例如 `Animation/Animation-001.jpeg`、`CineGallery/CineGallery-033.jpeg`、`Vertical Background/Vertical-Background-053.jpeg`；只改路径不改文件内容，`config.json` 中 9 个引用旧路径的相册封面同步迁移。原有可读名称（如 `goku.jpeg`、`楽_方.png`）、macOS/系统壁纸文件名、已编号视频与新增的 `Video/Earth Banner.mp4` 保留。
- **免登录上传（访客上传，参考 IconsHub 的后台草稿交互）**：在「站点设置 → 免登录上传」可逐个相册开启或关闭，并设置可选访问密码；留空=不设置密码，开启的相册任何人都能通过公开 Upload 页上传。密码最少 1 位即可（单个数字/字符也允许，最长 128 位），设置后必须输入正确密码。密码只在浏览器用 Web Crypto **PBKDF2-HMAC-SHA256（120000 次、随机 16 字节盐）** 计算，`config.json` 的 `guest-upload` 只保存验证串或空字符串，绝不保存明文。开启后所有页面 Footer 第二行出现 `Upload`，对应相册页出现「上传到此相册」按钮，公开页为 `/guest-upload/`（支持多选、拖拽、逐文件状态）。客户端不持有 GitHub 凭据：上传经 Cloudflare Worker `/guest-upload`，用服务端 Secret `GALLERY_GUEST_UPLOAD_TOKEN`（Fine-grained PAT，仅本仓库 Contents: Read and write）创建 blob/tree/commit，同名自动 `-2`、`-3` 并触发部署。访客仅允许栅格图片与常见视频（**拒绝 SVG/网页/脚本**），默认单文件 ≤25MB、每批10个；Worker 尽力做密码失败限流（10分钟8次）与按 IP 的每小时上传配额。该密码只保护访客上传入口，不等于 GitHub 账号安全；无密码为公开可写，请自行评估滥用风险。
- **内容管理边界**：`assets`、`themes`、`admin`、`tests`、`cloudflare-worker`、`guest-upload` 是程序/资源保留目录，后台内容管理与生成器都不会把它们识别为相册，也不能用这些名称新建或重命名相册；新增内置 favicon 不会误入相册列表。
- **配额与边界**：管理员单图 ≤ 50MB、单视频 ≤ 95MB、每次保存最多 200 个文件且合计 ≤ 200MB；访客单文件默认 ≤ 25MB、每批最多 30 个（受 Worker 每小时配额限制）；仅接受生成器支持的媒体扩展名，清理文件名/相册名中的路径分隔符、隐藏目录、保留名。原图仍进入公开 Git 历史，大视频长期建议对象存储。

### 一次性配置（必须完成才能登录）

1. 按 [`cloudflare-worker/gallery-oauth/README.md`](cloudflare-worker/gallery-oauth/README.md) 创建一个 **Gallery 专用 GitHub OAuth App**：Homepage URL `https://image.gw124.com/`，Authorization callback URL `https://image.gw124.com/admin/`。记下 Client ID，生成 Client Secret（只存 Cloudflare）。
2. 部署 Worker：`cloudflare-worker/gallery-oauth` 下的 `index.js` / `wrangler.toml` 已就绪；`GITHUB_CLIENT_SECRET` 用 `wrangler secret put ...`，普通变量 `GITHUB_CLIENT_ID`、`ALLOWED_ORIGINS=https://image.gw124.com,http://localhost:8000`、`ADMIN_USERS=GWen124`。当前活跃 Worker 为 `https://githb-gallery.gwen.workers.dev`（`/health` 正常，已配置 GitHub OAuth 凭据）；切换正式域名后，它的 `ALLOWED_ORIGINS` 必须包含 `https://image.gw124.com`，对应 GitHub OAuth App 的回调地址也必须改为 `https://image.gw124.com/admin/`。
3. 在 Gallery 仓库 **Settings → Secrets and variables → Actions → Variables** 配置公开值：`GALLERY_ADMIN_CLIENT_ID`（Gallery OAuth App 的 Client ID）、`GALLERY_ADMIN_WORKER_URL=https://githb-gallery.gwen.workers.dev`、`GALLERY_ADMIN_REDIRECT_URI=https://image.gw124.com/admin/`、`GALLERY_ADMIN_USERS=GWen124,SuiYue124,9708281,gw124`、`GALLERY_CONTENT_BRANCH=main`。其中 `GALLERY_ADMIN_WORKER_URL`、`GALLERY_ADMIN_REDIRECT_URI=https://image.gw124.com/admin/`、`GALLERY_ADMIN_USERS`、`GALLERY_CONTENT_BRANCH` 已设置；还需补上公开的 `GALLERY_ADMIN_CLIENT_ID`（与 Worker 的 `GITHUB_CLIENT_ID` 配对），并确认 Worker 的 `ALLOWED_ORIGINS` 与 OAuth App 回调均已切到 `.com`。
4. 向 `main` 推一次提交，或在 Actions 页手动运行 **Gallery checks and GitHub Pages deploy**。构建把公开配置注入 `admin/config.js`，Footer 的 `Login` 即可用。

> 安全：OAuth scope 为 `public_repo read:user`，允许该管理员 token 读写其账号下所有公开仓库；token 按 HomePage 同款模式存于管理员浏览器 `localStorage`（键 `gallery_admin_github_auth_v1`），退出时清除。Worker 不保存媒体、不持有写入 token。不要引入不可信第三方脚本，不要在不可信设备登录。OAuth 首次会短暂跳转 GitHub 授权页同意一次，回到画廊后台后上传/设置/发布全部在站内完成，无需到 GitHub 做任何文件操作。
> Fork 用户需配置自己的 OAuth App / Worker / Variables；未配置时后台自动禁用，不影响前台。部署与变量说明见 [OAuth Worker 文档](cloudflare-worker/gallery-oauth/README.md)。

## 🛠️ 开发

```bash
python build_gallery.py                    # 构建（本地默认后台未启用；可用环境变量配置公开 OAuth 参数）
python -m unittest discover -s tests -v    # 46 个 Python 回归测试
node --test tests/admin/*.test.mjs         # 48 个后台 JS 单元测试（Git Data API / 草稿批处理 / 重命名 / 移动 / 免登录上传与 Worker 校验 / 手动排序 / Favicon / 设置 / Footer / 字体）
node --check themes/simple/enhancements.js # 可选：校验前台脚本语法
node --check admin/admin.mjs               # 可选：校验后台脚本语法
```

- 生成器：`build_gallery.py`
- 主题：`themes/simple/style.css`、`themes/simple/enhancements.js`
- 站内后台：`admin/index.html`、`admin/admin.mjs`、`admin/lib/github.mjs`（Git Data API / 媒体路径）、`admin/lib/settings.mjs`（自定义设置校验）、`admin/lib/footer-settings.mjs`（Footer 链接校验 / 默认值 / 图标搜索）、`admin/lib/font-settings.mjs`（HomePage 同源字体预设/校验/字体栈/预览加载）、`admin/lib/media-batch.mjs`（IconsHub 同源草稿批处理：重命名/移动同名策略/删除统一计划）、`admin/lib/draft-store.mjs`（IndexedDB 本机草稿持久化）、`admin/lib/guest-upload-settings.mjs`（免登录上传配置/PBKDF2 密码哈希）、`guest-upload/`（公开免登录上传页，配置构建时注入）；`admin/config.js` 只由构建生成，不在源码里保存真实配置。
- 网页标签图标：`assets/favicon.svg`（内置蓝色画廊图标，可作为默认 favicon 或替换为外部图片链接）。
- 页脚图标：`assets/icons/footer-icons.json`（HomePage 同源 @vicons/fa 224 个图标 + 220 组中文别名，CC BY 4.0；生成器内联到前台 HTML，后台弹窗读取同一份 JSON）。
- OAuth Worker：`cloudflare-worker/gallery-oauth/index.js`、`wrangler.toml`、`README.md`
- 测试：`tests/test_build_gallery.py`（版权年份、转义与 URL 编码、碰撞、空画廊、缩略图、失败传播、输出目录保护、分页标记、后台配置注入、HomePage 风格 Footer、在线默认字体/预设链接/自定义字体文件 @font-face/注入防护/废弃旧字体字段清理/相册手动排序/自定义 favicon 链接与安全回退/每页6项一屏分页等）；`tests/admin/*.test.mjs`（媒体类型/大小、路径清理、Git Data API 提交与重试、设置校验、Footer 校验/默认值/排序字段、224 图标库安全检查、字体预设/值校验/字体栈/FNV 命名/保存合并、媒体草稿重命名/移动同名策略/覆盖/批量发布计划、免登录上传 PBKDF2 哈希与 Worker 验证互通/文件白名单/令牌不下发/鉴权拒绝等）。

## ❓ 常见问题

**构建后网页没有更新？** 在 Actions 查看 `main` 推送触发的 **Gallery checks and GitHub Pages deploy** 是否成功；后台提交也可在仓库 Actions 中查看同一工作流。浏览器 / CDN 可能有缓存，稍等或强刷；跨年后版权年份需要重新构建。

**可以只给部分相册加序号吗？** 可以。有序号的在前按数值排序，无序号的在后按显示名排序。序号可以跳号。

**为什么页面里的日期是构建当天？** 列表与详情页显示的日期取自文件 mtime。GitHub Actions 检出新副本时 mtime 会变成检出时间，因此 CI 部署后显示的是检出 / 构建时间而不是原始拍摄或上传时间；本地构建显示本地文件时间。需要保留真实日期时应以 EXIF、提交记录或单独元数据为准（当前版本未实现）。

**如何修改主题颜色 / 布局 / 字体？** 颜色与布局编辑 `themes/simple/style.css`；字体日常请在 `/admin/` 的字体设置里改（四个区域全部使用新版在线/自定义字体，默认 Noto Sans SC + Orbitron），保存后自动发布。`enhancements.js` 负责一屏一页分页（`PAGE_SIZE = 6`、`computePageLayout()` / CSS 变量 `--gallery-cols`、`--gallery-rows-active`）、复制链接以及按本地登录状态切换 Footer 第二行 `Login / Settings / Exit`，不会重写字体或页脚内容。 构建器会给 `style.css`、`enhancements.js`、后台 CSS/JS/ES Modules 加 `?v=<内容哈希>`，HTML 更新后浏览器与 Cloudflare 不会再继续加载旧版脚本。若要恢复整页纵向滚动，可去掉脚本添加的 `html.gallery-viewport-ready` 对应 CSS 覆盖层。

## 📄 许可证

项目代码采用 [LICENSE](LICENSE) 中的 **The Unlicense**（公有领域奉献）。此前 README 徽章写的是 MIT，与实际 LICENSE 文件不一致，已按仓库内许可证文本更正；如你本意是 MIT，请替换 LICENSE 文件并同步徽章。

内置字体 `assets/fonts/brand.ttf` 为第三方字体（字体内版权信息为 Astigmatic / Brian J. Bonislawsky），其授权条款未随仓库单独说明，再分发前请自行确认字体许可。

## 🙏 致谢

- 感谢 [Thumbsup](https://github.com/thumbsup/thumbsup) 项目的启发
- 感谢 Pillow、GitHub Pages 与开源社区
