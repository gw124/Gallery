# 维护审查报告（基线：`master` @ `4499a4f`）

审查日期：2026-12-20（UTC）。以下行号均指修复前的 `build_gallery.py` / `themes/simple/enhancements.js`（基线 `master@4499a4f`，`main` 的旧代码相同），可用 `git show 4499a4f:build_gallery.py` 对照。

## 一、最终分支结构：只维护 `main` 代码，个人相册迁到 `albums`，发布时调用

仓库最初有 `master`（模板）与 `main`（自用相册）两个完整代码分支。作者最终确认的方向是：**不再维护两份代码，只保留并维护 `main`；把原 `main` 的个人相册移到新的 `albums` 纯内容分支；正式站点通过工作流“调用” `main` 的生成器来发布；`master` 删除。**

| 分支 | 角色 | 内容 | 触发 / 部署 |
|------|------|------|-------------|
| `main`（默认、唯一代码分支、模板） | 生成器代码 + 干净模板 | `build_gallery.py`、主题、测试、文档、`Actions.yml`、`publish-from-albums.yml`、根目录模板配置与 1 张 `Background` 示例图。**不含个人相册** | 推 `main` 运行模板测试/构建校验；作者原仓库 deploy 被 `if: github.repository != 'gw124/Gallery'` 跳过；Fork 仓库推自己的 `main` 正常部署模板站 |
| `albums`（作者自用纯内容分支） | 个人相册数据 + 触发文件 | 原 `main` 的 9 个相册目录、301 个媒体文件（约 168MB）与自用 `config.json`（含 9 个封面）原样保留；另有 `.github/workflows/publish-albums.yml` 作为触发器。**不含生成器 / 主题 / 测试源码** | 向 `albums` 推送 → 触发器 `uses: gw124/Gallery/.github/workflows/publish-from-albums.yml@main` → 调用 `main` 的可复用发布流 → 部署 `image.gw124.com` |
| `master` | 已废弃并删除 | 原模板提交已进入 `main` 的历史，不再保留第二份代码 | 无 |

### 调用发布链路

```text
albums 分支 push（上传/删除媒体或改自用 config.json）
  └─ albums:.github/workflows/publish-albums.yml  (只负责触发，调用 main)
       └─ uses publish-from-albums.yml@main        (可复用工作流，只在 main 维护)
            ├─ checkout main   → app/               代码永远取最新 main
            ├─ checkout albums → content/           相册与自用配置取内容分支
            ├─ 运行 main 的 18 个回归测试
            ├─ python app/build_gallery.py --config content/config.json
            │     generator 项目目录=app（主题/字体来自 main），输入/输出相对 content/config.json
            └─ Pages 部署 content/build_output → image.gw124.com
```

- 这是 **构建期调用**：`albums` 每次提交由 Actions 拉取内容并用 `main` 的生成器生成静态站。普通访客仍然只访问静态页面和媒体，不会每个访客去调用 GitHub API，因此没有匿名 API 60 次/小时限流问题。
- `albums` 上唯一需要保留的文件是小型触发工作流；生成器、测试、发布步骤的修改都只发生在 `main`，不会出现两份代码漂移。作者原仓库的 `Actions.yml` 只验证模板；正式画廊永远由 `albums` 触发生产发布流。
- 发布流带仓库守卫 `if: github.repository == 'gw124/Gallery'` 并检查至少生成 2 个 `album_*.html`，避免 Fork 或内容缺失时用单图模板覆盖正式站。
- `albums` 是公开的 Git 分支：相册隔离只是“不进默认模板 / 不进 main 工作树”，不是隐私或访问控制；需要真正私密应迁移到私有仓库或私有对象存储。
- 之后实现站内后台上传时，服务端只需向 `albums` 提交图片/元数据；push 自动走上述调用链，不需要改 `main` 代码或让所有者手工操作 GitHub。

## 二、代码缺陷与修复

