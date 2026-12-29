/** 英文覆盖字典 · 进阶/连接器/动态（Advanced/Connectors/Feed）+ 一批通用词。 */
export const misc: Record<string, string> = {
  "（{n}）": "({n})",
  "本机": "This PC",

  // ── Advanced.tsx ───────────────────────────────────────────────
  "已复制{label}": "Copied {label}",
  "复制失败，请手动选中复制": "Copy failed — please select and copy manually",
  "已复制": "Copied",
  "复制": "Copy",
  "（检测中…）": "(detecting…)",
  "模型 Model（选一个再复制）": "Model (pick one, then copy)",
  "  ★推荐": "  ★Recommended",
  "接口地址 Base URL": "Base URL",
  "API Key（你的内置 Key）": "API Key (your built-in key)",
  // 设备凭证轮换。旧体系的 Key 是按硬件算出来的、换不掉，所以以前没有这组文案。
  "怀疑 Key 泄露了？可以随时换一把，余额跟着走。":
    "Think your key leaked? Rotate it any time — your balance comes along.",
  "更新 Key": "Rotate key",
  "更新中…": "Rotating…",
  // 「Key = 一张充值卡」这个模型的全部操作面：备份 / 搬走 / 换掉。没有恢复码、没有账号。
  "上面这把 Key 就是你的账户，复制下来存好。换电脑时填回去就能接着用；怀疑泄露了随时换一把，余额跟着走。":
    "The key above IS your account — copy it somewhere safe. Paste it back on a new computer to carry on; rotate it any time you suspect it leaked, and your balance follows.",
  "填入已有 Key": "Use existing key",
  "验证中…": "Verifying…",
  "把你已有的 Key 填进来（换了电脑、或者这台机器上的另一份 U-King，填同一把就能共用余额）：":
    "Paste a key you already have (new computer, or another copy of U-King on this machine — the same key shares one balance):",
  "用这把 Key 替换本机当前的 Key？\n当前这把如果还有余额且你没有备份，替换后将无法自动找回。":
    "Replace this machine's current key with that one?\nIf the current key still has a balance and you have no backup, it cannot be recovered afterwards.",
  "已启用这把密钥": "Key is now in use",
  "这把密钥用不了：": "That key doesn't work: ",
  "换一把新的 API Key？旧 Key 会立即失效，余额自动保留。\n如果你把旧 Key 配到过别的电脑或脚本里，那边需要重新填。":
    "Rotate to a new API key? The old key stops working immediately; your balance is kept.\nIf you configured the old key on another machine or in a script, you'll need to update it there.",
  "已更新访问密钥": "Access key rotated",
  "更新密钥失败：": "Key rotation failed: ",
  "检测到本机配置曾丢失，已重新生成一把 Key。原来的余额无法自动找回 —— 请凭充值订单号联系客服迁移。":
    "This machine's local config was lost at some point, so a new key was issued. The previous balance cannot be recovered automatically — contact support with your top-up order number to have it migrated.",
  "模型": "Model",
  "正在卸载，U-King 即将关闭并清理 ~/.uking…": "Uninstalling — U-King will close and clean up ~/.uking…",
  "卸载失败：{e}": "Uninstall failed: {e}",
  "正在打开 ClawX…": "Opening ClawX…",
  "打不开 ClawX —— 可能还没装。请到「我的 AI」→ 找到 ClawX → 一键安装":
    "Can't open ClawX — it may not be installed. Go to “My AI” → find ClawX → one-click install",
  "需要临时关闭 ClawX 来写入配置（对话已自动保存），完成后会自动重启。是否继续？":
    "ClawX needs to close briefly to write the config (chats are auto-saved); it will restart automatically when done. Continue?",
  "正在关闭 ClawX…": "Closing ClawX…",
  "正在写入配置…": "Writing config…",
  "已把虾盘云配进 ClawX，正在重启…": "Xiapan Cloud configured into ClawX — restarting…",
  "已把虾盘云配进 ClawX": "Xiapan Cloud configured into ClawX",
  "自动配置失败：": "Auto-config failed: ",
  "（可照下面手动配）": " (you can configure it manually below)",
  "进阶 · 桌面 App 版": "Advanced · Desktop apps",
  "给想用图形界面的高级用户": "For power users who prefer a GUI",
  "这里是 ": "Here are ",
  " 等桌面 App。装机我们帮你「下一步下一步」装好；":
    " and other desktop apps. We install them for you step-by-step; ",
  "模型配置请照下面教程，自己把 Key 复制进 App 的设置里":
    "for model config, follow the guide below and paste the Key into the app's settings yourself",
  "—— App 的自动配置坑多（切了常没反应），手动粘一次最稳，你也能当场看到生效。":
    " — the app's auto-config is flaky (switches often do nothing); pasting once by hand is most reliable, and you'll see it take effect on the spot.",
  "（命令行工具的「一键切换模型」仍在「AI 设置」页，那层可靠、不受此影响。）":
    "(One-click model switching for command-line tools is still on the “AI Settings” page — that layer is reliable and unaffected.)",
  "✓ 已安装": "✓ Installed",
  "安装中…": "Installing…",
  "OpenAI 兼容": "OpenAI-compatible",
  "复制粘贴": "into it",
  "ClawX（图形版 AI）· 复制 Key 接虾盘云（3 步）": "ClawX (GUI AI) · Copy the key to connect Xiapan Cloud (3 steps)",
  "在「我的 AI」可一键安装；装好后照这里把虾盘云填进去":
    "One-click install in “My AI”; once installed, follow the steps here to fill in Xiapan Cloud",
  "自动关闭 ClawX → 写入虾盘云配置 → 重启 ClawX": "Auto-close ClawX → write Xiapan Cloud config → restart ClawX",
  "配置中…": "Configuring…",
  "一键配好 ClawX": "Configure ClawX in one click",
  "打开": "Open",
  "推荐点上方 ": "We recommend clicking ",
  "「一键配好 ClawX」": "“Configure ClawX in one click”",
  "（自动关闭→写入→重启）；若没成功，照下面 3 步手动配：":
    " above (auto-close → write → restart); if it doesn't work, configure manually in the 3 steps below:",
  "想自己换模型时，照这 3 步把虾盘云接进 ClawX：":
    "When you want to switch models yourself, follow these 3 steps to connect Xiapan Cloud to ClawX:",
  "打开 ClawX，进 ": "Open ClawX, go to ",
  "设置（Settings）→ 模型 / 供应商（Models / Providers）": "Settings → Models / Providers",
  "，点「添加供应商（Add Provider）」。": ", and click “Add Provider”.",
  "接入类型选 ": "For the connection type, choose ",
  "OpenAI 兼容（OpenAI Compatible）": "OpenAI Compatible",
  "，把下面的接口地址、API Key 粘进去；模型填下面": ", paste the Base URL and API Key below; for the model enter ",
  "选好的那个": "the one you picked",
  "（不确定就用默认 ": " below (if unsure, use the default ",
  "）。": ").",
  "保存后在 ClawX 里": "After saving, ",
  "选中这个供应商": "select this provider",
  "即可对话。": " in ClawX to start chatting. ",
  "填完记得重启一次 ClawX": "Remember to restart ClawX once after filling it in",
  "——它只在启动时读取配置，不重启常常「切了没反应」。":
    " — it only reads the config at startup; without a restart, switches often “do nothing”.",
  "卸载 U-King": "Uninstall U-King",
  "仅删除 U-King 自己装的东西：便携运行时（Node / Git / Python）、技能包、作图 / 视频历史、桌面快捷方式、右键菜单。":
    "Removes only what U-King installed: the portable runtime (Node / Git / Python), skill packs, image / video history, desktop shortcut, and context menu.",
  "不会动": "It won't touch",
  "你的 Claude Code / Codex 等 AI 工具及其配置（": " your Claude Code / Codex and other AI tools and their configs (",
  "、": ", ",
  " 等一律保留）。": " and the like are all kept).",
  "卸载 U-King…": "Uninstall U-King…",
  "确认卸载？将删除 ~/.uking 并关闭 U-King。": "Confirm uninstall? This deletes ~/.uking and closes U-King.",
  "正在卸载…": "Uninstalling…",
  "确认卸载": "Confirm uninstall",
  "取消": "Cancel",

  // ── 通用词（原先搭在已删的「说明书」页字典 en/identity.ts 里，CustomProviderModal / SkillPackList 也在用）──
  "保存": "Save",
  "名称": "Name",
  "删除": "Delete",

  // ── Connectors.tsx ─────────────────────────────────────────────
  "读取连接器失败: {e}": "Failed to load connectors: {e}",
  "{name}：{msg}": "{name}: {msg}",
  "选一个允许「{name}」访问的文件夹": "Pick a folder to allow “{name}” to access",
  "操作失败: {e}": "Operation failed: {e}",
  "AI 连接器": "AI Connectors",
  "给 ": "Give the ",
  "Claude Code 大脑": "Claude Code brain",
  "挂上外部能力 —— 让 AI 能读写文件、操控浏览器、记住你、想得更深。在 U-Workspace 把大脑切到 Claude Code 后生效。":
    " external abilities — let the AI read/write files, drive the browser, remember you, and think deeper. Takes effect after you switch the brain to Claude Code in U-Workspace.",
  "读取中…": "Loading…",
  "还没装 Claude Code": "Claude Code isn't installed yet",
  "连接器目前只支持 Claude Code 大脑。先去「① 装 AI」装好 Claude Code，再回来启用连接器。":
    "Connectors currently only support the Claude Code brain. Go to “① Install AI” to install Claude Code first, then come back to enable connectors.",
  "去装 Claude Code": "Install Claude Code",
  "已启用": "Enabled",
  "停用": "Disable",
  "选文件夹启用": "Pick folder & enable",
  "启用": "Enable",
  "连接器基于 MCP（Model Context Protocol），首次使用时 Claude Code 会拉起对应的小程序（需联网）。启用后在 Claude Code 里输入需求即可自动调用；停用即从 Claude 配置移除，随时可切。":
    "Connectors are built on MCP (Model Context Protocol); on first use Claude Code launches the matching helper program (network required). Once enabled, just type your request in Claude Code and it's called automatically; disabling removes it from the Claude config — switch anytime.",

  // ── Feed.tsx ───────────────────────────────────────────────────
  "刷新": "Refresh",
  "正在拉取最新内容…": "Fetching the latest content…",
  "在线专题暂时没加载出来": "The online section didn't load for now",
  "不影响装机、充值、作图和视频。网络恢复后点「刷新」即可看到最新内容。":
    "This doesn't affect install, top-up, image or video. Once the network is back, click “Refresh” to see the latest.",
  "暂时还没有内容，过段时间再来看看～": "No content yet — check back a bit later~",
  "点任意一条用浏览器打开详情": "Click any item to open its details in the browser",

  // ── 通用词（原 Experts.tsx / experts.ts 的标签；专家墙 2026-10-04 删除后仍被其它页引用，故保留） ──
  "全部": "All",
  "文档": "Docs",
  "作图": "Image gen",
  "提示词": "Prompts",
  "视频": "Video",
  "文生视频": "Text-to-video",
  "标题": "Headlines",

  // ── AI 优化大师：每轮 Token 底座体检与紧凑仪表盘 ──
  "省 Token 空间：{n} 处": "{n} token-saving opportunity(ies)",
  "翻车隐患：{n} 项": "{n} reliability risk(s)",
  "每轮 Token 底座体检": "Per-turn Token Base Audit",
  "有瘦身空间": "Can be trimmed",
  "已很精简": "Already lean",
  "每发一句话前，AI 都会把系统说明 + 已装技能包 + 全局记忆文件一起带进上下文":
    "Before every message, AI loads the system prompt, enabled skills, and global memory files into context",
  "每轮固定底座估算": "Est. fixed base / turn",
  "Claude Code 系统底座": "Claude Code base",
  "官方内置工具定义（固定）": "Built-in tool definitions (fixed)",
  "已启用技能包": "Enabled skills",
  "去精简": "Manage",
  "{n} 个": "{n}",
  "停用不常用技能包可立省每轮开销": "Disable unused skills to save tokens every turn",
  "0 个外挂技能 · 零额外负担": "0 extra skills · zero overhead",
  "全局记忆文件": "Global memory files",
  "未发现": "None found",
  "偏大，建议精简无关规则": "Large — consider trimming unused rules",
  "体量健康": "Healthy size",
  "偏大": "Large",
  "无法打开该文件": "Unable to open file",
  "打开检查": "Open",
  "· 本机硬件快照": "· Local hardware snapshot",
  "全局 CLAUDE.md": "Global CLAUDE.md",
  "全局 AGENTS.md": "Global AGENTS.md",
  "U-King 说明书 llms.txt": "U-King guide llms.txt",
};
