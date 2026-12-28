# U-King 创作技能

在 U-King 的「AI 创作 → CLI 与技能」里安装后，重开 AI 工具或新建会话。桌面「做歌曲」「做短剧」「做视频」「做配音」直接打开 U-Chat，无需安装技能。可说「做个三镜头漫剧，先预览费用」，也可以说「把这段歌词做成一首民谣，先让我看制作计划」或「帮我找回上次没下完的配乐」。

写上「红伞下 | 小猫：是你写的？ | 小狗：嗯，想和你一起回家。」就能自动分角色配音。音色菜单选择旁白，预览时可核对各角色用声。默认使用标准音质，HD 在「高级设置」中，选用后请重新预览费用。

## 第一次试用

从本目录运行下面两条命令。预览会打印参数，不联网、不写任务单、不扣费。脚本使用 Node.js 和系统 curl，转写及视频拼接还需要 FFmpeg。

```sh
node scripts/gen-music.mjs --prompt "一首轻快的春游小歌" --dry-run --json
node scripts/gen-bgm.mjs --prompt "产品介绍片的轻柔钢琴配乐" --dry-run --json
```

拿掉 `--dry-run` 会向虾盘云提交生成请求，按钱包实际账单计费。优先使用已有设备钱包。环境变量 `XIAPAN_API_KEY` 会覆盖设备钱包，请先核对使用的是哪个账户。无需把密钥发给 AI。

## 想取回作品

同一台设备和钱包上先重跑原命令。歌曲、歌词、配乐和视频会利用本地记录继续处理。已有任务号也可以直接取回，下面的 `demo-task` 要换成原任务号。

```sh
node scripts/gen-music.mjs --task-id demo-task --out song --json
node scripts/gen-music.mjs --gen-lyrics --task-id demo-task --out lyrics.txt --json
node scripts/gen-bgm.mjs --task-id demo-task --out background.mp3 --json
node scripts/gen-video.mjs --task-id demo-task --out video.mp4 --json
```

换输出位置只影响保存。遇到重名会自动编号。若提示提交结果不明，保留任务号和本地记录，先查原订单。只有明确要重新生成并接受再次计费时才用 `--force-new`。

详见 [使用指南](SKILL.md) 和 [模型说明](MODELS.md)。离线转移时请复制整个文件夹，脚本依赖同目录的共享模块。
