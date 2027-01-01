# 更新日志

用户可见的版本说明在应用内点左下角版本号查看。本文件是**面向开发者**的提交级历史。

> 版本号四处同步：`src/version.ts` / `package.json` / `src-tauri/tauri.conf.json` / `src-tauri/Cargo.toml`，
> 外加官网下发的更新说明（自升级判据）。

## 1.6.9（候选）

工作台对话时，可以先写好下一条消息。

① Claude Code 和 Codex 工作时，输入框可以继续写草稿。本轮结束后由你手动发送。
② 状态栏显示启动、等待回复、思考、使用工具和回复等进度。
③ 改进乱序消息和中断后的恢复，记录冲突时保留已有内容，提醒你核对结果。
④ 长对话中合并统计流式消息，减少重复计算。

## 1.6.8（2026-12-31）

这次更新让工作台对话更稳、更顺，也把设置集中到一个入口。

① 对话过程改由本机事件日志记录：刷新、切走再切回或应用重启后，正在进行的回复和思考过程可以按记录恢复，漏收的事件会自动补齐。
② 长篇流式回复改为合并渲染，输出更流畅、少卡顿；思考过程单独折叠成「思考过程」，点开即可查看，不再混进正文。
③ 工具输出过长时只保留开头与结尾，避免对话记录越来越大。
④ 外观、语言、检查更新、更新日志与技术支持统一收进侧栏齿轮入口，设置不再散落多处。

## 1.6.7（2026-12-31）

这次更新修复工作台对话偶发「身份验证失败（401）」的问题。

① 工作台通过本机转发连接 Claude 时，本轮只使用转发地址并清除冲突的认证信息，不再误用其他配置中的密钥。
② 项目里已单独配置 Claude 路由时，不再注入钱包凭据，避免请求被发到错误的服务。
③ 对话报 401 时，会根据本轮使用的服务给出排查提示：官方中转提示刷新虾盘云余额并附请求编号，自备密钥提示核对密钥。

## 1.6.6（2026-12-30）

这次更新重点解决长对话无法继续发送、任务过早超时和 Windows 安装问题。

① 工作台将工具对话迁移到本机文件，校验并保留旧记录副本，减少浏览器存储写满导致的发送失败。升级前请另存未发送的草稿。
② Claude 等待模型回复或执行 Bash 长命令时允许更长的等待时间。对话超限时可起草交接说明，确认后再继续。未确认的任务不会自动重跑。
③ Windows 缺少 WebView2 时可补装。升级前请保存工作并从托盘退出 U-King，避免打断正在运行的终端。
④ AI 设置优先显示已安装的工具，充值入口移到「账号 · 充值」。新增技术支持入口，优化创作、配音和作图超时处理。

## 1.6.5（2026-12-27）

这次更新修正了 Codex 本机用量估算，方便你在任务超时后先检查已有结果。

① 修复本机估算重复累计推理用量和重复通知的问题。用量账单优先显示钱包实扣，展开本机估算时才扫描日志。两项可能重叠，请勿相加。
② 任务超时或中断后，点击「查看本轮结果」即可核对本机回执、文件大小和修改时间。核对不会调用模型，也不会重跑任务。起草的请求需确认后才发送。
③ 文件信息改在后台读取，减少慢盘对输入的影响。「我的 AI」中的歌曲、视频和技能入口收在「创作与技能」里。

## 1.6.4（2026-12-27）

这次更新改善了长对话输入、费用统计和 Mac 升级，新增歌曲创作和云端模型入口。

① 长对话中输入文字时复用历史消息。重开后按轮次核对本机回执，避免重复执行任务。
② 用量账单分开显示钱包实扣和本机估算。修复部分模型缺少请求编号时，同一回复用量被重复计算的问题。
③ Mac 升级时防止重复操作和过期回退，侧栏显示升级进度。改进 Windows 启动和便携 Node 安装。
④ 首页可进入 Astra、Neon 和 Codex 配置。旗舰模型费用较高，发送前请核对模型。
⑤ AI 创作新增歌曲入口、视频任务续查和命令行示例。新增可选的 U-Drama 技能及 MV 复核工具。创作提交前请核对费用，已有任务可用原任务号继续查询。

## 1.6.3（2026-12-24）

工作台现在会再次核对任务结束状态。

① 遇到长任务回复不全，可以先核对进度或起草续做请求。草稿由你确认发送，程序不会自动重跑。
② 修复连续输入时可能出现的界面崩溃，减少大型工具记录挤占聊天存储空间。
③ Windows 启动时遇到界面目录访问被拒，会重试并提示检查权限。
④ 反馈成功后显示工单号，发送失败保留草稿。诊断日志和截图由你选择是否附带。

对话事件缺失时只上报引擎类别、状态和事件数量等诊断信息。Claude 正常结束但界面缺少事件时，尝试在本机从同轮回执补回最后答复，仍提示核对操作。旧版已经缺失的消息不会自动重建。

## 1.6.2（2026-12-20）

这版把 Windows 首次装机和慢网恢复再收紧一轮。

① 修复 npm 空代理参数导致的 `invalid config proxy` / `https-proxy` 警告，真实装机门禁已在两台 Windows 电脑通过。
② 首次使用和中断后的恢复流程更稳，反馈提交会核对回执并保留草稿，减少重复提交。
③ 官网慢网下等待版本清单，分平台下载入口和中英文首页链接更稳定。
④ Windows 长路径已在测试机开启并复验，U-Link 远程测试连续通过。

## 1.6.1（2026-12-18）

反馈提交后会核对工单回执。服务异常时保留草稿，避免重复提交。

改善 Claude 终端启动检查、OpenClaw 网关凭据保护和官网链接打开方式。更新内置模型目录。

## 1.6.0（2026-12-13）

- 首页增加「继续上次」和跨项目检索。最近使用时间支持秒与毫秒，加载失败可以重试。
- 轻助手在智能模式下能在「助手成果」中新建 Word、Excel、Markdown 和纯文本。修改原件、写入其他目录和系统命令保留确认。
- Mac 按芯片和系统版本选择 DeepSeek Harness 桌面入口或说明兼容选项。安装失败可重试，已配置的模型保持不变。
- 「AI 创作 → 音乐与技能」按实际写入的工具显示结果，更新时保留用户手动修改。歌曲、配乐和视频按任务号恢复，优先交付已完成的曲目，下载前校验文件类型。
- Mac 通用包的两个架构均内置更新公钥。发布时对版本和 ZIP 摘要签名。1.5.2 的 Mac 用户需从官网重新安装一次。
- Mac 安装器核对版本、校验值和签名，防止覆盖更新的应用。发布检查覆盖实际下载文件、装机清单和模型目录。
- **agy 按普通工具上架**：进入 `TOOL_SPECS` / `TUI_APPS` / 安装名单 /「我的 AI」推荐组，只负责安装、检测、启动；`config_target=None`，不写登录态与模型配置，客户有 Antigravity 订阅就用订阅。`term.rs` 启动白名单补 `agy`。
- **会话不再全叫「新对话」**：终端会话按「工具 · 目录」命名；聊天会话按首条消息截 28 字（按码点，去代码块与换行）；存量工具型会话启动时一次性改名，只动标签，用户改过的名字不覆盖。新增后端 `rename_task`，改名不再顶掉 `last_opened_at` 排序。
- **新对话参考 DSH**：当前项目有历史时先弹菜单，「新建对话」在首项，下面列最近 4 个会话可继续；没有历史直接建。收起窄栏与展开布局都能弹出，切换布局时自动关闭。
- **快捷按钮与终端页签加品牌 logo**：复用 `ToolIcon` 现有素材，零新依赖；agy 暂用 Gemini mark 占位；空终端跑起命令后页签从「终端 1」改为工具名。
- **会话列表默认只展开第一个项目**：当前正在看 / 正在跑的项目自动展开，用户手动折叠优先。
- **删除无调用方的死代码**：产出箱写入端、未构造的 `ChatMessage`、`stage_submit` 薄包装、`Probes.market`、`DeviceKeyIssue.balance_tokens`，共 161 行；保留产出箱只读路径，旧会话里的 `uking://artifact/<id>` 仍可显示。Windows-only 与仅测试使用的「未使用」告警全部保留。

验证：`npm run build` 绿；`cargo test --lib` 662 passed / 0 failed / 2 ignored；`action-parity --check` current。

## 1.5.3（2026-12-09）

这版修「U-Chat 回车误发」，并把影核动作接口拉到 0.5.0 契约：

