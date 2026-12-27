# Gallery OAuth Worker

后台登录使用一个很小的 Cloudflare Worker 完成 GitHub OAuth 换票、管理员白名单校验与 refresh token 续期。Worker **不保存图片/视频，也不持有仓库写入 token**；登录成功后，浏览器用管理员自己的 GitHub token 调用 Git Data API，把改动直接提交到 `main` 并触发自动部署。

## 1. GitHub OAuth App

GitHub → `Settings → Developer settings → OAuth Apps → New OAuth App`：

| 字段 | 线上填写 |
| --- | --- |
| Homepage URL | `https://image.gw124.com/` |
| Authorization callback URL | `https://image.gw124.com/admin/` |

请为 Gallery 单独创建 OAuth App，不要复用其它站点的 Secret。回调地址必须与 `GALLERY_ADMIN_REDIRECT_URI` 完全一致（含结尾 `/`）。Client Secret 只配置到 Cloudflare，不写入仓库、Actions Variables 或前端。

## 2. 部署 Worker

`wrangler.toml` 中的 Worker 名为 `githb-gallery`，线上域名为 `https://githb-gallery.gwen.workers.dev`。在已登录 Cloudflare 的环境中执行：

```bash
cd cloudflare-worker/gallery-oauth
npx wrangler deploy
npx wrangler secret put GITHUB_CLIENT_SECRET --name githb-gallery
```

在 Cloudflare Dashboard → Workers & Pages → 对应 Worker → Settings → Variables and Secrets 配置：

| 变量 | 说明 |
| --- | --- |
| `GITHUB_CLIENT_ID` | Gallery 专用 OAuth App 的 Client ID（普通变量） |
| `GITHUB_CLIENT_SECRET` | 配对的 Client Secret，只作为加密 Secret 保存 |
| `ALLOWED_ORIGINS` | 允许调用 Worker 的 Origin，逗号分隔；例如 `https://image.gw124.com,http://localhost:8000`，不带结尾 `/` |
| `ADMIN_USERS` | 允许登录的 GitHub 用户名，逗号分隔；服务端白名单以这里为准 |
| `GALLERY_GUEST_UPLOAD_TOKEN` | **可选 Secret**：免登录上传用 GitHub Fine-grained PAT；只授权 `gw124/Gallery` 的 **Contents: Read and write**，Worker 用它读取配置/仓库树并创建 blob/tree/commit。不配置时 `/guest-upload` 返回 503，不影响 OAuth 登录 |
| `GALLERY_GUEST_REPO` / `GALLERY_GUEST_BRANCH` | 可选普通变量，默认 `gw124/Gallery`、`main` |
| `GUEST_MAX_FILE_MB` | 可选，默认 `25`，最大50；访客单个文件上限 |
| `GUEST_MAX_FILES_PER_HOUR` / `GUEST_MAX_MB_PER_HOUR` | 可选，按 IP 的内存级每小时配额，默认30个/300MB |

可用 `GET /health` 检查 Worker 是否在运行（不检查 Secret）；它不需要 KV、D1 或 Durable Objects。

## 2.1 免登录上传（可选）

Gallery 的「站点设置 → 免登录上传」按相册开关并保存可选密码验证串，公开入口为 `/guest-upload/`。访客不上 GitHub，也不持有任何仓库 token；上传请求发送到本 Worker 的 `POST /guest-upload`（multipart：`album`、可选 `password`、`file`）：

1. Worker 读取 `config.json` 的 `guest-upload`，只接受明确开启的相册；非空 PBKDF2 验证串必须通过校验，空字符串才表示无需密码。
2. 仅允许栅格图片与常见视频扩展名，**明确拒绝 SVG**；清理文件名、默认单文件≤25MB，同名自动追加 `-2`、`-3`。
3. 使用服务端 `GALLERY_GUEST_UPLOAD_TOKEN` 读取仓库头/树并创建 blob → tree → commit → 更新 `main` 引用；token 永不下发浏览器或写入提交。
4. 内存级按 IP 限制密码失败次数与每小时上传数量/流量。Worker 无 KV/D1 时这是单 isolate 的尽力限流；若公开使用量增大，建议增加 Turnstile、Durable Objects/KV 持久限流或独立对象存储。

