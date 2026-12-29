# 工具与设置精简验收

本次以候选分支的 `6d32bb3` 为基线。保留五个一级入口，AI 优化大师独立可用。没有改动 U-Chat、AI 创作、已有账号、会话或用户文件。

## 路径与边界

- 「我的 AI」主推 Claude Code、Codex CLI 和 agy，保留安装、启动、重装与卸载。体检子页仍负责升级。没有指定安装任务时回到目录，不能启动上一次的向导。UU 远程的新装入口在技术支持，已装用户可从原卡片打开。
- 「AI 优化大师」不要求充值或选择服务商。体检建议只读，取消全量优化不能写配置。优化、管理员修复和复原均需确认。复原按次回滚配置，不卸载已补装的软件。精简分支曾取消排名。合并候选版已恢复本地评分和逐次确认的排名查询。
- 「AI 设置」只试连选中的服务商，两个分区共用请求锁。实际验证可能计费。账单显示费用，独立诊断保留工具用量与错误记录，两类数据不相加。旧的充值和说明链接进入「账号 · 充值」。合并后，本地模型旧链接进入单独的「本地模型」设置页，原有 7 个动作继续通过 CLI 和 MCP 提供。
- Codex 模型路由在「AI 设置 → 高级」。内置走直连，自定义端点使用自己的密钥。已有路由即便检测不到应用也能关闭。旧工作站链接直达高级。
- Windows 演示卸载器用 `scripts/build-demo-uninstaller.ps1` 构建。脚本同时打开前端开关和 Rust 功能，退出时恢复环境变量。普通构建不含演示页面。演示版前端目录以 `scripts/tauri.demo.json` 为准，和专用可执行文件一起放在 `src-tauri/target/demo-uninstaller`。

## 离线回归

在独立工作树中安装锁定依赖。下列浏览器测试使用本机 Playwright 和 Chrome，应用桥接及外部请求由夹具替代。

```sh
set -e
export TMPDIR="$(mktemp -d)"
export UKING_TEST_HOME="$TMPDIR/home"
mkdir -p "$UKING_TEST_HOME"
export UKING_TEST_CHANNEL=chrome
pnpm build
(cd src-tauri && cargo test --lib --locked --offline && cargo build --locked --offline --features tauri/custom-protocol)
export UKING_PARITY_EXE="$PWD/src-tauri/target/debug/u-king-mini"
pnpm run action-parity:verify
for suite in tool-trim cli-lesson manager-launch install-scope codex-astra session-navigation skillpack-ui draw-recovery chat-interruption
do
  node "scripts/check-$suite.mjs"
done
node scripts/test-codex-proxy.mjs
```

## 本地校验记录

- macOS 上前端构建和 Rust 调试构建通过。Rust 库测试 760 通过、0 失败、4 忽略。忽略项涉及外部阅读器、联网安装和两项真实凭证试连。
- 98 个动作中 78 个契约通过、20 个跳过、0 个失败。通过项中 9 个报告运行条件未就绪，涉及工作台、对话、身份、技能包、环境就绪检查和浏览器。失效绑定为 0。7 个本地模型动作均保留 CLI 和 MCP 绑定。
- 在空测试目录通过原生 `runtime.optimizer.inspect` 读取 11 个检查项。浏览器用 Windows、macOS 夹具验证未配账号时的体检、取消、优化、复原和技术支持。另验旧视频与歌曲链接、单家试连防连点、卸载 Codex 后关闭旧路由及已安装 UU 的启动调用。
- Codex 代理回环 7 例通过。临时源码副本的 Rust 测试验证直连运行状态、缺省路由标签、反复切换后的备份和逐字节恢复，以及换成其他供应商配置后的保护。
- macOS 以演示开关、专用目标目录和 Tauri 配置构建调试程序。普通版入口文件与可执行文件的 SHA-256 均未变化。浏览器夹具模拟演示标志，只有专用版发起清理扫描，两版均未执行卸载。

## 集成边界

以上为工具分支独立验收记录。候选分支另行整合 CLI 练习、本地模型和桌面版退出管理，并清除了 Hermes 指向已下架专区的提示。详见 [候选版交接](HANDOFF-uking-next.md)。

发布前另在 Windows 干净环境检查系统权限、安装与复原、升级后的既有工具，以及普通版和独立演示版的启动。真实模型扣费、远程连接和实际卸载不在本轮验证内。
