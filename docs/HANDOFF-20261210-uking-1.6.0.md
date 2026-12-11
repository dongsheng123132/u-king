# HANDOFF · U-King 1.6.0（agy 上架 + 工作台可辨认）

> 跨工具公共黑板。聊天记录不是真相源，代码、git 和这份文档才是。
> 本轮定调（用户原话）：「agy 不用撤回，跟 claude / codex 一样，人家有自己的订阅就用订阅」
> 「尽量小优化大效果」「坚持剃刀原则，别超过维护范围」。

## 一页结论

- **agy 按普通工具上架**（BYOA：bring your own account）：只负责安装 / 检测 / 启动，
  `config_target = None`，不进 `apply_provider`，不碰登录态。客户有 Antigravity 订阅就用订阅，
  没有就自己解决账号；登录、配额、计费以 Google 为准。
- 其余是展示层小改：会话命名、DSH 式新会话入口、快捷按钮与页签品牌图标、会话列表默认折叠。
- **不做大改**：U-Chat / U-CLI 双入口、右侧文件面板重写、neon 模板、U 盘导入都**不排期**。

## 当前状态（2026-12-11）

- 分支 `main`，工作树干净，**没有 push**。
- 版本号已同步为 `1.6.0`（`src/version.ts` / `package.json` / `src-tauri/tauri.conf.json` / `src-tauri/Cargo.toml`），
  `Cargo.lock` 与 `src/generated/action-parity.json` 已随版本更新。
- 已在本机 macOS arm64 构建出可运行产物：
  `src-tauri/target/release/bundle/macos/U-King.app`（8.1M，ad-hoc 签名，`CFBundleShortVersionString = 1.6.0`）。
- `/Applications/U-King.app` 仍是旧版 **1.5.3**，本轮**没有覆盖安装**。

提交：

```
d0560c9 chore(release): 1.6.0 —— agy 按普通工具上架 + 工作台可辨认 + 死代码清理
d737bdd refactor: 删除无调用方的死代码（与 agy 逐项复核）
5df51ed feat(workbench): agy 按普通工具上架，会话可辨认、品牌图标与 DSH 式新建菜单
```

## 接手第一件事：备份 → 重启 → 确认 1.6.0

> 只测仓库里构建的新版，不要覆盖 `/Applications/U-King.app`。
> 新版第一次启动会把存量「新对话」工具型会话改名为「工具 · 目录」，这是**真实数据写入**。

```bash
cd "$(git rev-parse --show-toplevel)"

# 1. 备份会话表（改名迁移只写这一个文件）
cp ~/.uking/tasks.json "$HOME/.uking/tasks.json.bak-$(date +%Y%m%d-%H%M%S)"

# 2. 退出可能正在运行的旧版
pkill -f 'U-King.app/Contents/MacOS/u-king-mini' 2>/dev/null || true

# 3. 启动仓库里的 1.6.0
open "src-tauri/target/release/bundle/macos/U-King.app"

# 4. 确认跑的是哪一份
ps aux | grep '[u]-king-mini'
# 输出里应出现 .../src-tauri/target/release/bundle/macos/U-King.app/Contents/MacOS/u-king-mini
```

看 stderr / 启动失败时，直接跑二进制（仍会读 `~/.uking`）：

```bash
"src-tauri/target/release/bundle/macos/U-King.app/Contents/MacOS/u-king-mini"
```

运行日志在 `~/.uking/logs/`（`actions.log`、`chat.log`、`install.log` 等，按模块分文件）：

```bash
tail -f ~/.uking/logs/*.log
```

## 改完代码后：重建 + 重启

```bash
cd "$(git rev-parse --show-toplevel)"
npm run build

# 本机 macOS 构建：配置里的 bundle target 是 nsis（Windows），这里显式改成 app
# beforeBuildCommand 置空，避免重复跑 pnpm build
printf '%s' '{"build":{"beforeBuildCommand":""}}' > /tmp/uking-build-override.json
npx tauri build --bundles app --ci --config /tmp/uking-build-override.json

# 若 Gatekeeper 对 ad-hoc 签名挑剔，重签一次
codesign --force --sign - "src-tauri/target/release/bundle/macos/U-King.app"

pkill -f 'U-King.app/Contents/MacOS/u-king-mini' 2>/dev/null || true
open "src-tauri/target/release/bundle/macos/U-King.app"
```

开发模式（前端热更新，端口 1430）：

```bash
npm run tauri dev
```

## 验收清单（按顺序点）

1. 左下角版本号显示 **1.6.0**。
2. 会话列表里不再成片「新对话」：终端会话显示 `claude · <目录名>`，聊天会话显示首条消息前 28 字。
3. 点「新建对话」：当前项目有历史时先弹菜单——首项「新建对话」，下面是最多 4 个最近会话（含状态点与相对时间）；
   没有历史直接新建。收起窄栏和展开布局都能弹出，切换布局时菜单自动关。
