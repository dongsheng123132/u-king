# 图片、视频与批量制作示例

按需阅读对应部分。以下创作命令是正式调用示例，先按 [技能说明](SKILL.md) 核对数量、素材授权和预算。可给云端创作脚本加 `--dry-run --json` 查看计划。拼接是本机操作，先选一个未使用的输出文件名。

## 提示词工作法

用户只说「画只猫」「做个封面」时，按用途补全主体、环境、构图、光线和尺寸。保留用户指定的画风与文字。

### 万能提示词公式

`主体 + 细节/材质 + 风格 + 光影 + 构图/镜头 + 画质词`（如 `ultra detailed, 8k, cinematic lighting`）。中英文都行，gpt-image-2 中文也听得懂；追求写实/精细时用英文更稳，中国风/文字场景用中文更贴。

### 一句话 → 专业提示词（照抄这些套路）

| 用户说 | 你补全成的 `--prompt` | 建议 `--size` |
|---|---|---|
| 画只猫 | a fluffy orange tabby cat, studio portrait, soft cinematic lighting, shallow depth of field, ultra detailed, 8k | 1024x1024 |
| 做个美食封面（抖音） | 顶视角一碗热气腾腾的红烧牛肉面，油光质感，暖色调，背景虚化，高级感美食摄影，竖构图，超清 | 1536x2048 |
| 电商产品图 | 白底棚拍，一瓶护肤精华液，柔和反光，居中构图，干净背景，商业产品摄影，高清细节 | 1024x1024 |
| 小红书封面 | 生活方式场景，暖阳光线，ins 风，柔和色调，留白构图，清新高级，竖版 | 1024x1536 |
| 做个头像 | close-up portrait, clean background, soft rim light, high detail, professional avatar | 1024x1024 |
| 设计个 logo | minimal flat logo, simple geometric shapes, two-color, vector, clean white background | 1024x1024 |
| 做张海报 | bold poster design, strong composition, dramatic lighting, high contrast, marketing key visual（**文字后期再叠**） | 1024x1536 |
| 画个插画 | flat illustration, minimal, soft palette, clean vector style | 1024x1024 |
| 科技/发布会背景图 | futuristic tech background, glowing gradient, abstract geometry, dark theme, cinematic | 1536x1024 |

（这几行是模板，按用户的具体主体替换名词即可。用户点名了风格/颜色/相机就把它揉进公式对应位置。）

### 场景 → 尺寸速查（不用问用户，按用途自动选）

- 抖音 / 短视频 / 视频号封面：`1536x2048`（3:4 竖）
- 小红书 / 朋友圈长图 / 手机壁纸：`1024x1536`（2:3 竖）
- 头像 / 图标 / logo / 产品白底图：`1024x1024`（1:1）
- 横版 banner / 电脑壁纸 / 文章头图 / PPT 配图：`1536x1024`（3:2 横）
- 拿不准：`auto`

> ⚠️ `--size` 只填 `宽x高` 像素值，**别填 `3:4`/`16:9` 这种比例文字**（上游会报错拒绝出图）。要更精确的比例：先按最接近的档位出图，再裁剪/缩放。

### 风格短语库（按用户口味拼进 `--prompt`）

- 写实摄影：`photorealistic, cinematic lighting, 8k, ultra detailed`
- 扁平插画：`flat illustration, minimal, vector style, clean, soft palette`
- 3D 渲染：`3D render, octane render, soft studio light, C4D, subsurface`
- 国潮 / 中国风：`Chinese ink painting style, guochao, elegant, red and gold`
- 赛博朋克：`cyberpunk, neon lights, moody, rainy night, high contrast`
- 卡通 / 二次元：`anime style, cel shading, vibrant, clean lineart`
- 复古胶片：`vintage film photography, grain, warm tone, 35mm`

### ⚠️ 别硬做的（先给用户打预防针，别默默出废图）

- 图里要**准确的中文长句 / 二维码 / 公式 / 精确 LOGO 文字**：扩散模型做不出可扫的二维码、也常写错中文长句（2026-07 生产实锤）。带字的海报/封面：先出好背景图，再用其它工具（PS/Canva/网页）叠字，别指望模型把字写对。
- 要同一需求的多个方案：加 `--n 4` 一次出 4 张（文生图，1~4 张，各不相同）让用户挑；跨不同提示词/镜头的批量再用 `gen-batch.mjs`（见「批量」段）。

## 作图：scripts/gen-image.mjs

