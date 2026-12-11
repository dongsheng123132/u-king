# HANDOFF · 2026-12-10/11 小优化（agy 上架 + 会话可辨认 + 按钮图标）

> 跨工具公共黑板。聊天记录不是真相源，代码和这份文档才是。
> 本轮定调（用户原话）：「agy 不用撤回，跟 claude / codex 一样，人家有自己的订阅就用订阅」
> 「尽量小优化大效果」「坚持剃刀原则，别超过维护范围」。

## 结论先说

- **agy 按普通工具上架**（BYOA：bring your own account）：只负责安装 / 检测 / 启动，
  `config_target = None`，不进 `apply_provider`，不碰登录态。客户有 Antigravity 订阅就用订阅，
  没有就自己解决账号；登录、配额、计费以 Google 为准。安装步骤本来就在 manifest 里，
  这次只是把它从 `RETIRED_TOOL_IDS` 放出来。
- **不做大改**：U-Chat / U-CLI 双入口、右侧文件面板重写、neon 模板、U 盘导入都**不排期**。
- 其余都是展示层小改：会话命名、新会话入口、快捷按钮与页签图标、会话列表默认折叠。

## 已改（未提交）

| 文件 | 行为 |
| --- | --- |
| `src-tauri/src/tools.rs` | 新增 `antigravity-cli`（命令 `agy`）的 `ToolInfo` / `ToolSpec` / 探活分支；`config_target = None` |
| `src-tauri/src/installer.rs` | `RETIRED_TOOL_IDS` 去掉 `antigravity-cli`（保住 magpie / opencode / muse-code） |
| `src-tauri/src/term.rs` | `ALLOWED_PROGRAMS` 加 `agy`（否则启动被安全校验拒绝），测试补 `agy` / `agy --continue` / `agy usage` |
| `src-tauri/src/tasks.rs` + `lib.rs` | 新增 `rename_task` 命令：只改名、不刷新 `last_opened_at`；迁移与手动改名都改走它 |
| `src/Wizard.tsx` | `TOOL_NAMES` 补 `antigravity-cli`（否则「我的 AI」点安装传不进向导） |
| `src/App.tsx` | 「我的 AI」推荐组加入 `antigravity-cli`（老板点名的「三大巨头齐全」，按产品决策破例进推荐，不走「无用量先折叠」惯例） |
| `src/generated/*` | `runtime.aitool.install` 的 tool_id enum 重新生成，`--check` 已 current |
| `src/opencodex/apps.ts` | `TUI_APPS` 加 `agy`（启动 / 继续上次 / 查看额度），`configTargets: []` |
| `src/opencodex/panels/TermPanel.tsx` | 快捷按钮前加 `ToolIcon` logo；快捷项存储升到 v3（删过的默认项不会再被自动加回；迁移按完整命令去重，`claude` 与 `claude --continue` 不会互相吞；存储不可写时不死循环）；终端页签显示工具 logo；`agy` 速查表 |
| `src/opencodex/term/useTermGroup.ts` | 空终端跑命令后，页签标题从「终端 N」改为命令名（跳过 sudo/npx 选项、`FOO=1`、PowerShell `&`）；只覆盖默认编号名，用户自定义名不动 |
| `src/opencodex/SessionList.tsx` | 新对话改为 DSH 式：有历史时菜单首项「新建对话」，下面列最近 4 个可继续；无历史直接建。终端会话创建名从「新对话」改为 `claude · <目录名>`。收起态与展开态都能弹这个菜单，切换布局自动关闭。项目分组默认只展开第一个，正在跑/正在看的自动展开，手动折叠优先 |
| `src/opencodex/Chat.tsx` | 首条消息当标题：去代码块/换行，按码点截断 28 字 |
| `src/opencodex/UWorkspace.tsx` | 允许内容标题覆盖「工具 · 目录」自动名；用户手动改过的不覆盖 |
| `src/opencodex/store.tsx` | 启动时一次性迁移：存量工具型「新对话」改名为 `工具 · 目录` 并落盘（只动标签） |
| `src/components/ToolIcon.tsx` | `agy` / antigravity 暂映射到 Gemini 官方 mark（Antigravity 官方图标未随包） |
| `src/i18n/en/workbench.ts` | 补两条英文文案（在这个项目里 / 继续「{name}」；「继续上次」复用已有条目） |
| `docs/需求榜.md` | 本轮条目更新为 agy 上架 + 上述小改 |

## 验证

- `npm run build`：✅ 通过（含 i18n / 主题 / 模块耦合静态自检）。
- `node scripts/check-tool-registry-sync.mjs`：✅ 10 个 SPEC / 6 个 TUI 应用一致（含 agy）。
- `node scripts/generate-action-parity.mjs --check`：✅ current（enum 已补 `antigravity-cli`）。
- `cargo test --lib`：✅ 662 passed / 0 failed / 2 ignored。
- `node scripts/check-leak.mjs .`：退出码 1，但命中全部来自本地已 gitignore 的 `.clash-qr/`、
  `_cleanup/`、`selfcheck-mac.json`；本次改动文件 0 命中。
- **未做**：真机点界面。下一步 `npm run tauri dev` 或构建 Mac 包点一遍。

## agy 的边界（别越界，避免维护面扩大）

- 装：走现有 manifest（`antigravity-cli` 步骤已存在）。
- 测：只用 `agy --version`；不要用 `agy -p` 做探活，会烧客户额度。
- 启：`EmbeddedPty` 起终端，`agy --continue` 继续上次。
- 不写：`~/.antigravity` 之类的驱动配置、登录态、账号切换，一律不管。
- 页面上写清楚「登录 / 配额 / 计费以 Google 为准」，别让用户误以为是 U-King 的额度。

## 还能做的小优化（按「效果 / 维护成本」排序，做之前先过剃刀）

1. **同名页签去重**：开两个 `claude` 会得到两个同名页签，可以退化为 `claude 2`。
2. **`\\?\` 长路径归一**：Windows 上 `normDir` 可能把 `\\?\C:\...` 和 `C:\...` 当成两个目录。
3. **空态文案**（pi + muse 已产出四组：空目录 / 无权限 / 断盘 / 路径失效）——等文件面板真回归时再用。
4. **「继续上次」放到工作台首屏**：现在要点「新建对话」才出现；如果用户反馈找不到，再提前露出。
5. **别做**：全局命令面板、会话标签体系、跨设备同步、模型自动起名。都是维护面大于收益。

## 怎么验

```bash
cd <仓库根目录>
npm run build      # pnpm 11 会卡 onlyBuiltDependencies，用 npm 跑同一份脚本
npm run tauri dev  # 真机点：新建对话 / 继续上次 / 快捷按钮图标 / 终端页签图标 / 旧会话改名
```
