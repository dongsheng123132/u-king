# U-King 1.6.0 本地预览 · 2026-12-13

本轮基于公开仓，产品代码截至 `91198b7`。预览包仅用于 Apple 芯片 Mac，本地临时签名，未做 Apple 公证。未推送、部署或更改线上下载。

## 官网为什么仍然下载到 1.5.2

2026-12-12 至 13 日（北京时间）实测，官网、两个镜像和应用内优先的 OSS 共四份版本清单和四个 ZIP 内的应用都是 1.5.2。三条网站线路的 DMG 也都是 1.5.2。同格式的文件逐字节一致。官网清单的最后修改时间是 12 月 9 日 12:13，之后 14:10 发布的 [GitHub 1.5.3](https://github.com/dongsheng123132/u-king/releases/tag/v1.5.3) 只有两个 Windows 包和校验文件。仓库中的版本号不会更新下载服务器。

- 四份 ZIP 的 SHA-256 为 `d5d4998a9bcdf783cbb642e930ef8d1cfab380dc1a0582b4f067123164b2f4c4`。
- 三份 DMG 的 SHA-256 为 `5da786e8ce1a59eaf33e42b34f4e71ec5b4e74f20da645a17ad65009f6290662`。
- `2874cfd` 更新了 [官网安装脚本](../website/install-mac.sh)。并行查询镜像，下载后检查清单给出的哈希、包内版本、应用标识和签名。即使传入 `--force` 也不会降级。下载期间其他安装器已更换本机应用时退出，替换中断时尝试恢复原件。

## 试用与边界

1. 退出已运行的 U-King，在单独的临时文件夹中解压预览 ZIP 并打开。确认应用内显示 1.6.0，不必替换原版。
2. 在「我的 AI」选择 DeepSeek Harness。`caf0e0b` 按实际芯片和系统选择入口，满足 [官方要求](https://www.deepseek.com/zh/download/) 的 Apple 芯片、macOS 13 及以上使用桌面应用。安装在当前用户的「应用程序」，已有可用版本直接打开。下载失败显示原因、重试和官网入口。低版本或 Intel 明示兼容原因，由用户主动选用网页兼容版。
3. 从工具中心安装并打开 DSH 时，保留已识别的模型配置。未配置且设备钱包可用时沿用钱包接入，模型实际使用按所选服务计费。五个常用工具单项安装时，仅配置当次选择且安装成功的目标，agy 保留原厂登录。
4. 打开轻助手并选择工作文件夹。试发「周会决定周五验收，负责人是小林。请生成一份 Word 纪要和一份 Excel 跟进表」。智能模式下两份文件会保存在「助手成果」中，重名自动编号。新建支持 Word、Excel、Markdown 和纯文本。其他路径写入、修改原件、系统命令及需授权的管理动作仍会询问。可选每步确认，高权限不会在重开后自动恢复。

## 验收记录

- 真机临时目录完成官方 DSH 0.3.0-rc.1 的下载、SHA-512 校验、解压、开发者签名和系统安全检查。未启动下载的 DSH，未在用户的 M1 Air 上实测。预览 ZIP 内的主程序在隔离环境执行 `action run runtime.tool.inspect --json --no-input`，识别到开发机已有的 DSH，返回 `gui_app`、`ready`、空启动命令和空路由。
- 轻助手用本机模拟模型响应跑完整工具循环，一次生成两份文档，未发起确认。独立读取器验证中文、表头冻结、筛选、数字、前导零和公式样文本。未请求真实计费模型。
- Rust 674 项通过，默认忽略 4 项。另行跑过其中的 DSH 官方下载与 Office 导出。另两项需要真实付费供应商凭证。Windows 通过交叉编译检查，未在 Windows 真机运行。
- 前端构建、会话导航、DSH 界面 6 个场景、单项安装 11 个场景、Mac 安装脚本 9 个场景通过。动作表 89 项，无过期绑定。提交快照的泄漏检查通过。原工作目录另有已忽略的历史资料命中，未改动它们。

## 复查命令

在仓库根目录运行，界面脚本需 Node 能解析 Playwright，并使用本机 Chrome。官网核对须在 macOS 执行，会下载四份 ZIP，仅读取包内信息。

```sh
pnpm build
(cd src-tauri && cargo test --lib)
UKING_TEST_CHANNEL=chrome node scripts/check-session-navigation.mjs
UKING_TEST_CHANNEL=chrome node scripts/check-install-scope.mjs
UKING_TEST_CHANNEL=chrome node scripts/check-dsh-desktop.mjs
sh scripts/check-mac-installer.sh
node scripts/check-public-mac-downloads.mjs 1.5.2
```

对照本地版本直接运行 `node scripts/check-public-mac-downloads.mjs`，截至本次验收四路都正确报出 1.5.2 与 1.6.0 不一致。获得正式发布授权后应按仓库发布流程从同一提交构建 Windows 和 Mac 产物，单独核对网站安装脚本是否已同步，最后重新检查公开 ZIP、DMG、Windows 两个安装文件及各站清单。不要单独抬高版本号。