| # | 级别 | 问题（修复前行为） | 位置 | 修复 |
|---|------|--------------------|------|------|
| 1 | 高（安全） | 配置标题、相册名、文件名直接拼进 HTML 属性 / 文本。实测相册名 `01-相册<img src=x onerror=alert(1)>` 在首页原样输出成可执行标签；文件名里的 `"` 可闭合属性。将来开放上传后就是存储型 XSS | 原 `build_gallery.py` 245-360、364-460、466-618；`enhancements.js` 101 用 `innerHTML` 拼配置 | 新增 `escape()` 统一转义所有文本 / 属性 / URL；移除运行时 `innerHTML` 页脚重写与配置读取；新增恶意名称回归测试 |
| 2 | 高（功能） | URL 编码不完整：只编码媒体文件名，相册名原样拼接。实测 `A#B/c%231.png`、`a#b` 之类的链接在 `#` 处被当成片段截断；`album_A#B.html` 同样打不开 | 原 205-214、301-306、409-411、486、736-747 | 相册名与文件名逐段 `quote(..., safe='')`；页面文件名只允许安全字符，含 `# ? % " < >` 等或重名的相册使用稳定哈希 `g-<sha1[:12]>`；普通名字保持旧链接兼容 |
| 3 | 高（功能） | `a b` 与 `a_b` 两个相册都生成 `album_a_b.html`，并行写同一文件，一个相册随机丢失；媒体页名称也可能含 `#`、引号、空格 | 原 302、411、736、747 | `_assign_page_names()` 预先统计忽略大小写的冲突，冲突者全部改用哈希 key；测试验证 4 个特殊相册得到 4 个不同且可解析的页面 |
| 4 | 高（数据安全） | `output` 配置没有保护，直接 `shutil.rmtree`。若误写 `"output": "./"` 或 `".."` 会把输入 / 源码甚至上级目录删掉；指向任意已有目录也会被清空 | 原 706-707 | `_validate_output_path()` 拒绝 output 等于或包含 input / 项目目录；已存在非空目录必须含 `.gallery-build.json` 标记或符合旧版画廊输出特征（`index.html+style.css+enhancements.js`），否则拒绝清空；先写标记再构建，半成品下次可被识别。测试覆盖 |
| 5 | 中（逻辑） | `start-year` 写成字符串（README 的 JSON 示例没限定类型）时 `start_year > current_year` 抛 `TypeError`，整个构建崩溃；与 JS 的宽松解析不一致 | 原 36、72-91 | `get_copyright_year()` 统一解析数字 / 数字字符串 / 合法日期格式，非法只告警；测试 8 组输入 |
| 6 | 中（逻辑） | 分页信息硬编码“显示 1-9 项，共 10 项”：只有 1 个相册时控件虽被 JS 隐藏、DOM 里仍是假数据；JS 失败 / 被禁用时会显示错误文案和无效按钮；专辑页同样写死 10 | 原 331、433、169-175 | 服务端不再输出假数据；分页控件默认 `hidden`、信息为空，JS 初始化成功后按真实数量显示并更新；无 JS 时完整列表 + 无无效控件；补 `[hidden]{display:none!important}`、`type="button"`、`aria-*` |
| 7 | 中（逻辑） | 复制链接用 `window.location.origin + '/' + mediaUrl`：部署在 `https://user.github.io/Gallery/` 等子路径时丢掉 `/Gallery/`，复制出的链接 404 | 原 555-560 | URL 放入按钮 `data-media-url`，JS 用 `new URL(raw, document.baseURI)` 解析；内联脚本移除，HTML 转义与 JS 注入面同时收敛 |
| 8 | 中（逻辑） | 字体 / 页脚 / 版权年份先在 Python 渲染一次，页面加载后 JS 又 `fetch('./config.json?'+Date.now())` 覆盖一次。两套逻辑已漂移：Python 默认 `Powered by gw124.com`，JS 改成 `gw124.top`；JS 回退默认写死 `GALLERY.GW124.TOP`，Fork / `file://` 下会把页脚改成原作者的品牌；每页额外请求并造成闪烁 | `enhancements.js` 27-159；原 `copy_theme_files` 643-646 把配置复制到公开产物 | 字体变量、页脚、版权全部只在构建期输出到 HTML；JS 只保留分页与复制；不再发布 `config.json`（输出里已确认不存在），降低未来配置项误泄风险 |
| 9 | 中（逻辑） | “增量构建 / 智能缓存”实际从不生效：`should_rebuild()` 用 `input_dir.rglob('*')`，默认 output 位于 input 内部，旧 `build_output` 里的文件永远在输出里找不到对应路径，函数恒为 `True`；反过来若 output 不在 input 内，它又不检测文件删除；复制里的“大小相同就跳过”因为每次都 rmtree 永不命中，且同大小不同内容会误判 | 原 203-208、648-689；工作流 40-51 行缓存 key 不含媒体文件 | 删除伪增量与死代码，明确每次干净完整重建；移出工作流的 `build_output` 缓存（保留 setup-python 的 pip 缓存）。回归测试验证删除旧图后旧产物消失 |
| 10 | 中（健壮性） | 复制线程 / 页面生成线程的异常只 `print`，构建仍以成功退出并部署缺图 / 缺页站点 | 原 227-238、756-766 | 收集所有 future 的失败，全部完成后抛 `RuntimeError`，进程非零退出；测试用 `copy2` 注入 `OSError` 验证 |
| 11 | 中（健壮性） | 没有任何相册时 `rmtree` 后直接 `return`，退出码 0 但输出目录为空、没有 `index.html`，到 CI 的 Verify 步骤才莫名失败；另外若任务数为 0，`ThreadPoolExecutor(max_workers=0)` 会 `ValueError` | 原 713-715、227、756 | 空画廊生成合法 `index.html`（带“暂无相册”提示、无分页控件）并正常复制主题；无任务时跳过线程池；测试覆盖 |
| 12 | 中（性能） | `requirements.txt` 声明了 Pillow 但代码完全没用；首页 / 相册网格直接加载原图。当前 7680×4320 的 PNG 每张卡片都要解码原图；`main` 上还有 80MB 视频与大量原图 | 原 278-290、406-407、`requirements.txt` | 真正使用 Pillow：为 JPEG/PNG/WebP/GIF/BMP/TIFF 生成最长边 800px 的 WebP（约 206KB 的 8K PNG 缩略图约 2KB），网格使用缩略图、详情仍原图；GIF 取首帧、SVG/视频占位、单张损坏回退原图并告警；Pillow 提升到 `>=9.1.0`。测试验证格式、尺寸、体积与回退 |
| 13 | 低（一致性 / 文档） | README 徽章称 MIT，实际 `LICENSE` 是 The Unlicense（GitHub API 也识别为 Unlicense）；宣称“增量构建、智能缓存、响应式图片、完整结构化数据(JSON-LD)”均无实现；`favicon.ico` 每页引用但仓库与线上都是 404；`.ogg` 的 MIME 分支永远不可达且多种视频容器被错误标成 `video/mp4`；媒体大小 `size // 1024` 对小文件显示 0 KB | README、原 252/371/473、496-509、533 | README 重写为与实现一致，许可证按仓库内文本更正为 Unlicense；移除不存在的 favicon 引用；补全 MIME 映射并说明浏览器兼容性；大小格式化为 B/KB/MB/GB；说明字体仅内置 `brand` 的 `@font-face` |
| 14 | 低（体验） | 数字开头的日期式相册被当排序序号（`2024-旅行记录` → 显示“旅行记录”、序号 2024；`2024-10-01 活动` → 显示“10-01 活动”）；README 先前说 `01 - 相册` 非法，但正则 `[-_.\s]+` 实际接受 | 原 115、README | 保留“任意数字前缀皆序号”的既有约定避免破坏排序，README 明确列出这个陷阱与替代命名；不再声称带空格分隔符非法 |

