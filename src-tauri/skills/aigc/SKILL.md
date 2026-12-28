---
name: uking-aigc
description: 用虾盘云制作漫剧、短剧、配音、歌曲、歌词、纯配乐、图片和视频，识别音频、剪辑成片，以及按原任务号找回未下载的歌或视频。使用 U-King 本机设备钱包。
---

# U-King 创作技能

先判断用户要做新作品、写草稿，还是找回已付费的作品。仅写歌词草稿、提示词或分镜时直接在对话中完成。用户说“没下完”“再下载”“换个目录”时，先走取回流程。

## 漫剧与配音

用户说“做漫剧”“给这段文字配音”时，先在当前对话拟稿。可直接用虾盘云生图和配音，无需另装 U-Drama。只想要剧本就停在草稿。

把请求保存为 UTF-8 的 request.json，每行一镜，可用竖线分开画面与旁白。默认竖屏、本地推拉、自动配音和字幕。每镜最多 4 句，每句最多 48 字，最多 40 镜。

```json
{"kind":"reel","voice":"Gentleman","text":"雨里，小猫捡到一封信 | 信上只有一个爪印。\n小猫跑过石桥 | 它跟着小小的脚印，跑过石桥。\n小狗撑着红伞 | 小猫：是你写的？ | 小狗：嗯，想和你一起回家。"}
```

- 漫剧的 `voice` 指旁白。对白写成 `画面 | 角色：台词 | 另一角色：回应`。同一角色始终用相同名字。根据剧本选声时，首次出场可写 `阿禾（灵动童声）：到啦！`，不确定就省略括号。系统优先保留旁白和角色提示，再按人物称呼和出场顺序分配。全剧超过四种声音会有共用。角色名和音色提示不会朗读或计入配音字数。
- 先看预览中的 `cast`（角色和音色）、`dialogue_lines`（配音句数）和全新制作的估价。改音色后重新预览。已有稿件无需额外调用写分镜服务。回执的 `subtitles` 应等于配音句数，一镜可以有多句。
- 只做 MP3 用 `{"kind":"tts","text":"欢迎回家","voice":"Marcus"}`。漫剧和配音共用四种 `voice`，默认 `Cherry` 甜美女声，另有 `Marcus` 清朗男声、`Gentleman` 温润男声（适合故事旁白）、`LittleGirl` 灵动童声（语速慢，适合小动物或儿童的短台词）。限时短片优先用成人旁白。音色无效时先修正，不要自行换声提交。
- 漫剧和配音默认标准音质 `minimax-speech-2.8-turbo`。只有明确要求高清配音时才在请求里加 `"speech_model":"minimax-speech-2.8-hd"`，先重新预览。HD 费用更高，未开通或失败时不自动切换模型重试。
- 漫剧自动调整人声音量、按短句打字幕。默认 `ambience` 为 `auto`，识别到雨景时在本机合成雨声，雨中跑动可带脚步声。只要人声就设为 `off`。这些后期处理不产生云端费用。
- 漫剧可选 `ratio` 为 `16:9` 或默认 `9:16`。默认 `mode` 为 `still`。只有明确要逐镜生成视频时才设为 `video`，费用更高。
- 需要另请云端写分镜才用 `kind: "script"`，只传 text，单独确认文字费用。结果是可编辑的分镜稿，不能当作成片。
- `node scripts/creator.mjs --file request.json --dry-run --json` 本地预览。检查 ready、blockers 和 estimate_cny 估算区间，说明实际按钱包账单结算。漫剧需要 FFmpeg、ffprobe 和字幕滤镜。
- 明确授权后，保持同一份文件，将 `--dry-run` 换成 `--yes`。收到 ok 和真实 file 再交付。相同钱包重跑原漫剧可复用已完成素材，修改一行会重新生成有变化的部分。若报告扣费不明，先核对订单。配音和成片保存在本机 `~/.uking/creator/`。不要把密钥写进文件或命令。
- 多角色、参考图、配乐或专业审片见 [进阶示例](EXAMPLES.md) 与 udrama 技能。

## 取回原作品

使用原钱包，把 `demo-task` 换成原任务号，按类型选一条。只查询和下载，不附带新的创作参数。

```bash
node scripts/gen-music.mjs --task-id demo-task --out song --json
node scripts/gen-music.mjs --gen-lyrics --task-id demo-task --out lyrics.txt --json
node scripts/gen-bgm.mjs --task-id demo-task --out bgm.mp3 --json
node scripts/gen-video.mjs --task-id demo-task --out video.mp4 --json
```

- 歌曲、歌词、配乐和视频会在本机保留任务单。原记录仍在时，同一钱包和相同参数优先恢复已有任务。换机、清空记录、换钱包或改创作参数后不能依赖自动识别。
- 收到 `task_id` 就保留它。用 `file` 或 `files[].path` 交付真实文件，`lyrics` 是歌词。若有 `missing_clips`，先交付已下载的歌，说明还缺几首，稍后凭原任务号续查。
- 提交结果不明时，先核对原订单和账单。只有用户明确同意再次付费生成一版，才能在原新建命令上加 `--force-new`。图片、转写和配音没有按任务号恢复的保证。

## 新建作品

从本技能目录运行 Node.js 和系统 curl。转写、拼接和成片还要 FFmpeg。脚本优先读取 `XIAPAN_API_KEY`，否则使用本机 U-King 设备钱包。不要在对话、命令、日志或截图中提供密钥。遇到钱包问题先检查绑定状态、模型权限和余额，不代为开户或充值。

下列命令只在本机预览。正式生成会上传选定的素材并消耗钱包额度。按用户已授权的内容、数量和预算去掉 `--dry-run` 执行一次。已获授权的同一任务无需逐步确认。不要自行增加版本或切换计费模型。

```bash
node scripts/gen-music.mjs --prompt "夏天海边的中文民谣，木吉他和轻柔女声" --out song --dry-run --json
node scripts/gen-music.mjs --lyrics-file lyrics.txt --tags "中文民谣，钢琴" --title "归途" --out song --dry-run --json
node scripts/gen-bgm.mjs --prompt "旅行视频的轻快钢琴配乐，无人声" --out travel.mp3 --dry-run --json
node scripts/gen-image.mjs --prompt "窗边的橘猫，柔和逆光，竖构图" --out cat.png --dry-run --json
node scripts/gen-video.mjs --prompt "落日下的海浪，固定镜头" --out sea.mp4 --dry-run --json
node scripts/gen-tts.mjs --text "欢迎回家" --out voice.mp3 --dry-run --json
node scripts/gen-asr.mjs --in recording.mp3 --out transcript.txt --dry-run --json
```

- 歌曲可用 `--lyrics-file` 传 UTF-8 歌词，用 `--tags` 指定风格。`--out` 为文件名前缀。`--cover` 同时取封面，`--instrumental` 做器乐曲。只用云端写歌词传 `--gen-lyrics --prompt "主题"`，也会计费。视频背景音乐优先用 `gen-bgm.mjs`。
- 修改图片用 `--ref`，图生视频用 `--image`。批量任务用 `scripts/gen-batch.mjs`。多角色分镜用 `scripts/gen-reel.mjs`，其 `--preview-with-audio` 可能产生音频费用。只拼接本地素材用 `scripts/gen-stitch.mjs`。具体示例按需读 [EXAMPLES.md](EXAMPLES.md)。
- `node scripts/gen-tts.mjs --list-voices --json` 查看音色。`node scripts/list-models.mjs --json` 查询账户模型。模型默认值与限制见 [MODELS.md](MODELS.md)。
