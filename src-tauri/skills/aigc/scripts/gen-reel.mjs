#!/usr/bin/env node
// U-King AIGC · gen-reel —— 一键成片编排器（短视频 / **漫剧** / 宣传片）。
// 分镜 → 逐镜出图 → 图生视频 → 对白配音 → 字幕 → 拼接成片。**确定性编排（Node 控制流程，
// 不依赖大模型照做多步骤）**，复用同目录 gen-image/gen-video/gen-tts/gen-stitch。零 npm 依赖。
//
// 用法：
//   # ① 内联分镜（--shot 可重复，格式 "画面::怎么动"，:: 后可省=用画面当运动）
//   node gen-reel.mjs --shot "赛博朋克城市夜景::镜头缓慢推进" --shot "发光的AI核心::核心旋转" \
//     --bgm-prompt "轻快温馨钢琴曲" --resolution 720p --out reel.mp4 --json
//   # ② 分镜脚本文件（漫剧走这个 —— 多角色对白必须用文件）
//   node gen-reel.mjs --storyboard sb.json --out reel.mp4 --json
//   # ③ 整段旁白（没有分角色对白时用）
//   node gen-reel.mjs --shot "..." --narration "欢迎来到未来之城……" --voice Cherry --out reel.mp4 --json
//
// storyboard.json（漫剧完整形态）：
// {
//   "mode": "still", "ratio": "9:16",                 // still 本地运镜，video 逐镜图生视频
//   "style": "赛璐璐动画风，高饱和",
//   "resolution": "720p",
//   "subtitle": true,                                   // 烧字幕（对白/旁白自动生成时间轴）
//   "characters": {                                     // 角色表：一处定义，全片复用
//     "小雨": { "ref": "assets/xiaoyu.png", "voice": "Cherry" },
//     "老陈": { "ref": "assets/laochen.png", "voice": "Marcus" }
//   },
//   "shots": [
//     { "image": "老旧公寓走廊，昏黄灯光",
//       "motion": "镜头缓慢前推",
//       "cast": ["小雨"],                               // 本镜出场角色 → 自动带上他们的参考图
//       "lines": [ {"speaker":"小雨","text":"这扇门后面……到底是什么？"} ] }
//   ]
// }
//
// 🔴 **镜头长度由对白音频决定**，不是固定 5 秒。以前 `--duration 5` 写死，对白 8 秒就被硬切掉半句。
//    现在：先合成对白 → 量出时长 → 反推该镜时长（钳在 5~15s，上游的硬区间）。
// 🔴 **字幕来自剧本，不来自 ASR**。每句话是什么、配音多长本来就是已知的，从 ASR 反推
//    是把确定的事变回不确定。gen-asr 的位置是「转写别人给的音视频」，不是这里。
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, statSync, mkdirSync, mkdtempSync, rmSync, appendFileSync, existsSync } from "node:fs";
import { billableChars, DEFAULT_SPEECH, SPEECH_RATES, speechVoice } from "./xiapan-api.mjs";
import { castVoices, NARRATOR } from "./reel-cast.mjs";
import { camera, captions, comicAss, measureSpeech, weather, writeRain } from "./reel-finish.mjs";
import { assetStore } from "./reel-assets.mjs";
import { publish, validMedia } from "./xiapan-files.mjs";
import { resolveKey } from "./xiapan-http.mjs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const NODE = process.execPath; // 用当前 node（便携版）去跑兄弟脚本

// 上游对单镜时长的硬区间。超出会被服务端钳，钳完时间轴就和字幕对不上 —— 所以我们自己先钳。
const MIN_SHOT = 5, MAX_SHOT = 15;
// 镜头数上限：漫剧一集常 20~40 镜。给上限是防手滑烧额度，不是技术限制。
const MAX_SHOTS = 40;
// 句与句之间留白（秒），不留会听起来像连读。
const LINE_GAP = 0.25;

// ── 参数解析（--flag value；布尔见 BOOL；--shot 可重复）──
const BOOL = new Set(["json", "quiet", "dry-run", "help", "keep", "i2v", "subtitle", "no-subtitle", "preview-with-audio", "allow-silent-lines"]);
const REPEAT = new Set(["shot"]);
function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const inline = /^--(voice|speech-model)=(.*)$/s.exec(a);
      if (inline) { out[inline[1]] = inline[2]; continue; }
      const k = a.slice(2);
      if (BOOL.has(k)) { out[k] = true; continue; }
      const v = i + 1 < argv.length && !argv[i + 1].startsWith("--") ? argv[++i] : true;
      if (REPEAT.has(k)) (out[k] ??= []).push(v);
      else out[k] = v;
    } else out._.push(a);
  }
  return out;
}

