# Relaydesk

在自己的电脑和手机上用一个个人 ChatGPT 订阅做项目。电脑可以运行本地 Codex，手机或临时设备可以打开浏览器工作台。配对、在线状态、停止和撤销由一台本人管理的主机负责。

[打开网页工作台](https://yangwei251003.github.io/relaydesk/) · [下载发行包与校验值](https://github.com/yangwei251003/relaydesk/releases/latest) · [安全边界](SECURITY.md) · [核验记录](docs/VERIFICATION.md) · [更新记录](CHANGELOG.md)

![工作台首页，左侧是项目与本机对话，中间是任务输入区](docs/workspace.png)

网页可独立试用项目创建、文件夹副本、文件预览、ZIP 导出和主题切换。使用模型要先连接自己的主机。公开仓库、网站和发行包都不提供作者的主机地址、账号或订阅。项目独立开发，与 OpenAI 无隶属关系。仅用于本人的设备，遵守 [OpenAI 账号规则](https://help.openai.com/en/articles/10471989-openai-account-sharing-policy)。

## 怎么选择

| 能力 | 本机连接器 | 浏览器工作区 |
| --- | --- | --- |
| 模型 | 目标电脑的官方 Codex 登录同一 ChatGPT 账号，直接访问模型 | 配对主机上的官方 Codex |
| 项目 | 目标电脑真实目录，可按绝对路径打开 | 可授权磁盘文件夹，或导入副本和新建浏览器项目 |
| 运行程序 | 在目标电脑使用 Codex 沙箱、终端命令和项目工具 | 文本检索、读取、建目录和确认写入 |
| Git | 查看分支、未跟踪文件、暂存和工作区差异 | 无系统 Git |
| 技能与插件 | 本机 Codex 返回的已启用技能、已安装插件及部分交互确认 | 内置指令与导入的 Markdown 技能 |
| 数据流 | 主机收到配对、在线、任务状态和用量 | 主机进程能接触本次提交的提示、附件、工具结果和回复 |
| 适合 | 编译、测试、运行代码、访问本机依赖 | 临时处理、阅读、规划和小规模编辑 |

两种方式均支持执行、规划、问答、审查，按账号返回值选择模型和推理强度。支持文本、代码、PNG、JPEG、WebP 及有文字层的 PDF。项目、对话与偏好分设备保存。各电脑的依赖、系统权限、扩展登录状态和配置各自独立。移动设备可以使用浏览器模式。

## 如果已经有主机

1. 在主机的 **设备管理 → 配对设备** 选择授权期限并生成一次性授权码。确认顶部的外网入口在线。默认授权 30 天，码本身仅有效 10 分钟。
2. 在手机上扫描二维码或直接打开完整邀请。电脑需要运行本机命令时，启动下面的本机连接器，在它打开的页面粘贴完整邀请链接。链接已包含地址和授权码。单独的短码只能用于已知主机地址。
3. 回到主机核对双方显示的 6 位数字，在 3 分钟内点 **确认是我的设备**。以后用同一浏览器配置或连接器重连，无需再次输入邀请码。不同浏览器、浏览器模式和本机连接器分别配对。
4. 在已连接的设备上点 **打开本机项目**。可以先试一个样例目录，请 Codex 列出入口、运行测试并解释结果。主机保持开机、联网且工作台服务在运行。管理页面可以关闭。

![设备管理在两个独立测试浏览器中的实际截图，使用本地回环测试服务和示例账号](docs/control.png)

## 安装与启动

### Windows x64

下载 [Windows 便携包](https://github.com/yangwei251003/relaydesk/releases/latest/download/Relaydesk-Windows-x64.zip)，核对同版 SHA-256 校验文件，完整解压到自己的用户目录。

- **本机连接器.cmd** 连接已有主机并使用本机环境。
- **主机工作台.cmd** 在当前电脑启动独立主机。首次跨网络使用需要自行配置下方的外网入口。
- **安装或登录Codex.cmd** 发现已有官方安装时直接使用。缺少时从 npm 下载固定版本官方 Windows x64 包，核对 SHA-512，再由官方 Codex 处理登录。已有其他认证方式不会自动替换。

Windows 包提供已检查签名的 Node.js 运行时。项目自己的脚本和 ZIP 没有代码签名。应用不会请求 ChatGPT 密码，也不在电脑间同步登录文件。

### macOS 与 Linux

安装 Node.js 24.15 或更新的稳定版、Git 和 [官方 Codex CLI](https://developers.openai.com/codex/cli/)，在目标电脑上通过官方客户端登录同一账号。下载 [通用程序包](https://github.com/yangwei251003/relaydesk/releases/latest/download/Relaydesk-macOS-Linux.zip)，解压后在终端进入目录，执行 `sh client.sh` 连接自己的主机，或者 `sh owner.sh` 建立主机。Linux 的图形文件选择器依赖 zenity，也可粘贴路径。桌面启动需要能打开本机浏览器。

### 从源码运行

```sh
npm ci
npm run build
npm start
```

在目标电脑运行 `npm run client`。源码版也能用 `node scripts/launch.mjs owner` 或 `node scripts/launch.mjs client` 打开后台服务并复用运行中的实例。直接打开回环端口不会取得管理权限。使用启动器生成的本机入口。通过设置关闭后台服务。

## 自建主机与跨网络

首次跨网络使用请看 [主机配置和故障排查](docs/HOST.md)。GitHub Pages 提供静态网页，模型、授权登记和管理员界面在自己电脑上运行。支持由主机主动连接的 Supabase Realtime 中继，或自管 HTTPS 反向代理。没有中继配置时，默认仅供本机测试。请勿将管理端口转发到网络。

```mermaid
flowchart LR
  A[本机管理台] --> H[个人主机与配对登记]
  W[手机或浏览器] <-->|加密任务与文件工具结果| R[Realtime 中继]
  R <--> H
  H --> C[主机 Codex]
  N[本机连接器] <-->|仅授权和运行状态| R
  N --> L[本机 Codex 与项目工具]
  C --> M[本人订阅的模型服务]
  L --> M
```

管理台可停止一次任务、停止全部远端任务、暂停设备、恢复或撤销。已执行的写入和已发生的模型用量不能撤回。此控制只作用于经过 Relaydesk 的任务。Token 数是设备报告值，订阅用量窗口以 [官方服务](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan) 为准。

## 开发与验证

```sh
npm run check
npx playwright-core install chromium
npm run test:browser
npm audit
```

也可以设置 `CHROMIUM_PATH` 使用已有 Chromium。测试使用临时目录和模拟模型，不读取真实登录。变更或发布前应在可信设备另做一次实际连接核验。[构建与验证](docs/VERIFICATION.md) 说明发行包构建、测试边界与仍需真机核实的项目。

- `src/` 包含 React 工作台、文件访问、对话、设备管理和扩展选择。
- `server/` 包含本机启动、Codex 子进程、设备授权、任务和中继连接。
- `shared/` 包含网页与主机共用的传输代码。
- `main` 存放源码、测试、锁文件与文档，`gh-pages` 只存放静态客户端和许可文件。发行包与校验值在 Releases。

## 许可与实现参考

本项目采用 [Apache License 2.0](LICENSE)。随附 [第三方软件声明](THIRD-PARTY-NOTICES.txt)。Windows 包还含 Node.js 对应版本的许可文件。

基于公开的 [Codex App Server 文档](https://developers.openai.com/codex/app-server/)、[官方开源实现](https://github.com/openai/codex/tree/2c3aa99b28a441c46d5ccff3deb0e794d7cef93b/codex-rs/app-server) 与本机 CLI 生成的协议类型开发。界面和图形为重新实现。部分 App Server 接口仍会变化，桌面专有功能、第三方交互登录、所有操作系统的插件与权限并不保证一致。
