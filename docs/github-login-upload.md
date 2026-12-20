# 站内后台：GitHub 登录上传图片/视频并发布（已实现）

入口：前台 Footer 第二行的 `Login`（`/admin/?login=1`，直接发起 GitHub OAuth；登录后该位置变为 `Settings` 与 `Exit`），也可直接打开 `https://image.gw124.com/admin/`——未登录时会自动跳转 GitHub 授权，不再显示独立登录落地页。管理员在**画廊自己的网页**授权、选相册、拖拽图片/视频、修改设置、重命名、删除媒体、点击发布；不需要打开 GitHub 网页、不需要 PicList 或手动 commit。登录方案参考同作者的 [HomePage](https://github.com/GWen124/HomePage)。

> 当前上线状态：后台静态页、OAuth Worker、发布链代码已完成并部署到 `main`。当前活跃 Worker 是 `https://githb-gallery.gwen.workers.dev`（已配置 GitHub OAuth 凭据；迁移前仅允许 `image.gw124.top` 并登记 `.top` 回调）。正式域名切到 `image.gw124.com` 时需同步修改 Worker `ALLOWED_ORIGINS`、OAuth App 回调地址、仓库 Variable `GALLERY_ADMIN_REDIRECT_URI` 与 `GALLERY_ADMIN_CLIENT_ID`，再重新发布生产站点。步骤见 [cloudflare-worker/gallery-oauth/README.md](../cloudflare-worker/gallery-oauth/README.md)。

## 0. Footer 第二行登录入口（与 HomePage 一致）

- 构建器在每个页面 Footer 第二行输出 `data-footer-auth="login|settings|logout"` 三个操作：`Login` 默认可见；`Settings`（链接 `/admin/`）与 `Exit`（按钮）默认带 `hidden`。只要配置了 Worker URL 或 Client ID 就显示管理入口；两者都缺失的干净模板/Fork 不显示。
- OAuth 完整配置（Client ID + Worker URL）时，`Login` 的 href 为 `/admin/?login=1`，浏览器加载后台后自动 `location.assign` 到 GitHub 授权页；`data-oauth-ready="0"`（例如当前线上只配置了 Worker URL、还缺 Client ID）时只显示 Login 指向 `/admin/`，后台给出待配置提示，不会死循环跳转。
- `enhancements.js` 读取 localStorage 的 `gallery_admin_github_auth_v1`：存在 `accessToken + user.login` 时隐藏 Login、显示 Settings/Exit；点击 Exit 经确认后删除本地凭据并恢复 Login，其它标签页通过 `storage` 事件同步。这里只切换显示，token 校验/续期/退出由 `/admin/` 处理。
- 即使后台把 Footer 第二行公开社交链接关闭，管理入口仍然显示；未配置登录时若公开链接也关闭则不渲染空导航。当前线上已部署新逻辑：第二行显示 Github/Blog/Email/Telegram/Login；设置 `GALLERY_ADMIN_CLIENT_ID` 并配置 Worker 密钥后，点击 Login 即可走完整 GitHub 登录并变为 Settings/Exit。

## 1. 组成

```text
浏览器 /admin/ (main 构建出的静态页面 admin/)
  │ 1. GitHub OAuth 授权（public_repo read:user）
  ▼
GitHub OAuth App ──code──▶ Cloudflare Worker gallery-oauth
                              ├─ /callback 用 Client Secret 换 access_token
                              ├─ /user 校验登录名 ∈ ADMIN_USERS
                              └─ /refresh 续期时再次校验白名单
  │ 2. Worker 把用户 token 返回给管理员浏览器（仅存本地 localStorage）
  ▼
浏览器用 token 调 GitHub Git Data API
  ├─ GET  ref/heads/main → commit → tree（读取现有相册与 config.json）
  ├─ POST blobs（每个文件 base64，支持大图/视频）
  ├─ POST trees（base_tree + 新增文件 / 删除项 sha:null）
  ├─ POST commits（一个父提交）
  └─ PATCH refs/heads/main（force:false；冲突自动基于新头重试）
  ▼
main push → Actions.yml 回归测试 → 构建正式画廊 → Pages 上线
  ▼
/admin/ 轮询该 commit 的 Actions run，显示排队 / 构建部署中 / 已上线 / 失败
```

Worker 源码：`cloudflare-worker/gallery-oauth/index.js`（与 HomePage 同样的 `/health`、`/callback`、`/refresh`，仅做 OAuth 换票、白名单、续期）。它不保存媒体，不持有仓库写入 token。前端：`admin/index.html`、`admin/admin.mjs`、`admin/lib/github.mjs`、`admin/lib/settings.mjs`。

## 2. 上传流程与规则

- 可选已有相册或输入新相册名（支持 `03-旅行照片` 这种排序前缀）；文件可点击选择或拖拽。
- 前端校验扩展名（与生成器一致：JPG/JPEG/PNG/GIF/BMP/WebP/TIFF/SVG、MP4/AVI/MOV/WMV/FLV/WebM/MKV/M4V）、单文件大小、批次数量/总量。
- 文件名清理：去目录、控制字符与 `:*?"<>|` 等替换为 `_`、去前导点、扩展名小写；同名（忽略大小写）自动追加 `-2`、`-3`，绝不覆盖。
- 相册名清理：仅允许安全的顶层目录名，不允许 `.`、`..`、隐藏目录、`_` 开头保留名、路径分隔符；不能写 `main` 或仓库其它路径。
- 单图 ≤ 50MB、单视频 ≤ 95MB（GitHub 单文件硬上限 100MB，留出 JSON/base64 余量）、每批 ≤ 20 个文件且合计 ≤ 200MB。
- 一次上传/一次设置保存/一次删除各自形成**一个 commit**（多文件批处理）。并发提交导致引用更新 422/409 时自动重读分支头重试最多 4 次。
- 新文件路径 `main/<相册>/<文件名>`；相册与媒体原样进入 Git，生成器构建时再生成 WebP 缩略图。大视频不转码、不剥离 EXIF。

## 3. 站内自定义设置（写入 `config.json`）

| 后台字段 | config.json | 校验 |
| --- | --- | --- |
| 网站标题 | `title` | 必填 ≤120 字符 |
| 页脚名称 | `footer` | 必填 ≤120 字符 |
| 页脚链接 | `footer-link` | `http(s)` / `mailto` / `/` 或 `#` 相对地址；拒绝 javascript:/data:/带账号密码 |
| 网页标签图标 | `favicon` | 浏览器标签页图标链接；`http(s)`、`//` 协议相对或站内相对路径，后台有即时预览；`javascript:` / `data:` / `ftp:` 等危险协议或非法字符拒绝；留空/非法回退内置 `./assets/favicon.svg` |
| 版权起始日期 | `start-date` | 空或 `YYYY-MM-DD`、`YYYY/MM/DD`、`YYYY.MM.DD`、`YYYY`，校验真实日期 |
| 版权起始年份（备选） | `start-year` | 空或 1–4 位合法年份，保存为数字；日期有效时生成器优先用日期 |
| 旧式专用字体 | `title-font` / `footer-font` / `global-font` | `brand`、空或安全 CSS font-family 字符（字母数字、引号、逗号、括号、空格、`-_.`）；拒绝分号/大括号/冒号等注入。作为各区域「使用专用字体」时的后备 |
| 在线字体四区域 | `fonts.header/cards/global/footer` | 每区 `{fontA,fontB,useDedicated}`；fontA 中文/主字体、fontB 英文数字优先；预设名规范化，自定义名只允许字母数字中文与空格 `_.-`，链接只允许 Google Fonts CSS 或 ttf/woff/woff2/otf 直链，整组非法值拒绝保存 |
| 每个相册封面 | `galleries.<完整相册名>.cover` | 空=删除覆盖用自动缩略图；允许 http(s)、协议相对 URL（含旧配置里的空格）、相对输出目录路径；拒绝 javascript:/data: 等 |
| Footer 第二行开关 | `footer-social.secondLineEnabled` | 布尔值；关闭只隐藏公开社交链接，配置了登录时页脚仍保留 `Login` 入口 |
| Footer 第二行链接 | `footer-social.links[]` | 与 HomePage `FooterSettings` 相同结构 `{name,url,icon,enabled}`，最多 50 条；名称必填 ≤100，URL 只允许 http(s)/mailto 且不允许内嵌账号密码，图标名 ≤100 从 224 个 xicon 中选择，enabled 布尔。缺失 `footer-social` 时使用 HomePage 默认四条（Github/Blog/Email/Telegram），`links: []` 不显示公开链接 |

保存会保留 `input` / `output` 以及未知相册的其它配置键；清空封面只删该条 cover，若该相册无其它键则移除条目。只有内容真的变化才提交。保存后自动触发同一发布流，因此标题/字体/封面等自定义设置对所有访客一致生效，无需改 `main`。

### 字体设置参考 HomePage（FontRegionEditor / fontSettings.ts）

- Gallery 实际有四个字体区域：`header` 顶部大标题 `.header h1`；`cards` 相册/媒体卡片标题与计数 `.album-title/.album-count`；`global` 全局正文 `body`；`footer` Footer 两行。HomePage 的左上角 brand 栏与副标题在 Gallery 中没有对应元素，不强行添加。
- 每个区域独立 `{fontA, fontB, useDedicated}`：`useDedicated=true` 时改用旧式专用字体（header→title-font；cards/global→global-font；footer→footer-font）；关闭后使用在线/自定义字体。`fontB` 英文数字放字体栈最前，`fontA` 中文/主字体随后，最后固定回退 `"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, -apple-system, BlinkMacSystemFont, sans-serif`，因此 Orbitron 只覆盖 Latin/数字、中文自动用 Noto Sans SC。
- 预设与 HomePage 一致：中文 5 项 Noto Sans SC / ZCOOL QingKe HuangYou / Ma Shan Zheng / LXGW WenKai TC / 系统默认；英文数字 7 项 Orbitron / Inter / Roboto / JetBrains Mono / Montserrat / Poppins / 跟随中文或系统。预设名大小写不敏感并规范化。
- 还支持：已安装的自定义字体名（如 `微软雅黑`、`Georgia`）、完整 `https://fonts.googleapis.com/css...` 链接、以 `.ttf/.woff/.woff2/.otf` 结尾的字体文件直链。直链运行时名与 HomePage 同一 FNV-1a base36 规则：`<region>-font-<a|b>-<hash>`。危险协议、非字体/非 Google CSS 链接、引号/分号/大括号/反斜杠/尖括号/空白等注入字符一律拒绝。
- 后台每个区域是一张卡片：标题与用途说明、`使用专用字体（不采用自定义在线字体）` 开关、中文字体预设下拉、英文数字预设下拉、两个可编辑输入框、即时预览文本。开关勾选时下拉与输入禁用；改下拉会同步输入框；关闭专用字体后预览按当前字体栈即时加载预设 CSS / 自定义 Google CSS / FontFace 直链并切换预览 fontFamily。后台预览只影响当前管理员浏览器，未保存不会改变线上。
- 发布时 Python 构建器把最终四区域栈静态写入每个页面 `<style>` 的 `--title-font / --cards-font / --global-font / --footer-font`；启用的预设/Google CSS 去重后输出 `<link rel="stylesheet">`；字体文件直链输出按扩展名标注 format 的 `@font-face`（font-display: swap）。访客无需 JS 读取配置；离线或被墙时回退系统字体。默认四区域全专用字体，无任何外部字体请求，旧配置外观保持不变。
- 旧式三个专用字体输入框保留并更名“旧式后备”，改它们会即时刷新采用专用字体区域的预览。

### Footer 参考 HomePage 的视觉与后台交互

- 前台每个页面底部由构建器输出 HomePage 风格两行：第一行 `Copyright © 年份 网站名 • Powered by Wen`（站点/作者链接半粗、居中下划线动画、细线渐变分割）；第二行是启用的公开社交链接，每项带 18px xicon 图标与名称，移动端缩小为 16/14px 并允许换行。`footer` / `footer-link` 继续作为第一行网站名与链接，`footer-social` 只管第二行。
- 图标来自同作者的 HomePage `src/utils/xicons.ts` 列表，使用 `@vicons/fa` 0.13.0 的 224 个 Font Awesome SVG（CC BY 4.0）；生成物 `assets/icons/footer-icons.json` 同时包含 220 组中文搜索别名。Python 构建器只读取这份受信任数据并内联 SVG，未知图标回退 `Link`，不把配置原串写进 SVG。后台 `/admin/` 在浏览器读取同一份 JSON。
- 后台 Footer 设置：网站文本/链接沿用现有输入框；第二行有显示开关与链接管理器，每条支持名称、URL、图标按钮、显示/隐藏、上移/下移、删除，底部「添加链接（n/50）」；图标按钮打开弹窗，可搜索英文名或中文别名（如 `github`、`邮箱`、`音乐`、`rocket`），224 个图标实时预览并可点选。草稿修改未保存前不会影响线上，点击「保存设置并发布」才随 `config.json` 一次提交发布。
- 配置了后台 OAuth 时，前台页脚第二行末尾出现 `Login` 入口指向 `/admin/`；未配置登录的模板/Fork 不显示该入口。

## 4. 媒体管理

按相册展开文件列表（经 Git tree 读取当前内容分支），显示类型/名称/大小，可勾选删除并确认。删除只接受树中确有且属受支持媒体的路径，用 Git tree `sha:null` 一次提交全部删除；生成器每次从内容目录干净重建，所以旧媒体、旧缩略图与旧页面会消失（Git 历史仍可恢复）。

## 5. 登录与安全模型（与 HomePage 一致的部分与差异）

- OAuth App 申请 scope：`public_repo read:user`。`public_repo` 能读写管理员账号下的**所有公开仓库**，不只 Gallery；这是经典 OAuth App 的权限边界，请只在可信设备登录，不要引入第三方脚本。若 Gallery 改为私有仓库需要更大的 `repo` scope，不推荐。
- Worker 持有 `GITHUB_CLIENT_ID`（普通变量）与 `GITHUB_CLIENT_SECRET`（Secret）；只允许 `ADMIN_USERS` 白名单中的 GitHub 用户名。前端 `GALLERY_ADMIN_USERS` 只用于显示/二次核对，真正拒绝在 Worker。
- 与 HomePage 相同，Worker 将 GitHub token 返回管理员浏览器，保存在 `localStorage` 键 `gallery_admin_github_auth_v1`；支持 expiring token 的 refresh_token 续期；退出清除。页面没有任何第三方脚本，所有文件名/错误都用 `textContent` 渲染而非 innerHTML。
- 构建时仅把公开的 Client ID、Worker URL、回调地址、管理员名、仓库/分支名写入 `admin/config.js`；`GITHUB_CLIENT_SECRET`、PAT、token 永不进入构建产物或仓库。`admin/lib/github.mjs` 会转义 payload 中的 `< > &` 与行分隔符。
- OAuth `state` 随机生成存 sessionStorage，回调严格比对并清理 URL；redirect_uri 必须与 OAuth App 回调完全一致。
- 单管理员方案：没有注册、游客上传、多用户、审核。任何能使用该管理员浏览器的恶意扩展/脚本都可能读取 localStorage token，这是浏览器持有 token 方案的固有限制。
- GitHub 要求首次点击登录时短暂到 `github.com/login/oauth/authorize` 同意一次授权，然后自动回到 `/admin/`；之后全部操作都在站内页面，不需要去 GitHub 网站上传或设置。

## 6. 容量与长期建议

- Git 永久保存历史二进制，仓库此前已有约 168MB 相册；大视频（当前 7 个约 80MB）与大量上传会让 clone、Actions checkout 和 Pages artifact 持续变大。
- GitHub Pages 建议站点 ≤1GB、月带宽约 100GB（软限制）；单文件 GitHub 硬上限 100MB。GitHub API 有限流（认证后 5000 次/小时）。
- 若上传量大，建议把原图/视频放 Cloudflare R2 等对象存储 + CDN，后台经 Worker 上传；Git 只保存压缩后的展示图或元数据。当前实现已按 Git Data API/blob 支持大文件，但并未改变 Git 仓库容量本质。
- 需要真正私密（不公开）的媒体时应使用私有仓库或私有对象存储；当前 相册保存在公开内容分支（本仓库为 `main`），不是隐私存储。

## 6.1 内容管理：全选、重命名与删除

- 内容管理标签页一次显示全部相册；「全选全部媒体」可跨相册勾选/取消全部媒体，部分选中时显示半选状态和 `已选 N / 总数 项`，删除按钮同步更新数量。
- 每个相册右侧「重命名相册」与每个媒体右侧「重命名」通过一个 Git Data API 提交完成：相册改名使用已有 blob SHA 在同一棵树中把旧目录全部文件移到新目录并删除旧路径，不重新上传媒体；同时迁移 `config.json` 的 galleries 键、引用旧路径的封面 URL（含 percent-encoded 写法）和 `album-order`。
- 单个媒体改名只允许修改文件名主体并保留扩展名，拒绝覆盖同相册已有文件、路径穿越和不支持格式；引用该完整路径的封面同步迁移。
- 相册旧页面链接在改名后会失效；所有重命名与删除都会写入 Git 历史并自动触发部署。

## 7. 测试

- Python 29 个：后台文件复制/配置注入/密钥不泄露、HomePage 风格 Footer 渲染；新增字体测试：缺失 fonts 保持旧 brand 四区域、四区域在线预设生成去重 Google links 与英文前置字体栈、专用/已安装字体名/Google CSS/woff2/ttf 混合输出 @font-face、查询串 & 不被实体污染、非法值与 CSS 注入忽略、旧式专用字体与 cards 默认继承等。
- Node `node --test tests/admin/*.test.mjs` 28 个：媒体/Git Data API/布局16项、Footer 7项不变；新增字体5项：预设清单与 HomePage 一致/默认专用字体、字体值识别、非法值整体拒绝、字体栈与 FNV 命名/Google family 解析、config.fonts 读取保存与旧字段保留。
- 无头 Chrome（本地 http.server + 注入模拟 GitHub API）：真实加载 admin ES Modules，验证登录恢复、列表、保存设置、真实 File 上传（字节一致）、删除；Footer 编辑器实测默认四行/四个真实 SVG 图标→隐藏 Email→Telegram 上移→删除 Blog→新增 Mastodon→打开弹窗（224个图标，中文“邮箱”命中 Envelope/At，`rocket` 命中 Rocket）→选图标→保存后 `footer-social` 为 Github/Telegram/Email(hidden)/Mastodon(Rocket)，发布状态已上线，无 console error。另用无头 Chrome 截图检查 1280px 桌面与 390px 手机两行 Footer 布局正常。
- 字体后台无头 Chrome 实测：初始四个字体区域均勾选专用、控件禁用、预览 Brand；关闭 header 专用→预览 Orbitron/Noto Sans SC 并动态加两条 Google link；选预设 Ma Shan Zheng + JetBrains Mono→输入框同步、英文前置；cards 填微软雅黑+Georgia→正确栈；global 填自定义 Google CSS + Roboto→两资源加载、预览 Roboto 在前；改旧式 footer-font 为 Georgia,serif→专用 footer 预览即时更新；保存得到 config.fonts 四区域实际值与旧字段，发布状态已上线，无 console error。
- 线上 Worker：`GET /health` 200，Origin `https://image.gw124.com` 的 CORS 允许；未配 OAuth 密钥时 `/callback` 返回明确的 500 配置提示（预期，待完成一次性 OAuth App 设置）。