let QUIET = false, JSONMODE = false, PROGRESS = "";
function logE(...m) {
  const s = m.join(" ");
  if (!QUIET) process.stderr.write(s + "\n");
  if (PROGRESS) { try { appendFileSync(PROGRESS, s + "\n"); } catch {} } // 进度落文件，便于无头监控
}
function done(obj, code = 0) {
  if (JSONMODE) process.stdout.write(JSON.stringify(obj) + "\n");
  else if (obj.ok) process.stdout.write((obj.file || "") + "\n");
  else process.stderr.write("错误：" + (obj.error || "未知") + "\n");
  process.exit(code);
}
function fail(msg, code = 1) { done({ ok: false, error: String((msg && msg.message) || msg) }, code); }

// 归一化输出路径：/c/Users→C:\Users、自动建父目录（挡弱模型给的烂路径 + ENOENT）
function normalizeOut(p) {
  let s = String(p);
  const m = s.match(/^\/([A-Za-z])\/(.*)$/);
  if (m && process.platform === "win32") s = m[1].toUpperCase() + ":\\" + m[2].replace(/\//g, "\\");
  const abs = resolve(s);
  try { mkdirSync(dirname(abs), { recursive: true }); } catch {}
  return abs;
}

// 跑一个兄弟脚本，解析它 --json 的最后一行 JSON。总是 resolve（失败也给 {ok:false}）。
function runScript(script, args) {
  return new Promise((res) => {
    const env = script === "gen-stitch.mjs" ? localEnv : generatorEnv;
    const p = spawn(NODE, [join(HERE, script), ...args, "--json"], { env, windowsHide: true, timeout: 45 * 60_000 });
    let out = "", err = "";
    p.stdin.end();
    p.stdout.setEncoding("utf8").on("data", (d) => (out += d));
    p.stderr.setEncoding("utf8").on("data", (d) => (err += d));
    p.on("close", (code) => {
      let j = null;
      const last = out.trim().split(/\r?\n/).filter(Boolean).pop() || "";
      try { j = JSON.parse(last); } catch {}
      if (j && (j.ok === false || (j.ok === true && code === 0))) res(j);
      else res({ ok: false, error: (err.trim().slice(-180) || ("退出码 " + code)) });
    });
    p.on("error", (e) => res({ ok: false, error: String(e.message || e) }));
  });
}
const { XIAPAN_API_KEY: _wallet, ...localEnv } = process.env;
let generatorEnv = localEnv;
// 配音重试（R5 会审裁定）：仅当 gen-tts 标记 retriable=true 时重试，同参数不换音色；
// 最多 2 次重试（共 3 次尝试），退避 1s/3s。400/401/402/未知结果一律不重试。
function sleepMs(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function runTtsWithRetry(generate, text, voice, model) {
  const args = ["--text", text, "--voice", voice];
  // Preserve existing receipt fingerprints for default narration.
  if (model !== DEFAULT_SPEECH) args.push("--model", model);
  let last = null;
  for (let attempt = 0; attempt <= 2; attempt++) {
    if (attempt > 0) logE(`  配音重试 ${attempt}/2（${["", "1s 后", "3s 后"][attempt]}）…`);
    const r = await generate("tts", args);
    if (r.ok) return r;
    last = r;
    if (r.retriable !== true) break; // 明确不可重试或未知结果（可能已扣费）→ 不重试
    if (attempt < 2) await sleepMs(attempt === 0 ? 1000 : 3000);
  }
  return last;
}

// 简单并发池：items 过 worker，最多 n 个同时跑。
async function pool(items, n, worker) {
  const results = new Array(items.length);
  let idx = 0;
  let failure;
  async function run() {
    while (!failure && idx < items.length) {
      const i = idx++;
      try { results[i] = await worker(items[i], i); }
      catch (error) { failure ??= error; }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, run));
  if (failure) throw failure;
  return results;
}

function ff(args, label) {
  const r = spawnSync("ffmpeg", ["-nostdin", "-v", "error", "-y", ...args], { env: localEnv, timeout: 600000, windowsHide: true, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  if (r.status !== 0)
    throw new Error(`${label} 失败：` + String(r.stderr || "").split(/\r?\n/).filter(Boolean).slice(-3).join(" | ").slice(0, 300));
}
// 只在请求 BGM 且已有对白/旁白时调用。gen-stitch 的 --audio 是覆盖单轨，不能拿来
// 混音；这里先保留既有声音，再把循环 BGM 压到 0.3，避免盖住 TTS（1.0）。
function mixBgm(video, bgm, out) {
  // 只循环 BGM；视频必须只进一次（循环视频=无终态流，-shortest 失效会无限输出）。
  // -metadata 注入 AI 生成隐式标识（R5 合规分层：传输层 X-AI-* 头 + 资产层 comment 元数据；
  // 显式 drawtext 角标需重编码，与 -c:v copy 冲突，留 M1 客户端烘焙）。
  const tag = `AI-generated | uclaw | ${out.split(/[\\/\\\\]/).pop() || String(Date.now())}`;
  ff(["-i", video, "-stream_loop", "-1", "-i", bgm,
    "-filter_complex", "[0:a]volume=1.0[voice];[1:a]volume=0.3[music];[voice][music]amix=inputs=2:duration=first:dropout_transition=0[aout]",
    "-map", "0:v", "-map", "[aout]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
    "-metadata", `comment=${tag}`, "-shortest", out], "混入背景音乐");
}
function analyze(file) {
  const probe = spawnSync("ffmpeg", ["-nostdin", "-hide_banner", "-nostats", "-i", file,
    "-af", "aformat=channel_layouts=stereo,silencedetect=n=-43dB:d=0.18,ebur128=peak=true:framelog=verbose",
    "-f", "null", "-"], { env: localEnv, timeout: 60000, windowsHide: true, encoding: "utf8", maxBuffer: 4*1024*1024 });
  if (probe.status !== 0) throw new Error("配音响度分析失败，请检查本机 FFmpeg。");
  return measureSpeech(probe.stderr);
}
function durationOf(f) {
  const r = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f], { env: localEnv, timeout: 15000, windowsHide: true, encoding: "utf8" });
  if (r.status !== 0) return null;
  const d = parseFloat(String(r.stdout).trim());
  return Number.isFinite(d) ? d : null;
}
function hasBin(bin) {
  try { return spawnSync(bin, [bin === "curl" ? "--version" : "-version"], { stdio: "ignore", env: localEnv, timeout: 5000, windowsHide: true }).status === 0; }
  catch { return false; }
}

// 秒 → SRT 时间戳 00:00:01,250
function srtTime(sec) {
  const millis = Math.max(0, Math.round(sec * 1000));
  const s = millis / 1000;
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = Math.floor(s % 60);
  const ms = millis % 1000;
  const p2 = (n) => String(n).padStart(2, "0");
  return `${p2(h)}:${p2(m)}:${p2(ss)},${String(ms).padStart(3, "0")}`;
}

function loadShots(args) {
  let cfg = {};
  if (typeof args.storyboard === "string") {
    const p = resolve(args.storyboard);
    if (!existsSync(p)) fail(`找不到分镜脚本：${p}`, 2);
    try { cfg = JSON.parse(readFileSync(p, "utf8")); }
    catch (e) { fail(`分镜脚本不是合法 JSON：${e.message}`, 2); }
  }
  let shots = Array.isArray(cfg.shots) ? cfg.shots.slice() : [];
  if (Array.isArray(args.shot)) {
    for (const s of args.shot) {
      const [image, motion] = String(s).split("::");
      shots.push({ image: (image || "").trim(), motion: (motion || "").trim() });
    }
  }

  return { cfg, shots };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  QUIET = !!args.quiet; JSONMODE = !!args.json;
  if (args.help || process.argv.includes("-h")) { console.log("node gen-reel.mjs --shot <画面::运动> 或 --storyboard <分镜文件> [--mode still|video] [--ratio 9:16|16:9] [--speech-model minimax-speech-2.8-turbo|minimax-speech-2.8-hd] [--ambience auto|off] [--work 续作目录] [--dry-run] [--json]"); return; }
  PROGRESS = typeof args.progress === "string" ? args.progress : "";

  const { cfg, shots } = loadShots(args);
  if (!shots.length) fail("没有分镜（--shot \"画面::运动\" 可重复，或 --storyboard sb.json）", 2);
  if (shots.length > MAX_SHOTS) fail(`镜头太多（${shots.length} > 上限 ${MAX_SHOTS}，避免手滑烧额度）`, 2);

  const style = (typeof args.style === "string" && args.style) || cfg.style || "";
  const imageModel = (typeof args["image-model"] === "string" && args["image-model"]) || cfg.image_model || "gpt-image-2";
  const videoModel = (typeof args["video-model"] === "string" && args["video-model"]) || cfg.video_model || "doubao-seedance-2-0-fast-260128";
  const resolution = (typeof args.resolution === "string" && args.resolution) || cfg.resolution || "720p";
  const baseDuration = String(args.duration || cfg.duration || MIN_SHOT);
  const quality = (typeof args.quality === "string" && args.quality) || cfg.quality || "high";
  const globalRef = (typeof args.ref === "string" && args.ref) || cfg.ref || "";
  const narration = (typeof args.narration === "string" && args.narration) || cfg.narration || "";
  const voice = args.voice ?? (cfg.voice === undefined ? "Cherry" : cfg.voice);
  if (!speechVoice(voice)) fail("音色无效，请用 gen-tts.mjs --list-voices 查看支持的音色。", 2);
  // --bgm 是既有的本地音频入口；--bgm-prompt 新增为一键生成入口。
  let bgm = (typeof args.bgm === "string" && args.bgm) || cfg.bgm || "";
  const bgmPrompt = (typeof args["bgm-prompt"] === "string" && args["bgm-prompt"]) || cfg.bgm_prompt || "";
  const concurrency = Math.max(1, Math.min(4, parseInt(args.concurrency, 10) || 2));
  const mode = args.mode ?? cfg.mode;
  const speechModel = args["speech-model"] ?? (cfg.speech_model === undefined ? DEFAULT_SPEECH : cfg.speech_model);
  if (typeof speechModel !== "string" || !Object.hasOwn(SPEECH_RATES, speechModel))
    fail("配音模型只支持 minimax-speech-2.8-turbo 或 minimax-speech-2.8-hd。", 2);
  const ambience = args.ambience ?? (cfg.ambience === undefined ? (mode ? "auto" : "off") : cfg.ambience);
  if (!["auto", "off"].includes(ambience)) fail("环境声只支持 auto 或 off。", 2);
  if (mode !== undefined && !["still", "video"].includes(mode)) fail("mode 只能是 still 或 video。", 2);
  const ratio = args.ratio ?? cfg.ratio ?? (mode ? "9:16" : "16:9");
  if (!["9:16", "16:9"].includes(ratio)) fail("画幅请选择 9:16 或 16:9。", 2);
  const vertical = ratio === "9:16";
  const size = args.size || cfg.size || (vertical ? "1024x1536" : "1536x1024");
  const frame = { "480p": [854, 480], "720p": [1280, 720], "1080p": [1920, 1080] }[resolution];
  if (!Array.isArray(frame)) fail("清晰度请选择 480p、720p 或 1080p。", 2);
  const [w, h] = vertical ? frame.reverse() : frame;
  const characters = cfg.characters ?? {};
  const audioPreview = !!args["preview-with-audio"];
  let dialogue = 0;
  const speakers = new Map();
  // 检查所有镜头后才开始收费步骤。尤其不要过滤掉空镜后悄悄交付短片。
  function checkArgument(value, label) {
    if (typeof value !== "string" || !value.trim() || /^(--|-h$)|\0/.test(value.trim())) fail(label + "无效。", 2);
  }
  for (const value of [voice, size, quality, imageModel, videoModel]) checkArgument(value, "生成参数");
  function checkSpeech(value, label) {
    checkArgument(value, label);
    if (billableChars(value) > 5000)
      fail(label + "超出配音字数限制，请拆成多句。", 2);
  }
  if (narration) checkSpeech(narration, "旁白");
  if (bgmPrompt) checkArgument(bgmPrompt, "配乐描述");
  if (globalRef) checkArgument(globalRef, "参考图");
  const fallback = String(args["video-fallback"] || cfg.video_fallback || "").split(",").map(s => s.trim()).filter(Boolean);
  const models = new Set([videoModel, ...fallback]);
  for (const m of models) checkArgument(m, "视频模型");
  if (style) checkArgument(style, "画风");
  const references = new Set(globalRef ? [globalRef] : []);
  for (const [i, s] of shots.entries()) {
    const label = "第" + (i + 1) + "镜";
    checkArgument(s?.image, label + "画面描述");
    if (s.motion) checkArgument(s.motion, label + "运镜");
    if (!Array.isArray(s.lines ?? []) || !Array.isArray(s.cast ?? [])) fail(label + "的 lines 和 cast 必须是数组。", 2);
    const names = new Set(s.cast || []);
    for (const ln of s.lines || []) {
      checkSpeech(ln?.text, label + "台词");
      if (ln.speaker) names.add(ln.speaker);
      const speaker = ln.speaker || NARRATOR;
      const assigned = characters[speaker]?.voice ?? (speaker === NARRATOR ? voice : undefined);
      speakers.set(speaker, { voice: assigned });
      dialogue++;
    }
    for (const name of names) {
      const role = characters[name];
      if (typeof name !== "string" || !Object.hasOwn(characters, name) || !role || typeof role !== "object")
        fail(label + "用到未定义的角色，请补充角色表。", 2);
      if (role.voice !== undefined && !speechVoice(role.voice))
        fail(label + "角色音色无效，请检查角色表。", 2);
      if (role.ref) { checkArgument(role.ref, label + "参考图"); references.add(role.ref); }
    }
    const sec = Number(s.duration ?? baseDuration);
    if (!Number.isFinite(sec) || sec <= 0 || sec > MAX_SHOT) fail(label + "时长应在 0 到 15 秒之间。", 2);
  }
  const cast = castVoices(speakers);
  const legacyLabel = name => mode && !cfg.speaker_labels && ["A", "B"].includes(name);
  const assignedVoices = new Map(cast.map(({name,voice}) => [name, voice]));
  if (dialogue && narration) fail("分角色对白和全片旁白请任选一种。", 2);
  const i2v = !!(mode || args.i2v || globalRef || shots.some(s => s.cast?.length));
  const wantSub = !args["no-subtitle"] && (args.subtitle || cfg.subtitle !== false) && Boolean(dialogue || narration);
  const scenes = shots.map(shot => ambience === "auto" && !audioPreview ? weather(shot) : { rain: false, steps: false });
  const hasRain = scenes.some(scene => scene.rain);
  const blockers = [];
  if (!audioPreview && mode !== "still" && resolution === "1080p")
    blockers.push("虾盘云视频支持 480p 和 720p，请调整分辨率。");
  const inspect = flag => spawnSync("ffmpeg", ["-hide_banner", flag], {
    env: localEnv, timeout: 5000, windowsHide: true, encoding: "utf8"
  }).stdout || "";
  const filters = inspect("-filters");
  if (!filters || !hasBin("ffprobe")) blockers.push("请先安装完整的 FFmpeg 和 ffprobe。");
  else {
    if (wantSub && !/\s+subtitles\s/.test(filters)) blockers.push("字幕需要带 libass 的 FFmpeg 完整版。");
    if (mode === "still" && !/\s+zoompan\s/.test(filters)) blockers.push("运镜需要 FFmpeg 的 zoompan 滤镜。");
    if (mode && (dialogue || narration) && (!filters.includes(" ebur128 ") || !filters.includes(" silencedetect ")))
      blockers.push("自动配音处理需要 FFmpeg 的 ebur128 和 silencedetect 滤镜。");
    if (hasRain && !filters.includes(" alimiter ")) blockers.push("环境声混音需要 FFmpeg 的 alimiter 滤镜。");
    if (mode && !filters.includes(" fade ")) blockers.push("淡出需要 FFmpeg 的 fade 滤镜。");
    const encoders = inspect("-encoders");
    for (const codec of ["libx264", ...(dialogue || narration || bgm || bgmPrompt || hasRain ? ["aac"] : [])])
      if (!encoders.includes(" " + codec + " ")) blockers.push("FFmpeg 缺少编码器 " + codec);
  }
  if (!audioPreview) for (const ref of references) {
    if (!validMedia(ref, "image")) blockers.push("参考图缺失或无法读取，请重新选择图片。");
  }
  if (bgm && (!existsSync(bgm) || !durationOf(bgm))) blockers.push("背景音频缺失或无法读取。");
  const plan = {
    cast: cast.map(({name, voice}) => ({ name: legacyLabel(name) && cast.length === 1 ? NARRATOR : name, voice })),
    speech_model: speechModel, ambience, rain_shots: scenes.filter(scene => scene.rain).length,
    mode: mode || "legacy", ratio, resolution, shots: shots.length, dialogue_lines: dialogue,
    billable_chars: billableChars(narration) + shots.flatMap(s => s.lines || []).reduce((sum, l) => sum + billableChars(l.text), 0),
    image_count: audioPreview || !i2v ? 0 : shots.length,
    video_count: audioPreview || mode === "still" ? 0 : shots.length,
    narration: Boolean(narration), generate_bgm: Boolean(bgmPrompt), image_model: imageModel,
    video_model: mode === "still" || audioPreview ? null : videoModel,
  };
  const sentences = narration.split(/(?<=[。！？!?\n])/).map(s => s.trim()).filter(Boolean);
  if (args["dry-run"]) {
    console.log(JSON.stringify({ ok: true, dry_run: true, ...plan, ready: !blockers.length, blockers,
      subtitles: wantSub ? dialogue || sentences.length : 0, note: "仅预览制作计划，未调用生成服务。" }));
    return;
  }
  if (blockers.length) fail(blockers.join(" "));
  const paid = plan.image_count || plan.video_count || dialogue || narration || bgmPrompt;
  if (paid && !hasBin("curl")) fail("请先安装系统 curl。");
  const key = paid ? resolveKey(args) : "";
  if (key) generatorEnv = { ...process.env, XIAPAN_API_KEY: key };
  const out = normalizeOut(args.out || cfg.out || ("./uking-reel-" + Date.now() + ".mp4"));
  const persistent = typeof args.work === "string";
  // 每次只清理自己新建的中间目录。已付费素材留在 --work 下，按内容复用。
  const work = persistent ? resolve(args.work) : mkdtempSync(join(tmpdir(), "uking-reel-"));
  mkdirSync(work, { recursive: true, mode: 0o700 });
  const scratch = mkdtempSync(join(work, ".render-"));
  const t0 = Date.now();
  const warnings = [];
  try {
    const generate = assetStore(work, key, runScript);
    const shotAudio = [];
    const shotDur = [];
    logE("【1/5】准备配音");
    for (const [i, s] of shots.entries()) {
      const parts = [];
      let cursor = 0;
      for (const ln of s.lines || []) {
        const v = assignedVoices.get(ln.speaker || NARRATOR);
        const r = await runTtsWithRetry(generate, ln.text, v, speechModel);
        if (!r.ok) {
          if (args["allow-silent-lines"]) { warnings.push("silent_line_" + (i + 1)); continue; }
          throw new Error("第" + (i + 1) + "镜配音失败，" + r.error);
        }
        const dur = durationOf(r.file);
        if (!dur) throw new Error("配音无法读取，请检查原订单。");
        if (parts.length) cursor += LINE_GAP;
        const speaker = ln.speaker === NARRATOR || legacyLabel(ln.speaker) ? "" : ln.speaker;
        parts.push({ file: r.file, start: cursor, dur, ...(mode ? analyze(r.file) : {}), speaker, text: ln.text });
        cursor += dur;
      }
      const requested = Number(s.duration ?? baseDuration);
      // 静帧不受视频模型时长上限约束。长句保留全长，动态镜头超长则在买视频前暂停。
      const sec = Math.max(MIN_SHOT, Math.round(requested), Math.ceil(cursor + 0.3));
      if (mode !== "still" && sec > MAX_SHOT) throw new Error("第" + (i + 1) + "镜对白太长，请拆镜后继续。");
      // Give the shot a moment to settle when there is already spare room.
      if (mode === "still" && i > 0 && parts.length) {
        const delay = Math.min(0.22, (sec - cursor) / 4);
        for (const line of parts) line.start += delay;
      }
      shotDur.push(sec);
      shotAudio.push(parts);
    }
    let narrationFile, narrationDuration, narrationStats;
    if (narration) {
      const result = await runTtsWithRetry(generate, narration, voice, speechModel);
      if (!result.ok) throw new Error("旁白生成失败，" + result.error);
      narrationFile = result.file;
      narrationDuration = durationOf(narrationFile);
      // Fail before ordering the images if the planned timeline cannot hold the narration.
      if (!narrationDuration || narrationDuration > shotDur.reduce((a, b) => a + b, 0) + 0.05)
        throw new Error("全片旁白过长或无法读取，请调整剧本。");
      if (mode) narrationStats = analyze(narrationFile);
    }

    logE("【2/5】准备分镜画面");
    const stills = await pool(shots, concurrency, async (shot, i) => {
      if (!plan.image_count) return null;
      const prompt = [style, shot.image].filter(Boolean).join("，");
      const params = ["--prompt", prompt, "--model", imageModel, "--size", size, "--quality", quality];
      const refs = (shot.cast || []).map(n => characters[n].ref).filter(Boolean);
      if (!refs.length && globalRef) refs.push(globalRef);
      for (const ref of refs) params.push("--ref", ref);
      const r = await generate("image", params);
      if (!r.ok) throw new Error("第" + (i + 1) + "镜生图失败，" + r.error);
      return r.file;
    });

    logE("【3/5】" + (plan.video_count ? "生成视频片段" : "本地渲染"));
    const clips = await pool(shots, concurrency, async (shot, i) => {
      const duration = shotDur[i];
      const file = join(scratch, "clip" + i + ".mp4");
      if (audioPreview) {
        const color = ["navy", "darkgreen", "maroon", "purple", "teal", "olive"][i % 6];
        ff(["-f", "lavfi", "-i", "color=c=" + color + ":s=" + w + "x" + h + ":r=30:d=" + duration,
          "-c:v", "libx264", "-pix_fmt", "yuv420p", file], "占位片");
        return file;
      }
      if (mode === "still") {
        // 先按画幅居中裁切。用两倍宽高、全色度取样减少 zoompan 整像素取整带来的跳动。
        const frames = duration * 30;
        const vf = camera(w, h, frames, i, shot.motion);
        ff(["-i", stills[i], "-vf", vf, "-frames:v", String(frames), "-c:v", "libx264", "-crf", "16", "-preset", "veryfast",
          "-pix_fmt", "yuv420p", file], "第" + (i + 1) + "镜运镜");
        return file;
      }
      const params = ["--duration", String(duration), "--resolution", resolution];
      if (mode || cfg.ratio || args.ratio) params.push("--ratio", ratio);
      if (stills[i]) params.push("--prompt", shot.motion || shot.image, "--image", stills[i]);
      else params.push("--prompt", [style, shot.image, shot.motion].filter(Boolean).join("，"));
      for (const model of models) {
        const r = await generate("video", [...params, "--model", model]);
        if (r.ok) return r.file;
        if (!r.can_change_model) throw new Error("第" + (i + 1) + "镜视频失败，" + r.error);
      }
      throw new Error("第" + (i + 1) + "镜未生成视频，请检查模型和参数。");
    });

    logE("【4/5】对齐台词和字幕");
    const subtitles = [];
    let timeline = 0, subtitleLines = 0, narrationGain = "0";
    for (const [i, file] of clips.entries()) {
      const sec = durationOf(file);
      if (!sec) throw new Error("无法读取第" + (i + 1) + "镜。");
      scenes[i].seconds = sec;
      const parts = shotAudio[i];
      if (parts.length) {
        const last = parts.at(-1);
        if (last.start + last.dur > sec + 0.05) throw new Error("第" + (i + 1) + "镜画面短于对白，请调整后续作。");
        const muxed = join(scratch, "voice" + i + ".mp4");
        const inputs = ["-i", file];
        const filters = [];
        // 音轨和字幕共用同一份毫秒偏移，避免逐句重新编码 MP3 的填充误差。
        for (const [k, line] of parts.entries()) {
          inputs.push("-i", line.file);
          const adjust = mode ? "aformat=channel_layouts=stereo,volume=" + line.gain + "dB," : "";
          filters.push("[" + (k + 1) + ":a]" + adjust + "adelay=" + Math.round(1000 * line.start) + ":all=1[a" + k + "]");
          const start = timeline + line.start;
          // A role label is silent and must never move a spoken phrase boundary.
          const cues = mode ? captions({ ...line, start }) : [{ start, end:start + line.dur, text:line.text }];
          if (line.speaker && cues.length) cues[0].text = line.speaker + "：" + cues[0].text;
          subtitles.push(...cues);
          subtitleLines++;
        }
        filters.push(parts.map((_, k) => "[a" + k + "]").join("") + "amix=inputs=" + parts.length + ":normalize=0,apad[aout]");
        ff([...inputs, "-filter_complex", filters.join(";"), "-map", "0:v", "-map", "[aout]",
          "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-t", String(sec), muxed], "混合第" + (i + 1) + "镜对白");
        clips[i] = muxed;
      }
      timeline += sec;
    }
    if (narrationFile) {
      const total = narrationDuration;
      if (!total || total > timeline + 0.05) throw new Error("全片旁白过长或无法读取，请调整剧本。");
      subtitleLines = sentences.length;
      if (mode) {
        const { gain, pauses } = narrationStats;
        narrationGain = gain;
        subtitles.push(...captions({ text: narration, start: 0, dur: total, pauses }));
      } else {
        const per = total / sentences.length;
        sentences.forEach((text, k) => subtitles.push({ start: k * per, end: (k + 1) * per, text }));
      }
    }
    if (bgmPrompt) {
      const result = await generate("bgm", ["--prompt", bgmPrompt]);
      if (!result.ok) throw new Error("配乐生成失败，" + result.error);
      bgm = result.file;
    }

    logE("【5/5】合成 " + clips.length + " 个镜头");
    const hasVoice = Boolean(dialogue || narrationFile);
    const params = clips.flatMap(file => ["--in", file]);
    params.push("--out", join(scratch, "joined.mp4"), "--resolution", w + "x" + h);
    if (dialogue) params.push("--keep-audio");
    else if (narrationFile || bgm) params.push("--audio", narrationFile || bgm);
    if (mode) params.push("--fade-at", String(Math.max(0, timeline - 0.30)));
    if (mode && narrationFile) params.push("--audio-gain", narrationGain);
    if (hasRain) {
      const rain = join(scratch, "rain.pcm");
      writeRain(rain, scenes);
      params.push("--rain-pcm", rain);
    }
    if (wantSub && mode) {
      if (!subtitles.length || subtitles.length < subtitleLines || subtitles.some(c => Math.round(c.end * 100) <= Math.round(c.start * 100)))
        throw new Error("字幕未完整覆盖对白，已停止交付。");
      const ass = join(scratch, "lines.ass");
      writeFileSync(ass, comicAss(subtitles, vertical), "utf8");
      params.push("--subtitle", ass);
    } else if (wantSub && subtitles.length) {
      const srt = join(scratch, "lines.srt");
      const lines = subtitles.map((s, i) => [
        i + 1, srtTime(s.start) + " --> " + srtTime(s.end), s.text.replace(/[\r\n]+/g, " "), ""
      ].join("\n"));
      writeFileSync(srt, lines.join("\n"), "utf8");
      params.push("--subtitle", srt);
    }
    const result = await runScript("gen-stitch.mjs", params);
    if (!result.ok || result.inputs !== shots.length) throw new Error("拼接失败，" + (result.error || "请核对镜头数量。"));
    let final = result.file;
    if (bgm && hasVoice) {
      final = join(scratch, "mixed.mp4");
      mixBgm(result.file, bgm, final);
    }
    const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height,duration", "-of", "json", final],
      { encoding: "utf8", env: localEnv, timeout: 15000, windowsHide: true });
    const streams = probe.status === 0 ? JSON.parse(probe.stdout).streams : [];
    const video = streams.find(s => s.codec_type === "video");
    if (video?.width !== w || video?.height !== h || ((hasVoice || bgm || hasRain) && !streams.some(s => s.codec_type === "audio")))
      throw new Error("成片的画幅或音轨不完整，已停止交付。");
    const duration = Number(video.duration);
    if (mode && (hasVoice || hasRain || bgm)) {
      const audioDuration = Number(streams.find(s => s.codec_type === "audio")?.duration);
      if (!audioDuration || audioDuration < duration - 0.25)
        throw new Error("成片音轨意外提前结束，已停止交付。");
    }
    if (!validMedia(final, "video") || !duration || Math.abs(duration - timeline) > 0.25 + shots.length * 0.08)
      throw new Error("合成后的时长或文件异常，已停止交付。");
    const bytes = statSync(final).size;
    return { ok: true, ...plan, file: publish(final, out), clips: clips.length, duration, bytes,
      subtitles: wantSub ? subtitleLines : 0, caption_count: wantSub ? subtitles.length : 0, degraded: Boolean(warnings.length), warnings,
      work: persistent || args.keep ? work : undefined, elapsed: Math.round((Date.now() - t0) / 1000) + "s" };
  } finally {
    if (!args.keep) rmSync(persistent ? scratch : work, { recursive: true, force: true });
  }
}

main().then(result => { if (result) done(result); }).catch(e => fail(e));