- **U-Chat 回车只换行**（`7109676`）：`Composer.tsx` 增加 `enterToSend`，Claude Code/Codex 面板与内置轻助手都传 `false`；发送改走按钮或 ⌘/Ctrl+Enter；`isComposing` / `keyCode 229` 时直接放行，中文输入法选词按回车不再把半截话发出去。提示文案与发送按钮 title 同步，i18n 中英文补齐。
- **`action run` 统一信封**：成功/失败都返回 `{ok, execution_id, data, error, meta}`；失败也带 execution_id，可直接作为上游幂等键。`lib.rs::run_action_cli` 统一分派。
- **退出码分档**：运行/一致性失败 `1`，调用方式错误（`unknown_action` / `invalid_input` / `confirmation_required`）`2`；`actions::exit_code` 有单测。
- **Manifest 补 `mcp` surface**：每个动作生成 `mcp:tool/<下划线名>` 绑定；验证器要求 required surface 的每个动作都有绑定。仓库清单不再按前缀投影，文件与 `action manifest` 同为 89 条（此前 63 条）。
- **`--version --json` 补字段**：`application.id` / `spec_version`；未使用影核生成器时 `toolchain_version: null`。帮助与 `llms.txt` 同步信封/退出码约定。

验证：`cargo test --lib` 662 passed / 0 failed / 2 ignored；`action-parity:verify` 89 Actions、23 GUI binding、89 CLI/MCP binding、conformance 72 pass / 0 fail / 17 skip / 5 not-ready；`tsc --noEmit`、泄漏闸门通过；macOS 真机辅助功能实测回车不发送、⌘Enter 发送。

## 1.5.2（2026-12-09）

这版修掉客户实拍的**「聊天框里贴不进图」**与**「左侧会话栏自己动来动去」**：

- **轻助手 / 对话面板都能直接贴图了**：粘贴逻辑抽成两个对话面共用的 `usePasteImages`（`src/opencodex/PendingImages.tsx`）；`panels/ChatPanel.tsx` 之前完全没有 `onPaste`，这次接上。判据：剪贴板里是「图片 + 路径 / 文件名 / URL 文本」（Finder、网页复制图片的常见形态）时按图片处理，落盘后走与拖图相同的 `insertPaths` / pendingImages / 识图链路；真文本（Excel、Word、网页正文，含多行）仍让给文本粘贴。
- **会话栏只认手动收放**（`SessionList.tsx`）：去掉 `yieldChain` 的自动收起（`railed = collapsed`），打开终端、切会话不再自动收；右边缘支持拖拽调宽，拖拽按 pointerId 过滤并在 blur / 卸载时清理。
- **删除模型供应商更安全**（`Manager.tsx`）：确认前实时读取 `get_draw_route`，列出所有仍在引用它的 AI 工具与作图路由；慢请求按序号丢弃，避免把已删除的供应商回写进列表。
- **对话头部自适应**（`Chat.tsx`）：ResizeObserver 按栏宽分三档收紧标题 / 工作文件夹 / 按钮，窄栏不再挤成一团。
- **作图输入框默认两行**（`rows=2`），「场景模板」统一改称「场景预设」。
- **WorkBuddy 入口的邀请链接按用户最新分享更新**（`tools.rs`，失效时仍回退官网首页）。

验证：`tsc` + 模块耦合 / 主题令牌 / i18n 漏翻 / 技能清单等全部静态自检 + `vite build` 通过；`cargo test --lib` 659 passed / 0 failed / 2 ignored；macOS arm64 真机用辅助功能驱动实测轻助手 ⌘V 三种剪贴板形态、会话栏手动收放与终端切换。

## 1.5.1（2026-12-01）

这版专治客户实拍的**「AI 作图大片空白看不到图、无法下载」**问题（`845723e`）：

- **修掉长「改写提示词」横向撑爆整页把图顶出屏外**：`Create.tsx`（`md:flex-row` 右栏）、`App.tsx` 与 `Draw.tsx`（含同级 `Video.tsx` / `QrMerge.tsx`）整条 flex 链补齐 `min-w-0`，`Draw.tsx` 改写行由不换行 `truncate` 改为 `break-words line-clamp-2`（悬停看全文），对话流加 `overflow-x-hidden`。数百字长提示词下图片严格居中留在可视区、顶栏与底栏按钮不再被顶出屏幕。
- **修掉 Windows 另存为弹窗沉底与图片真实格式校验**：`export_draw` / `export_video` / `export_qr_merge` 绑定主窗口 `.set_parent(&win)`；`draw.rs` 新增 `detect_image_format` 按 PNG/JPEG/WebP/GIF 魔数识别真实 MIME 与导出扩展名，损坏或缺失的历史图不再回传坏 data URL，直接转成清晰报错并附「再画一版」按钮；「用它改图」对非 PNG 历史图自动转 RGBA PNG；下载按钮补「保存中…」反馈与防连点。

## 1.5.0（2026-11-30）

这版是**新手闭环**：在阿里云 Windows Server 2022（1024×768、全新系统）上从双击 exe 一路走到
「第一次对话」，把挡住小白的四处 P0 与四处 P1 按截图证据逐条修掉（`be4fc0c`）。

> 自升级通道此前停在 1.4.14（1.4.15～1.4.17 只发了 GitHub Release、没推通道），这一版首次把
> 后续修复一并带到存量用户面前；下发的 `version.json` notes 已写明这点。

- **「一键全安装」不再弹四选一**（P0-1，违反「不做选择题」）。进装机页 / 点「一键安装」直接
  `startInstallAll()`，四个工具一次装齐；技术清单收进顶部「高级：逐个选装」，老手仍可自选。
  装完**强制实测 Claude Code**：`testAndConclude(fromInstallAll)` 在 `!testedClaude` 时不许离开
  向导（「未检测到可用的 Claude Code」并给重试），`finishInstallAll()` 把 `"claude"` 强制并进
  `requiredIds` / `testTargets`。
- **余额口径统一**（P0-2）。new-api 新建 Key 的初始 `remain_quota` 是 1 token（≈¥0.000002），旧口径
  `tokens > 0` 让新机器同时拿到绿勾「余额已可用」和红字「余额偏低」。现在 `device::balance_flags`
  是 `(charged, low_balance)` 的唯一判据：`charged = tokens >= MIN_CHARGED_TOKENS`（100 token），
  `low_balance` 只在 `charged` 之上才有意义（¥0.5 门槛，实测挡住客户的那次预扣是 ¥0.358）；
  余额文案只在 `format_balance_text` 一处拼，未充值显示 ¥0.00 与「充值开通」。
- **失败态说人话**（P0-3）。上游原始英文（`HTTP 403 … new_api_error`）不再直出：按余额不足 / Key
  没填对 / 网络波动分层给中文下一步，原始报错收进「查看技术详情」，并补「立即充值」出口；
  `Wizard::humanizeErr` 同一套口径。文案里的按钮名与实际渲染文案对齐（「一键安装」/「一键接通」）。
- **本轮计费归属按真实上游判定**。`providers::turn_billing_source` 先看注入 env，再看
  `[model_providers.<selected>]` 块的 `base_url` / bearer（不再被顶层 `openai_base_url` 或保留的
  OAuth 带偏），最后看本地代理路由 `codex_proxy::active_proxy_billing`——代理跑自定义上游 / 自填 Key
  时判 `"other"`，第三方 provider 欠费不会再误弹设备钱包充值。计费随事件传给前端，前端不再拿页面
  快照猜本轮账单归谁。
- **工作台黄条装好即刷新**（P0-4）。`checkReady` 原先只在挂载时跑一次，装好 Claude Code 后仍显示
  「还没装」直到重启。现在 `App` 在栈刷新后广播 `uking:stack-updated`，`ChatPanel` 监听并重查；
  云机实测 `runtime.stack.inspect` 已是 `claude.found=true` 而界面还在说谎，即此因。
- **1024×768 下向导按钮被裁**（P1）：向导态占满高度、内部滚动，底部按钮不再落到屏幕外。
- **术语减负**：新手界面不再一上来就抛「驱动 / 端点 / provider」，只说「用哪个 AI」与「去充值」。
- 结构：`installer::codex_home_dir` 下沉公共层，`codex_proxy` 写配置与 `providers` 判计费看同一份
  目录（顺带补上隔离测试可能读到真实 `~/.codex` 的缺口）。耦合闸门 +1 条
  （`providers → codex_proxy`，只读查询），理由已记进 `scripts/module-coupling-baseline.json`。

