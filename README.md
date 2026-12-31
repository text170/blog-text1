# 纸间 · Paper & Pixels

一个可编辑的中文个人博客 Demo。读者浏览已发布的文章；站长在后台直接排版，正文仍以 Markdown 保存，可保存草稿、发布或撤回文章。默认使用本地存储，部署时可切换为腾讯云 COS。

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
- 在后台新建文章并填写标题、摘要。在正文上方的「格式与插入」选择标题、加粗、列表、引用、代码、链接或图片，效果直接显示在编辑区。可随时切到「Markdown 源码」；含表格、任务列表或原始 HTML 的文章保留源码编辑，以免丢失内容。保存为草稿或发布仍需手动操作。
- 测试：`npm.cmd test`。测试不访问公网或真实 COS 桶。

## 阅读与订阅

首页按标题、摘要和上海时区的发布年份筛选，每次展示 12 篇。文章页根据正文标题生成可跳转的目录，显示估算阅读时长，提供复制链接按钮。页脚的「订阅文章」指向 `/feed.xml`，Atom 阅读器可订阅最近 30 篇公开文章的摘要。

动态站在生产环境需设置 `BLOG_DOMAIN` 生成正确的 HTTPS 订阅链接。本地默认使用当前端口。静态构建默认使用 `https://text170.github.io/blog-text1/`，换域名或仓库时请在构建环境设置 `PAGES_BASE_URL`。

## 字风和页面资源

页眉的「字风」默认使用汇文明朝体，也可切换宋体或楷体，偏好保存在当前浏览器。浏览器优先加载站点常用字，遇到其他字再请求完整的汇文明朝体，原版未收录的字符会自动回退。完整版文件保持原样。字体来源和版本见 [字体说明](public/fonts/NOTICE.txt)。常用字文件已提交，若要更新可在装有 `fonttools[woff]` 和 `lxml` 的环境中运行 `python scripts/font-first.py`。

后台模块只在进入后台时加载。单实例会合并并发的文章列表查询，最多缓存 4096 篇文章的元数据和 16384 个附件引用，超过上限时会跳过缓存。后台保存立即刷新索引。直接修改文件或 COS 后，列表和附件访问权限最多可能滞后 30 秒，撤回文章请使用后台。

## GitHub Pages 静态版

执行 `npm ci` 与 `npm run build:pages`，在本机生成 `dist-pages/`。它是纯静态站点，支持 GitHub Pages 的仓库子路径和文章直达链接，不需要 Node 服务器。

首次启用时，在 GitHub 仓库的 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**。随后推送到 `main` 会自动构建和发布，也可以手动运行 **Publish GitHub Pages** 工作流。

静态版没有写作后台。构建只发布版本库内的公开示例和 `pages-content/` 下显式选入的公开文章及其引用的附件，不读取 `.env`、本地数据目录或 COS。

在本地后台发布文章后，点击「查看公开文章」，复制地址末尾的 UUID，然后执行：

```powershell
npm.cmd run stage:pages -- <文章UUID>
npm.cmd run build:pages
git status --short
```

`stage:pages` 仅从本地存储复制指定已发布文章及正文实际引用的附件，不会自动提交。请核对 `pages-content/`，再将确认可公开的文件提交到 Git 并推送。若要撤下静态文章，移除它的快照和不再引用的附件后重新部署；本地撤回不会自动修改 Pages，已提交的文件也可能仍保留在 Git 历史中。

## 附件上传与管理

