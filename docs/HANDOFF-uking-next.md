# U-King 下一版候选 · 首页、终端练习与 AI 创作

本地分支 `candidate/uking-next` 以公开仓 `20bff23` 为基线。首页和练习来自 `17b080f`，创作来自 `0ad2d63` 至 `c6b65be`，作图超时保护来自 `5a0bdaa`。集成提交 `bfc1d87`、`7a58d65`、`0fad698`、`b49d043`。版本号保持原值，尚未发布。

## 按任务走一遍

| 想做的事 | 第一次使用 | 下次回来 |
| --- | --- | --- |
| 提问、改文字 | 我的 AI → 直接对话。日常文字优先展示可用的 DeepSeek Flash。点卡片只建空对话，按发送才请求模型。 | 工作台 → 原会话。接着处理自己的资料时再选择项目文件夹。 |
| 批量处理文件 | 我的 AI → 用终端处理文件 → 试试 CLI。有适用工具就沿用当前账号，缺工具再走原安装向导。点新建示例，等 AI 输入框就绪，复制提示并自行粘贴、确认。 | 在练习中核对「待办清单.txt」里小林的截止时间是否为周三。实际工作从已装工具选自己的项目目录。 |
| 直接作图 | 点 AI 创作就能描述画面或拖入参考图。生成会计费。二维码工具留在作图页右上方。 | 从作图记录找回原图。若生成超时先核账，下载失败时优先继续下载。 |
| 多图比稿与排版 | 点「在线画布」在浏览器中打开 OpenTu。 | 本机不传递文稿、文件或设备 Key，作品不自动同步。 |
| 做歌曲、短剧、视频或配音 | 在 AI 创作中点技能直接进 U-Chat。点示例只填入输入框，也可以直接说需求。发送后在同一会话改稿和确认制作。 | 回工作台打开原对话，或在对应技能中点「最近作品」。 |
| 用外部 CLI | 从常驻的「CLI 与技能」确认工具、查看用法或按需安装技能。保留示例、导出、同步和卸载备份。「试试 CLI」直达「我的 AI」同一套练习。 | 继续使用原工具与原配置。内置 U-Chat 无需额外安装技能包。 |

「我的 AI」里的折叠快捷入口和 AI 创作使用同一组技能 ID。窄窗口的四个技能合为一个下拉框，画布、作图和 CLI 导引仍可见。旧视频和歌曲链接进入对应技能。旧 `uking.studio.last` 只保留原值，打开创作页默认作图。

## 本轮工具精简