## 1.4.17（2026-11-29）

1.4.16 仅打了 GitHub tag/Release，未推送到自升级通道；本次连同其后的两条高危修复与官网版权入口合并为 1.4.17 正式推送给全量用户。

- **Windows 上「一轮对话卡在收尾、点停止也没反应」**（`e1dda1e`，CI 防回退断言 `c7bab6f`）。`run_command` 的进程退出了，收尾却还要等两个 reader 线程读到 EOF；而命令拉起的常驻进程（`npm run dev`、守护进程、被 `claude -p` 派生的子 CLI）继承着管道写端，EOF 永远不来 —— 于是整个工具轮卡死在那儿，`chat_interrupt` 也救不回来（它只杀 PID，杀不掉「等 EOF」这件事）。现在收尾最多等 2 秒，到点就放手（detach），线程随管道关闭自然结束。回归测试可证伪：把截止时间换回裸 `join()`，测试会跑满 60 秒并在「收尾窗口到点后没有返回」这条断言上变红（实测 60.005s 失败）。
- **换 Key 写回失败不再误记为「已同步」**（`cc60022` / `8da0dda`）。服务端轮换成功、`device.json` 已切到新 Key，但写回 6 个工具配置时若某个文件被正在跑的 CLI 占用而失败，旧逻辑仍把 `WALLET_CONSUMER_SYNC` 记成已同步，导致本进程的自愈跳过重试、工具拿着已吊销的旧 Key 一路 401（报通用的 `Invalid token`）。现在仅在写回全部成功时记账，失败则保留重试机会，且运行 hook 期间不再持锁；hook 未注册时也不再抹掉上一轮的同步记账。
- **工作台与界面大厂级重塑 + 减法瘦身**：
  - **合并「维护助手」进工作台 U-Chat**：撤掉重复的第二套聊天框和会话历史；未安装 Claude Code 时工作台自动无缝回落内置轻助手开聊，装机失败/体检异常交接直接新开内置轻助手会话（默认每步确认）。
  - **侧栏扁平化为 5 个一级入口**：从侧栏撤下低频「本地大模型」，取消只有单项的「更多」折叠菜单，修复 macOS 左下角孤立托盘按钮与重复双版本号。
  - **会话列表与 U-Chat 重塑**：项目分组支持折叠、默认仅展开最近活跃项目，去除空闲会话的红/黄/灰彩点噪音、补齐相对时间；工作台全贴边铺满，顶栏三栏等高对齐，字号调节与引擎切换收进 `⋯` 菜单并支持 `Cmd/Ctrl +/-/0`，消除单轮重复 Token 计数，收紧「底层命令」展示与输入框留白。
  - **AI 优化大师新增「每轮 Token 底座体检」**：基于只读 `context_bill` 直观展示系统底座、已启用技能包与全局记忆文件体量，支持一键跳转技能包精简或打开大体积记忆文件检查。
- **补齐「商用与版权说明」入口**：README、官网充值指引页与 AI 设置页底部新增 `https://u-claw.org.cn/rights.html` 入口及英文文案。

## 1.4.16（2026-11-29）

这版全部围绕**「装得上、升得动」**——两条客户投诉（装 ClawX 弹 NSIS Error、Mac 升级后打不开）挖到底，
外加 Windows 上一条 CI 才暴露出来的文件替换缺陷。

- **装 ClawX 弹 `NSIS Error: Installer integrity check has failed`（客户截图实锤）**。旧实现
  `curl -sSL -m 600` 一把梭：**丢掉 curl 退出码**，只判「≥50MB 就当下载完成」。ClawX 包从
  261MB 涨到 408MB 后，慢网卡在 600 秒超时边界（**低于约 5.4 Mbps 的链路必超时**），
  50~407MB 的半包被当成完整包直接 `/S` 执行 → NSIS 自校验失败。
  现在：带 `-f` 的断点续传（**只有拿到 SHA-512 才允许跨轮续传**，没有校验值时每轮从零重下，
  宁可多耗流量也不拼出「长度刚好正确」的坏包）+ 精确字节数 / SHA-512 / PE `MZ` 三道校验，
  任一不过就删包、**绝不交给安装器**；拿不到校验值时不再自动执行，改为打开浏览器让用户手动下载。
  静默安装失败后，只有**校验过 SHA-512** 的包才会被可视拉起——降级模式下不再把同一个坏包
  再弹给客户看第二次。
- **Mac 升级后一直打不开**。两个独立病因：① 换包脚本按「旧包优先」挑 helper，而
  `mac-update-marker` 是这轮新加的子命令，旧包不认它 → `mark_state .ready` 必挂 → **每次升级都回滚**；
  ② 换包用两次 `mv`，中间存在「旧的已移走、新的未就位」的空窗。现在 `.ready` 固定由新包写，
  换包改用 `renameatx_np(RENAME_SWAP)` 原子交换，交换前落 `.swapping` 标记，启动时可从
  `previous.app` 恢复。
- **U 盘 / exFAT 上的 Mac 升级不再「升级完应用就没了」**。换包前先探测目标卷是否支持
  `VOL_CAP_INT_RENAME_SWAP`（APFS/HFS+ 支持，exFAT/FAT32/SMB 不支持）与目录可写；
  不支持时**不启动换包脚本**，改走「先 `ditto` 到同目录、再单次 `rename` 顶替」的可恢复路径。
  脚本里任何失败都会把旧应用重新拉起，并写 `.failed` 标记。
- **Windows：文件原子替换被自己的目录句柄挡住**（CI 的 `windows-latest` 抓到的，本机 macOS 全绿）。
  Windows 上「重命名 / 替换」需要父目录句柄允许写共享；我们钉住路径用的目录句柄只给了
  `FILE_SHARE_READ`，于是**目录内的 `MoveFileExW` 一律返回 32（共享冲突），连目标文件不存在也失败**。
  改成 `READ|WRITE`（仍拒绝删除共享，路径仍无法被换走）。跟着修好的是聊天存档、会话归档、
  工作区写文件这三条链上的 6 条 Windows-only 用例。
- **ClawX 装机多了一条给机器走的路**：新增动作 `runtime.clawx.install`。
  以前 `install_clawx` 只挂了一个 Tauri 命令，CLI / MCP / 回归跑道都够不着它，
  装机链路只能靠人手点按钮做真机验证。
- **进度与并发**：ClawX 下载进度按清单里的真实大小算（旧版按 210MB 估，408MB 的包会长时间停在 99%）；
  临时安装包名带 pid + 随机后缀，两个安装入口同时点不再互相踩同一个文件。

## 1.4.15（2026-11-24）

- **修掉「模型名一改就炸」这一类问题（2026-11-24「盘前咨询」事故）**。11-21 把默认名换成
  `deepseek-flash` 时只换了新装默认、没搬存量：客户机会话里钉着旧名，而 `apply_dsh` / `apply_pi`
  只往 provider 写一条 → 引擎在本地查表就抛 `pi-ai provider "uking-xiapan" has no configured
  model "deepseek-v4-flash"`（DSH 的 `UNKNOWN_MODEL`），请求一个字节都没发出去。
  现在：`apply_dsh` / `apply_pi` 对虾盘云路由**整组登记**三种历史写法（目录那条在前：
  `deepseek-flash` / `deepseek-v4-flash` / `deepseek-v4.1-flash`）；新增 `canonical()` 在写配置与
  发请求前把任意写法归一到**目录里实际那一条**（目录驱动，不是写死方向 —— 以后再改名也不会半边世界）。
- **模型目录 `xiapan-models.json` 一个字没改**（仍是 v4 / `deepseek-flash`）。事故不是「名字选错」，
  而是客户端把名字当身份；改名字只会制造第二处不一致，还会把「钉着新名的存量会话」反向炸掉。
  这是三方会审（Sol / GLM-5.4 / 六家面板）的一致结论。
- 别家供应商的模型名一个字节不改写（同名 id 不一定是同一个模型），有单测钉住。

## 1.4.14（2026-11-21）

按「面向小白，一次装好就能用」做减法，并把默认模型换成当前性价比最好的两个。

- **移除 magpie 与「免费算力」**：前端页面、路由面板、后端 `magpie_route` 模块、供应商模板、
  站点 `free.html` / `free-registry.json` 一并删除；供应商库 / 手填 Key / 第三方供应商
  （DeepSeek 官方、Kimi 等）**保持可用**，默认仍是虾盘云。