```bash
# 文生图
node scripts/gen-image.mjs --prompt "一只橘猫宇航员，电影感光影" --model gpt-image-2 --size 1024x1024 --out cat.png --json

# 一次出 4 张不同方案让用户挑 + 指定画质（--n 1~4，仅文生图；--quality low/medium/high/auto）
node scripts/gen-image.mjs --prompt "极简 logo，一只狐狸" --n 4 --quality high --out fox.png --json

# 图生图 / 改图（带参考图，--ref 可重复多张做融合）
node scripts/gen-image.mjs --prompt "把背景换成星空" --ref cat.png --out cat-space.png --json
```

### 图生图 / 参考图（场景手册）

带 `--ref`（可重复多张融合）就是拿参考图改图/合成。常见套路：

```bash
# 换背景：主体不变，只改背景
node scripts/gen-image.mjs --prompt "把背景换成纯白棚拍" --ref product.png --out product-white.png --json
# 改风格：照片转插画/国风等
node scripts/gen-image.mjs --prompt "改成扁平插画风格，保留人物特征" --ref photo.png --out illust.png --json
# 多图合成：把 A 的人物放进 B 的场景（多张 --ref）
node scripts/gen-image.mjs --prompt "把这个人物自然融入这个场景" --ref person.png --ref scene.png --out merged.png --json
# 局部精修 / 放大：提清晰度、补细节
node scripts/gen-image.mjs --prompt "提升清晰度和细节，主体构图保持不变" --ref small.png --out hd.png --json
```

`--ref` 用本地图片路径即可（脚本自动 multipart 上传，需系统 curl）。图生图走 `/v1/images/edits`，**不传 `response_format`**（脚本已处理）。

## 视频：scripts/gen-video.mjs

```bash
# 文生视频（默认 5s / 480p / mini 档）
node scripts/gen-video.mjs --prompt "橘猫在月球表面慢跑，星空背景" --out cat.mp4 --json

# 图生视频（首帧图），10 秒、720p、fast 档
node scripts/gen-video.mjs --prompt "让这张图里的猫动起来" --image cat.png \
  --model doubao-seedance-2-0-fast-260128 --duration 10 --resolution 720p --out cat-anim.mp4 --json
```

可用 `--image` 指定首帧，`--model` 选择模型，`--duration` 设为 5 至 15 秒，`--resolution` 可用 480p、720p 或 1080p。脚本默认 5 秒、480p。费用提示是估算。

脚本在 `~/.uking/video-jobs/` 保存请求号。轮询最多等 20 分钟，进度写到 stderr。中断后先重跑原命令，或用 `node scripts/gen-video.mjs --task-id demo-task --out clip.mp4 --json`。换文件名、文件被移走或查询失败都沿用原订单。`--retries` 只重试查询和下载，默认 2 次，设为 0 可关闭。明确要另外生成一版且已获计费授权时才加 `--force-new`。

输出（`--json`）：`{"ok":true,"file":"/abs/cat.mp4","model":"...","task_id":"...","attempts":1,"elapsed":"68s"}`

## 🎬 一键成片：scripts/gen-reel.mjs（做「短视频/漫剧/宣传片」首选）

用户说「做个 XX 短视频 / 漫剧 / 宣传片」，**别自己一步步串 gen-image/gen-video/gen-stitch**——直接调 `gen-reel.mjs`，它一条命令把「分镜 → 出视频 →（可选配音）→ 拼接成片」全做完（**确定性编排 + 某镜头失败自动换档位/跳过**），比手动串稳得多、快得多。

```bash
# 内联分镜（--shot 可重复，格式 "画面::怎么动"，:: 后可省）
node scripts/gen-reel.mjs \
  --shot "赛博朋克未来城市夜景，霓虹，飞行汽车::镜头缓慢推进，霓虹闪烁" \
  --shot "发光的AI核心，蓝紫光，数据流环绕::核心旋转发光" \
  --resolution 720p --duration 5 --out reel.mp4 --json

# 分镜脚本文件（更细）
node scripts/gen-reel.mjs --storyboard sb.json --out reel.mp4 --json
# 加整段旁白 / 背景音乐
node scripts/gen-reel.mjs --shot "..." --narration "欢迎来到未来之城……" --voice nova --out reel.mp4 --json
```

参数：`--shot`(画面::运动，可重复) 或 `--storyboard`(sb.json) · `--resolution`(默认 720p) · `--duration`(每镜秒数，默认 5) · `--out` · `--i2v`(改图生视频：先出图当首帧，更可控/角色一致，但慢些) · `--ref`(角色参考图，隐含 i2v) · `--narration`+`--voice`(整段旁白) · `--bgm` · `--video-model`/`--image-model`/`--video-fallback`(兜底档位) · `--concurrency`(默认 2) · `--keep` · `--progress <file>`(进度落文件，便于监控) · `--json`