- 客户端、安装帮助和官网分享默认到[国内官网](https://www.u-claw.org.cn/uking/)。国内主页探测失败时才尝试[海外镜像](https://www.u-king.org/)。[镜像打包说明](../deploy/vercel-u-king-org/README.md)列出了清单和下载兼容路径。切换前须确认旧的整站跳转已撤下。

- 已合入工具与设置分支 `49dff72`。「我的 AI」首排推荐 Claude Code、Codex CLI、Antigravity CLI。已有任一工具可直接练习。agy 用自己的 Google 账号，不切换驱动。未装时默认引导安装 Claude Code。
- 「AI 优化大师」保留独立入口，体检不需要充值。体检和复查显示本机分数，优化后比较前后成绩。体检动作 `runtime.optimizer.inspect` 在本机给出 `report.rank_tier`。90–100 分为第 1 档，之后每 10 分一档，0–9 分为第 10 档。不联网比较或上传分数。旧报分动作已移除，历史回执不动。优化和复原需确认。账单去掉「晒用量报告」，保留实际账单、本机估算和导出。创作海报二维码继续使用原有的 QrMerge。
- 「AI 设置 → 本地模型」复用 `runtime.localllm.inspect`。按需列出本地 Ollama 模型，排除云标签和无法安全拼接的名称。用户自己复制命令，llama.cpp 显示由 U-King 启动并已监听的地址。旧链接也直达这个与「高级」同级的标签。可手动打开 Ollama 官方模型库，应用不会自动下载或运行模型。
- CLI 下载沿用原货架。只接受分片完整且大小明确的 GGUF，下载先写 .part，核对下载退出码、字节数和文件头。已有同名文件不符时保留并提示换目录。目标盘不支持硬链接时需手动改名。此检查不等于模型推理可用。
- 已合入会话、终端和安装器分支 `640f4d6`。详见[工作台的关闭、提交和恢复规则](workbench-lifecycle.md)。存档按会话和引擎隔离，先写入再回读核对，冲突和损坏时保留原件。长对话只折叠显示，保存和导出使用完整记录。维护请求只带入草稿，用户核对后再发。
- 练习编号和启动命令由独立窗口的首次启动凭据提供。刷新只接回本窗口已有进程，网址不携带指令。升级快照由用户选择要重开的目录，不重放旧命令。安装和卸载均等待程序自行退出，超时停止操作。

## 在 `37e8480` 基础上的精简

- 「我的 AI」统一展示工具列表。「体检 · 升级」保留报告、升级、AI 设置和 Windows 已装 ClawX 的手动修复。去掉重复的工具卡和充值步骤。两种侧栏宽度共用导航，沿用原折叠偏好。
- 删除未挂载的独立维护助手、任务护照看板、旧文件面板和对应预览适配器。故障交接仍进工作台。收起终端保留进程，终端和对话的文件链接都走原有的本机文件类型检查。没有迁移或清理历史数据。
- 作图和海报二维码的代码与依赖保留。离线回归会从作图进入海报工具，用示例网址生成二维码，再切回两次核对草稿和二维码预览。

## 数据和计费边界

- WorkBuddy、ClawX 只保留已装入口和旧配置。U-King 不再安装、启动或卸载 Codex 桌面版，旧列表即使报已装也不显示。保留旧客户端清单、只读检测和历史备份，不碰用户安装。批量写 Codex 配置要求检测到 CLI，沿用对现有登录和自定义配置的保护。已有的 Codex 路由可在「AI 设置 → 高级」关闭并恢复。
- 练习的 `runtime.lesson.prepare` 只在新目录 `~/U-King-Labs/market-<id>` 写入三份虚构记录。相同编号重入不覆盖。复制提示不会向终端注入回车。用户自行控制实际 CLI 的目录授权和提交。连通测试、发送内容可能计费。
- 选择技能时只新建或复用尚未发送的相应轻助手会话。会话 ID 下只新增技能类型偏好，已有会话、存档和 Key 不迁移。手动发送后适用原对话计费和存档规则。彻底删除会话时清理关联偏好。
- U-Chat 只加载内置 `uking-aigc/SKILL.md` 的公共段与当前技能段。最后一条有效的完整稿件才出现制作操作。普通讨论不会自动触发媒体提交。模型仍无权替用户确认付费动作。
- 做短剧默认输出漫画运镜、字幕、旁白和角色对白。免费预览时核对配音表与费用，换稿或改参数需重新预览。配音可用高级音色设置。歌曲和视频在确认框核对提交内容。视频简化为默认模型文生视频，复杂画面编辑交给画布，已有视频可播放和导出。
- 歌曲与视频从原任务取回，媒体生成状态不明时先核账。短剧和配音通过 `runtime.creator.recent` 各展示最多八份本机仍在原位置的已完成作品。列表不清理更早文件，不恢复已移动文件，不自动补单。

## 本地复核

先准备锁文件依赖、Node.js、可用的 Playwright 浏览器及含字幕和音频滤镜的 FFmpeg。使用独立临时目录，同名测试不要与其他工作树共用。以下为 macOS 离线检查，界面用模拟的桌面桥接，生成服务使用本地替身。

```sh
set -e
export TMPDIR="$(mktemp -d)"
export UKING_TEST_HOME="$TMPDIR/home"
mkdir -p "$UKING_TEST_HOME"
pnpm build
(cd src-tauri && cargo test --lib --locked --offline && cargo build --locked --offline --features tauri/custom-protocol)
export UKING_PARITY_EXE="$PWD/src-tauri/target/debug/u-king-mini"
pnpm run action-parity:verify
env HOME="$UKING_TEST_HOME" USERPROFILE="$UKING_TEST_HOME" "$UKING_PARITY_EXE" --term-session-test
node --test scripts/check-studio-cli.mjs scripts/test-reel.mjs scripts/check-xiapan-media.mjs scripts/check-xiapan-music.mjs scripts/check-creator-cli.mjs
node scripts/check-workbench-lifecycle.mjs
for suite in tool-trim cli-lesson skillpack-ui draw-recovery install-scope manager-launch
do
  node "scripts/check-$suite.mjs"
done
```

发版前另验 Windows 干净机首次安装、带原配置的升级、中文路径、终端授权和系统播放器打开 MP4/MP3。真实国内网络、模型可用性和实际扣费需另行授权验证。不要从本候选分支直接发布。
