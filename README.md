# ChatFGM

ChatFGM 是面向 Windows 的火焰面生成流形（Flamelet Generated Manifold，FGM）桌面工作台。你可以用它管理算例、查看项目文件，并通过工具箱开展机理准备、火焰面计算、制表和验证。

## 在 Windows 上首次启动

先安装 Git 和带有 npm 的 Node.js。项目要求 Node.js 22.12.0 或更高版本，以下步骤已在 Windows 11 x64、Node.js 24.20.0 和 npm 11.19.0 上验证。首次安装需要联网下载项目依赖和 Electron。

在准备存放项目的目录打开 PowerShell，依次运行：

```powershell
git clone https://github.com/HuihuiHotpot/ChatFGM.git
cd ChatFGM
npm ci --include=dev
npm run build:desktop
npm run run:desktop
```

最后一条命令会打开 ChatFGM 桌面窗口。在欢迎页选择 **新建项目**，选好工具箱，并为算例选择一个空文件夹。项目创建后，可以在左侧项目目录中打开 `0-caseDict/caseDict` 查看初始设置。

## 以后怎么打开

首次构建成功后，再次使用时，在 `ChatFGM` 仓库目录打开 PowerShell，运行：

```powershell
npm run run:desktop
```

以上步骤用于启动工作台、管理项目和查看文件。使用 Agent 对话时，还需配置 Codex CLI 和模型服务；执行计算时，需配置对应工具箱使用的 Python 环境和求解器。详见[工具箱说明](docs/toolboxes.md)。

使用 DeepSeek Alpha Search（独立网页搜索）时，Codex CLI 最低版本为 `0.164.0`。
