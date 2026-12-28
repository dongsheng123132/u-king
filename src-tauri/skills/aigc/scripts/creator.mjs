#!/usr/bin/env node
// Desktop, action CLI and exported skill all use this boundary. Never let a draft
// supply local paths, network targets, arbitrary model IDs or confirmation.
import { parseArgs } from "node:util";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, lstatSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readReceipt, writeReceipt, withLock, validMedia } from "./xiapan-files.mjs";
import { digest } from "./reel-assets.mjs";
import { estimateCost, DEFAULT_SPEECH, SPEECH_RATES, VOICE_ALIASES } from "./xiapan-api.mjs";
import { requestJson, resolveKey } from "./xiapan-http.mjs";

// Finder/CLI installations of the full Homebrew build are keg-only.
if (process.platform === "darwin") {
  const full = ["/opt/homebrew/opt/ffmpeg-full/bin", "/usr/local/opt/ffmpeg-full/bin"].find(d => existsSync(join(d, "ffmpeg")));
  if (full) process.env.PATH = full + ":" + process.env.PATH;
}
const scriptModel = "deepseek-chat";
const here = dirname(fileURLToPath(import.meta.url));
const hash = s => createHash("sha256").update(s).digest("hex");
const fail = message => { throw new Error(message); };
const invalid = message => { throw Object.assign(new Error(message), { invalid: true }); };
const check = (value, choices) => choices.includes(value) ? value : invalid("选项无效，请检查创作类型、音质、音色、环境声和画幅。");

function run(script, args, input, timeout = 30000) {
  const r = spawnSync(process.execPath, [join(here, script), ...args, "--json", "--quiet"],
    { input, encoding: "utf8", timeout, windowsHide: true, maxBuffer: 1024 * 1024 });
  let data;
  try { data = JSON.parse(r.stdout); } catch {}
  if (r.status !== 0 || !data?.ok) {
    const error = new Error(data?.error || "生成结果不明，请核对钱包记录，勿重复提交。");
    error.rejected = ["not_charged", "charged_refunded"].includes(data?.charge_state);
    throw error;
  }
  return data;
}

function story(text, voice, mode, ratio) {
  const rows = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (!rows.length || rows.length > 40) invalid("每行一镜，最多 40 镜。");
  const shots = rows.map((row, i) => {
    const [scene, speech = scene, ...extra] = row.split(/[|｜]/).map(s => s.trim());
    if (extra.length || !scene || !speech || [scene, speech].some(s => /^--|^-h$/.test(s)))
      invalid("第 " + (i + 1) + " 镜请填写「画面 | 旁白」或一句旁白。");
    if ([...speech].length > 48 || [...scene].length > 300)
      invalid("第 " + (i + 1) + " 镜过长，请将旁白拆为每行 48 字以内，画面描述不超过 300 字。");
    return { image: scene, lines: [{ speaker: "A", text: speech }] };
  });
  return { mode, ratio, shots, characters: { A: { voice } }, subtitle: true,
    style: "同一部彩色漫画，清晰墨线，柔和光影，保持人物服饰和外形一致，不画文字、对话框和水印",
    image_model: "gpt-image-2.6-1k", video_model: "doubao-seedance-2-0-mini-260615",
    resolution: "720p", size: ratio === "9:16" ? "1024x1536" : "1536x1024" };
}

function draft(text, key) {
  const model = scriptModel;
  const result = requestJson("/v1/chat/completions", key, { model, max_tokens: 1800, messages: [
    { role: "system", content: "将创意写成有起因转折结局的原创短漫。只输出3至6行纯文本，每行格式为画面 | 旁白。用竖线分隔。每镜画面重复主角外貌服饰，描述具体动作，旁白用与原文相同语言的自然短句，12到24字。不加序号、标题、代码块。" },
    { role: "user", content: text }
  ] }, 100000);
  const script = result?.choices?.[0]?.message?.content;
  if (typeof script !== "string" || !script.trim() || script.length > 6000 || script.includes("\0"))
    fail("未收到有效分镜，请核对钱包记录。");
  return { ok: true, kind: "script", model, text: script.trim() };
}

