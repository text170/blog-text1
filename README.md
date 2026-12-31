# 纸间 · Paper & Pixels

一个可编辑的中文个人博客 Demo。读者浏览已发布的文章；站长在后台直接排版，正文仍以 Markdown 保存，可保存草稿、发布或撤回文章。默认使用本地存储，部署时可切换为腾讯云 COS。

## 本地运行

建议使用 Node.js 24，并确保能使用 OpenSSL。Windows 可以使用 Git for Windows 自带的 OpenSSL。首次运行时在 PowerShell 中安装依赖并准备配置文件。

```powershell
npm.cmd ci
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

新安装时，建议运行 `npm.cmd run admin:hash`，在提示下输入两次至少 12 个字符的独立管理员密码。终端不显示输入，脚本把加盐的 scrypt 哈希写进 `.env.admin`，已有同名文件时会拒绝覆盖。升级时保留原有配置和数据目录。用下列命令启动。

```powershell
npm.cmd start
```

- 打开 [本地首页](https://127.0.0.1:3443/)，从顶部导航进入 [对象存储](https://127.0.0.1:3443/storage) 或 [写作后台](https://127.0.0.1:3443/admin)。首次运行默认提供示例文章。
- 在对象存储页用 `admin` 和原后台密码登录即可访问管理员原有的文件。写作后台仍只需输入原密码。管理员密码为空时无法登录管理员账号。
- 在后台新建文章并填写标题、摘要。在正文上方的「格式与插入」选择标题、加粗、列表、引用、代码、链接或图片，效果直接显示在编辑区。可随时切到「Markdown 源码」；含表格、任务列表或原始 HTML 的文章保留源码编辑，以免丢失内容。保存为草稿或发布仍需手动操作。
- 运行 `npm.cmd test` 执行离线测试，不访问真实 COS 桶。

### 账号安全

- `npm start` 会加载 `.env` 和可选的 `.env.admin`。有效的 `BLOG_ADMIN_PASSWORD_HASH` 优先于旧的 `BLOG_ADMIN_PASSWORD`。旧配置不会自动改写。要迁移时，先生成哈希，移除原明文配置并重启。如果使用 Docker Compose，请将生成的 `BLOG_ADMIN_PASSWORD_HASH` 配到服务器的 `.env`，容器仅加载该文件。`.env` 和 `.env.admin` 都应只允许服务账号读取，不要提交或分享。
- 在「对象存储 → 账号安全」中，普通用户输入当前密码后可设置 12–128 个字符的新密码。账号文件更新时保留原有文件归属，当前浏览器换用新的登录凭证，其他登录失效。管理员的密码由服务器配置管理。
- 普通用户和管理员都可选择「退出其他登录」。同一浏览器中共享登录凭证的标签页算作一次登录。后台按单个 Node 进程运行，重启后所有用户需要重新登录。

### 写作工具

正文下方显示字数和预计阅读时间，中文按字、英文按词估算。「下载 Markdown」会把当前标题、摘要和正文保存到本机，包括未提交的修改。附件保留链接，需要另行备份。按 Ctrl+S 或 ⌘+S 可保存草稿，更新已发布文章前会先询问确认。

### 本机 HTTPS

首次启动自动为 `localhost` 和 `127.0.0.1` 生成有效期一年的自签名证书，仅监听 `127.0.0.1`。浏览器会显示证书警告。只在访问自己的本机站点时，对照终端输出核对证书的 SHA-256 指纹再继续。程序不会修改系统或浏览器的信任设置。证书和私钥保存在已排除出 Git 和 Docker 的 `.local-tls/`，请勿分享私钥。证书到期后停服，将该目录移到项目外，重启即可重新生成。

默认 HTTPS 端口为 `BLOG_HTTPS_PORT=3443`，支持 TLS 1.2 和 1.3。原 `PORT=3000` 只负责跳转 GET 和 HEAD 请求，拒绝明文登录、注册和文件写入。客户端应直接使用 HTTPS。升级后请重新登录。

## 阅读与订阅

首页按首次发布时间从新到旧列出文章，每次展示 12 篇。可以按标题、摘要和发布年份筛选，点击「订阅更新」可复制 Atom 地址。文章页提供目录、预计阅读时间和复制链接按钮。长文顶部显示阅读进度，文末可按发布时间跳到相邻文章。页脚的「订阅文章」指向 `/feed.xml`，Atom 阅读器可订阅最近 30 篇公开文章的摘要。

首页时钟读取浏览器所在设备的系统时间，按北京时间显示日期、星期和时分秒。切换到其他标签页时暂停刷新，返回时自动校准。文章的首次发布时间和最近修改时间由服务器在发布或保存时记录。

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

首页点击「对象存储」即可登录或注册。普通用户只能管理自己的文件，不能编辑文章或访问后台附件。每个账号可使用 512 MiB，单文件上限 10 MiB。当前文件保存在本机，未连接腾讯云。GitHub Pages 静态版只提供阅读功能。详见[本地验收与 COS 接入准备](docs/cos-manager.md)。

注册默认开启。设置 `BLOG_REGISTRATION=false` 并重启可关闭注册，已有账号仍可登录。开放到公网前请评估磁盘容量和注册范围，每个新账号都有独立额度，当前没有全站容量上限。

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

Compose 已配置 `BLOG_TRUST_PROXY=true`，只向公网开放 Caddy，容器间通过私有网络转发。手动部署时使用 `npm ci` 和 `npm start`，设置 `NODE_ENV=production`，仅在应用端口只能由可信的单层 HTTPS 代理访问、且该代理负责设置 `X-Forwarded-Proto` 时启用此配置。生产服务会拒绝明文请求。

## 发布代码与后续扩展

只有代码、示例和明确导出的公开快照进入 Git，运行数据、`.env` 和依赖目录不提交。撤销任何已公开的令牌后，用 Git Credential Manager 的浏览器授权或 SSH 配置 GitHub，再运行：

```text
git remote add origin https://github.com/你的账号/你的仓库.git
git push -u origin main
```

当前支持一位站长、多个普通账号、单个服务实例。登录会话保存在内存中，有效期为 8 小时，重启后需要重新登录。会话 Cookie 设置了 `Secure`、`HttpOnly` 和 `SameSite=Strict`。扩展多实例时需要共享会话、登录限流和并发写入保护。