- 不通过附件库插图：点正文工具栏的「图片」，粘贴 HTTPS 图片网址、Markdown 图片写法 `![说明](网址)`、HTML 图片标签 `<img src="…" alt="…">` 或 Base64 图片数据。外链依赖原图地址；本地小图可直接选择文件嵌入正文，支持 PNG、JPEG、GIF、WebP，单张上限 24 KiB，并计入 50,000 字符正文总上限。静态版导出会保留内嵌数据，不另建附件。
- 打开本地写作后台，在正文下方展开「附件库 · 上传与复用」。支持批量上传 JPEG、PNG、WebP、GIF、PDF 和 ZIP，单文件上限 10 MiB，并由服务端检查文件签名。
- 默认在浏览器中尝试压缩 JPEG/PNG：最长边缩至 1920 像素以内并转为 WebP，仅在变小且压缩成功时使用新文件，也可取消勾选。GIF、动画 PNG、WebP、PDF 和 ZIP 保留原样。
- 可以把图片或下载链接插入正文光标位置。勾选附件可打包下载 ZIP（最多 20 个、总计 50 MiB）；现有压缩文件直接打包，不做重复压缩。ZIP 使用 MIT 许可的 [fflate](https://github.com/101arrowz/fflate)，文件签名检查使用 MIT 许可的 [file-type](https://github.com/sindresorhus/file-type)。
- 附件上传后先留在本地 `BLOG_DATA_DIR` 的 `attachments/`，只有被已发布文章引用时才能公开访问。删除前须从所有文章（包括草稿）中移除引用并保存。备份时请包含该目录。

## 对象存储管理系统（测试分支）

登录 [本地管理页](http://127.0.0.1:3000/admin/cos) 可新建文件夹、批量上传、搜索、排序、预览、下载和删除测试文件。管理系统与写作后台共用登录，本地模拟桶单独存储。当前未连接腾讯云。详见[本地验收与 COS 接入准备](docs/cos-manager.md)。

## 腾讯云 COS（博客文章库）

使用私有存储桶和专用 CAM 子账号，不要使用主账号密钥或设置公有读写。在云端给应用注入下列环境变量（本地可通过不入 Git 的 `.env` 配置）：

| 变量 | 用途 |
| --- | --- |
| `BLOG_STORAGE` | 设置为 `cos`，启用 COS |
| `COS_BUCKET` | 完整存储桶名，含 APPID 后缀 |
| `COS_REGION` | 建桶地域，例如 `ap-guangzhou` |
| `COS_SECRET_ID` / `COS_SECRET_KEY` | 专用子账号访问密钥，留在服务端 |
| `COS_PREFIX` | 博客专用对象前缀，默认 `blog/articles/` |

按最小权限配置：应用需要在桶中列举指定前缀，并读取、写入其中的对象（`cos:GetBucket`、`cos:GetObject`、`cos:PutObject`）。建议开启 COS 对象版本控制并设定生命周期。文章以单篇 JSON 存储；COS 模式不会导入本地数据或自动创建示例文章，切换前请备份本地 `data/`。附件仍保存在 `BLOG_DATA_DIR`，不会自动上传 COS；若运行常驻服务，请使用持久卷，且不要让多个独立实例同时写入。

## 公网部署（Docker Compose + Caddy）

1. 准备一台支持 Docker Compose 的腾讯云轻量应用服务器或 CVM。把域名的 DNS 解析到服务器，在安全组与服务器防火墙放行 TCP 80、443；中国大陆节点部署前按云服务商要求完成备案。App 的 3000 端口不对公网公开。
2. 将代码部署到服务器。复制 `.env.example` 为 `.env`，设置 `BLOG_DOMAIN`（只填域名，不含 `https://`）、新的后台密码、COS 环境变量；不要把 `.env` 提交到 Git。
3. 运行 `docker compose up -d --build`。Caddy 在 DNS 和端口可达后申请 HTTPS 证书。用 `docker compose logs -f blog caddy` 检查启动日志。
4. 访问 `https://你的域名/healthz` 确认进程可达，再访问 `/admin` 登录，创建草稿、发布、确认前台能访问，再撤回测试文。健康接口不检查 COS；发布并读取测试文章才验证云存储。

也可以部署到支持常驻 Node 进程的平台：构建用 `npm ci`，启动用 `npm start`，配置 `NODE_ENV=production` 和 `HOST=0.0.0.0`，由平台提供 HTTPS。静态托管（例如 GitHub Pages 或直接使用 COS 静态网站）不能运行此后台。

## 发布代码与后续扩展

只有代码、示例和明确导出的公开快照进入 Git，运行数据、`.env` 和依赖目录不提交。撤销任何已公开的令牌后，用 Git Credential Manager 的浏览器授权或 SSH 配置 GitHub，再运行：

```text
git remote add origin https://github.com/你的账号/你的仓库.git
git push -u origin main
```

生产环境应只通过 HTTPS 访问：后台 Cookie 为 `Secure`，浏览器无法通过公网 HTTP 登录。Demo 当前面向单站长、单实例，登录会话在内存中，重启后需要重新登录。前台、HTTP API 与存储适配器已分开；文章数量较多时可为列表增加索引与分页，扩展多实例时应首先替换内存会话和登录限流，并增加并发写入保护。