## 三、有意保留 / 未在本轮解决

| 项 | 说明 |
|----|------|
| 公开仓库的相册不能靠分支保密 | `main` 干净模板只避免 Fork / clone 默认拿到个人相册；`albums` 上的媒体仍是公开可读的 Git 对象。需要真正私密时应迁移到私有仓库或私有对象存储 |
| CI 中媒体日期是检出时间 | 日期来自 mtime，Actions 检出不保留原始时间；`main` 的许多图片也没有 EXIF 拍摄时间。已在 README FAQ 如实说明，未引入依赖完整 git 历史的日期推导 |
| 显式 `cover` 不走缩略图 | 自定义封面可能就是设计想要的任意远程图；`albums` 的自用 `config.json` 与 `main` 的模板 `config.json` 都配置了远程封面，其中部分仍指向线上大图 / 原图，所以这些首页封面不会自动变小。README 已提示，可改成小图或删掉对应 cover 以使用自动缩略图 |
| 原图和视频不压缩 / 不剥 EXIF | 这是“原样复制本地素材”的既有行为；面向不可信上传时必须在上传端重新编码，见上传设计文档 |
| 大文件与仓库历史膨胀 | `albums` 的约 168MB 媒体已在新分支中保留；GitHub Pages 与 Git 都不适合作为大视频 CDN，长期方案见上传设计文档的容量边界 |
| `brand.ttf` 授权 | 字体内部署名 Astigmatic / Brian J. Bonislawsky，仓库未附字体许可证；需所有者确认后再分发 |
| 客户端分页 | 后续按用户“一屏一页”要求升级为全视口 App Shell：脚本固定每页 6 项（桌面 3×2，手机/平板 2×3；早期自适应列×行已按用户要求改为固定 6），页眉/分页/Footer 一并固定在一屏内，详情图等比缩放；无 JS 仍降级为原纵向滚动完整列表 |
| 浏览器无法解码的容器 | AVI/WMV/FLV/MKV 等仍只能下载回退；没有引入 ffmpeg 转码依赖 |