- **工具目录 11 → 8**：下架 opencode（近 60 天 13 条安装失败全部来自它，非交互模式在 Windows
  上恒定挂死）、muse-code、antigravity-cli（前后端零引用）。存量已装用户仍能回显与换 Key 同步
  （`LEGACY_RETIRED_TARGETS`），但不再有任何安装入口；热下发清单与安装入口两道过滤，
  退役工具装不回来。**清单里保留这几条的 steps 是给 ≤1.4.13 老客户端的兼容层**。
- **默认模型**：对话 → `deepseek-flash`（官方主线名；实测三个别名网关都 serving 成它）；
  作图 → `gpt-image-2.6-1k`（实测文生图/图生图均 200，标了 `edits`）。Codex 仍钉
  `deepseek-v4-flash-codex`（`deepseek-flash-codex` 不存在，503）。
- **存量客户不受影响**：`accepts_image()` 增加旧名别名归一，旧配置里的 `deepseek-v4-flash`
  仍按「能看图」处理，不会因为换了默认名把已装客户的识图能力摘掉。
- **修作图看不到结果**：下载结果用图片魔数校验（上游 404/HTML 不再被当 PNG 落盘）；
  直回 b64 同样校验；`<img>` 解码失败时给出「这张图在本机存坏了」而不是一片空白。
- **修「上次异常退出」误报（#279）**：多开或两个构建并存时按**产品身份 + 镜像名**判定兄弟实例，
  不再互相记假崩溃；同时堵住 pid 复用的漏记方向。
- **修非 Windows 一键装 Codex 桌面版**：改为预检拦截并给出下一步（#283）。
- 清理：16 条零引用英文词条、指向已删文件的注释；官网工具款数与文案同步。

## 1.4.13（2026-11-07）

- **Magpie 作为一家普通供应商**：`供应商库 → 模型平台` 新增 Magpie（本机 `http://127.0.0.1:3425/v1`，
  OpenAI 与 Anthropic 两种协议都可用）。不需要另建路由组、不需要申请 Key——添加后点「拉取模型」
  从它当前已有的模型里选一个即可（占位 Key 自动填 `magpie`，本机网关不校验）。「工具分配」页的
  「从供应商库添加」抽屉里也直接给了一条 Magpie 入口，不用先跑去供应商库翻「模型平台 → 展开其余」。
- **撤掉「路由」分区**：magpie 现在就是供应商，模型就是它的路由组，再单开一页等于同一件事摆两处。
  `Manager` 的分区栏与渲染已移除；`MagpieRoutePanel` 与其后端命令暂时保留（文件头写了如何彻底删）。
- **选模型改成自绘下拉**：原来用原生 `<datalist>`，本机 Magpie 一次返回 248 个模型时 WKWebView 会
  糊成一块半透明浮层盖住整张卡、不能搜索、`group/` 还排在 `auto/` 后面。现在限高滚动、输入即筛选、
  路由组置顶、点外面自动收起；拉取成功后**自动选一个**（优先 `group/`，否则第一条），不再停在「未选模型」。
- **供应商行用真品牌图标**：行图标改按接口主机名解析品牌（`resolveProviderPresentation`），
  Magpie / OpenRouter 这类第三方不再掉到「首字母方块」（Magpie 以前显示的是 `custom-magpie` 的「C」）。
- **本机网关超时重试一次**：`list_models_at` 对回环地址的 curl 超时（退出码 28）自动重试一次
  （远端不重试，避免白等两个超时周期）；超时文案改成人话，不再只甩一段 curl 报错。
- **新增只读自检 `--models-test <base> [key]`**：走与界面「拉取模型」**同一条**后端链路，
  结果打 stderr 并追加到 `~/.uking/logs/models-test.log`，用于区分「网关忙 / 地址写错 / 代理劫持」。
- 验证：模板三份一致、端点检查 47 项、`tsc`、`pnpm build`、WebKit 兼容、i18n 0 漏翻全绿；
  headless 真点界面 27 项（模板链路）+ 9 项（行内选模型）全过；本机 Magpie 实测 248 个模型、
  `group/smart-split` 真回话（¥0）。`cargo test --lib` 595 通过，9 条失败与 `rust-test.log`
  记录的既有基线逐条相同（macOS 环境问题，非本次改动引入）。

## 1.4.12（2026-11-05）

- **AI 设置新增「路由」分区（magpie 路由选项）**：装过 magpie 的机器上，可以直接在 U-King 里把
  Claude Code / Codex / DeepSeek Harness / Pi / Hermes 切到 magpie 的某一「路」——即它把多份订阅、
  多个 Key 合成的一个路由组（`group/<id>`）或「同一模型多家兜底」的自动路由（`auto/<模型>`），
  包括每个 AI 当前走哪一路、一键切过去、一键还原。切换由 magpie 自己写各工具的配置（U-King 只调用
  `magpie <agent> group/<id>` / `magpie <agent> default`，不碰它的路由规则与数据库）。
  写完全程**回读确认**：magpie 说成功但回读不是目标值就如实报「没生效」，读不到就说读不到，
  不把「不知道」画成「没配置」。没装 magpie 时给「先去『我的 AI』安装」单一路径；装了但没运行时
  明确提示「路由要它开着才生效」并给打开按钮。路由组来源：magpie 运行中的网关 `/v1/models`
  （拿人话名与推理档）→ 退到它自己的 `providers.json`（离线也能看见组）；本机回环 HTTP 走系统
  curl 并 `--noproxy *`，不被系统代理劫持。macOS 本机真机实测：53 条路由（6 组 + 47 自动）、
  DSH 行如实显示 `group/smart-split`、apply→回读→reset 全链路通过（见
  `docs/HANDOFF-20261105-magpie-route.md`）。
- **WorkBuddy 入口改走邀请链接**：`list_tools` 里 WorkBuddy 的 `target` 由官网下载页
  `https://www.codebuddy.cn/work/` 换成邀请活动页（`/events/invite?inviteCode=…`）。活动页
  自带「下载 WorkBuddy」入口，所以「点开下载官网客户端」的语义不变；新用户从 U-King 这个入口
  注册即绑邀请关系（好友 2,000 积分新人礼包；邀请人 50 积分 + 好友活跃满 3 天再 100 积分）。
  活动期至 2026-11-30，活动下线后回退为不带 code 的 `https://www.workbuddy.cn/`。
- **修「看中文报错反而闪退」的老崩**（issue #245，1.4.9 客户机实证）：`vision.rs::trim_error`
  按**字节**取尾部 700 位，切点落在多字节字符中间就 panic（`byte index 126 is not a char
  boundary; it is inside '音'`），而 release 是 `panic=abort` → 整个应用当场消失。改成按**字符**
  截尾（`tail_chars`），并补多字节回归用例。同一族写法 `localllm.rs::quant_of` 按字节回退 15 位
  也加了字符边界判断（文件名带中文时同样会崩）。
- **修「改字号把面板写崩」**（issue #238，1.4.9 客户机实证）：`Chat.tsx` 把字号写 localStorage
  时裸写，配额被会话缓存塞满后 `setItem` 抛 `QuotaExceededError` → 抛进 React 事件处理 →
  整个 U-Workspace 面板崩掉（客户看到面板消失）。改成 try/catch：本次字号照常生效，只是不落盘。
- 版本号四处同步到 1.4.12（`Cargo.lock` 里 `u-king-mini` 的 version 是第五处，一并改）。

## 1.4.11（2026-11-03）

- **WebView 基线 CSP（安全加固）**：`app.security.csp` 从 `null` 改成显式白名单
  （`ipc:` / `asset:` / `data:` / 同源；无任何 `https:` 通配）。模型 API 全由 Rust 侧
  `curl` 发出，WebView 不需要外连；逐条理由与 csp_evaluator 结果见 `docs/csp.md`。
  真机（macOS WKWebView / Windows WebView2）实测：非预期违规 0 条。
- **白屏兜底页修复**（CSP 真机实测抓到的两个真问题，PR #19 内）：
  ① 兜底上报原用 XHR 直连 `u-claw.org.cn`，被 `connect-src` 拦 → 改走宿主注入的
  `__TAURI_INTERNALS__.invoke("report_bug")`（Rust 先落 `crash.log` 再发网络）；
  ② 兜底页「重新加载 / 下载最新版」原为 `innerHTML` 里的 `onclick`，被 `script-src-attr`
  拦到点不动 → 改 `addEventListener`。两处都保持 ES5、不依赖前端包。