- **默认走文生视频**（快·稳，不用上传大图）；要**角色/画风一致的多镜头漫剧**加 `--i2v --ref 主角图.png`。
- `--dry-run` 只输出本地制作计划。`--preview-with-audio` 会用本地色块代替画面，若指定旁白、对白或生成配乐，这些音频仍将计费。
- 默认不切换模型。用户显式设置 `--video-fallback` 且新单明确未发送或参数被拒绝时才能改用备选模型。已取得任务号或结果不明时保留原任务。交付时说明实际完成了几镜。
- 输出（`--json`）：`{"ok":true,"file":"/abs/reel.mp4","shots":3,"clips":3,"resolution":"720p","elapsed":"..."}`
- sb.json：`{ style?, image_model?, video_model?, video_fallback?, resolution?, duration?, ref?, narration?, voice?, bgm?, out?, shots:[{image:"画面描述", motion?:"怎么动"}...] }`

## 批量 / 多进程：scripts/gen-batch.mjs

一次要出**多张图 / 多条视频**（多个提示词、多个镜头、批量配图），用它**并发**跑——每个任务一个独立子进程（真·多进程），带并发上限，比一条条 `gen-image`/`gen-video` 快很多。

```bash
# ① 同款批量：多个 --prompt（默认作图；加 --type video 则批量出视频）
node scripts/gen-batch.mjs --prompt "春" --prompt "夏" --prompt "秋" --prompt "冬" --concurrency 4 --json

# ② 精细批量：用 jobs.json 每条独立指定 type/model/参考图/输出名
node scripts/gen-batch.mjs --jobs jobs.json --concurrency 3 --json
```

`jobs.json` 是一个数组，每条一个任务：

```json
[
  { "type": "image", "prompt": "橘猫宇航员，电影感", "model": "gpt-image-2", "size": "1536x1024", "out": "cat.png" },
  { "type": "image", "prompt": "把背景换成星空", "ref": "cat.png", "out": "cat-space.png" },
  { "type": "video", "prompt": "橘猫在月球慢跑，星空背景", "out": "run.mp4" },
  { "type": "video", "prompt": "让这张图动起来", "image": "cat.png", "model": "doubao-seedance-2-0-fast-260128", "duration": 10, "out": "anim.mp4" }
]
```

参数：`--jobs`(jobs.json 路径) 或 `--prompt`(可重复) · `--type`(image|video，配合 --prompt) · `--model` · `--size`/`--n`/`--quality`(image) · `--duration`/`--resolution`(video) · `--concurrency`(默认 3) · `--outdir`(没写 --out 时的输出目录) · · `--json`

输出（`--json`）：`{"ok":true,"total":4,"succeeded":4,"failed":0,"outdir":"...","results":[{"idx":0,"ok":true,"file":"/abs/cat.png"},...]}`。任何单条失败 `ok=false` 且退出码 1，但其余任务照常完成。视频建议 `--concurrency` 不超过 4（每条都在烧额度）。

## 视频拼接：scripts/gen-stitch.mjs（多镜头 / 漫剧成片）

把多段视频按顺序拼成一条成片。各段尺寸/帧率不同也能拼（自动缩放补边到统一分辨率）。**需系统 ffmpeg**（没有会给安装指引）。

```bash
# 顺序拼接多段（--in 可重复，或直接列文件）
node scripts/gen-stitch.mjs --in shot1.mp4 --in shot2.mp4 --in shot3.mp4 --out final.mp4 --resolution 1080p --json

# 拼接 + 盖一条背景音乐/配音（--audio，按视频总长截断）
node scripts/gen-stitch.mjs shot1.mp4 shot2.mp4 --audio bgm.mp3 --out final.mp4 --json
```

参数：`--in`(输入，可重复，≥2；也接受位置参数) `--out`(默认 ./uking-stitch-<时间>.mp4) `--resolution`(`480p`/`720p`默认/`1080p` 或 `宽x高`) `--audio`(可选，背景音/配音单轨) `--fps`(默认 30) `--json`。只拼视频轨（各段自带音轨忽略；要配音用 `--audio`）。

## 把故事拆成分镜

先在对话里排好每个镜头的主体、景别、动作、时长和旁白，检查总时长与预算。使用一致的人物、服装、地点、光线和画风描述。需要连续性时用同一张已获授权的参考图，或把上一段的尾帧作为下一段首帧。没有参考图时，额外生成角色立绘需要计入预算。

只缺拼接时请直接用 `gen-stitch.mjs`，无需重新生成视频。某一镜下载中断时，先按原任务号取回该片段，再拼接已完成的镜头。
