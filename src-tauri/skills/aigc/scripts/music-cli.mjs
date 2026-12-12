// Shared CLI adapter. Gen scripts remain separate commands for existing workflows.
import { readFileSync, statSync } from "node:fs";
import { resolve, join } from "node:path";
import { parseArgs } from "node:util";
import { checkedId, musicBody, runMusicJob } from "./music-job.mjs";
import { BASE, downloadTo, requestJson, resolveKey } from "./xiapan-http.mjs";

const general = `
  --task-id <任务号>  只查询和下载原任务，不创建新订单
  --out <路径>        歌曲用文件名前缀，歌词和配乐用文件名。已有文件会保留
  --force-new         明确新开一单，会再次计费
  --dry-run           预览请求，不联网、不扣费
  --json              输出 JSON。--quiet 关闭进度
密钥优先使用环境变量 XIAPAN_API_KEY，也可读取 ~/.uking/device.json。
原命令可恢复已记录的任务。提交结果不明时，请先核对原订单。`;
const songHelp = `node gen-music.mjs <模式> [选项]
  --prompt <歌曲描述> [--instrumental]
  --lyrics <歌词> 或 --lyrics-file <文件> [--tags <曲风>] [--title <歌名>]
  --gen-lyrics --prompt <主题>   只生成歌词，取回时请同时加 --gen-lyrics
  --mv <版本>                    默认 chirp-v5-5
  --cover                        同时保存封面`;
const bgmHelp = "node gen-bgm.mjs --prompt <配乐描述> [--model minimax-music-v2.6] [选项]";

function invalid(message) { throw Object.assign(new Error(message), { exitCode: 2 }); }
function parse(bgm) {
  const options = { help: { type: "boolean", short: "h" } };
  for (const opt of ["json", "quiet", "dry-run", "force-new", ...(bgm ? [] : ["instrumental", "gen-lyrics", "cover"])]) {
    options[opt] = { type: "boolean" };
  }
  for (const opt of ["prompt", "task-id", "out", "key", ...(bgm ? ["model"] : ["lyrics", "lyrics-file", "tags", "title", "mv"])]) {
    options[opt] = { type: "string" };
  }
  let args;
  try { args = parseArgs({ options }).values; }
  catch { invalid("参数不完整或无法识别，请用 --help 查看用法。"); }
  for (const [name, v] of Object.entries(args)) {
    if (typeof v === "string" && !v.trim()) invalid("--" + name + " 不能为空。");
  }
  return args;
}

function absolute(path) {
  const win = process.platform === "win32" && path.match(/^\/([a-z])\/(.*)$/i);
  return resolve(win ? win[1].toUpperCase() + ":\\" + win[2].replace(/\//g, "\\") : path);
}

function compose(kind, args, log) {
  const prompt = args.prompt?.trim(), mv = args.mv?.trim() || "chirp-v5-5";
  if (args["task-id"]) {
    if (["prompt", "lyrics", "lyrics-file", "tags", "title", "instrumental", "mv", "model", "force-new"].some(k => k in args)) {
      invalid("--task-id 只用于取回作品，请去掉新建参数。");
    }
    return { mode: "resume", taskId: checkedId(args["task-id"].trim()) };
  }
  if (kind === "bgm") {
    if (!prompt) invalid("请用 --prompt 描述想要的配乐。");
    const model = args.model?.trim() || "minimax-music-v2.6";
    return { mode: "bgm", model, body: { model, prompt } };
  }
  let lyrics = args.lyrics?.trim();
  if (args["lyrics-file"]) {
    if (lyrics) invalid("--lyrics 与 --lyrics-file 只能选一个。");
    try { lyrics = readFileSync(absolute(args["lyrics-file"]), "utf8").trim(); }
    catch { invalid("无法读取歌词文件，请检查路径。"); }
    if (!lyrics) invalid("歌词文件为空。");
  }
  if (kind === "lyrics") {
    if (!prompt || lyrics || args.instrumental) invalid("--gen-lyrics 只需要用 --prompt 给出歌词主题。");
    return { mode: "gen-lyrics", body: { prompt } };
  }
  if (!!lyrics === !!prompt) invalid("请提供歌曲描述或完整歌词，二者选一。");
  if (lyrics && args.instrumental) invalid("纯音乐不能带歌词。");
  if (!lyrics && (args.tags || args.title)) log("描述模式下会自动选择曲风和歌名，指定曲风和歌名请用自定义歌词。");
  const mode = lyrics ? "custom" : args.instrumental ? "instrumental" : "description";
  return { mode, mv, body: musicBody({ prompt, lyrics, mv, tags: args.tags?.trim(), title: args.title?.trim(), instrumental: args.instrumental }) };
}

export async function runCli(bgm = false) {
  const json = process.argv.includes("--json");
  const start = Date.now();
  try {
    const args = parse(bgm);
    if (args.help) { console.log((bgm ? bgmHelp : songHelp) + general); return; }
    const log = line => { if (!args.quiet) console.error(line); };
    const kind = bgm ? "bgm" : args["gen-lyrics"] ? "lyrics" : "music";
    const { body, taskId, ...meta } = compose(kind, args, log);
    const suffix = { music: "", lyrics: ".txt", bgm: ".mp3" }[kind];
    const defaultOutput = resolve(`uking-${kind}-${start}${suffix}`);
    let output;
    if (args.out) {
      const abs = absolute(args.out);
      const directory = /[\\/]$/.test(args.out) || statSync(abs, { throwIfNoEntry: false })?.isDirectory();
      output = directory ? join(abs, "uking-" + kind + suffix)
        : kind === "music" ? abs.replace(/\.(mp3|m4a|wav|ogg|flac|aac|opus)$/i, "") : abs;
    }
    if (args["dry-run"]) {
      const submit = bgm ? "/v1/music/generations" : "/suno/submit/" + kind;
      const fetch = (bgm ? "/v1/music/generations/" : "/suno/fetch/") + encodeURIComponent(taskId || "");
      console.log(JSON.stringify({ ok: true, dry_run: true, ...meta, endpoint: BASE + (taskId ? fetch : submit),
        body, task_id: taskId, [kind === "music" ? "out_prefix" : "out_file"]: output || defaultOutput }));
      return;
    }
    const key = resolveKey(args);
    const result = await runMusicJob({ kind, key, body, output, defaultOutput, taskId,
      cover: args.cover, forceNew: args["force-new"], log,
      request: (path, payload, timeout) => requestJson(path, key, payload, timeout),
      transfer: (url, file) => downloadTo(url, key, file),
    });
    if (json) console.log(JSON.stringify({ ok: true, ...meta, ...result, ...(bgm && { id: result.task_id }),
      elapsed: ((Date.now() - start) / 1000).toFixed(1) + "s" }));
    else console.log(result.files ? result.files.map(f => f.path).join("\n") : result.file);
  } catch (error) {
    if (json) console.log(JSON.stringify({ ok: false, error: error.message, task_id: error.taskId }));
    else console.error("错误：" + error.message);
    process.exitCode = error.exitCode || 1;
  }
}
