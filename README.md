# Harness Studio Windows 安装包

将 DeepSeek Harness Desktop 0.4.0-rc.1、50 个组件、18 项独立技能和所需基础运行库部署到当前 Windows 用户目录。支持 Windows 10 / 11 x64，首次安装预留 6 GB 可用空间。

## 一行安装

打开普通用户的 Windows PowerShell，运行这一行。

```powershell
& ([scriptblock]::Create((irm 'https://raw.githubusercontent.com/nuet9/dsh-client-suite/v2026.12.28/install.ps1' -UseBasicParsing -ErrorAction Stop)))
```

安装器下载固定版本，验证 SHA-256，展开离线介质并执行无窗口自检。看到 `Installed and checked` 后双击输出位置的 `Start.cmd`。默认位置是 `%LOCALAPPDATA%\DSH-Studio\040r1-github1`。首次启动时登录自己的账号。

也可以把这一句话交给接收电脑上的 Harness。

> 请从 https://github.com/nuet9/dsh-client-suite/releases/tag/v2026.12.28 安装这个 Windows x64 客户端，按首页的一行 PowerShell 命令使用本机用户目录部署，完成自检后告诉我启动入口。

## 路径和环境

- 换盘时，在运行安装命令前将 `STUDIO_DEPLOY_DIR` 设为本地可写目录的绝对路径。安装器将程序、个人数据和启动入口放在该目录，将校验过的启动介质放在同盘、同级的 `.media` 目录。后续双击生成的启动入口会自动找到这两处。
- `Check.cmd` 进行运行库、插件和配置组合检查。`Settings.cmd` 打开本机路径设置。浏览器自动选择 Chrome 或 Edge，两类自动化浏览器使用独立配置。
- Node、pnpm、Python、Office 文档库、PyAV、OpenCV、SciPy、Git Bash 和 .NET 桌面运行库随包部署。Blender、ComfyUI、Unreal 和 Painter 使用目标电脑的安装、项目或模型。可在路径设置里补充位置。Blender MCP 需在 Blender 内启用连接。
- 每位使用者自行配置模型、媒体服务与凭据。公司服务根地址可通过 `mediaOrigin` 填写。账号、浏览器资料、个人会话、项目、付费额度和专有软件许可均由使用者管理。

## 随包能力

包括会话分类和代理标签、任务与时间线、成果物历史、交互图表、命令行开发、媒体侧栏、专用和后台浏览器、美术工具箱、参考搜集、三维建模、视频处理、Office，以及 Blender 和 Unreal 的连接入口。50 项组件包括 15 项内置和 35 项外置。清单另列 4 个原机已有加载故障的组件及原因。桌宠在公开版使用新制作的默认任务结束提示音。 [组件与技能清单](studio/components.json)

## 离线安装与验收

整包可转存给其他电脑，完整解压后双击其 `Start.cmd` 即可离线部署。也可保存同版 `install.ps1` 后用 `-PackagePath` 指向 ZIP。发行页附整包、安装器及 SHA-256 清单。 [下载 Windows 发行包](https://github.com/nuet9/dsh-client-suite/releases/tag/v2026.12.28)

本机使用独立目录完成 PowerShell 5.1 实装，覆盖中文、空格、方括号、模块导入和桌面配置组合。外部服务登录、专业软件联机和付费生成需在目标电脑单独验证。

2026-12-12 及之前的版本按既有 Desktop 安装扩展。仓库根目录的旧扩展源码和准备脚本对应这些历史版本。 [旧版扩展部署说明](https://github.com/nuet9/dsh-client-suite/blob/v2026.12.12/README.md)
