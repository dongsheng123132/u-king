/** 英文覆盖字典 · 工作台面板 + 终端页（opencodex/panels/*, term/*, TerminalPage）。 */
export const panels: Record<string, string> = {
  "回看较早输出（也可在终端内滚动鼠标滚轮）": "View earlier output (you can also scroll the mouse wheel in the terminal)",
  "回看较早输出": "View earlier output",
  "回到最新输出": "Jump to latest output",
  "可以先写下一条，等本轮结束后手动发送": "Draft your next message and send it when this turn ends",
  "草稿 · 尚未发送": "Draft · Not sent",
  "正在启动": "Starting",
  "正在等待回复": "Waiting for a reply",
  "正在使用工具 · {name}": "Using a tool · {name}",
  "正在思考": "Thinking",
  "正在回复": "Replying",
  "已用 {d}": "Elapsed {d}",
  "已有 {d} 没有新进展，可停止本轮": "No progress for {d}. You can stop this turn.",
  // ChatPanel.tsx —— 任务对话面板
  "{agent} 退出码 {code}": "{agent} exit code {code}",
  "⚠️ 对话失败：{msg}\n（多半是 {agent} 没接驱动 / 没装。点上方「去配驱动」一键修。）":
    "⚠️ Chat failed: {msg}\n(Likely {agent} has no driver configured or isn't installed. Click “Set up” above to fix it in one click.)",
  "\n[启动 {agent} 失败: {err}]": "\n[Failed to launch {agent}: {err}]",
  "还没装 Claude Code —— 这里的对话靠它驱动。先去装一下。":
    "Claude Code isn't installed yet — chat here runs on it. Install it first.",
  "去装机": "Set up",
  "和 {name} 对话": "Chat with {name}",
  "在 ": "Working in ",
  " 里干活。工具调用、文件改动会以卡片和内联 diff 展示。":
    ". Tool calls and file changes are shown as cards and inline diffs.",
  "{name} 正在干活…": "{name} is working…",
  "给 {name} 发指令（@ 引用文件，/ 调指令 · Enter 发送）":
    "Message {name} (@ for files, / for commands · Enter to send)",
  // 工具名人话化（对话里每一轮都出现，是最该翻的一批）
  "运行命令": "Run command",
  "看后台输出": "Check background output",
  "停掉后台命令": "Stop background command",
  "查看文件": "Read file",
  "新建文件": "Create file",
  "修改文件": "Edit file",
  "改笔记本": "Edit notebook",
  "查找文件": "Find files",
  "搜索内容": "Search content",
  "打开网页": "Fetch page",
  "上网搜索": "Web search",
  "派了个小助手": "Delegated to a sub-agent",
  "列执行计划": "Made a plan",
  "确认方案": "Confirm plan",
  "执行指令": "Run command",
  "调用外部工具": "Call external tool",

  // 报错人话化（认得出才给准话；认不出的走下面那条「我没认出」）
  "⚠️ {what}\n\n**怎么办**：{how}": "⚠️ {what}\n\n**What to do**: {how}",
  // 「完整功能在哪」的唯一一条引导：**只指路、不代跑**（会审判据：教客户用原版最多一条文案，不做交互）。
  "要更全的功能（斜杠指令 / MCP / 跑长任务）？点顶栏「终端」切过去，敲 claude 回车就是原版。":
    "Need the fuller feature set (slash commands, MCP, long-running tasks)? Switch to the terminal in the top bar and type `claude` — that's the original.",
  "知道了": "Got it",
  "⚠️ {agent} 这一轮没跑成，但**不是没装好，也不用重装**。\n\n可以按顺序试：\n1. 隔一会儿重发一次 —— 多半是上游一时没接住；\n2. 还不行就在顶栏「换模型」换成 DeepSeek Flash 再发；\n3. 都不行就点上方「技术支持」，把下面这段原文发给我们（**这段原文别删**，它是唯一能定位问题的东西）。":
    "⚠️ {agent} failed this turn — but **nothing is misinstalled and a reinstall won't help**.\n\nTry in order:\n1. Wait a moment and resend — usually the upstream just didn't take it;\n2. If it still fails, switch models (top bar → DeepSeek Flash) and resend;\n3. Otherwise hit “Feedback” above and send us the block below (**keep it intact** — it's the only thing that can locate the problem).",

  // 「起不来」和「跑起来又挂了」分开处置：只有前者才该去重装/重配驱动。
  "这个 AI 起不来（装的时候没装完整，或者被系统拦了）":
    "This AI can't start (the install is incomplete, or the system blocked it)",
  "点上方「去配驱动」一键修；修不好就去「装 AI」页重装一次，装完会自动验证。这条跟余额、网络都无关。":
    "Use “Set up” above to fix it; if that fails, reinstall from the “Install AI” page — it verifies itself afterwards. This has nothing to do with your balance or network.",
  // 5xx 以前整类为空，全落「我没认出」（见 ChatPanel::humanizeError 注释）。
  "上游服务器忙不过来（不是你操作的问题）": "The upstream server is overloaded (not your fault)",
  "等一两分钟重发一次就好。连着三次以上还这样，就在顶栏「换模型」换成 DeepSeek Flash，或者点「技术支持」把下面这段原文发给我们。":
    "Wait a minute or two and resend. If it keeps happening three times or more, switch to DeepSeek Flash in the top bar, or send us the block below via Feedback.",
  "上游服务器这次没接住（不是你操作的问题）": "The upstream server failed to handle this turn (not your fault)",
  "隔一会儿重发一次就行，不用重装、也不用重配驱动。连着三四次都这样，就点「技术支持」把下面这段原文发给我们。":
    "Wait a bit and resend — no reinstall or provider reconfiguration needed. If it keeps happening three or four times, send us the block below via Feedback.",
  // 只剩「退出码 N」= 原始报错没采到。
  "这一轮跑挂了，但报错原文没拿到": "This turn failed, but the original error text wasn't captured",
  "先重发一次（常见是上游一时没接住，重发就好）；还挂就点「技术支持」把下面这段发给我们 —— 带着退出码，我们能直接查到是哪一段断的。":
    "Resend once first (usually the upstream just didn't take it). If it still fails, send us the block below via Feedback — the exit code lets us pinpoint where it broke.",
  "账户余额用完了": "Your account balance is used up",
  // 余额还有钱、却一条都发不出去：上游按「最多可能用掉多少」预扣，见底时会被 403 挡回。
  "余额不够发起这一次请求（不是没钱，是不够垫这一次）":
    "Not enough balance to start this request (you have money — just not enough to cover this one)",
  "你的余额还剩 ¥{remain}，而这一次要预留 ¥{need}。发请求前上游要先按「最多可能用掉多少」冻结一笔，所以余额见底时会一条都发不出去。去「虾盘云」页充值，充 ¥1 就能解开；充完这条消息重发一次即可。":
    "You have ¥{remain} left, but this request needs ¥{need} held up front. The provider reserves the maximum a request could possibly cost before it runs, so a nearly-empty balance blocks every request. Top up on the 虾盘云 page — ¥1 is enough to unblock it — then resend this message.",
  "发请求前上游要先按「最多可能用掉多少」冻结一笔，所以余额见底时会一条都发不出去。去「虾盘云」页充值，充 ¥1 就能解开；充完这条消息重发一次即可。":
    "The provider reserves the maximum a request could possibly cost before it runs, so a nearly-empty balance blocks every request. Top up on the 虾盘云 page — ¥1 is enough to unblock it — then resend this message.",
  "去「虾盘云」页充值，充完这条消息重发一次就行。": "Top up on the 虾盘云 page, then resend this message.",
  "本次请求未通过身份验证": "Authentication failed",
  "请在「AI 设置」刷新虾盘云余额。若能正常显示余额但对话仍失败，请将请求编号提供给技术支持，无需发送密钥。":
    "Refresh your 虾盘云 balance in AI Settings. If the balance loads but chat still fails, share the request ID with support. Keep your key private.",
  "请检查当前服务商的登录状态，或确认 API 地址和密钥属于同一家服务商。":
    "Check your sign-in status or confirm that the API URL and key belong to the same provider.",
  "请在「AI 设置」确认当前工具使用的服务商，再检查对应的登录状态或密钥。":
    "Check which provider this tool uses in AI Settings, then verify your sign-in status or key for that provider.",
  "请求太频繁，被上游限流了": "Rate-limited upstream — too many requests",  "等一两分钟再发。反复出现就换个模型试试。": "Wait a minute or two. If it keeps happening, switch models.",
  "连不上服务器": "Can't reach the server",
  "先看看这台电脑能不能上网；开了代理/VPN 的话先关掉再试。":
    "Check this machine's internet access; if a proxy/VPN is on, turn it off and retry.",
  "这个模型现在用不了": "This model isn't available right now",
  // thinking-400（2026-09-07）：上一轮的思考记录和当前通道没对上，不是驱动问题。
  "上一轮的思考记录和当前通道没对上": "The previous turn's thinking trace doesn't match the current channel",
  "不用重装，这个跟驱动没关系。先点输入框旁边的「清空对话」，再把刚才那句话重发一次；如果刚换过模型，换回去能接上文。还出现就用「技术支持」把下面这段原文发给我们。":
    "No need to reinstall — this has nothing to do with the provider setup. Hit “New chat” next to the input box, then resend what you just asked; if you just switched models, switch back to continue the thread. If it still happens, send us the original text below via Feedback.",
  "在顶栏「换模型」里换一个（推荐 DeepSeek Flash），或去「AI 设置」重配驱动。":
    "Pick another in the top bar (DeepSeek Flash recommended), or reconfigure the provider in AI Settings.",
  // 外挂工具（MCP）连不上：原文含 ENOENT / timed out，必须排在「找不到程序」「连不上网」之前。
  "有个外挂工具（MCP）没连上": "An external tool (MCP) couldn't connect",  "这不是网络问题、也不是没装好：是那个 MCP 服务自己没起来（找不到命令 / 启动超时 / 连上就断）。它配在你自己机器的 Claude 配置里，可以让技术支持帮你看；对话框里其它事照常能用。":
    "This isn't a network problem and nothing needs reinstalling: that MCP service never started (command not found / startup timeout / dropped on connect). It lives in your own machine's Claude config — support can help you adjust it; everything else in this chat keeps working.",
  "找不到这个程序": "Program not found",
  "多半是它没装好。去「装 AI」页重装一次，装完会自动验证。":
    "It's probably not installed correctly. Reinstall from the Install AI page — it verifies automatically.",
  "这一轮聊太长了，超出了模型能记住的上限": "This conversation exceeded the model's context limit",
  "点输入框旁边的「清空对话」开个新会话，把关键信息重说一遍。":
    "Use “Clear chat” next to the input box to start fresh, then restate the key points.",
  "⚠️ 检测到这台机器的 Claude 配置里有一个很小的上下文上限（`{file}` 的 `{key}` = {value}）—— 这很可能就是这次被拒的原因：这个值连一句「你好」都装不下，新会话也很可能在发出请求前就被拒。\n\n如果你没主动设过它：先备份这个文件，再把这一项删掉（或改回 200000），然后把这句重发一次 —— 不用重装。\n\n如果这段对话本来就确实很长，也可能是它自己超了：那种情况开新会话是安全的（界面上之前的聊天记录会清掉，需要的话先另存）。":
    "⚠️ A very small context limit was found in this machine's Claude config (`{file}`, `{key}` = {value}) — that is very likely why this turn was rejected: this value cannot even hold a simple “hello”, so a new session will very likely also be refused before it is sent.\n\nIf you never set it yourself: back up that file, then delete this entry (or set it back to 200000) and send this message again — no reinstall needed.\n\nIf this conversation really was long, it may simply be over the limit: starting a new session is safe (the chat history shown here is cleared, so save it first if you need it).",

  // 成品卡片（办公产物：右侧渲染不了，客户要的是「打开」）
  // 注意「打开」的翻译在下面「预览独立窗口」那节已有一条，别再加 —— 同名键会让 tsc 直接报 TS1117
  "用电脑上的默认程序打开": "Open with your default app",
  "在文件夹中显示": "Show in folder",
  // 心跳行 + 卡死收尾（后端 status:"timeout"）
  "正在干活 · 已用 {d}": "Working · {d} elapsed",
  "· 已经 {d} 没有新动静，多半卡在一条很慢的命令上。等不及就点右边红色按钮停下。":
    "· No activity for {d} — probably stuck on a slow command. Hit the red button to stop.",
  "⏱️ 这一轮卡住了：整整 {mins} 分钟没有任何动静，已经自动帮你停下（它在后台起的命令也一并收掉了，不会继续占着你的电脑）。\n\n**最常见的原因**：它跑了一个不会自己结束的命令，比如启动一个服务器、或者一直在等你输入什么。\n\n**接下来可以试**：\n1. 把要做的事说得更具体一点，再发一次；\n2. 或者点上面「看命令」把这条命令复制到终端里自己跑一遍 —— 终端里能看到完整过程，也能随时按 Ctrl+C 停。":
    "⏱️ This turn got stuck: no activity at all for {mins} minutes, so it was stopped automatically (background commands it started were cleaned up too — nothing is left running on your machine).\n\n**Most common cause**: it ran a command that never finishes — starting a server, or waiting for input.\n\n**What to try next**:\n1. Describe what you want more specifically and send again;\n2. Or use “Under the hood” above to copy the command into a terminal and run it yourself — you'll see the full output there and can press Ctrl+C anytime.",
  "清空对话（开新会话）": "Clear chat (start a new session)",
  "中断": "Stop",
  "（后台任务，切回查看）": "(Background task — switch back to view)",
  "复制这段": "Copy this",
  "移除这条（报错/无用消息可单独关，不影响其它对话）":
    "Remove this (dismiss error/unwanted messages individually without affecting the rest)",
  "你": "You",
  "工具": "Tool",
  "\n…（已截断）": "\n…(truncated)",

  // ChatPanel.tsx —— 「看命令」条（对话框底下真实跑的 CLI）
  "这一轮对话，底下真实跑的命令": "The command actually running under this turn",
  "底层命令": "Under the hood",
  "① 这一轮真实执行的（一字不差）": "① Actually executed this turn (verbatim)",
  "② 你在终端里可以这么敲（交互式）": "② What you'd type in a terminal (interactive)",
  "复制": "Copy",
  "在终端跑": "Run in terminal",
  "贴进右侧终端（不自动回车，你按回车才真跑）":
    "Paste into the terminal on the right (no auto-Enter — it only runs when you press Enter)",
  "和①不等价：去掉了只为把输出画成卡片而加的参数，改成交互模式（会问你要不要批准）。":
    "Not equivalent to ①: the flags that exist only to render cards are dropped, and it runs interactively (it will ask you to approve).",
  "这次的提示词太长/换行了，没并进命令 —— 敲完回车再把它粘进去。":
    "This prompt was too long or had line breaks, so it isn't inlined — press Enter first, then paste it in.",

  // lib/miniMd.tsx —— AI 回复里代码块的悬停操作条
  "贴到终端": "Paste to terminal",
  "贴进终端（不自动回车，你按回车才真跑）":
    "Paste into the terminal (no auto-Enter — it only runs when you press Enter)",

  // TermPanel.tsx / TerminalPage.tsx —— 终端面板 + 独立终端页（共享 key 自动去重）
  "松手把文件路径贴进终端": "Release to paste the file path into the terminal",
  "关闭此终端": "Close this terminal",
  "新建终端": "New terminal",
  "在终端运行：{cmd}": "Run in terminal: {cmd}",
  "已注入工具路径，openclaw / hermes / claude / codex 可直接运行":
    "Tool paths injected — openclaw / hermes / claude / codex run directly",
  // 自定义快捷词（+ 自定义）
  "自定义": "Custom",
  "添加自定义快捷词": "Add a custom shortcut",
  "在终端右边开/关文件树与预览": "Show/hide the file tree and preview beside the terminal",
  // 顶栏「对话 ↔ 终端」主切换。按钮上是人话，代号只进 tooltip（CLAUDE.md 的命名约定）
  "对话": "Chat",
  "U-Chat（对话）": "U-Chat (conversation)",
  "U-CLI（终端）": "U-CLI (terminal)",
  "{name} 会在这个文件夹里直接动手 —— 说一句你要什么。":
    "{name} works directly inside this folder — just say what you need.",
  "删除此快捷词": "Remove this shortcut",
  "添加快捷词（点按钮即发进终端执行）": "Add a shortcut (click it to run in the terminal)",
  "按钮文字（如 /model）": "Button text (e.g. /model)",
  "发送的命令（留空=同按钮文字）": "Command to send (blank = same as button text)",
  "添加": "Add",

  // FilesPanel.tsx —— 文件面板
  "刷新": "Refresh",
  "双击文件预览（图片 / PDF / Word / Excel / PPT / ZIP / 文本 …）":
    "Double-click a file to preview (image / PDF / Word / Excel / PPT / ZIP / text …)",

  // 预览独立窗口（未找到任何组件引用这批 key —— 核实过与工作台浏览面板无关，
  // 是更早遗留的死键，本次不顺手清，交回主会话判断是否要单独清理）
  "http://localhost:3000 或 https://…": "http://localhost:3000 or https://…",
  "打开": "Open",
  "在独立窗口打开预览页（localhost 也能开）":
    "Open the preview page in a separate window (localhost works too)",

  // ChatPanel.tsx —— 空态 + 输入框工具条（2026-08 改版）
  "{name} 在这个文件夹里读写文件、跑命令、改代码 —— 工具调用和文件改动会以卡片和内联 diff 展示。": "{name} reads and writes files, runs commands and edits code in this folder — tool calls and file changes show up as cards with inline diffs.",
  "下面点一个起手词，或直接说你要什么。": "Pick a starter below, or just say what you want.",
  "给 {name} 发指令（@ 引用文件，/ 调指令 · Enter 发送，Shift+Enter 换行）": "Send {name} an instruction (@ to attach a file, / for commands · Enter to send, Shift+Enter for a new line)",
  "这一轮用哪个模型（不选就跟着「虾盘云」里配的走）": "Which model to use for this turn (leave unset to follow your Xiapan Cloud config)",
  "模型：跟随驱动设置": "Model: follow driver config",
  "我们没给 codex 传任何 sandbox / 审批参数，按它自己的默认来。要改就去改 Codex 的配置。": "We pass codex no sandbox or approval flags — it runs on its own defaults. Change it in Codex's own config.",
  "权限：跟随 Codex": "Access: Codex defaults",
  "Claude Code 在工作台里以 bypassPermissions 跑：改文件、跑命令都不会逐条问你。想要每步确认，去右边终端里自己敲 claude。": "Inside the workbench Claude Code runs with bypassPermissions: it won't ask before editing files or running commands. Want step-by-step confirmation? Run claude yourself in the terminal on the right.",
  "权限：完全访问": "Access: full",
  "网络不稳，正在重连（第 {n}/{max} 次）—— 还在跑，先别关": "Network is flaky, reconnecting (attempt {n}/{max}) — still running, don't close it",
  "网络不稳，正在重连 —— 还在跑，先别关": "Network is flaky, reconnecting — still running, don't close it",
  "预览视频": "Preview video",
  "看这张图": "View this image",
  "这个地址看不懂，检查一下拼写": "Can't parse this address — check the spelling",
  "本机 {port} 端口上没有服务在跑 —— 先让 AI 把开发服务器起起来（比如 npm run dev），起好了再点预览。": "Nothing is listening on port {port} — have the AI start the dev server first (e.g. npm run dev), then hit preview.",
  "打开中…": "Opening…",
  "窗口开着": "Window open",
  "窗口未开": "Window closed",
  "页面在独立窗口里显示（localhost 也能开）；上面这排按钮控制那个窗口。": "The page opens in its own window (localhost works too); the buttons above control that window.",

  // Chat.tsx —— 预览工具栏「用浏览器打开」按钮（改交给系统浏览器，2026-09-06）
  "用系统浏览器打开（可点链接、可登录）": "Open in your system browser (click links, sign in)",
  "打开系统浏览器失败：{err}": "Failed to open the system browser: {err}",

  // ChatPanel.tsx —— Codex 专用模型清单（同上，label 走变量）
  "DeepSeek V4 Flash · 最快最省（默认）": "DeepSeek V4 Flash · fastest & cheapest (default)",
  "GPT-5.3 Codex · 更强（约 6 倍价）": "GPT-5.3 Codex · stronger (~6× the price)",

  // ChatPanel.tsx —— A1 轮次尾注 / A2 工具行状态 / A3 本轮文件（2026-09-06 Astra UI 规格）
  "本轮 {n} tokens": "This turn {n} tokens",
  "用量详情": "Usage details",
  "输入 {n} tokens": "Input {n} tokens",
  "输出 {n} tokens": "Output {n} tokens",
  "缓存读 {n} tokens": "Cache read {n} tokens",
  "缓存写 {n} tokens": "Cache write {n} tokens",
  "本轮文件（{n}）": "Files this turn ({n})",
  "执行中": "Running",

  // 2026-11-30 报错路径对齐 + 折叠技术详情
  "你的余额还剩 ¥{remain}，而这一次要预留 ¥{need}。发请求前上游要先按「最多可能用掉多少」冻结一笔，所以余额见底时会一条都发不出去。去「AI 设置 → 账号 · 充值」充值（支持 ¥1 起体验）；充完这条消息重发一次即可。":
    "Your remaining balance is ¥{remain}, while this request needs ¥{need} pre-authorized. The upstream holds an upper-bound estimate before sending, so very low balances get blocked. Go to “AI Settings → Account · Top Up” (from ¥1), then resend this message.",
  "发请求前上游要先按「最多可能用掉多少」冻结一笔，所以余额见底时会一条都发不出去。去「AI 设置 → 账号 · 充值」充值（支持 ¥1 起体验）；充完这条消息重发一次即可。":
    "The upstream holds an upper-bound estimate before sending, so very low balances get blocked. Go to “AI Settings → Account · Top Up” (from ¥1), then resend this message.",
  "去「AI 设置 → 账号 · 充值」充值（支持 ¥1 起体验），充完这条消息重发一次就行。":
    "Go to “AI Settings → Account · Top Up” (from ¥1), then resend this message.",
  "⚠️ {agent} 这一轮没跑成，但**不是没装好，也不用重装**。\n\n可以按顺序试：\n1. 隔一会儿重发一次 —— 多半是上游一时没接住；\n2. 还不行就在顶栏「换模型」换成 DeepSeek Flash 再发；\n3. 都不行就点上方「技术支持」，展开下方「查看技术详情」把原文发给我们。":
    "⚠️ {agent} didn't finish this turn, **not because of a broken install — no need to reinstall**.\n\nTry in order:\n1. Wait a moment and resend — usually a brief upstream hiccup;\n2. Switch to DeepSeek Flash from the model menu and try again;\n3. If it still fails, click “Support” above, expand “View technical details” below, and send us the raw error.",
  "⚠️ 这一轮对话没跑成，请稍后重试，或展开下方「查看技术详情」查看原始报错。":
    "⚠️ This turn didn't complete. Please retry in a moment, or expand “View technical details” below for the raw error.",
  "这一轮走的是你自己的账号 / 第三方供应商，请前往对应服务商后台查看或补充额度；如果想改用内置虾盘云，可在「AI 设置」里一键切换。":
    "This turn used your own account or a third-party provider — please check or top up credit on that provider's dashboard. To use built-in Xiapan Cloud instead, switch in “AI Settings”.",
  "当前账户余额不够预扣本次请求，请先在「AI 设置」确认正在使用的供应商并补充额度，充完后重发这条消息即可。":
    "Your current account balance isn't enough to pre-authorize this request. Check your active provider in “AI Settings”, top up credit, then resend this message.",
  "当前服务商账户余额用完了": "Current provider account is out of credit",
  "这一轮走的是你自己的账号 / 第三方供应商，请前往对应服务商后台补充额度；如果想改用内置虾盘云，可在「AI 设置」里一键切换。":
    "This turn used your own account or a third-party provider — please top up credit on that provider's dashboard. To use built-in Xiapan Cloud instead, switch in “AI Settings”.",
  "请先在「AI 设置」确认正在使用的供应商并补充额度，充完后重发这条消息即可。":
    "Check your active provider in “AI Settings”, top up credit, then resend this message.",
};