- **「在线作图」改名「在线创作」**：该站外入口覆盖作图/视频/音乐，不再只叫作图（PR #21）。
- **工作台成为独立配置目标**：「AI 设置」可单独给工作台对话换模型（与 Claude Code 共用驱动
  文件但有自己的入口与回读）；magpie 由 CLI 换为官方桌面版，按 release asset 校验 SHA-256。
- **对话面板不再「认不出」报错，也不再替客户做决定**：5 类上游/启动错误改人话；`api_retry`
  事件显示「正在自动重试」且不再给静默看门狗打卡；失败原文脱敏落 `chat.log`；权限模式跟随
  客户自己在 `settings.json` 的 `permissions.defaultMode`；Bash 超时恢复官方 600s；图片附件
  把真实路径交给模型；原味 TUI 补「回到对话」；起手词 27 条 4 场景收敛为 3 条扁平。
- **其它**：维护助手接入图片粘贴/识图；AI 创作脚本给 curl 加 `--noproxy *`（Windows 系统代理
  不再拦本地 CDN）；`NoWindow` 在非 Windows 构建补 `cfg_attr allow`；loopback curl SSE 测试去抖。
- 版本号四处同步到 1.4.11。

## 1.4.10（2026-10-22）

- **「我的 AI」保持 1.4.9 的瓷砖墙布局**（当天下午曾试过极简首页 + 独立软件库，用户看过真机后拍板
  恢复原布局：「之前的我的 AI 布局就不错，没看到你现在的好在哪里」）。新版首页、软件库页与其出图脚本
  全部删除；**页头不加 token 提示**（用户口径：「消耗多少 token 可以提示，但是不要制造焦虑」——
  用量仍只在对话每轮尾注与「AI 设置 → 用量」里出现）。
- **省 token 三刀**：① AI 工具目录**开箱一个技能包都不铺**（以前默认 3 个；每个包的 SKILL.md 都会进
  每轮上下文。想用的仍在「技能包」页按需装，手装的不会被清理）；② 不再自动往别家 AI 的全局记忆里挂
  「说明书指针」，升级时一次性摘掉旧指针（动作 `runtime.identity.link` 仍可手动用）；③ 对话历史硬上界
  4 万 → **2.4 万字符**。
- **修 1.4.9 的三个技能包/装机文案问题**：① 默认包卸载后**下次启动会被重新铺回**（1.4.9 里删不掉）；
  ② 1.4.9 之前手动装的包没有账本，升级时被当成「非默认包」误删（和 1.4.9 更新说明相反）——
  现在只清 1.4.7–1.4.9 默认铺过的那 3 个，盘上有、账本没有的包会被「认领」成客户自己装的；
  ③ 装机收尾仍宣称「AI 协同已打通、照着 uking-teamwork 分工」，而这个包 1.4.8 就下线了 ——
  改成如实说「作图/视频技能已装好」，多 AI 调用改说「终端里跑 claude -p / codex exec」。
- **小白引导三改**（用户口径：「普通小白用户，能搞定安装和使用不？」）：① 一键装完**直接落到「工作台」**
  并给一句可以照着说的话（不再让小白自己在图标墙里猜「然后呢」）；② 工作台里**余额为 0 时给
  「去充值」按钮**（不再只闪一句提示）；③ 维护助手的 AI 交接**自动发送**（用户点「让 AI 来安装 /
  让 AI 修」本身就是同意，发送前仍有余额门禁，余额 0 会弹充值而不是静默扣钱）。
- **除非必要，不然不装技能包**（用户当晚口径）：AI 设置「自动配好」和装机向导「一键全安装」
  **不再顺手往 AI 工具目录里塞技能包**；撤掉「装作图能力」推荐横幅；「技能包」页顶部加一句警示
  （不装也能用软件自己的作图 / 出 Word / 出 PPT）。默认仍是 0 个，只有用户手动点才会装。
- **magpie 重新上架**：在「可安装」里能找到并安装（装机清单里的 SHA-256 校验项沿用）。
- **每轮底座**：只读命令 `context_bill`（Claude Code 本体常量 + 技能/记忆文件真实统计），目前只有
  页头一行入口，不做卡片区。
- 版本号四处同步到 1.4.10。

## 1.4.9（2026-10-21）

- **技能包再减一档**：AI 工具目录里**只留 3 个默认包**（aigc / office-read / workbench），其余 5 个（ppt / docx / xlsx / cad / office-edit）只保留在 `~/.uking/skills`，供软件自己的「出 PPT / 出 Word / 出 Excel / 出 CAD 图纸」动作调用 —— 那些动作不经过 AI 上下文，不花 token。老机器上多铺的包会在启动同步时从各 AI 工具目录精确清掉。
- **客户自己装的包不会被删**：新增 `~/.uking/skills-user.json` 记录手动安装的包，启动清理时跳过。
- 效果：AI 每轮要读的技能说明从 8 份降到 3 份（约再省 1.6 万字符/轮）。
- 版本号四处同步到 1.4.9。
## 1.4.8（2026-10-21）

- **技能包做减法（14 → 8）**：下线 `uking-vision` / `uking-teamwork` / `uking-web` / `uking-mail` / `uking-browse` / `uking-pdf` 六个包；老机器升级后由 `prune_retired()` 从各工具落点精确清掉（只认这几个名字）。保留：workbench / aigc / ppt / docx / xlsx / office-read / office-edit / cad（CAD 与 office 三件套是应用内动作直接调用的脚本，必须留）。少 6 份 SKILL.md = 每轮 AI 上下文少约 2.2 万字符。
- **对话成本收窄**：发送前的历史硬上界从 12 万字符降到 **4 万**（约 1/3）；**维护助手此前是全量重发历史**，现在也走同一套裁剪（`trimHistoryForPayload`）。
- 工作台内置模板 `creator` 去掉已下线技能的引用（否则校验不过）。
- 官网：页脚加 **GitHub 开源仓库** 链接；「最新动态」补 1.4.8 发布说明。
- 版本号四处同步到 1.4.8。
## 1.4.7（2026-10-21）

- **让「说明书」真的被发现**：启动时生成 `~/.uking/llms.txt` 之后，顺手把指针块挂进 Claude Code / Codex / 用户 AGENTS.md 的全局记忆文件（只增不删、首次留底 `*.uking-bak`、幂等可撤销）。此前只有生成没有挂载 —— conformance 在客户机上实测 `runtime.identity.inspect` 一直 not_ready，而界面上已经没有 identity 页，用户没有别的路。
- 全表体检（88 项）：70 通过 / 17 跳过 / 1 失败（`browser.snapshot` —— 本机 Chrome 无沙箱环境问题，与产品逻辑无关）；4 条 recipe 全通过；11 个工具的可启动性全部 ready 且 GUI 六个真启动成功。
## 1.4.6（2026-10-21）

- **修正 AI 设置里的残留工具**：Qwen Code、Crush 已随工具目录下架，但「AI 设置 → 工具」页还把这两个当卡片列着（显示「未接管」）；两个 Tab、target 映射与标签一并删掉。
- **侧栏「设置」入口修好**：点齿轮会切到「AI 设置」并滚到页底的外观/检查更新/技术支持那一段（之前如果在设置页内点，看起来像没反应）。
- **升级失败兜底**：「我的 AI」工具卡新增「升级失败？让 AI 修」——把这台机器的脱敏现状交给维护助手（新开一条对话并把提示词填好）。
- 版本号四处同步到 1.4.6。
## 1.4.5（2026-10-21）

- **海外模型默认不再列出**：模型目录删掉「海外」贵档（Claude Sonnet/Opus 5.5、GPT-6 Astra、GPT-6.1 Sol），默认只剩 3 个国产模型（DeepSeek V4 Flash / V4 Pro / Kimi K3）。目录两份同步到 v3。
- **logo 修正为官方素材**：Codex CLI / Codex 桌面版改用 OpenAI 官方 blossom（深色 tile + 白色 mark，跟微软商店官方包一致）；Hermes 换成 Nous 官方 app icon（去掉带外框的 NOUS 徽章）；ClawX 换官方纯蓝龙虾 mark；codex/openai 的 SVG 改 currentColor，浅色主题不再空白。WorkBuddy / UU 远程 / pi / OpenCode / DSH 逐个核过官方来源并记进 NOTICE。
- 侧栏页脚新增「设置」小入口（语言 / 主题 / 检查更新 / 技术支持都搬进 AI 设置后，留一个路标，不然用户找不到深浅色切换）。
- 版本号四处同步到 1.4.5。
## 1.4.4（2026-10-21）

