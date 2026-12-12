# U-King 工作台续聊交接 · 2026-12-12

本轮基于 1.6.0，保留原版本号。只做本地试用包，没有覆盖安装或发布。

## 用户能看到什么

- 启动直接到「我的 AI」。已用过的会话可以点「继续上次」，无需等 AI 工具检测完。首次使用保留装机引导，停在首页不创建空会话。
- 在「我的 AI」或工作台点「最近会话」，也可按 ⌘K 或 Ctrl+K。默认显示最近 8 条，输入文字后查全部已加载的未归档会话。空格分隔的关键词可以分别匹配标题、项目路径、工具名。方向键选择，回车打开，Esc 关闭。
- 侧栏保留手动顺序。重启选最近实际打开的一条，改名和后台回复都不会抢到前面。首次提问可生成短标题，保留用户手动命名。重新进入时优先恢复上次实际发消息的对话面板，不重启终端进程。

## 排查入口

- `src/opencodex/sessionRecency.ts` 和 `SessionJump.tsx` 只查会话元数据。搜索不读取对话正文或归档，选中后由原有聊天组件按完整会话 ID 读取记录。
- `store.tsx` 区分加载中、读取失败和空列表。失败或超时可重新读取，避免误建空会话。写入期间合并同一会话同一字段的变更，短暂失败后等 200 毫秒补写一次，反复失败或写入过慢时提示。
- `src-tauri/src/tasks.rs` 对任务列表的修改串行化并原子替换。读取损坏文件时返回错误，保留原文件。访问时间与状态分开更新，迟到的写入跳过已归档条目。

## 本地回归

在仓库根目录运行。纯逻辑脚本使用 Node 22.18 或更新版。界面脚本需 Node 能解析 Playwright，使用本地 Chrome，省略 `UKING_TEST_CHANNEL` 则使用 Playwright 自带的 Chromium。

```sh
node scripts/check-session-id.mts
node scripts/check-session-recency.mts
pnpm --config.verify-deps-before-run=false run build
UKING_TEST_CHANNEL=chrome node scripts/check-session-navigation.mjs
(cd src-tauri && cargo test --lib)
pnpm --config.verify-deps-before-run=false run action-parity:verify
node scripts/check-leak.mjs .
```

界面测试拦截网络，使用虚构会话和模拟的 Tauri 命令。已覆盖工具检测延迟、手动排序、同名项目、输入法选词、遮罩、折叠侧栏、首次使用、加载重试与写入失败。已用 macOS arm64 的 WKWebView 复核主要切换流程。正式发版前仍需验证 Windows 真机、真实工具对话和升级路径。
