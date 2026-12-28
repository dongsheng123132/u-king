#!/usr/bin/env node
// GET /v1/models 只反映当前密钥可见的模型，不会提交生成任务。
import { parseArgs } from "node:util";
import { requestJson, resolveKey } from "./xiapan-http.mjs";
import { apiError } from "./xiapan-api.mjs";

// 已验证/推荐模型的用法提示（其余只列 id，标「可试」）。
const KNOWN = {
  "suno_music": "人声歌曲或纯音乐 · gen-music.mjs",
  "suno_lyrics": "写歌词 · gen-music.mjs --gen-lyrics",
  "minimax-music-v2.6": "背景配乐 · gen-bgm.mjs",
  "gpt-image-2": "★作图默认 · 文生图/图生图 · gen-image.mjs（--n 1~4、--quality low/med/high/auto）",
  "doubao-seedance-2-0-mini-260615": "★视频默认 · 快·省 · 文生/图生视频 · gen-video.mjs",
  "doubao-seedance-2-0-fast-260128": "视频 · 质量/价格平衡档",
  "doubao-seedance-2-0-260128": "视频 · 最高清商用档",
  "minimax-speech-2.8-turbo": "★语音默认 · 标准配音 · gen-tts.mjs",
  "minimax-speech-2.8-hd": "高清配音 · gen-tts.mjs --model minimax-speech-2.8-hd",
  "gpt-image-2.6-1k": "漫剧默认插画 · gen-image.mjs --model gpt-image-2.6-1k",
};

// 按 id 命名归类（虾盘云无每模型能力元数据，靠命名 + 已知表）。
function bucket(id) {
  const s = id.toLowerCase();
  if (/^suno(?:[-_]|$)|(?:^|[-_])music(?:[-_]|$)/.test(s)) return "music";
  if (/whisper|(?:^|[-_])asr(?:[-_]|$)|sensevoice|paraformer|transcri/.test(s)) return "asr";
  if (/tts|cosyvoice|speech|-audio|sovits|voice/.test(s)) return "tts";
  if (/seedance|veo|dreamina|kling|sora|t2v|i2v|-video/.test(s)) return "video";
  if (/image|dall|seedream|gpt-image|flux|nano-banana|t2i|(gemini|wan[0-9x.]*)[-.]?.*image/.test(s)) return "image";
  return "chat";
}

function main() {
  const { values } = parseArgs({ options: { json: { type: "boolean" }, key: { type: "string" } } });
  const JSONMODE = values.json;
  const resp = requestJson("/v1/models", resolveKey(values));
  if (resp.error || resp.success === false || !Array.isArray(resp.data)) throw apiError(resp);
  const ids = [...new Set(resp.data.map(m => typeof m === "string" ? m : m?.id)
    .filter(id => typeof id === "string" && id.trim()).map(id => id.trim()))].sort();
  const groups = { image: [], video: [], music: [], tts: [], asr: [], chat: [] };
  for (const id of ids) groups[bucket(id)].push(id);

  if (JSONMODE) {
    process.stdout.write(JSON.stringify({
      ok: true,
      models: {
        image: groups.image, video: groups.video, music: groups.music, tts: groups.tts, asr: groups.asr,
        chat_count: groups.chat.length,
      },
      note: "按名称分类，仅显示当前密钥可见的模型。实际可用性和费用以各接口为准。",
    }) + "\n");
    return;
  }

  const line = (id) => `  ${id}${KNOWN[id] ? "   — " + KNOWN[id] : "   （可试）"}`;
  const out = [];
  out.push(`虾盘云当前可用模型（实时 /v1/models，共 ${ids.length} 个）：`);
  out.push(`\n【作图 image · ${groups.image.length}】`); out.push(...groups.image.map(line));
  out.push(`\n【视频 video · ${groups.video.length}】`); out.push(...groups.video.map(line));
  out.push(`\n【歌曲与配乐 music · ${groups.music.length}】`); out.push(...groups.music.map(line));
  out.push(`\n【语音 TTS · ${groups.tts.length}】`);
  out.push(groups.tts.length ? groups.tts.map(line).join("\n") : "  （当前密钥的清单中未列出 TTS）");
  if (groups.asr.length) { out.push(`\n【语音识别 ASR · ${groups.asr.length}】`); out.push(...groups.asr.map(line)); }
  out.push(`\n【对话/推理 chat · ${groups.chat.length}】（略）`);
  out.push("\n提示：作图/视频请优先用带 ★ 的默认模型；其余「可试」的按需 --model 透传。");
  process.stdout.write(out.join("\n") + "\n");
}
try { main(); } catch (e) {
  const error = e.code?.startsWith("ERR_PARSE_ARGS") ? "请检查参数。" : e.message;
  if (process.argv.includes("--json")) console.log(JSON.stringify({ ok: false, error }));
  else console.error("错误：" + error);
  process.exitCode = e.exitCode || 1;
}
