# dsh-ssh-manager

在 DeepSeek Harness（DSH）里原生内嵌 [mcp-ssh-manager](https://github.com/bvisible/mcp-ssh-manager) 的控制台，并把它的 37 个 SSH 工具作为 **DSH 原生工具**（`ssh_manager_*`）注册到当前会话。

- **内嵌界面**：SSH Manager 出现在 DSH 左侧导航栏，点击后作为 DSH 的主面板打开；界面源码直接来自上游 `ui/`，不是 iframe，也不需要另起一个浏览器标签页。
- **原生工具**：插件在后台启动上游 `mcp-ssh-manager` 的 MCP stdio 服务，把工具清单转换成 DSH 工具定义（`defineTool`-兼容对象），通过 `ctx.tools.register` 注册；审批、审计、凭据仍然全部由上游引擎处理。
- **零改动引擎**：`mcp-ssh-manager` 作为 npm 依赖原样安装，未 fork、未打补丁。控制面（`ssh-manager control`）由插件自动启动，监听 `127.0.0.1` 的随机端口，token 只在服务端使用、不会下发到浏览器。
- **便于跟进上游**：UI 只在构建时于少数适配点做替换（`scripts/vite-plugins.mjs` 有锚点校验），同步上游是一个命令。

> 本仓库不是 mcp-ssh-manager 的 fork，也不包含其引擎源码。引擎、控制台 UI 设计、MCP 服务与 37 个工具均来自上游项目 **bvisible/mcp-ssh-manager**；本仓库只提供 DSH 集成胶水层与打包/构建/测试脚本。详见下方「来源与致谢」。

## 界面截图

以下为上游 **bvisible/mcp-ssh-manager v4.9.0** 官方仓库的界面截图与演示（MIT License）；DSH 中嵌入的是同一套控制台 UI，只是外面换成了 DSH 的侧边栏入口与主面板外壳。

<p align="center">
  <img src="docs/images/upstream/v4-servers-browser.png" alt="mcp-ssh-manager 官方界面截图（Servers 页面，浏览器版）" width="900">
</p>

<p align="center">
  <img src="docs/images/upstream/control-plane.gif" alt="mcp-ssh-manager 官方演示：审批、实时命令输出与健康检查" width="900">
</p>

## 来源与致谢

本项目的**上游来源**是 [bvisible/mcp-ssh-manager](https://github.com/bvisible/mcp-ssh-manager)（MIT License）：

- 上游版本：`v4.9.0`，commit `40ceae2feff2257370f62e6533c6ffbf4395b363`
- 上游依赖：`mcp-ssh-manager@4.9.0`（npm）
- 内嵌 UI：`upstream/ui/` 是上游仓库 `ui/` 目录在 `v4.9.0` 的原样副本（仅用于本仓库构建，构建时被替换为 DSH 适配层）
- 上游许可证：MIT，`Copyright (c) 2024 MCP SSH Manager Contributors`，全文保存在 `upstream/LICENSE` 与 `THIRD_PARTY_NOTICES.md`

感谢 **bvisible** 与 mcp-ssh-manager 的所有贡献者：他们完成了 SSH 引擎、MCP 协议、控制面、审批流、凭据保险库和完整的 Web 控制台；没有这些工作，本插件无法成立。若上游项目对集成方式有建议或异议，欢迎通过上游仓库沟通。本仓库与上游项目作者没有隶属关系，名称与商标归各自所有者。

**本仓库原创部分**：DSH 服务端插件与控制面反向代理（`src/server/`）、DSH 客户端面板注册与主题/Portal 适配（`src/client/`）、构建与插件补丁脚本（`scripts/`）、测试（`test/`）、本文档。许可为 MIT，见 `LICENSE`。

## 架构

```
DSH web profile (browser)
   │  React 页面，加载 lib/client.js
   ▼
DSH main slot ← SshManagerPage (React 18)
   │  import 上游 App，Portal 挂到面板 root，CSS 作用域化
   │  fetch /dsh-ssh-manager/api/*（同一 origin，无 token）
   ▼
DSH webServer（prefix route /dsh-ssh-manager）
   │  ControlPlaneProxy：检查 DSH 信任围栏，注入上游 token
   ▼
ssh-manager control（127.0.0.1:随机端口，随机 token）
   │  提供上游控制台 UI 的 API、SSE /api/events、审批 socket
   │
   └─ mcp-ssh-manager（stdio MCP，37 tools）
         │  McpBridge：listTools + callTool
         ▼
      ctx.tools.register(ssh_manager_*)
```

要点：

1. **只改 DSH 可见的那一层**：浏览器只接触 `/dsh-ssh-manager/*`。上游控制面仍监听回环地址；`token` 由 `ControlPlaneProxy` 在服务端拼接，从未返回给客户端。
2. **审批归属唯一**：`ssh-manager control` 自己持有审批 socket 与审批状态，插件只是把 MCP 子进程的 `SSH_MANAGER_APPROVAL_SOCKET` 指到该 socket；MCP 工具需要审批时，请求出现在内嵌控制台里等待确认，超时或控制面不在则 fail-closed。插件不维护第二套审批、审计或凭据状态。
3. **工具名统一前缀**：上游 `ssh_execute` → DSH `ssh_manager_execute`，依此类推；上游工具改名/增删会随 `listTools()` 自动跟随，不写死 37 个名字。
4. **数据目录默认持久化**：默认使用 `$DSH_HOME/ssh-manager`（`DSH_HOME` 未设置时为 `~/.dsh/ssh-manager`），hosts、groups、vault、audit 都在其中；Docker 只挂载 DSH home（`/root/.dsh`）就能保留。若显式设置 `SSH_MANAGER_HOME`，以该值为准。首次以默认路径启动且目标目录不存在时，会把旧的 `~/.ssh-manager` 状态一次性复制过去（不覆盖已有文件、跳过 socket 与 `transfers`，旧目录保留）；不复制/迁移到用户显式指定的目录。
5. **独立审批 socket**：插件默认使用 `approval-dsh-ssh-manager.sock`，因此与单独运行的 `ssh-manager control` 或桌面端并存时不抢上游的默认 `approval.sock`。可用 `SSH_MANAGER_APPROVAL_SOCKET` 覆盖。

## 环境要求

- DSH：`>= 0.2.2-rc.5`（`dsh.engines.dsh`）
- Node.js：`>= 24.9.0`（DSH Web 宿主要求）
- 平台：已在 Linux 上验证；macOS 理论可用；Windows 未验证（上游引擎支持 Windows，但 DSH 本体的支持情况以宿主为准）。

## 安装

前提：已构建出 `lib/`（安装本地目录/tarball 时 `prepack` 会触发构建；直接 `link:` 时请先在本仓库执行 `npm install && npm run build`）。

```bash
# 1) 从 npm 安装（包名带 @stofone 前缀；未加 scope 的 dsh-ssh-manager 属于另一项目）
#    刚发布的版本 pnpm 在 24 小时内不会自动选中，建议写明版本号
dsh plugin --profile web add @stofone/dsh-ssh-manager@0.1.0

# 2) 本地开发：把仓库链接进 DSH web profile
dsh plugin --profile web add link:/workspace/dsh-ssh-manager

# 3) 或先打包再安装
npm pack
dsh plugin --profile web add ./stofone-dsh-ssh-manager-0.1.0.tgz
# 若宿主 pnpm（如 pnpm 12）因 ssh2/cpu-features 的构建脚本未获批而报 ERR_PNPM_IGNORED_BUILDS：
# dsh plugin --profile web add --config.strict-dep-builds=false ./stofone-dsh-ssh-manager-0.1.0.tgz
# 这两个依赖的构建脚本是可选的（跳过时 ssh2 使用纯 JS 实现），也可先执行 pnpm approve-builds。

# 4) 重启 DSH Web
dsh web
```

安装后确认 profile 的 `package.json` 中 `dsh.profile.bundles` 包含 `@stofone/dsh-ssh-manager`；插件包自带 `cordis.patch.yml`，会在 `dsh-base` 之后插入插件行。卸载：

```bash
dsh plugin --profile web remove @stofone/dsh-ssh-manager
```

## 使用

- 打开 DSH Web，左侧栏出现 **SSH Manager**（终端图标）。点击后界面在中间主面板打开；首屏使用上游控制台。
- 在界面里添加 SSH 主机、分组，设置审批模式与凭据；这些与 `ssh-manager` 命令行/桌面端共用配置。
- 模型侧工具名为 `ssh_manager_*`，例如 `ssh_manager_execute`、`ssh_manager_list_servers`、`ssh_manager_tunnel_create`。可在 DSH 工具列表里看到 37 个（数量随上游版本变化）。
- 插件加载后自动启动控制面和 MCP 子进程；DSH 卸载插件时会结束它们。不需要手工执行 `ssh-manager control`。若你另外自行运行了 `ssh-manager control`，插件仍会启动自己的入口（随机端口 + 独立审批 socket），两者互不冲突。
- 状态自检：`GET /dsh-ssh-manager/` 返回插件名、上游版本与 `controlPlane: ready|starting-or-unavailable`。
- Files 页面支持从 Windows 浏览器直接拖入文件或文件夹：拖到右栏（SSH 主机）会上传到远端当前目录，拖到左栏（This machine）会保存到运行 DSH 的这台机器（容器）。文件夹会按层级递归创建目录并上传其中文件（跳过符号链接）；上传中/失败会在 Files 页面顶部提示。
- Files 页面下载到访问端：**双击文件**（或选中后按回车、右键 → 打开）即由浏览器直接下载；右栏（SSH 主机）和左栏（This machine）都支持。右键菜单的 **浏览器下载**（Browser download）可下载单文件、多选文件，以及整个文件夹（或跨栏选中多个条目）为 ZIP。工具栏/右键里的 **Download** 按钮只是把文件传到另一栏（远程主机 ↔ 运行 DSH 的机器），不是下载到你自己的电脑。

可选环境变量（在启动 DSH 前设置，作用于插件子进程与代理）：

| 变量 | 作用 |
| --- | --- |
| `SSH_MANAGER_HOME` | 上游配置/凭据/审计目录；默认 `$DSH_HOME/ssh-manager`（`DSH_HOME` 未设置时为 `~/.dsh/ssh-manager`） |
| `SSH_MANAGER_APPROVAL_SOCKET` | 审批 socket 路径，默认 `$SSH_MANAGER_HOME/approval-dsh-ssh-manager.sock` |

### Docker 部署的持久化

DSH 官方/常见容器部署都会持久化 DSH home（容器内 `/root/.dsh`，对应 `DSH_HOME`）和工作区（`/workspace`）。本插件默认把 SSH Manager 数据放进 `$DSH_HOME/ssh-manager`，因此只要继续挂载 `/root/.dsh`，重建容器后主机、凭据、分组、审批与审计都还在；不需要额外挂载 `~/.ssh-manager`。

```yaml
volumes:
  - ./dsh-data:/root/.dsh   # DSH_HOME；其中 ssh-manager/ 保存本插件数据
  - ./workspace:/workspace  # 工作区（可选，但通常也持久化）
```

如果自定义了 `DSH_HOME` 或显式设置 `SSH_MANAGER_HOME`，请持久化对应目录。旧版本使用 `~/.ssh-manager`，升级后首次启动会自动复制到新默认目录；确认新目录无误后，旧目录可自行删除。

## 跟进上游更新

本仓库跟踪上游 `v4.9.0`。上游发布新版本后：

```bash
# 指定上游 tag 同步（会替换 upstream/ui、更新 .upstream.json、修改根 package.json 的引擎依赖）
npm run sync:upstream -- --tag v4.9.1

# 或从本地已有 clone 同步
npm run sync:upstream -- --from /path/to/mcp-ssh-manager

# 只同步和构建，不跑测试
npm run sync:upstream -- --tag v4.9.1 --no-build
```

同步脚本默认在结尾执行 `npm run build` 和 `npm test`。流程：

1. 用新 tag 的 `ui/` 替换 `upstream/ui/`，并记录 commit/版本到 `upstream/.upstream.json`。
2. 把根 `package.json` 的 `mcp-ssh-manager` 依赖改为新版本并安装依赖。
3. 重新构建客户端。构建脚本中的替换锚点若因上游改动而失配，会**直接报错并列出锚点**（不会静默生成坏 UI）；按错误信息更新 `scripts/vite-plugins.mjs` 中对应的 `old`/`new` 对即可。
4. 运行测试并人工检查面板。

需要随上游适配的点集中在：

- `scripts/vite-plugins.mjs`：对上游源码/样式的替换锚点（`src/client/embed.tsx` 的入口保持不变即可）。
- `src/client/`：DSH slots/主题/Portal 适配。
- `src/server/`：DSH 插件生命周期、路由、工具注册、MCP/控制面子进程。
- `upstream/ui/`：**不要直接手改**；它会被同步脚本整体覆盖。补丁应写在构建脚本里。

## 开发

```bash
npm install
npm run build        # server (tsc) + css (postcss + 作用域化) + client (vite)
npm test             # 完整构建（server + css + client）后跑 node:test
npm run typecheck
```

目录：

```
src/server/     DSH 服务端插件（tsc → lib/）
src/client/     DSH 客户端入口 + 上游 UI 的 Portal/主题/API 适配（Vite → lib/client.js, lib/app.css）
upstream/ui/    上游 UI 源码副本（v4.9.0），构建时被 Vite 直接引用
scripts/        构建、CSS 作用域化、上游同步、Vite 适配插件
test/           node:test 单元/集成测试
lib/            构建产物（npm 包发布内容；仓库不提交）
```

验证说明：

- `npm test` 覆盖 51 项：上游引擎/MCP 真实启动并注册 37 个原生工具、`ssh_list_servers` 真实调用、代理的转发/token 注入/SSE/POST/信任围栏/503、本地拖拽上传落盘与路径校验、浏览器下载归档（单文件流式、目录 ZIP、远端路径与符号链接拒绝）、连接信任与 loopback 判断、工具名与 schema 归一、文本渲染与错误上抛，以及客户端 factory 导出、React 外部依赖与 CSS 作用域/字体内联的构建回归检查。
- 端到端（浏览器）验证使用独立 `DSH_HOME` 与单独端口启动 DSH，不触碰正在运行的 DSH 实例。2026-12-31 实测：`Files` 页面通过合成拖入事件验证本地与 SSH 远端（`ms_a2`）递归文件夹上传、右键“浏览器下载”对本地/远端文件夹生成 ZIP 且内容正确，上传/下载后远端目录已清理。
- 2026-12-31 实测：DSH 0.2.2-rc.5 + 独立 profile 下，浏览器出现 **SSH Manager** 侧栏入口，点击后 `[data-dsh-ssh-manager-root]` 面板渲染且上游样式生效（Tailwind 工具类已作用域化），深浅色随 DSH `data-ds-dark-theme` 切换，无错误面板；控制面状态接口返回 `controlPlane: "ready"`。

## 平台说明

- **已在 Linux 宿主 + DSH 0.2.2-rc.5 实测**（侧栏面板、控制面、原生工具、深/浅色、构建与打包）。
- **DSH 宿主是 Windows/macOS**：代码按 Node 跨平台编写；Windows 下审批通道使用独立命名管道（`\\.\pipe\mcp-ssh-manager-approval-dsh-ssh-manager`），不落为文件路径。本次没有 Windows/macOS 宿主的实测。Windows 宿主上 `ssh_manager_sync` 依赖本机有 `rsync`（上游要求，Windows 原生路径按上游规则转换）。
- **SSH 目标是 Windows**：上游 4.9.0 明确支持 `platform: "windows"`（PowerShell/cmd 目标）。**添加 Windows 主机时必须在服务器设置里把「远程系统 / Remote platform」选为 Windows（或写入 `platform: "windows"`）**；默认的 Linux 语义会让命令包装失败。
  - 2026-12-31 在 Windows 测试 VM（`192.168.3.29`，Windows 10.0.26300.10251，OpenSSH_for_Windows_9.5，PowerShell 5.1.26100.10248）实测：`ssh_manager_execute`（PowerShell 语法；`cmd /c "..."` 也可）、`ssh_manager_upload`/`ssh_manager_download`、`ssh_manager_tunnel_create`/`list`/`close` 正常；`ssh_manager_list_servers` 正常。
  - 未支持/受限：`ssh_manager_session_start` 超时（上游会话依赖 POSIX `printf` 标记）；`ssh_manager_health_check` 返回 `unknown`；`ssh_manager_monitor` 仍执行 Linux 命令（`uptime` 等）而报错；`ssh_manager_process_manager` 在 Windows 上失败。这些是上游引擎的 Linux 语义工具，不是本插件引入的问题。
  - PowerShell 5.1 不支持 `&&`，请用 `;` 或 `cmd /c "..."` 包住 cmd 命令；Windows 远端不依赖宿主是否装有 `rsync`（`ssh_manager_sync` 除外）。

## 已知限制与设计取舍

- **UI 是源码内嵌 + 构建期适配**，不是运行时加载上游页面：因此无 iframe、无跨域、主题可跟随 DSH。代价是上游 UI 的内部结构变化需要更新补丁锚点（构建时会响亮失败）。
- **React 18 宿主**：DSH Web 提供 React 18，而上游 UI 源码按 React 19 编写。上游目前未使用 React 19 专属运行时 API；构建时把 `react`/`react-dom`/`react/jsx-runtime` 映射为 external 并由宿主注入。若上游未来使用 19 专属 API，需要在同步时处理。
- **工具调用仍然经过 MCP 协议**：这是有意为之——保持上游引擎为唯一实现，便于跟进上游；因此 `ssh_manager_*` 工具的参数/返回结构由上游 MCP schema 决定，`structuredContent` 会原样保留。
- **模型侧文件操作**：上游 mcp-ssh-manager 目前没有独立的 `read_file`/`write_file`/`grep` 原生工具，读写文件通过 `ssh_manager_execute` 执行远端命令完成；本插件不额外发明工具名，避免与上游工具面漂移。
- **审批审批与工具超时**：插件把 MCP 调用超时设为 30 分钟（`McpBridge` 默认），远高于上游默认审批超时；超时/取消通过 `AbortSignal` 透传。若在 DSH 中取消工具调用，上游 MCP 请求会收到取消信号。
- **桌面端专属 API 返回 404**：插件以 `SSH_MANAGER_PARENT_WATCH=1` 启动控制面，因此上游的桌面安装、自更新与远程引擎入口（`/api/desktop`、`/api/app-update`、`/api/remote-engine`）按上游设计返回 404；内嵌控制台会忽略这些状态探测，不影响 SSH 功能。
- **DSH 宿主 Windows/macOS 未实测**；SSH 远端 Windows 已于 2026-12-31 实测（见「平台说明」）；Linux 上控制面以 `127.0.0.1` 随机端口运行。
- **浏览器拖入文件/文件夹与下载**：上游 `FilePane` 已支持原生文件拖放，但上游 `FilesPage` 没有接线（桌面端用 Dock 的 dropped-files 事件），也没有把拖入目录递归上传；本插件在构建补丁中补上了 `onNativeItemsDrop` 递归上传（先按层级创建目录再逐个写文件，跳过符号链接），左栏上传复用本插件扩展的 `POST /dsh-ssh-manager/api/local/upload?path=<绝对路径>`（上游本地 API 原本没有字节写入接口）；右栏（远端）走上游既有的 `/api/files/write`。单文件浏览器下载沿用上游 `/api/files/read` 与 `/api/local/read` 流式下载；多选与文件夹 ZIP 由本插件新增的 `POST /dsh-ssh-manager/api/archive` 在服务端打包（上游无此接口），支持本地与远端条目，嵌套符号链接跳过、顶层符号链接拒绝。
- **版本耦合**：`upstream/.upstream.json` 记录 UI/引擎版本；升级引擎后必须重跑 `npm run build && npm test`。

## 许可

本仓库原创代码与文档：MIT（见 `LICENSE`）。
上游 mcp-ssh-manager 及 `upstream/ui/`：MIT，`Copyright (c) 2024 MCP SSH Manager Contributors`（见 `THIRD_PARTY_NOTICES.md` 与 `upstream/LICENSE`）。