## 四、验证

```text
# main 干净模板（默认分支，只含示例图）
$ python3 -m unittest discover -s tests -v
Ran 18 tests ... OK（新增 --config 指定独立内容目录的 CLI 测试）
$ python3 build_gallery.py
找到 1 个相册；生成 1 张 WebP 缩略图（7680×4320 PNG 206,434 B → WebP 2,138 B）
输出: index.html / album_Background.html / media_Background_0_3bf1c2c5.html / style.css / enhancements.js /
      assets/fonts/brand.ttf / Background/<原图> / _thumbs/<group>/<hash>.webp / .gallery-build.json
$ node --check themes/simple/enhancements.js   # 通过

# albums 纯内容 + main 生成器（与 Actions 相同的调用方式）
$ git worktree add --detach /tmp/gallery-main-prod main
$ python3 /tmp/gallery-main-prod/build_gallery.py --config <albums-checkout>/config.json
找到 9 个相册；301 个媒体文件；294 张栅格图片缩略图 294/294 成功（7 个视频用占位）
媒体复制 0.07s，缩略图 3.22s，总耗时约 3.41s；无警告、无错误
输出 182.24MB：首页 + 9 个相册页 + 301 个媒体详情页；缩略图共约 13.9MB
链接检查：2,146 个站内 href/src 全部可解析到实际文件，坏链接 0；页面文件名无 # < > 引号 空格
输出不含 config.json；config.json / 301 个媒体与迁移前旧 main@72362b7 逐项一致（git diff 为空）
albums 树只有 9 个相册目录 + 自用 config.json + .github/workflows/publish-albums.yml；
不含 build_gallery.py / requirements.txt / tests / themes / docs / README.md

# GitHub 远端实测（2026-12-20）
默认分支: main；远端仅 main（发布流验证于 0e1a118，其后仅追加文档提交）与 albums@df4902a；master 已删除
模板：main push run 50572874971 — 18 测试、模板构建成功，deploy=skipped（作者原仓库不部署模板）
生产：albums push run 50573192226 — build success（checkout main→app、albums→content、测试、构建、校验、上传全部成功），deploy success
生产手动补发：workflow_dispatch run 50573100781 — build + deploy success
线上校验：image.gw124.com Last-Modified 2026-12-20 03:00:47 GMT；9 个相册、计数与封面保持原样；config.json=404
运维备注：GitHub Pages 的 github-pages environment 原有 deployment branch policies 只有 main / master，
首次从 albums 触发时 deploy job 因分支策略被拒绝（build 成功、deploy 失败）；随后通过 API 给该 environment
添加 custom branch policy `albums` 后重跑成功。以后若改名内容分支，需要同步更新该 environment 策略。

# 可选的无头 Chrome 实测（本地 http.server，/tmp 演示工程）
# 10 个相册：初始只显示前 9 个，文案“显示 1-9 项，共 10 项”，上一页禁用、下一页可用
# 点击下一页：第 10 个显示、前 9 个隐藏，文案“显示 10-10 项，共 10 项”，上一页可用、下一页禁用
# 点击页码 1 回到第一页；详情页按钮解析出的绝对地址在子路径部署下仍为 /Gallery/... 对应的同源地址
```