- **工作台继续做减法**（用户拍板「可以删」）：
  - 右侧「预览」面板删除（图片/网页/文档不再在应用内看；产出文件改走系统默认程序打开）；
  - 终端旁的文件栏删除；右侧只剩「终端」；
  - 会话列表的 git「新建工作树」删除（顺带发现后端从来没有对应命令，那颗按钮本来就是死链）；
  - 顶部「大脑」下拉删除（只有 Claude Code 一个底座，没有可选项），改成纯标题。
- **侧栏页脚再减一项**：充值按钮从侧栏页脚撤掉（走「AI 设置 → 账号 · 充值」）；页脚只剩版本号/官网。
- **维护助手页头**：余额/重查/充值按钮收起（余额门禁仍在发送前判定，失败用 toast 说清楚）。
- 版本号四处同步到 1.4.4。
## 1.4.3（2026-10-21）

- **侧栏页脚继续减负**：语言 / 主题 / 检查更新从侧栏搬到「AI 设置」页脚（和「技术支持 · 报告问题 / 官网」同一行）；侧栏页脚只剩「一键充值」+ 版本号/官网。
- **AI 优化大师按钮精简**：撤掉「加杀软白名单·提速」「晒体检分」两个按钮（能力仍在 `addDefender`，使用数据里的建议卡还会用到），主操作只留 一键优化 / 让 AI 给优化建议 / 一键复原 / 重新体检。
- **交接提示词修复**：点「让 AI 给优化建议」等交接按钮时，现在会**新开一条维护对话并把提示词预先填进输入框**（之前因维护助手按进入重挂载，提示词会在第二次挂载时丢掉）。
- 版本号四处同步到 1.4.3。
## 1.4.2（2026-10-21）

- **维护助手支持多会话**：左侧新增「维护记录」列表 + 「新对话」按钮 —— 每次新开一条对话，历史记录保留在 `~/.uking/chats/`（点回看、可删除）；首条用户消息自动当标题。
- **官方 logo 补齐**：WorkBuddy（原紫色 W 兜底）、UU 远程（64px 糊图→256px 官方 app icon）、Hermes（吉祥物头像→Nous 官方矢量标，随主题反色）、DeepSeek Harness、magpie 换成官方素材，11 个工具卡片全部命中官方图。
- **AI 创作新增「在线作图」入口**：一键用浏览器打开 https://tu.u-claw.org.cn/ 。
- 版本号四处同步到 1.4.2。
## 1.4.1（2026-10-21）

- **工作台回到原样**（用户拍板）：U-Chat 恢复 Claude Code 为底座，对话工作台 + 终端工作台 + 会话列表；上一版的「内嵌精简工作台」撤销，维护助手退回维护场景（装机失败 / 体检异常 / 侧栏「更多」），且每进一次都是全新对话框。
- **我的 AI 收敛到 11 个工具**：Claude Code、Codex CLI、Codex 桌面版、ClawX、Hermes、DSH、pi、OpenCode、UU 远程、WorkBuddy；magpie 转入隐藏（不出现、不主推，已装的仍可检测/启动）。其余（MiMo Code、CodeBuddy、Qoder CN、Kimi Code、Qwen Code、Crush、Gemini CLI、Grok Build、Harness Doctor、Cline、Claude 桌面版、OpenCodex）下架，装机清单两份同步到 v66。
- **GUI 工具点开就开窗**：magpie 改为图形启动（和 DSH 一样直开窗口，不再塞进终端）；其余 GUI 工具维持直接打开。
- **装机向导新增「让 AI 来安装」**：勾选后跳过自动安装，直接把脱敏安装任务交给维护助手。
- **侧栏减负**：页脚不再放「技术支持」（改到 AI 设置页底部）与 GitHub / 提交 PR 两条；核心四项 = 工作台 / AI 创作 / 我的 AI / AI 设置。
- **工作台再精简**：右侧去掉「文件树」入口；会话列表不再出任务护照。
- 修复：`pnpm build` 的 vite 收尾在 TEMP 被占用时误报 Access denied（环境侧，构建时把 TEMP 指向仓库内目录即可）。
## 1.4.0（2026-10-19）

- 精简维护助手（分支 `feat/slim-maintenance-assistant`）：删「进阶 / App 版」与「U 盘工具盘」页及 `usb_genie.rs`/`usb_targets.rs`（13 个 USB 动作，parity 动作数 75→62；`DriveSlot`/`enumerate_drive_slots` 搬进 `installer.rs` 保装机发现外接盘能力）；常驻挂载换 `MaintenanceAssistant`，装机失败改「整理脱敏任务包 → 转轻助手 / 复制给外部 AI」，删 `aiRepair` 链；侧栏页脚唯一「一键充值」入口。
- OpenCodex 0.5.0 随包：`resources/OpenCodex.exe` 经 `include_bytes!` 打进 u-king-mini.exe（新增 `opencodex_bundle.rs`，仿 `airuntime.rs::ensure_ukrt` 按需释放到 `~/.uking/opencodex/`），工具目录注册为可启动工作台（GuiApp），仅 Windows。
- 工具注册与推荐收敛：magpie 上架（install-windows.json v65，只装 CLI，SHA-256 校验后落 ~/bin）；推荐名单补 pi（claude/codex/hermes/dsh/pi 五主推）；WorkBuddy 重新进目录（action=url，不主推）。
- 左侧栏底部新增「GitHub」源码仓库和「提交 PR」入口；收起侧栏仍可通过图标访问，支持中英文与键盘操作。
- 便携启动器 TEMP 写探针回退，U 盘拔出时不再让 SQLite 炸在不可写 TEMP；装机验收加输出门禁 + 冒烟，拦 Bun 壳 / MiMo SQLite 假通过。

## 1.3.8（2026-10-04）

- 按收敛方案第 3、4 步证据表删除零用量功能（存档标签 `archive/pre-delete-2026-10-04`，执行记录见 `docs/收敛方案-2026-10-03.md` §8）：创作画布、一键成片 Reel、网站 GEO 体检（含内嵌技能包）、备份/同步、任务看板、泊舟、企业托管 org、团队空间残留、厨具工具箱页、DSH 插件页、夜班助手 + 定时任务 + 防休眠（去掉常驻调度线程）、uu-switch、专家墙 + 招人、Token 水电表、免费路由、openclaw2。
- 工具目录删 12 个：harness-doctor / qwen-code / crush / hermes-app、grok-build / muse-code / antigravity-cli、obsidian / doubao / qwenwork / workbuddy / open365；装机清单条目暂留（老客户端热下发要用）。
- Token 压缩机退役：`rtk_retire.rs` 保留 `rtk-hook` 空壳放行，启动时只摘 U-King 写的挂钩（新包装器 + `.uking/tools/rtk/` 下的老写法），先备份、解析失败不写、原子替换并读回。
- 说明书只删页面与身份/密钥设置，保留 llms.txt 生成与终端「让 AI 说中文」；技能包清单从专家墙搬到「技能包」页；侧栏 9 → 8 项。
- 测试与闸门：GLM 下架后三处单测、回归脚本 Codex 默认模型断言修正；新增无头探针 `scripts/shot-converged-ui.mjs`。

## 1.3.7（2026-10-04）

- 界面收敛（`docs/收敛方案-2026-10-03.md`，只藏不删，撤下的页面与深链全部保留）：侧栏 16 项减到 9 项——首屏「我的 AI / 工作台 / AI 创作 / AI 设置」，更多「U盘工具盘 / AI 优化大师 / 本地大模型 / 进阶」，实验室「夜班助手」。
- 对话工作台与终端工作台合成一个「工作台」，页内切换对话 / 终端；同一个工作台实例，终端会话不受影响。
- 「装机 · 体检」改为「我的 AI」右上进入的「体检 · 升级」子页；装机向导、备份同步、厨具工具箱撤出侧栏。「我的 AI」可安装区分「推荐 / 更多 AI 工具（折叠）/ 日常软件（折叠）」，首页补「升级 / 修复」重装口与终端快照「一键重开」条；首页不触发体检。
- 「虾盘云 · 充值」并入「AI 设置 → 账号 · 充值」，Token 水电表并入「用量账单」；同页只保留一份钱包卡，设置页余额跟随全局钱包状态刷新。体检卡未充值不再标红催充。教程、报错指引、体检报告里的旧页面名同步改准。
- 修复自动更新重启后新建对话消失、会话 id 跨重启撞号；无对话内容的会话有文件夹即落盘。
- 拖入的图片当场暂存副本，坏附件可单张移除，识图失败不再死循环重发。
- 虾盘云模型目录热下发：一份 `xiapan-models.json` 管对话 / 作图下拉清单与「能不能看图」（内嵌兜底 + 线上 version 更大才覆盖）；对话模型 7 个，下架 GLM-5.3 / 5.3-flash 与上游已下线的 gemini-3.5-flash，作图 2.5 换为可出图的 gpt-image-2.5-flare。DSH / OpenClaw 的识图声明改读目录，DSH + 虾盘云 deepseek-v4-flash 可发图。
- 工作台对话的「大脑」只留 Claude Code（只藏不删）：下拉换成静态标签；海报·短视频、作图、视频、文案、翻译 5 位专家默认改用 Claude Code。「让 AI 帮我修」三个入口仍走 U-King 轻助手直连兜底（要修的可能正是 Claude Code），这类会话与任务护照交接落到其他大脑时，下拉保留切回 Claude Code 的一项。
- Claude Code 失败卡片优先显示真正的 API 错误，不再被 `[claude-code:unrecognized_model]` 诊断行顶掉。
- 补齐 MiMo Code、CodeBuddy Code、Qoder CN 等 8 个工具的品牌图标；点启动只探测单个工具，开终端不再顺带下载便携 PowerShell 7。
- 闸门：新增模型目录两份一致检查与会话 id 撞号断言；泄漏检查跳过 `.gitignore` 已挡目录，i18n 棘轮修到 0 条时不再提前退出。