4. 快捷按钮前有品牌彩色 logo；终端页签也有；空终端跑起 `claude` / `codex` / `agy` 后，
   页签从「终端 1」变成命令名（用户手动改过的标题不被覆盖）。
5. 会话列表默认只展开第一个项目；当前正在看 / 正在跑的项目自动展开；手动折叠后不被抢开。
6. 「我的 AI」推荐组里有 **Antigravity CLI（agy）**：已安装可启动进内嵌终端，未安装走安装向导。
7. 改名持久化：手动改一个会话名 → 重启 → 名字还在，且没有因为改名被顶到列表最前。

## 改动落点

| 文件 | 行为 |
| --- | --- |
| `src-tauri/src/tools.rs` | 新增 `antigravity-cli`（命令 `agy`）的 `ToolInfo` / `ToolSpec` / 探活分支；`config_target = None` |
| `src-tauri/src/installer.rs` | `RETIRED_TOOL_IDS` 去掉 `antigravity-cli`（保留 magpie / opencode / muse-code） |
| `src-tauri/src/term.rs` | `ALLOWED_PROGRAMS` 加 `agy`；测试补 `agy` / `agy --continue` / `agy usage` |
| `src-tauri/src/tasks.rs` + `lib.rs` | `rename_task` 命令：只改名、不刷新 `last_opened_at` |
| `src-tauri/src/artifacts.rs` 等 | 删除无调用方死代码（产出箱写入端、`ChatMessage`、`stage_submit` 包装、`Probes.market`、`balance_tokens`） |
| `src/Wizard.tsx` | `TOOL_NAMES` 补 `antigravity-cli` |
| `src/App.tsx` | 「我的 AI」推荐组加入 `antigravity-cli` |
| `src/opencodex/apps.ts` | `TUI_APPS` 加 `agy`，`configTargets: []` |
| `src/opencodex/panels/TermPanel.tsx` | 快捷按钮 logo；快捷项存储升 v3（tombstone + 完整命令去重 + 写失败不广播）；页签 logo；agy 速查表 |
| `src/opencodex/term/useTermGroup.ts` | 页签标题按命令名自动命名，只覆盖 `终端|Terminal <数字>` 默认名 |
| `src/opencodex/SessionList.tsx` | DSH 式新对话菜单；会话按「工具 · 目录」命名；分组默认折叠 |
| `src/opencodex/Chat.tsx` | 首条消息当标题，去代码块/换行，按码点截 28 字 |
| `src/opencodex/UWorkspace.tsx` | 内容标题可覆盖自动名；用户手动名不覆盖 |
| `src/opencodex/store.tsx` | 启动时一次性迁移存量「新对话」 |
| `src/components/ToolIcon.tsx` | agy 暂映射 Gemini mark |
| `src/generated/*` | action-parity 产物随版本重新生成，禁止手改 |

## 边界与禁止

- **这是公开仓**：提交前跑 `node scripts/check-leak.mjs .`；注释与文档里不出现真实客户名、主机名、客户机编号、
  服务器 IP / 部署路径、内部仓名、供应商真实代号。测试夹具只用 `demo` / `user1` / `example.com` / `sk-abc123`。
- **不要手改 `src/generated/`**；业务动作改 `src-tauri/src/actions.rs` / `lib.rs`，然后跑 `pnpm run action-parity:verify`。
- **不要「清理」macOS 上的 never-used 告警**：`airuntime`、`installer` 的升级辅助、`dshdesk` feed、
  `opencodex_bundle`、`CREATE_NO_WINDOW` 等是 Windows 分支才调用，Mac 上是假死；删了会打坏 Windows 版。
  `LaunchMode::{ExternalTerm,Url}` 是有意保留的。
- `website/version.json` 仍是 1.5.3，**发版时才改**；不要为了本地调试改它。
- 未经明确授权：不 push、不覆盖 `/Applications/U-King.app`、不改用户真实 `~/.uking` 之外的数据。
- 用户规则：**不要新增和改动太多**。能一行修完的，不要顺手重构。

## 验证记录

- `npm run build`：绿（含 i18n / 主题 / 模块耦合 / 工具注册表 / manifest 同步等静态闸门）。
- `cargo test --lib`：662 passed / 0 failed / 2 ignored。
- `node scripts/generate-action-parity.mjs --check`：current。
- 本地构建：`npx tauri build --bundles app` 成功（3m00s），产物版本与二进制 `--version` 均为 1.6.0。
- **未做**：Windows 真机安装/升级实测；`agy` 真实订阅账号的启动与额度实测；真机 UI 点按走查（由接手 AI 完成）。