修复前的对照实验：恶意相册名在首页产生 `<h3 class="album-title">相册<img src=x onerror=alert(1)></h3>`；`a b` 与 `a_b` 只产出 1 个 `album_a_b.html`；`A#B` 的详情链接为 `media_A#B_0_….html`；空画廊退出码 0 且输出为空；`start-year: "2020"` 抛 `TypeError`；`should_rebuild()` 在无任何改动的第二次调用仍返回 `True`。这些行为均已由上述修复消除或被测试锁定。

## 五、后续维护：站内 GitHub 登录后台上传（参考 HomePage）

- 在 `main` 新增原生 ES Modules 静态后台 `admin/`，构建时复制到 `build_output/admin/` 并注入公开运行配置 `admin/config.js`；参考 HomePage 的 OAuth Worker 模式新增 `cloudflare-worker/gallery-oauth/`，仍只做换票、白名单、续期，不保存媒体。
- 管理员在 `/admin/` 用 GitHub 登录后，浏览器以 token 调 Git Data API 把图片/视频/设置/删除一次性提交到 `albums` 分支；随后自动走原有 `albums → publish-from-albums.yml@main → Pages` 发布链。上传、设置、删除全部站内完成，不操作 GitHub 网页，也不改 `main`。
- 自定义设置覆盖 `albums/config.json` 的 title、footer、footer-link、start-date、start-year、title/footer/global-font、各相册 cover；表单保留 input/output 和未知相册键，拒绝危险链接、CSS 注入字符、非法日期与脚本协议；具体校验见 `admin/lib/settings.mjs`。
- 上传限制：单图50MB/视频95MB、每批20个/200MB；文件名与相册名清理、同名追加序号、422 并发重试、状态轮询按 commit SHA 匹配。OAuth scope `public_repo read:user`，token 按 HomePage 模式保存在管理员浏览器 localStorage，属于单管理员方案，不适用于不可信多用户。
- 验证：Python 回归测试增至 20 个（含后台配置注入/转义/密钥不泄露）；Node 后台测试 16 个全部通过；无头 Chrome 注入模拟 GitHub API 实测：登录恢复→列表渲染→保存设置生成 commit c2→状态已上线；真实 `File` 上传（中文空格名、大写扩展名）→blob 字节一致、自动清理为 `.png`、生成 commit c3、列表与计数更新；删除该文件→commit c4；全程无 console error。
- 部署：新 Worker `gallery-oauth` 已部署到 `https://githb-gallery.gwen.workers.dev`，`/health` 200，允许 Origin `https://image.gw124.com` 的 CORS；仓库 Variables 已设 `GALLERY_ADMIN_WORKER_URL`、`GALLERY_ADMIN_REDIRECT_URI=https://image.gw124.com/admin/`、`GALLERY_ADMIN_USERS=GWen124`、`GALLERY_CONTENT_BRANCH=albums`。
- 待所有者完成的一次性人工步骤：GitHub 不允许 API 创建 OAuth App 且 Client Secret 只显示一次，因此需要在 GitHub 网页创建 `Gallery Admin` OAuth App（回调 `https://image.gw124.com/admin/`），设置仓库 Variable `GALLERY_ADMIN_CLIENT_ID` 与 Worker Secrets `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`。未配置前 `/admin/` 安全地显示“后台尚未启用”，Worker `/callback` 返回明确的缺少密钥错误，不影响前台。
- Footer 追加（参考 HomePage）：前台改为两行式 `Copyright © 年份 网站名 • Powered by Wen` + 公开社交链接（SVG 图标内联、桌面/手机响应式、居中下划线动画、细线渐变）；默认 Github/Blog/Email/Telegram 与 HomePage 相同，`albums/config.json` 新增 `footer-social` 保存第二行开关与有序链接。后台设置页增加与 HomePage 对齐的 Footer 编辑器（显示/隐藏、上移/下移、删除、新增最多50、xicon 图标弹窗 224 个、中英文别名搜索）；图标库 `assets/icons/footer-icons.json` 由 HomePage 的 @vicons/fa 列表生成（CC BY 4.0）。验证增至 Python 24 + Node 23，全通过；无头 Chrome 实测页脚编辑器完整操作并保存 `footer-social` 成功，截图检查 1280px 与 390px 布局正常。
- 在线字体追加（参考 HomePage fontSettings/FontRegionEditor）：`albums/config.json` 新增 `fonts.header/cards/global/footer`，每区 `{fontA,fontB,useDedicated}`；与 HomePage 相同的 5+7 Google Fonts 预设、自定义已安装字体名、Google CSS 与 ttf/woff/woff2/otf 直链；英文数字字体置前、中文回退、系统兜底；旧 `title-font/global-font/footer-font` 作为各区域专用字体后备，缺 `fonts` 时外观不变。后台四区域卡片（专用开关、中英文预设下拉、自定义输入、即时预览与资源加载）；构建期把最终 `--title-font/--cards-font/--global-font/--footer-font`、去重 Google `<link>`、字体文件 `@font-face` 静态写入所有页面，访客无需 JS 读取字体配置，远程字体不可用自动回退系统字体。安全：自定义名仅字母数字中文空格 `_.-`，URL 仅 Google CSS 或指定字体扩展名直链，拒绝注入字符/危险协议，非法值后台整体拒绝、手工配置生成器安全忽略，模板文本 `<` 转义防闭合 style。验证：Python 29 + Node 28 全通过；无头 Chrome 实测切换四个区域专用/预设/自定义/Google CSS/旧式后备字体预览即时生效并保存 `fonts` 四区实际值，发布状态已上线，无 console error。
- Footer 第二行登录入口修正（对齐 HomePage）：原实现只在 OAuth 两项都齐全时才渲染 Login，且静态链接先进 /admin/ 再手动点登录，导致线上（只差 Client ID）第二行看不到登录入口。现构建器只要配置了 Worker URL 或 Client ID 就输出 `Login`（OAuth 完整就绪时 href=`/admin/?login=1` 自动发起授权；未就绪指向 `/admin/` 显示配置提示），并在 HTML 中附带默认 hidden 的 `Settings`（→ `/admin/`）与 `Exit` 按钮；`enhancements.js` 根据 localStorage `gallery_admin_github_auth_v1` 动态切换 Login/Settings/Exit，退出确认后清除本地凭据并同步其它标签页。无头 Chrome 实测：未登录仅 Login 可见；写入本地登录凭据并触发 storage 后仅 Settings/Exit 可见；点击 Exit 后存储清空恢复 Login；访问 `/admin/?login=1` 确实自动跳往 GitHub 授权地址；无运行时错误。Python 回归测试仍 29 项通过（更新 Footer 登录入口断言并新增仅 Worker URL 的部分配置场景）。
- 一屏一页布局修正（用户反馈“不要上下滑动，需要一整个页面”）：`enhancements.js` 在 `<html>` 加 `gallery-viewport-ready`，`style.css` 新增全视口覆盖层：`html/body` `height:100dvh; overflow:hidden` flex 列，header/main/footer 固定分配；列表网格使用 `--gallery-cols` 与 `--gallery-rows-active` 等分剩余空间，卡片缩略图可压缩而标题/计数/分页/Footer 不溢出。分页由固定 9 项改为 `computePageLayout()` 自适应：宽≥1000 为 3 列（高≥800 3行=9、≥600 2行=6），360–999 为 2 列（高≥900 4行=8、≥720 3行=6、≥520 2行=4），更窄 1 列；resize/orientationchange 防抖重算并以首个可见项定位当前页。页码多时使用首尾+当前页窗口+省略号。媒体详情 flex 等比 contain 缩放，复制按钮/详情/Footer 同屏。无 JS 不加 class，保持原滚动降级。
  实测（本地用真实 albums 9 相册/301 媒体构建，无头 Chrome，详细数值见交付）：1920×1080 与 1440×900 首页 3×3 全9项同屏；1280×720 首页 3×2=6 项/页，第二页3项撑满可用行，/ pager 与 footer 可见；1024×768 6项；768×1024 2×4=8项；390×844 2×3=6项，19页相册页码窗口为 1 … 4 5 6 … 19（实际随当前页移动）或首屏1-5…19；360×640 2×2=4项。所有视口 `document.documentElement.scrollHeight === innerHeight`、`body.scrollHeight===innerHeight`、overflow hidden、footer.bottom===视口高度；1280×720 → 390×844 → 1440×900 同文档 resize 后首个可见项 Temp 保持、当前页/行数正确重算。相册页 Animation 110 项与竖图详情在 1440×900/390×844/1280×720 均 docH=视口高度，图片/视频、详情、按钮、Footer 全部在屏内；桌面与手机截图人工检查正常，无运行时异常。Python 29 + Node 28 测试仍全通过。
