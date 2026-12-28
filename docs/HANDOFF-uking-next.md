# U-King 下一版候选 · 首页、终端练习与 AI 创作

本地分支 `candidate/uking-next` 以公开仓 `20bff23` 为基线。首页和练习来自 `17b080f`，创作来自 `0ad2d63` 至 `6b35517`，作图超时保护来自 `5a0bdaa`。集成提交 `bfc1d87`、`7a58d65`、`0fad698`、`b49d043`。版本号保持原值，尚未发布。

## 按任务走一遍

| 想做的事 | 第一次使用 | 下次回来 |
| --- | --- | --- |
| 提问、改文字 | 我的 AI → 直接对话。日常文字优先展示可用的 DeepSeek Flash。点卡片只建空对话，按发送才请求模型。 | 工作台 → 原会话。接着处理自己的资料时再选择项目文件夹。 |
| 批量处理文件 | 我的 AI → 用终端处理文件 → 试试 CLI。有适用工具就沿用当前账号，缺工具再走原安装向导。点新建示例，等 AI 输入框就绪，复制提示并自行粘贴、确认。 | 在练习中核对「待办清单.txt」里小林的截止时间是否为周三。实际工作从已装工具选自己的项目目录。 |
| 作图、海报 | AI 创作 → AI 作图。输入描述或拖入参考图，生成会计费。 | 先看作图记录。若请求超时，先核对记录和账单。仅下载失败时优先恢复原图。 |
| 把故事做成片 | AI 创作 → AI 漫剧 → 填入示例 → 免费预览费用。默认本机运镜和剪辑。需要短视频时切换到视频片段。 | 进入漫剧查看本机最近作品，可播放或打开文件夹。 |
| 把文字读成声音 | AI 创作 → AI 配音。默认标准音质，HD 在高级设置里。 | 进入配音查看已完成的 MP3。换音质或文案后重新估价。 |
| 一起改稿 | 在 AI 漫剧或 AI 歌曲点击「去 U-Chat」，编辑预填内容后手动发送。 | 同次运行可从关联对话的最后一条回复带回制作页，核对内容后再生成。 |
| 多图比稿与排版 | 创作页内最上面的「在线画布」在默认浏览器中打开 OpenTu。 | 本机草稿留在原页。只打开站点，不传递文稿、文件或设备 Key。 |

桌面版的工具列表放在 AI 创作页内。窄窗口使用工具下拉框，在线画布按钮常驻。首页折叠区与创作页共用 `src/lib/creationGroups.ts`。技能从「更多 → CLI 与技能」进入。旧作图、视频片段、歌曲和技能跳转仍指向原子页。不要将历史视频片段跳转解释成漫剧。

## 数据和计费边界

- WorkBuddy、ClawX、Codex 桌面版撤出首页新装、批量安装和安装向导。已安装的应用继续显示，Codex CLI 继续提供。保留已配置的 ClawX 设置和已装版本明确确认后的修复。没有卸载、迁移、删除配置或清理历史。底层检测和兼容命令暂留。
- 练习的 `runtime.lesson.prepare` 只在新目录 `~/U-King-Labs/market-<id>` 写入三份虚构记录。相同编号重入不覆盖。复制提示不会向终端注入回车。用户自行控制实际 CLI 的目录授权和提交。连通测试、发送内容可能计费。
- 切页保留本次应用会话的漫剧、配音草稿。关闭应用后不恢复未提交文稿。偏好 `uking.studio.last` 只记录漫剧或配音类型，进入其他创作页清除，重开仍先到首页。明确的创作快捷入口优先。
- `runtime.creator.recent` 在用户点开时只读当前系统用户的本机完成记录，按修改时间每类最多展示八份仍在原位置的作品。列表不会删除较早文件，不恢复已移动的文件，也不自动补单。生成时按原有流程保存素材和交付记录。
- 去 U-Chat 仅预填输入框，沿用工作台的轻助手。发送后按对话模型计费，适用原有会话存档规则。带回草稿前如有原文须确认，可恢复上一版。回填会清除旧的漫剧估价。仅在本次启动内记住从制作页发起的对话和目标工具，重启后不自动重建关联。普通对话不会自动送稿或下单。
- 漫剧和配音的费用预览不发生成请求。AI 写分镜单独计费，生成前需确认。超时或扣费状态不清时先查原记录。作图不再自动换模型重画。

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
for suite in cli-lesson codex-astra skillpack-ui draw-recovery install-scope session-navigation manager-launch
do
  node "scripts/check-$suite.mjs"
done
```

发版前另验 Windows 干净机首次安装、带原配置的升级、中文路径、终端授权和系统播放器打开 MP4/MP3。真实国内网络、模型可用性和实际扣费需另行授权验证。不要从本候选分支直接发布。
