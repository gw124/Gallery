# Gallery OAuth Worker 部署说明

Gallery 后台的 GitHub 登录方案参考同作者的 [HomePage](https://github.com/GWen124/HomePage)：由一个很小的 Cloudflare Worker 用服务端 Secret 完成 OAuth 换票、管理员白名单校验和令牌续期。Worker **不保存图片/视频，也不持有仓库写入 token**；登录成功后，Gallery 后台页面用管理员自己的 GitHub token 直接调用 Git Data API 提交到 `albums` 内容分支。

> 请为 Gallery **单独创建**一个 GitHub OAuth App。HomePage 的 OAuth App 回调地址是 `https://gw124.com/`、申请的 scope 是 `read:user gist`，不能直接用于 `image.gw124.com/admin/` 与仓库写入。

## 1. 创建 GitHub OAuth App

GitHub → `Settings → Developer settings → OAuth Apps → New OAuth App`：

| 字段 | 填写 |
| --- | --- |
| Application name | `Gallery Admin`（任意） |
| Homepage URL | `https://image.gw124.com/` |
| Authorization callback URL | `https://image.gw124.com/admin/` |

回调地址必须与后台构建配置 `GALLERY_ADMIN_REDIRECT_URI` 完全一致，尾斜杠不能少。创建后记下 **Client ID**，生成 **Client secret**；Secret 只配置到 Cloudflare，不要写进任何仓库文件、GitHub Actions Variable 或聊天记录。

本地预览若要启用登录，可以使用单独的本地 OAuth App（回调 `http://localhost:8000/admin/`）或在本地不启用后台登录。

## 2. 部署 Worker

需要 Cloudflare 账号与 Wrangler 登录（`npx wrangler login`）。在本目录执行：

```bash
cd cloudflare-worker/gallery-oauth
npx wrangler deploy
npx wrangler secret put GITHUB_CLIENT_SECRET --name githb-gallery
```

在 Cloudflare Dashboard → Workers & Pages → `gallery-oauth` → Settings → Variables and Secrets 配置普通变量（或在 Dashboard 编辑后保存）：

| 变量 | 示例 | 说明 |
| --- | --- | --- |
| `GITHUB_CLIENT_ID` | `Ov23...` | Gallery OAuth App 的 Client ID，公开值 |
| `GITHUB_CLIENT_SECRET` | —— | **Secret**，与 Client ID 配对 |
| `ALLOWED_ORIGINS` | `https://image.gw124.com,http://localhost:8000` | 精确 Origin：带协议和端口、不带路径、不带结尾 `/` |
| `ADMIN_USERS` | `GWen124` | 允许登录后台的 GitHub 用户名，逗号分隔；真正的权限校验在 Worker，不只看前端 |

部署后访问 `https://<你的-worker>.workers.dev/health` 应返回 `{"status":"ok"}`。`/health` 只表示 Worker 在运行，不检查 Secret。Worker 不需要 KV、D1、Durable Objects。

## 3. 配置 Gallery 构建变量（GitHub Actions Variables）

在 `gw124/Gallery` 仓库 **Settings → Secrets and variables → Actions → Variables** 新建以下**公开**变量（不是 Secrets）：

| Variable | 值 | 说明 |
| --- | --- | --- |
| `GALLERY_ADMIN_CLIENT_ID` | OAuth App 的 Client ID | 留空则后台显示“尚未启用” |
| `GALLERY_ADMIN_WORKER_URL` | 例如 `https://gallery-oauth.<子域>.workers.dev` | 不带结尾 `/` |
| `GALLERY_ADMIN_REDIRECT_URI` | `https://image.gw124.com/admin/` | 必须与 OAuth App 回调完全一致 |
| `GALLERY_ADMIN_USERS` | `GWen124` | 前端显示/校验用，应与 Worker `ADMIN_USERS` 一致 |
| `GALLERY_CONTENT_BRANCH` | `albums`（可省略） | 上传写入的内容分支 |

`build_gallery.py` 会把这些值注入构建产物 `admin/config.js`（只含公开值）；`GITHUB_CLIENT_SECRET` 永远不会进入构建。Fork 的用户若要使用自己的后台，需在 fork 的 Variables 配置自己的 OAuth App 与 Worker，并删除/替换 CNAME。

`.github/workflows/publish-from-albums.yml` 与 `Actions.yml` 的构建步骤已经读取并传入上述 Variables；配置后重新运行 **Publish production gallery from albums branch**（或在 `albums` 推一次提交）即可发布带登录后台的新静态站。

## 4. 站内后台怎么用

1. 打开 `https://image.gw124.com/admin/`，点击 **使用 GitHub 登录**；首次会到 GitHub 授权页同意 `public_repo read:user`，随后回到 `/admin/`。这一步是 OAuth 授权，不需要在 GitHub 上建仓库、传文件或改设置。
2. 登录后页面直接读取 `albums` 分支：可以选已有相册或新建相册，拖拽/选择图片和视频，点击 **上传并发布**。
3. 后台在浏览器内把文件通过 GitHub Git Data API 一次提交到 `albums`；同名文件自动追加 `-2`、`-3`，不覆盖原文件。push 自动调用 `main` 的发布工作流，页面显示排队/构建/已上线状态。
4. **画廊自定义设置**：网站标题、页脚名称/链接、版权起始日期/年份、标题/页脚/全局字体、每个相册的封面 URL；保存写入 `albums/config.json` 并自动发布。只改内容配置，不修改 `main` 的程序与模板配置。
5. **媒体管理**：按相册查看已有文件，可勾选删除并发布。

## 5. 权限、安全与边界

- 登录申请 scope 为 `public_repo read:user`。`public_repo` 允许该管理员 token 读写其账号下**所有公开仓库**，并不只限 Gallery；请只在可信设备使用这个后台，不要在页面引入第三方脚本。退出会清除本地令牌。
- Token 按 HomePage 的模式保存在管理员浏览器的 `localStorage`（键 `gallery_admin_github_auth_v1`），由浏览器直接调用 GitHub。Worker 只持有 OAuth App Secret，看不到上传内容。
- 管理员白名单在 Worker 的 `ADMIN_USERS`；前端 `GALLERY_ADMIN_USERS` 只用于显示与二次核对。他人完成 GitHub 登录但不在白名单会被 Worker 403 拒绝。
- 单张图片上限 50MB，单个视频上限 95MB（GitHub 单文件硬上限 100MB），每批最多 20 个文件、合计 200MB。Git 历史会永久保存二进制对象，大视频/大量上传会令仓库与 Pages 产物持续变大，长期建议转存对象存储/CDN。
- 只接受生成器支持的图片/视频扩展名，文件名与相册名会清理路径分隔符、隐藏目录等；上传到 `albums/<相册>/<文件>`，不能写到 `main` 或其它仓库路径。
- 这是**单管理员**方案：没有注册、游客上传、多用户、审核流；公开仓库的 `albums` 分支内容仍可被直接访问。不要让不可信的第三方拿到带 `public_repo` 的 token。
- GitHub 经典 OAuth App 的授权页无法完全避免：点登录会短暂跳到 `github.com/login/oauth/authorize` 同意一次，然后自动回到 `/admin/`。此后上传、改设置、发布全部在站内后台完成。