## 1.3.6（2026-10-02）

- 新增 MiMo Code、CodeBuddy Code、Qoder CN CLI 的官方安装、检测、顺序批量安装与项目目录启动；提供官方配置与登录说明。
- CodeBuddy 默认使用国内账号环境，保留用户已有环境选择；Qoder CN 安装前拒绝官方尚不支持的 Windows ARM64，避免无效下载和重试。
- 装机清单 v61，两份同步；补齐 Node 最低版本、可选平台依赖、必要安装脚本和命令转发器名单。
- 为新工具的命令安全校验、环境保留和架构限制增加验证，并扩展界面安装与配置说明绑定检查。

## 1.3.5（2026-10-02）

- 修复 AI 工具启动目录与命令没有传入独立终端的问题；CLI 启动可选择项目文件夹，并记住最近目录，内置和系统终端统一调用启动动作。
- 新增 Claude 桌面版、Kimi Code、Grok Build、Muse Code、Antigravity CLI 安装入口；工具中心支持多选后顺序安装，日常软件可从同页进入。
- 桌面应用以实际可执行文件判断安装状态，显示可读取的版本号；Claude 桌面版与 Claude Code CLI 分别检测、启动与配置。
- 已配置模型、自带 Key 和官方登录状态在启动与批量安装时保留；Claude 桌面版提供官方模型网关配置说明。
- 装机清单 v60，两份同步；Claude 桌面版增加国内原版安装包镜像，核验官方 SHA256 与签名；补齐 Kimi 与新增 CLI 的命令搜索路径，安装后验证真实命令或桌面程序。
- 加固带中文、空格与特殊字符的工作目录，以及外部终端启动、子进程检测超时和失败提示。

## 1.3.4（2026-10-01）

**用户可感知**

- 首页改为「我的 AI」图标墙 + 行内展开详情（双击启动、默认展开上次用的、按真实 LaunchMode 显示打开方式）；AI 工具中心页（工具→模型→启动一屏）。
- 换模型入口改读后端 TOOL_SPECS.config_target：pi / OpenCode / DSH 也能在卡片上换；读不到模型不编造。切模型时 JSON/TOML 解析或读取失败拒写，Codex 只换自有块，Windows 原子替换。
- 装机失败 Top 修复：npm 全局安装带 --allow-scripts（npm 12 拦 postinstall）；子进程输出按行 UTF-8/ACP 解码，verify 瞬时锁重试 ~29s；便携 Node 目录清不掉先停占用进程；系统 Node 缺 npm 改装便携版；repair 前置 ensure_node；上报保首错，预检拦截与 UAC 取消不建 issue。
- Codex 桌面版提权安装兜底（新版 MSIX 带 LocalSystem 服务，0x80073D28）。
- DeepSeek Harness（Windows）改走官方桌面版静默安装；换模型写 ~/.dsh/settings.yaml 并提示重启生效。
- 新增动作 runtime.aitool.install（CLI/MCP/U-Chat 可调装机）；U-Chat 起手词加「安装与修复」。
- AI 工具官方图标 + NOTICE 第三方商标与图标许可声明；uu-switch 入口下架。
- 创作画布标签加「打开在线版画布」；客户端模型清单补 GLM-5.3 / 5.3-flash。
- 装机清单 v57（两份同步）：claude-code 补跑 install.cjs、npm 工具 repair 前置 ensure_node、codex-app 0x80073D28 提示、openclaw 放行 koffi/esbuild/protobufjs 安装脚本。

## 1.3.3（2026-09-24）

**用户可感知**

- U-Chat 对话框支持直接 Ctrl+V 粘贴截图/图片，不必再手动拖入；剪贴板同时有文字时文字优先粘贴（应对 Office 复制带位图的情况）。
- 识图默认改用 DeepSeek 原生 deepseek-v4-flash（虾盘云），qwen3.7-flash 降为可选项。
- ClawX / OpenClaw 走虾盘云时，deepseek-v4-flash 在供应商路由里声明原生收图；主模型不收图（如 deepseek-v4-pro）时自动兜底 imageModel 到 deepseek-v4-flash，不再只存图片引用不分析；用户自己配置的 imageModel 不受影响（该逻辑在 `apply_openclaw_agent_to_home` 写配置时生效，已装机器需在 AI 设置里重切一次驱动或更换 Key 触发一次配置重写才会生效）。
- 长图自动分块识图，提升识别准确率，并修正 deepseek 闸门判词。
- 对话工作台的终端不再显示估算金额，改为展示真实 token 数。
- 拉出的独立终端窗口补装全局拖放监听，支持拖放文件；路径含特殊字符时自动加引号。
- 一键成片：提交结果未知时先核实再重投，不静默重复扣费。
- 工具「能不能启动」的判断改为真跑一次 `--version`：终端里实际会用到的那份坏了（平台二进制缺失等）时，不再显示「就绪」，而是提示已损坏，并指出 PATH 后面有没有一份好的副本。
- 网络体检会读终端标签实际拿到的代理（`~/.zshrc` 等设置的），并检查本机代理端口有没有程序在监听；代理软件换了端口、rc 文件里还写着旧端口时会直接告警。
- macOS 装机验证改为检查 U-King 刚装进 `~/.local/bin` 的那份，不再被 PATH 前面 Homebrew 里残留的坏副本误判为失败；如果终端里会先用到那份坏的，装完会明确提示。
- 装机修复后仍失败时，失败原因会写进安装日志（此前日志停在「验证：…」，看不出结局）。
- U 盘工具盘：支持 self_bind 凭据模式；launch-agent.cmd 返回真实退出码。

**开发者**

- 新增 `term::terminal_shell_env()`：按终端标签同样的方式起一次登录 shell，读取实际生效的环境变量（缓存 30s，8s 超时）；`resolve_on_terminal_path` 改为以它的 PATH 为准。
- `runtime.tool.inspect` / `runtime.tool.launch` 新增 `broken` 状态；`runtime.network.inspect` 新增 `terminal_proxies` 字段，时限 5s → 15s。
- 泄漏闸门路径锚定规则修复，恢复被通用目录名遮蔽的扫描覆盖。
- Hermes：补 opencode 会话头，清理 .env 滚动备份。
- 本地引擎探测改为有界超时；Mac 发版保持签名级别；DeepSeek Harness 安装器更新到 0.1.5-rc.2；官网新增英文落地页。
- 发版脚本 SSH 子进程关闭 stdin，避免非交互场景挂起。

## 1.3.2（2026-09-11）

**用户可感知**

- 修复内嵌终端的滚动、粘贴和 ANSI 颜色显示；对话与终端工作台入口更清楚。
- 技术支持改为网页入口；本地模型入口收敛为 Ollama 与 llama.cpp。
- 本地引擎检测增加查询时限，服务响应缓慢时及时返回，并避免重复查询模型列表。
- AI 体检结果可一键复制，并自动交给对话工作台继续给出优化建议。
- 多个供应商测速同时进行时，请求正文不再互相串位。
- 创作画布入口保留待后续上线，本次不开放该功能。

**开发者**

- 供应商请求的临时 JSON 文件改用进程内唯一序列，避免并发 curl 请求覆盖彼此正文。