**配置一次即可启用：**

```bash
# 1) 用 wrangler 重新部署本目录的 index.js（包含 /callback、/refresh 与 /guest-upload）
npx wrangler deploy
# 2) 添加只读配置/写内容的 Fine-grained PAT；不要把 PAT 写进仓库或 Actions Variables
npx wrangler secret put GALLERY_GUEST_UPLOAD_TOKEN --name githb-gallery
```

或到 Cloudflare Dashboard → Worker → Settings → Variables and Secrets 添加同名加密 Secret。GitHub → Settings → Developer settings → Fine-grained tokens → Generate new token：Repository access 只选 `gw124/Gallery`，Permissions → Contents 选 **Read and write**（Metadata 会自动只读）。保存后重新部署 Worker；可先开启无密码的 `Temp`，再在后台为它设置密码。`/health` 只检查 Worker 存活，不暴露 token 或密码配置是否有效；`GALLERY_GUEST_UPLOAD_TOKEN` 缺失时访客上传返回 503，普通 OAuth 后台不受影响。

## 3. Gallery 构建变量

`build_gallery.py` 从公开环境变量生成 `admin/config.js`。在 GitHub 仓库 **Settings → Secrets and variables → Actions → Variables** 配置：

| Variable | 线上值 / 说明 |
| --- | --- |
| `GALLERY_ADMIN_CLIENT_ID` | OAuth App Client ID；为空时后台登录禁用 |
| `GALLERY_ADMIN_WORKER_URL` | `https://githb-gallery.gwen.workers.dev` |
| `GALLERY_ADMIN_REDIRECT_URI` | `https://image.gw124.com/admin/` |
| `GALLERY_ADMIN_USERS` | `GWen124,SuiYue124,9708281,gw124`（前端二次核对，必须与 Worker `ADMIN_USERS` 一致） |
| `GALLERY_CONTENT_BRANCH` | 可省略，默认 `main`；本仓库代码、主题、配置与媒体都在 `main` |

push 到 `main` 或手动运行工作流 **Gallery checks and GitHub Pages deploy** 即重新构建并发布。`GITHUB_CLIENT_SECRET` 永远不会进入构建产物。

## 4. 登录与后台能力

- 未登录访问 `/admin/` 或点击主页 Footer 的 `Login`，直接跳转 GitHub 授权，不再展示独立登录页；授权 scope 为 `public_repo read:user`。
- 顶栏可返回首页、退出登录；退出会清除浏览器保存的 token。
- 上传图片/视频、修改站点设置后自动提交到内容分支并轮询构建状态。
- 内容管理支持全选、批量删除、相册重命名、单文件重命名；重命名只移动 Git 树引用，不重新上传媒体。
- 所有白名单管理员共用同一个后台、`main`、`config.json` 和媒体库，没有按账号隔离；服务端先校验 Worker `ADMIN_USERS`，GitHub 仓库本身还必须给该账号 Write/Admin 权限。

## 5. 安全边界

- `public_repo` 允许该 token 读写其账号下所有公开仓库，不只是 Gallery；仅在可信设备登录，不在后台页面引入第三方脚本。
- Token 存在管理员浏览器的 `localStorage`（键 `gallery_admin_github_auth_v1`），浏览器直接调用 GitHub；Worker 只看 OAuth 凭证，看不到上传内容。
- 管理员上传单张图片 ≤ 50MB、单个视频 ≤ 95MB，每次统一保存最多 200 个文件且合计 ≤ 200MB；访客上传默认单文件 ≤ 25MB、每批最多 30 个，并受 Worker 每小时数量/流量配额限制。Git 历史会永久保留二进制，大文件长期应转存对象存储/CDN。
- 这是单管理员/管理员组方案，没有注册、游客上传、审核流或私有媒体隔离；公开仓库中的媒体可被直接访问。
