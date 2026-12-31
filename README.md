# 纸间 · Paper & Pixels

一个可编辑的中文个人博客 Demo。读者浏览已发布的文章；站长在后台使用 Markdown 编辑、预览、保存草稿、发布或撤回文章。默认使用本地存储，部署时可切换为腾讯云 COS。

## 本地运行

需要 Node.js **22.13 或更新版本**。在 PowerShell 中执行：

```powershell
npm.cmd ci
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

在 `.env` 中设置 `BLOG_ADMIN_PASSWORD`（建议使用密码管理器生成至少 20 个字符的独立密码，程序要求至少 12 个字符），然后运行：

```powershell
npm.cmd start
```

- 首页：<http://127.0.0.1:3000/>。本地模式默认提供示例文章。
- 后台：<http://127.0.0.1:3000/admin>。密码未设置时前台仍可浏览，但后台不能登录。
- 在后台新建文章，填写标题、摘要和正文，可先预览再保存草稿或发布。撤回时保存为草稿，原链接将停止公开展示。
- 测试：`npm.cmd test`。测试不访问公网或真实 COS 桶。

## 字风和页面资源

页眉的「字风」默认使用汇文明朝体，也可切换宋体或楷体，偏好保存在当前浏览器。汇文明朝体使用同源托管的完整 WOFF2 字库，不裁剪、不依赖参考站；首次下载期间先显示系统字体，原版未收录的字符也会自动回退。字体原版标注为 Public Domain，来源和版本见 [字体说明](public/fonts/NOTICE.txt)。旧纸纹理和手记插图仍由 CSS 与内联 SVG 绘制。

## GitHub Pages 静态版

执行 `npm ci` 与 `npm run build:pages`，在本机生成 `dist-pages/`。它是纯静态站点，支持 GitHub Pages 的仓库子路径和文章直达链接，不需要 Node 服务器。

首次启用时，在 GitHub 仓库的 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**。随后推送到 `main` 会自动构建和发布，也可以手动运行 **Publish GitHub Pages** 工作流。

静态版没有写作后台。它只发布版本库内 `src/demo-articles.js` 中标记为 `published` 的文章，不读取 `.env`、本地数据目录或 COS。本地后台保存的文章不会自动同步到 Pages；需要上线的内容须明确纳入 Git，并由工作流重新发布。不要把私人草稿写进公开仓库。

## 腾讯云 COS

使用私有存储桶和专用 CAM 子账号，不要使用主账号密钥或设置公有读写。在云端给应用注入下列环境变量（本地可通过不入 Git 的 `.env` 配置）：

| 变量 | 用途 |
| --- | --- |
| `BLOG_STORAGE` | 设置为 `cos`，启用 COS |
| `COS_BUCKET` | 完整存储桶名，含 APPID 后缀 |
| `COS_REGION` | 建桶地域，例如 `ap-guangzhou` |
| `COS_SECRET_ID` / `COS_SECRET_KEY` | 专用子账号访问密钥，留在服务端 |
| `COS_PREFIX` | 博客专用对象前缀，默认 `blog/articles/` |

按最小权限配置：应用需要在桶中列举指定前缀，并读取、写入其中的对象（`cos:GetBucket`、`cos:GetObject`、`cos:PutObject`）。建议开启 COS 对象版本控制并设定生命周期。文章以单篇 JSON 存储；COS 模式不会导入本地数据或自动创建示例文章，切换前请备份本地 `data/`。这个版本不包含图片上传，可在 Markdown 中引用 HTTPS 图片。

## 公网部署（Docker Compose + Caddy）

1. 准备一台支持 Docker Compose 的腾讯云轻量应用服务器或 CVM。把域名的 DNS 解析到服务器，在安全组与服务器防火墙放行 TCP 80、443；中国大陆节点部署前按云服务商要求完成备案。App 的 3000 端口不对公网公开。
2. 将代码部署到服务器。复制 `.env.example` 为 `.env`，设置 `BLOG_DOMAIN`（只填域名，不含 `https://`）、新的后台密码、COS 环境变量；不要把 `.env` 提交到 Git。
3. 运行 `docker compose up -d --build`。Caddy 在 DNS 和端口可达后申请 HTTPS 证书。用 `docker compose logs -f blog caddy` 检查启动日志。
4. 访问 `https://你的域名/healthz` 确认进程可达，再访问 `/admin` 登录，创建草稿、发布、确认前台能访问，再撤回测试文。健康接口不检查 COS；发布并读取测试文章才验证云存储。

也可以部署到支持常驻 Node 进程的平台：构建用 `npm ci`，启动用 `npm start`，配置 `NODE_ENV=production` 和 `HOST=0.0.0.0`，由平台提供 HTTPS。静态托管（例如 GitHub Pages 或直接使用 COS 静态网站）不能运行此后台。

## 发布代码与后续扩展

只有代码和示例内容进入 Git，运行数据、`.env` 和依赖目录不提交。撤销任何已公开的令牌后，用 Git Credential Manager 的浏览器授权或 SSH 配置 GitHub，再运行：

```text
git remote add origin https://github.com/你的账号/你的仓库.git
git push -u origin main
```

生产环境应只通过 HTTPS 访问：后台 Cookie 为 `Secure`，浏览器无法通过公网 HTTP 登录。Demo 当前面向单站长、单实例，登录会话在内存中，重启后需要重新登录。前台、HTTP API 与存储适配器已分开；文章数量较多时可为列表增加索引与分页，扩展多实例时应首先替换内存会话和登录限流，并增加并发写入保护。