## 1.2.1（2026-09-01）

**Initial public release（首次公开发布）**

- 本仓库自 2026-09-01 起为唯一公开开发仓；此前为私有开发（历史含发布二进制与内部文档，未迁移）
- 功能与私有期最后一个内部版本一致：对话式装机向导、模型供应商切换、应用内终端、多 AI 工作台
- 开源前完成了全树敏感信息审计（客户标识、内网拓扑、供应链命名已脱敏；细节见 `scripts/check-leak.mjs` 闸门）

## 0.9.76（2026-07-28）

**用户可感知**
- 修复「出图失败：请求太频繁」——**根本不是你点太快**。gpt-image-2 的海外上游服务出口 IP 被
  Cloudflare 限速（error 1015），全量 429，等多久都不会好。已把 gpt-image-2 的上游路由切回备用线路（服务端改动，无需升级即生效）
- 作图恢复模型可选：新增「通义千问图片 · 阿里」（国内直连，最稳）和「Seedream 4.0 · 字节」。
  以前只有一个模型且下拉被藏起来，默认模型一挂客户**在界面上找不到任何逃生口**
- 某个模型的上游挂了时，后端自动换阿里直连重画一次，客户零操作（出图后如实告知换了谁）
- 出图失败的建议改成按「哪种失败 + 哪个模型」给。旧文案对所有失败都回一句「建议改用 GPT Image 2」——
  而客户正用着它，等于把人劝进死胡同
- 「意见反馈」页新增**远程协助**：一键开启后显示协助编号发给作者即可远程排查，
  可随时停止、2 小时自动断开、每条远程命令都记进本机审计日志（默认关闭，需主动开启）

**开发者**
- `providers.rs`：新增 `is_upstream_outage` + 两个分场景兜底常量。**安全拒绝**兜到 seedream（审核宽松），
  **上游故障**兜到 qwen（供应商独立）—— 查路由表发现 seedream 和 gpt-image-2 走同一家上游，
  兜过去等于原地踏步
- 新增 `remote_assist.rs`（独立可插拔）+ 无头自检 `--assist-test [保持秒数]`。
  2 小时超时原本在 `agent.ps1` 外壳里，直接起进程会绕过，故模块内自带看门狗；
  停止只按 PID + 校验路径，绝不 `taskkill /IM agent.exe`
- 服务端图片代理模块：429 分「上游限流」和「我方限流」两种归属。
  旧代码一律归成 `Severity:"user"` + 「避免连续快速点击」，把全量事故标成用户问题
- `models.ts`：加模型前必须逐档跑 `IMAGE_SIZES`（wanx2.1-t2i-turbo 非方图必炸，故意不收）

## 0.9.70（2026-07-26）

**用户可感知**
- 修复 Token 压缩机开了也不生效：hook 改写出的裸 `rtk` 不在 PATH 上（`fix(rtk)`）
- 「安全卸载」足迹扫描 release 6.2s → 2.6s，输出逐字节一致（`perf(cleanup)`）
- 新增「更新日志」弹层：点侧栏版本号查看（服务端 `version.json` 的 notes/history 以前从没被渲染过）
- 能力卡改报「能不能用」而非「装没装」：rtk / ollama / geo 带 `ready` + `blockers`（`feat(actions)` readiness）

**内部**
- 影核协议改造：33 个动作（17 只读 + 16 写），27 个老 command 变薄壳，GUI / CLI / MCP 三面共用一份核心
- 写动作核心强制确认 + `expected_state_version` 乐观并发；`destructive` 类单独标注
- `action conformance` 通用回归跑道（33/33）+ `action bindings` 绑定核对 + `mcp serve`
- 本地用量统计流式读 + 预筛，release 快 35%（`perf(usage_local)`）
- 小程序运行时内核（清单 / 安装 / 无头执行 / 权限 / 产出箱 / 图像原语），**暂无 UI 入口，对用户不可见**

## 更早

```
2026-07-26|fix(miniapp): 认一组规范版本，别死钉一个 + warpPerspective 原语
2026-07-26|feat(actions): readiness 约定 —— 动作回答「能不能用」，不是「装没装」
2026-07-26|security(miniapp): 无头执行上 Node 权限模型 —— 「密钥不下发」原本是假的
2026-07-26|fix(rtk): Token 压缩机开了也不生效 —— hook 改写出的裸 `rtk` 不在 PATH 上
2026-07-26|feat(miniapp): uking.image.* 宿主图像原语 + 产出箱接线
2026-07-26|feat(mcp): mcp serve —— 影核第三个面，AI 直接驱动 U-King
2026-07-26|feat(actions): GUI 控件挂 data-action-id + 绑定核对（宪法 14/15 收口）
2026-07-26|feat(actions): 影核协议波次 3 —— 进度协议 + 最危险的 5 个长任务进核心
2026-07-26|feat(actions): 写动作门禁补全 —— 11/11 全部进核心，新增 destructive 类
2026-07-26|feat(actions): 影核协议第三波 —— 写动作 + 核心强制的确认与乐观并发
2026-07-26|perf(cleanup): 足迹扫描改并行探测（release 6.2s → 2.6s，结果逐字节一致）
2026-07-26|perf(usage_local): 流式读 + 便宜预筛（release 快 35%，结果逐字节一致）
2026-07-26|refactor(actions): 影核协议第二波 —— 只读诊断迁完 + 入参真的会校验
2026-07-25|refactor(actions): 影核协议第一波 —— 动作核心去业务化 + 通用回归跑道
2026-07-25|feat(miniapp): 产出箱 artifacts.rs —— 无头调用交引用不交像素
2026-07-25|chore: 版本推到 0.9.70（小程序功能所在版本）
2026-07-25|feat(miniapp): 小程序运行时内核 —— 清单/安装/无头执行/权限
2026-07-25|feat(miniapp): uking:// 协议 spike + 小程序 IPC 门禁
2026-07-25|release: 0.9.69 Mac universal 产物（CI run 30160203783）
2026-07-25|release: 0.9.69 version.json（运行时自愈 + 意见反馈增强 + backup 修复 + 反馈UI）
2026-07-25|release: 0.9.69 版本号四处对齐（+ Cargo.lock）
2026-07-25|polish(sidebar): 意见反馈入口归入页脚工具组，不再突兀
2026-07-25|feat: 意见反馈诊断增强 —— 粘贴截图 + 自动带装机日志 + AI 崩溃取证
2026-07-25|fix(backup): 别再按裸镜像名杀 Claude——还原/测试会端掉用户正在跑的 AI 会话
2026-07-25|fix(installer): 便携 Node 也上自愈——补齐「一套确定的运行时」
2026-07-25|fix(installer): 便携 Python 自愈——根治 ~17 个客户机装机 bug
2026-07-25|release: 0.9.68 Mac universal 产物（CI run 30149037563）
2026-07-25|release: 0.9.68 version.json (命令守卫/优先级修复 + 意见反馈 + 崩溃修复 + 安全卸载)
2026-07-25|chore: bump Cargo.lock to 0.9.68
2026-07-25|feat+fix: 0.9.68 —— 影核协议命令守卫 + 意见反馈 + 演示卸载绿色版 + 安全卸载逐项清理；修 #191 崩溃
2026-07-24|feat(uuswitch): 一键导入改「直接写 SQLite 库」—— 老用户也可靠生效，只增不覆盖
2026-07-24|feat(providers): 驱动回显以活配置为准（claude/codex）—— 和 uu-switch/外部改动同步
2026-07-24|release: 0.9.67 Mac universal 产物（CI run 30060794285）
2026-07-24|release: U-King 0.9.67 —— 修影爆「技能脚本缺失」(aigc 脚本内嵌 exe 自释放)
2026-07-24|fix(yingbao): T-King「技能脚本缺失」修复 —— 内嵌 aigc 脚本 + 运行时释放兜底
2026-07-23|release: 0.9.66 Mac universal 产物（CI run 30020024522）
2026-07-23|release: U-King 0.9.66 —— uu-switch 一键导入(虾盘云 Claude+Codex + 在用配置) + 影爆修可用模型卡死
2026-07-23|fix(yingbao): T-King「可用模型」永不卡死 —— list-models 加 20s 超时 + 前端重试
2026-07-23|feat(uuswitch): 导入扩到 Codex + 在用配置 + 摸清 cc-switch v3.18 DB 存储模型
2026-07-23|feat(uuswitch): 一键把虾盘云导入 uu-switch —— U-King / uu-switch 切换等效
```
