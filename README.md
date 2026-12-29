# U-King

> 把 AI 开发环境装好、配好、跑通；不想碰终端也能开始用。

*An open-source AI installer and workspace for Windows and macOS.*

作者 / Author：He Fangsheng (贺方升 / 贺去病; also known as Dosen)· [hequbing.com](https://www.hequbing.com)

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/dongsheng123132/u-king?display_name=tag)](https://github.com/dongsheng123132/u-king/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-4c6ef5.svg)](https://github.com/dongsheng123132/u-king/releases)

[国内官网](https://www.u-claw.org.cn/uking/) · [海外镜像](https://www.u-king.org/) · [GitHub 下载](https://github.com/dongsheng123132/u-king/releases/latest) · [提交问题](https://github.com/dongsheng123132/u-king/issues/new/choose) · [参与贡献](CONTRIBUTING.md)

## 它解决什么

AI CLI 的第一步常常卡在 Node、PATH、镜像、配置文件和模型连通性。U-King 把这条路做成一个桌面向导：先体检，再安装、配置并做真实连通测试；之后仍可在应用内终端和工作台里继续使用。

```text
体检电脑  →  安装运行时与 AI 工具  →  配置模型供应商  →  连通实测  →  开始工作
```

适合刚接触 AI 编程工具、不想手改环境配置的用户；也适合需要把常用工具放在 U 盘中携带的场景。

## 30 秒开始

优先从[国内官网](https://www.u-claw.org.cn/uking/)下载安装包。海外用户可访问[海外镜像](https://www.u-king.org/)，历史版本见 [GitHub Releases](https://github.com/dongsheng123132/u-king/releases)。

- Windows：`U-King-Setup.exe` 是安装版（装到当前用户，不需要管理员权限）；`U-King.exe` 是绿色版单文件，双击即用。
- macOS 提供 Apple 芯片和 Intel 通用的 DMG 和 ZIP。1.5.2 的 Mac 客户端缺少更新验签公钥，请从[官网](https://www.u-claw.org.cn/uking/)重新安装一次。1.6.0 的 Mac 包为本地签名，未经 Apple 公证。

每个 release 都附一份 `SHA256SUMS`（`sha256sum` 格式：`<哈希>  <文件名>`）。下载后先核对再安装：

```bash
sha256sum -c SHA256SUMS        # Linux / WSL / Windows Git Bash
shasum -a 256 -c SHA256SUMS    # macOS
```

逐条比对的说明与 PowerShell 等价写法见 [安全校验说明](SECURITY.md#构建产物校验)。

打开 U-King 后，按向导选择要安装的工具和模型供应商即可。已有 Node、CLI 或配置不会被静默删除；安装失败会给出过程反馈并尝试修复。

### 虾盘云新手入口

| 想做什么 | 从首页开始 |
| --- | --- |
| 直接问 AI | 选 **GPT-6.3 Astra** 或 **Gemini 4 Neon** 打开空白对话。无需安装 CLI，发送后按用量计费。旗舰模型费用较高，日常问答可选 DeepSeek。 |
| 用 Codex 编程 | 点 **安装或配置 Codex CLI · Astra 6.3**。已装可跳过安装。按提示选择钱包或自己的 Key。确认后会发一条计费测试消息，收到有效回复才替换 Codex 配置。CLI 与桌面版共用配置。 |
| 充值 | 在 **虾盘云钱包** 核对钱包和余额，点 **充值**。付款后返回应用刷新余额。查询失败时请先重新查询，避免重复付款。 |
| 做歌曲、视频 | 点 **做歌曲** 或 **做视频**，输入一句描述，确认费用后提交。保留任务号，下载中断时点 **继续查询** 或 **重试下载**。不确定是否下单时先核对账单。 |
| 找人帮忙 | 点 **技术支持与反馈**，写下操作步骤和报错，可留邮箱或微信号。日志和截图可分别勾选。请先遮挡截图里的隐私信息。 |

**CLI 与技能** 页面提供可复制命令。在 U-King 可执行文件所在目录，把 `{"prompt":"夏日海边"}` 存为 UTF-8 的 `request.json`。按实际文件名调整程序名。以下命令默认拒绝执行，只给确认要付费的那条命令追加 `--yes`。

```bash
./u-king-mini action run runtime.creator.music.submit --input-file request.json --json --no-input
./u-king-mini action run runtime.creator.video.submit --input-file request.json --json --no-input
```

歌曲需要 Node.js 20 或更高版本，可在歌曲页按提示安装。相同钱包和描述优先复用本机任务单。取回已有歌曲时，将请求内容**整体换成** `{"task_id":"原任务号"}`，再给歌曲命令追加 `--yes`，只取回原任务。视频中断请在视频页继续查询。

**预览参数和制作配乐**。先安装或导出创作技能包，在包含 `scripts` 的技能目录打开终端，推荐使用 Node.js 22。以下命令只预览请求，不会生成或扣费。

```bash
node scripts/gen-music.mjs --prompt "夏日海边，中文流行" --dry-run --json
node scripts/gen-bgm.mjs --prompt "轻柔钢琴" --dry-run --json
node scripts/gen-video.mjs --prompt "海边日出，镜头缓缓向前" --dry-run --json
```

确认付费后再去掉 `--dry-run`。取回已有任务时使用原钱包和同一脚本，例如 `node scripts/gen-music.mjs --task-id TASK_ID --json`，将 `TASK_ID` 替换为原任务号。请勿把密钥粘贴到命令或反馈里。

## 能做什么

| 场景 | U-King 提供的能力 |
| --- | --- |
| 安装 AI 工具 | 自动准备 Node 运行时与 PATH，并安装、验证和修复常用 CLI。当前清单覆盖 Claude Code、Codex CLI、Pi、OpenClaw、OpenCode、Cline 等。 |
| 配置模型 | 以本地配置文件为中心，写入 Claude Code、Codex 等工具的供应商设置；支持自带 key，也可选择官方可选中转。 |
| 验证是否真的可用 | 不只判断“装好了”，还会执行版本检查与模型连通测试，失败时提供可见的诊断过程。 |
| 日常使用 | 内置基于 PTY 的真终端，自动带上工具环境；多 AI 工作台按项目组织会话、任务和文件。 |
| 便携与维护 | Windows 绿色版可随 U 盘携带；提供进阶设置、反馈与按需开启的远程协助入口。 |

工具清单与安装逻辑是可审计的 JSON skill；新工具可随清单更新，不必等待桌面端重新发版。

## 隐私与安全

- API key 保存在本机，调用时用于向所选服务鉴权。
- 安装失败、程序崩溃和部分运行错误会尝试上报脱敏日志。启动前设置 `UKING_DISABLE_AUTO_REPORT=1` 可关闭自动上报，本地记录和主动反馈仍可使用。
- 官方 API 中转是可选服务，用户可以完全使用自己的 key，不依赖它。
- 远程协助默认关闭，须用户主动开启；可随时停止、2 小时自动断开，并在本机记录审计日志。

完整说明见 [PRIVACY.md](PRIVACY.md)。发现安全漏洞请不要开公开 issue，改走 [私密披露渠道](SECURITY.md)。

## 从源码构建

前端为 React 19 + TypeScript，桌面壳为 Tauri 2，后端使用 Rust。需先安装 Node.js、pnpm 和 Rust 工具链。Windows 构建需要 Rust 1.100 或更新版本，以支持挂起启动对话命令并在进程加入作业后恢复主线程。

```bash
pnpm install
pnpm tauri build
```

`src-tauri/tauri.conf.json` 里默认的 bundle target 是 `nsis`（Windows 安装包）。在 macOS 上本地打 `.app` 需要显式指定：

```bash
pnpm tauri build --bundles app
```

日常开发可用：

```bash
pnpm tauri dev
```

提交改动前，请在仓库根目录依次通过公开仓的三道闸门：

```bash
node scripts/check-leak.mjs .
cd src-tauri && cargo test --lib && cd ..
pnpm build
```

`src/generated/` 是自动生成文件，不能手改。业务动作只在 Rust 动作核心实现一次，GUI、CLI 和测试只调用它；相关改动完成后另跑：

```bash
pnpm run action-parity:verify
```

## 发版

发布是「打 tag 即出包」：`.github/workflows/release.yml` 在 `windows-latest` 上构建 NSIS 安装包与绿色版单文件 exe，生成 `SHA256SUMS`，传成该 tag 的 GitHub Release 并标为 Latest——所以用户点「最新 Release」拿到的就是新版本。

```bash
# 先同步四处版本号（src/version.ts / package.json / tauri.conf.json / Cargo.toml），
# ci.yml 与 release.yml 都会校验 tag 与版本号是否一致
git tag v1.4.10 && git push origin v1.4.10    # 触发 release.yml
```

打错了或要重跑某个 tag：`gh workflow run release.yml -f tag=v1.4.10`。产物同时留作 `windows-installer` artifact（Actions 页面保留 14 天）。Mac 包按 `.github/workflows/build-mac.yml` 生成。发布者还需要按[网站发布说明](website/README.md)同步官网及应用内更新源，核对用户实际能下载到的文件。

## 参与贡献

欢迎 bug 修复、文档改进、供应商模板、i18n 翻译，以及对已支持工具（包括 Pi）的兼容性反馈。新增功能模块、较大重构或新增依赖，请先开 issue 讨论边界和方案。

本项目由个人维护，PR 会认真阅读，但不承诺即时合并。具体约定见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 开源与商标

软件本体以 [Apache-2.0](LICENSE) 开源。官方提供可选的虾盘云 API 中转服务，按 token 计费；使用它不是运行 U-King 的前提。

Apache-2.0 授权的是源代码，不授予 “U-King”、logo、“虾盘云”及相关域名的商标使用权；详见 [NOTICE](NOTICE)。

使用虾盘云接口生成的输出内容，权利归属与商用条件见 [《AI 生成内容权利与商业使用说明》](https://u-claw.org.cn/rights.html)（属 [《用户服务协议》](https://u-claw.org.cn/terms.html) 组成部分）。
