# 创作脚本与模型

这是随包提供的默认参数。用 `node scripts/list-models.mjs --json` 查询当前账户能看到的模型。可用性和价格会变化，调用前核对模型名称和预算。切换模型可能新建计费任务。

| 需要做什么 | 脚本 | 默认设置 |
|---|---|---|
| 文字作图、参考图编辑 | `gen-image.mjs` | `gpt-image-2`。文生图可选 1 至 4 张，参考图用 `--ref` |
| 文生视频、图生视频 | `gen-video.mjs` | `doubao-seedance-2-0-mini-260615`，默认 5 秒、480p。时长范围 5 至 15 秒，分辨率可选 480p、720p |
| 漫剧 | `creator.mjs` | GPT Image 2.6 1K 插画、MiniMax Speech 2.8 Turbo 配音（可选 HD）。选 video 才逐镜调用 Seedance 2.0 Mini 720p |
| 歌曲、歌词成曲 | `gen-music.mjs` | `suno_music`，默认 `--mv chirp-v5-5`。同一单可能返回多首，以下载到的作品为准 |
| 云端写歌词 | `gen-music.mjs --gen-lyrics` | `suno_lyrics`。本地拟稿无需调用 |
| 纯配乐 | `gen-bgm.mjs` | `minimax-music-v2.6` |
| 配音 | `gen-tts.mjs` | `minimax-speech-2.8-turbo`，可选 `--model minimax-speech-2.8-hd`，默认音色 `female-tianmei`，用 `--list-voices` 查音色 |
| 转写 | `gen-asr.mjs` | `qwen3-omni-flash`，需要本机 FFmpeg |

歌曲版本用 `--mv`，其他支持选型的生成脚本用 `--model`。技能包支持的是表中对应的接口格式，仅在模型清单中出现并不能保证兼容该脚本。下载中断时用原任务号取回，避免为了下载而换模型。
