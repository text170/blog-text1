# 对象存储管理 · 本地测试与腾讯云准备

代码位于 `feature/cos-manager`。管理页与博客共用一个 Node 服务和同一个后台账号。测试期间保留独立分支，待站长验收后才合并。GitHub Pages 仅发布读者页。

## 现在怎样试用

1. 在 Windows 的 `D:\1-zyz\kk` 打开 PowerShell，用 `git status -sb` 确认当前分支为 `feature/cos-manager`。已有依赖和本机配置时，运行 `npm.cmd start` 即可。服务已经运行时可跳过启动。新环境按 [README](../README.md) 初始化。
2. 打开 [对象存储](http://127.0.0.1:3000/admin/cos)，用已有写作后台密码登录。也可以从 [写作后台](http://127.0.0.1:3000/admin) 顶部进入。页面应标明「本地模拟」。
3. 新建一个文件夹，进入后拖入两张图片和一份 Markdown 笔记。点文件名查看详情、复制对象键。常见位图不超过 4 MiB、部分 UTF-8 文本不超过 128 KiB 时可直接预览。其余文件可下载后查看。
4. 重复上传同名文件，确认原文件没有被替换。刷新页面或重启服务，在全桶搜索中按名称查找文件并下载，检查内容。点击「全部文件」可返回根目录。
5. 尝试删除非空文件夹，应提示先清空。仅删除测试文件，再删除空文件夹。退出登录，确认管理页要求重新登录。删除后本地无法恢复。

| 本地约定 | 当前实现 |
| --- | --- |
| 存放位置 | `BLOG_DATA_DIR/cos-mock/`，默认 `data/cos-mock/`，不进 Git，也不复制到 Pages |
| 隔离范围 | 博客正文、附件库、模拟桶彼此独立。上传文件不会获得公开链接 |
| 容量 | 每个文件大于 0 且不超过 10 MiB，总计 512 MiB，最多 1000 个对象，含文件夹标记 |
| 目录 | 文件夹使用结尾带斜杠的对象键，需逐级创建，最多 16 层。名称区分大小写 |
| 写入 | 单实例串行写，拒绝重名、旧版本删除和递归删除。本地文件系统要支持硬链接，例如 NTFS 或 ext4 |
| 备份 | 停止写入后复制整个数据目录。模拟桶的 .obj 文件封装了元数据，迁移原文件应通过下载接口读取 |

## 准备接入腾讯云时

**当前无需提供任何密钥。** 管理接口固定使用本地模拟存储。`BLOG_STORAGE=cos` 仅切换博客的文章库，不能启用管理页的云存储。现有模拟文件也不会自动同步。SDK 适配器位于 [src/objects/cos.js](../src/objects/cos.js)，仅进行离线测试。

1. 在 [COS 控制台](https://console.cloud.tencent.com/cos/bucket) 创建独立的私有普通测试桶。优先选与 Ubuntu 主机相同的地域。记下完整桶名（含 APPID）、地域标识和专用前缀，例如 `manager/`。管理前缀和文章前缀 `blog/articles/` 必须互相隔离。第一次联调请使用空桶。
2. 在 [CAM 控制台](https://console.cloud.tencent.com/cam/) 给专用身份配置最小权限。先只允许对该桶执行 `cos:GetBucket`，用前缀条件将列举限制到 `manager/`，只允许对 `manager/*` 执行 `cos:GetObject` 和 `cos:HeadObject`。参考[用户策略](https://cloud.tencent.com/document/product/436/68280)。保持私有读写，浏览器只访问本博客的同源接口。
3. 如果 Ubuntu 运行在腾讯云 CVM 上，优先[绑定实例角色](https://cloud.tencent.com/document/product/213/47668)，由服务端取得并刷新[临时凭证](https://cloud.tencent.com/document/product/436/14048)。其他主机可用能自动刷新凭证的服务端授权方案。不要把密钥放入浏览器、Git 或聊天。
4. 允许上传前再授予桶级 `cos:GetBucketVersioning` 和前缀内的 `cos:PutObject`。此适配器依赖[禁止覆盖同名对象的请求头](https://cloud.tencent.com/document/product/436/7749)，为此只接受[从未开启版本控制](https://cloud.tencent.com/document/api/436/19888)的独立测试桶。已开启或暂停过版本控制的桶保持只读，不要改动已有生产桶的版本策略。
5. 暂不授予删除权限。本地按版本核对后才删除。[COS 删除接口](https://cloud.tencent.com/document/product/436/7743)未承诺相同的 ETag 条件删除行为，当前适配器会拒绝云端删除。真实写入和删除策略需在独立测试桶验证后再决定。

## 后续接线与同机部署

- 下一阶段由服务端构造含凭证刷新机制的腾讯云 SDK 客户端，调用 `createCosObjects(client, { Bucket, Region, prefix })`。在 [路由](../src/objects/router.js) 显式传入驱动，同时调整本地标记、容量显示及云端可用操作。先验证只读访问和前缀隔离，再用无敏感内容的小文件试传、下载和核对字节。当前尚未接线，单独设置环境变量不会触发云端操作。
- 验收后按 [Ubuntu 部署说明](../README.md#公网部署docker-compose--caddy) 在同一台服务器运行一份博客。Caddy 代理同一域名下的首页、`/admin`、`/admin/cos` 和 API，保留持久卷。不要将本地测试密码带到生产环境。切换主机前备份本机数据，迁移时单独核对文章与附件。
- 核对 `/healthz`、HTTPS 后台登录、未认证管理请求返回 401，以及公开页无法查看私有文件。健康接口只检查进程，不验证 COS。