async function main() {
  const { values: flags } = parseArgs({ options: {
    file: { type: "string" }, yes: { type: "boolean" }, "dry-run": { type: "boolean" }, json: { type: "boolean" },
  } });
  if (!flags.file || (flags.yes && flags["dry-run"])) invalid("请提供 --file request.json，预览或确认只选一项。");
  const preview = !flags.yes;
  let req;
  try { req = JSON.parse(readFileSync(flags.file, "utf8").replace(/^\uFEFF/, "")); }
  catch { invalid("无法读取创作请求，请检查 UTF-8 JSON 文件。"); }
  const kind = check(req?.kind, ["tts", "reel", "script"]);
  const fields = ["kind", "text", ...(kind === "script" ? [] : ["voice", "speech_model"]), ...(kind === "reel" ? ["mode", "ratio", "ambience"] : [])];
  if (Object.keys(req).some(k => !fields.includes(k))) invalid("请求含不适用的字段。");
  const text = typeof req.text === "string" && req.text.trim();
  if (!text || text.includes("\0") || text.length > 6000) invalid("请输入创作内容，最多 6000 字。");
  const voice = check(req.voice === undefined ? "Cherry" : req.voice, Object.keys(VOICE_ALIASES));
  if (kind === "script") {
    if (preview) return { ok: true, dry_run: true, kind, model: scriptModel, ready: true };
    return draft(text, resolveKey({}));
  }
  const speech_model = req.speech_model === undefined ? DEFAULT_SPEECH : check(req.speech_model, Object.keys(SPEECH_RATES));
  const temp = mkdtempSync(join(tmpdir(), "uking-studio-"));
  try {
    const storyFile = join(temp, "shots.json");
    const board = kind === "reel" ? story(text, voice, check(req.mode ?? "still", ["still", "video"]),
      check(req.ratio ?? "9:16", ["9:16", "16:9"])) : null;
    if (board) {
      board.speech_model = speech_model;
      board.ambience = req.ambience === undefined ? "auto" : check(req.ambience, ["auto", "off"]);
      writeFileSync(storyFile, JSON.stringify(board), { mode: 0o600 });
    }
    const args = board ? ["--storyboard", storyFile] : ["--voice", voice, "--model", speech_model];
    const script = board ? "gen-reel.mjs" : "gen-tts.mjs";
    const p = run(script, [...args, "--dry-run"], board ? undefined : text);
    const units = p.billable_chars;
    // Local rate card, before reuse. Ranges include 5–15 s per generated clip.
    if ((board ? p.speech_model : p.model) !== speech_model) fail("配音模型与预览不一致，请更新创作技能。");
    const base = units * SPEECH_RATES[speech_model] / 100000 + (p.image_count || 0) * 0.03;
    const video = p.video_count ? p.video_count * (estimateCost(p.video_model, 5, p.resolution) ?? NaN) : 0;
    const plan = { ...p, kind, voice, speech_model, billable_chars: units, ready: p.ready ?? true,
      estimate_cny: [base + video, base + 3 * video].map(n => +n.toFixed(5)) };
    if (!Number.isFinite(units) || !plan.estimate_cny.every(Number.isFinite)) fail("无法估算用量，请检查创作技能版本。");
    if (preview) return plan;
    if (!plan.ready) fail(plan.blockers.join("；"));
    const key = resolveKey({});
    const dir = join(homedir(), ".uking", "creator");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!lstatSync(dir).isDirectory()) fail("请检查本机作品目录。");
    const fingerprint = hash(JSON.stringify([hash(key), board ?? [text, voice, p.model]]));
    const receipt = join(dir, fingerprint + ".json");
    return await withLock(receipt, () => {
      const old = readReceipt(receipt, fingerprint);
      if (old?.status === "done" && typeof old.file === "string" && dirname(old.file) === dir &&
          validMedia(old.file, board ? "video" : "audio") && lstatSync(old.file).isFile() && old.digest === digest(old.file))
        return { ok: true, kind, file: old.file, reused: true, duration: old.duration, shots: old.shots, subtitles: old.subtitles, caption_count: old.caption_count, speech_model };
      if (!board && old && old.status !== "rejected") fail("原配音可能已扣费，请先核对原订单，已停止重复提交。");
      const out = join(dir, (board ? "comic-" : "voice-") + fingerprint.slice(0, 16) + (board ? ".mp4" : ".mp3"));
      if (!board) writeReceipt(receipt, { fingerprint, status: "submitting" });
      let result;
      try {
        result = run(script, [...args, "--out", out, ...(board ? ["--work", dir] : [])],
          board ? undefined : text, board ? 7_200_000 : 200_000);
      } catch (e) {
        if (!board && e.rejected) writeReceipt(receipt, { fingerprint, status: "rejected" });
        throw e;
      }
      const { file, duration, shots, clips, subtitles, caption_count } = result;
      if (dirname(file) !== dir || !validMedia(file, board ? "video" : "audio") ||
          (board && (shots !== board.shots.length || clips !== shots || subtitles !== shots || result.degraded)))
        fail("交付不完整，已保留制作记录，请检查素材。");
      writeReceipt(receipt, { fingerprint, status: "done", file, digest: digest(file), duration, shots, subtitles, caption_count, speech_model });
      return { ok: true, kind, file, duration, shots, subtitles, caption_count, speech_model };
    });
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

main().then(value => console.log(JSON.stringify(value))).catch(e => {
  const error = e.code && !e.invalid ? "无法完成本机创作，请检查目录权限及运行环境。" : e.message;
  console.log(JSON.stringify({ ok: false, error, invalid: !!e.invalid }));
  process.exitCode = e.invalid ? 2 : 1;
});
