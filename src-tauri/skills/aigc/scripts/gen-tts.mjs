#!/usr/bin/env node
// U-King AIGC · 文字转语音（TTS）—— 直连 POST /v1/audio/speech，零 npm 依赖。
// 请求体：{model:"minimax-speech-2.8-turbo",input,voice}；同步返回 MP3 字节。
// 计费字符：汉字×2、其他字符×1，单次最多 5000；超过即参数错误，绝不发请求。
// 成功响应必须是 MP3（ID3 或 0xFF FB/0xFF F3/0xFF F2）；即使 HTTP 200，JSON 错误体也算失败。
//
// 用法：
//   node scripts/gen-tts.mjs --text "你好，欢迎来到虾盘云" --voice Cherry --out hello.mp3 --json
//   node scripts/gen-tts.mjs --list-voices --json
//   echo "很长的旁白…" | node scripts/gen-tts.mjs --out narration.mp3
import { BASE, curlResult, resolveKey } from "./xiapan-http.mjs";
import { apiError, billableChars, DEFAULT_SPEECH as DEFAULT_MODEL, SPEECH_RATES } from "./xiapan-api.mjs";
import { saveMedia } from "./xiapan-files.mjs";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, statSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";

const SPEECH_URL = BASE + "/v1/audio/speech";
const DEFAULT_VOICE = "female-tianmei";
const MAX_BILLABLE_CHARS = 5000;
const GEN_TIMEOUT_MS = 180000;

// 兼容旧 gen-reel / 旧脚本调用。未识别音色一律回落到已生产验证的女声。
const VOICE_ALIASES = { Cherry: "female-tianmei", Marcus: "male-qn-qingse" };
const VERIFIED_VOICES = ["female-tianmei", "male-qn-qingse"];
// MiniMax 官方音色名；除上面两项外尚未在本通道逐一验过，不能向调用方承诺可用。
const UNVERIFIED_OFFICIAL_VOICES = ["female-shaonv", "female-yujie", "female-chengshu", "female-mengwa", "male-qn-jingying", "male-qn-badao", "male-qn-daxuesheng"];

const BOOL = new Set(["json", "quiet", "dry-run", "help", "list-voices"]);
function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      if (k === "text") {
        if (i + 1 >= argv.length || argv[i + 1].startsWith("--")) fail("请在 --text 后填写正文，或通过标准输入传入。", 2);
        out.text = argv[++i]; continue;
      }
      if (BOOL.has(k)) { out[k] = true; continue; }
      out[k] = i + 1 < argv.length && !argv[i + 1].startsWith("--") ? argv[++i] : true;
    } else out._.push(a);
  }
  return out;
}

let QUIET = false, JSONMODE = false;
function logE(...m) { if (!QUIET) process.stderr.write(m.join(" ") + "\n"); }
function done(obj, code = 0) {
  if (JSONMODE) process.stdout.write(JSON.stringify(obj) + "\n");
  else if (obj.ok) process.stdout.write((obj.file || obj.voices?.join(" ") || "") + "\n");
  else process.stderr.write("错误：" + (obj.error || "未知") + "\n");
  process.exit(code);
}
function fail(msg, code = 1) {
  const m = (msg && msg.message) || msg || "";
  const out = { ok: false, error: String(m) };
  for (const k of ["http_status", "error_type", "retriable", "charge_state"]) {
    if (msg && msg[k] !== undefined) out[k] = msg[k];
  }
  done(out, code);
}

function normalizeOut(p) {
  let s = String(p);
  const m = s.match(/^\/([A-Za-z])\/(.*)$/);
  if (m && process.platform === "win32") s = m[1].toUpperCase() + ":\\" + m[2].replace(/\//g, "\\");
  const abs = resolve(s);
  try { mkdirSync(dirname(abs), { recursive: true }); } catch {}
  return abs;
}
function hasCurl() {
  try { return spawnSync("curl", ["--version"], { stdio: "ignore", timeout: 5000, windowsHide: true }).status === 0; }
  catch { return false; }
}
function isMp3(buf) {
  return buf.length >= 3 && (buf.subarray(0, 3).equals(Buffer.from("ID3"))
    || (buf[0] === 0xff && (buf[1] === 0xfb || buf[1] === 0xf3 || buf[1] === 0xf2)));
}
function durationOf(f) {
  const r = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f], { encoding: "utf8", timeout: 15000, windowsHide: true });
  if (r.status !== 0) return null;
  const d = parseFloat(String(r.stdout).trim());
  return Number.isFinite(d) ? Math.round(d * 100) / 100 : null;
}

function synthesize({ key, model, input, voice, out }) {
  const dir = mkdtempSync(join(tmpdir(), "uking-tts-"));
  const body = join(dir, "body.json");
  try {
    writeFileSync(body, JSON.stringify({ model, input, voice }));
    const r = curlResult(SPEECH_URL, key, ["--http1.1", "-X", "POST", "-H", "Content-Type: application/json",
      "--data", `@${body}`, "--max-filesize", "134217728", "-o", out, "-w", "%{http_code}\n%{content_type}"], GEN_TIMEOUT_MS);
    if (r.error) throw Object.assign(new Error("语音服务请求未完成。请先核对订单。"),
      { error_type: "network", retriable: false, charge_state: "unknown" });
    const [status = "", contentType = ""] = String(r.stdout || "").trim().split(/\r?\n/);
    if (r.status !== 0) {
      const code = r.status;
      const e = new Error(`语音服务连接失败（curl 退出码 ${code}）`);
      e.http_status = 0;
      if ([5, 6, 7, 35].includes(code)) { e.error_type = "network"; e.retriable = true; e.charge_state = "not_charged"; }
      else if ([28, 52, 56].includes(code)) { e.error_type = "unknown"; e.retriable = false; e.charge_state = "unknown"; }
      else { e.error_type = "network"; e.retriable = false; e.charge_state = "unknown"; }
      throw e;
    }
    let bytes = Buffer.alloc(0);
    try { bytes = readFileSync(out); } catch {}
    if (!/^2\d\d$/.test(status) || /html|json|^text\//i.test(contentType) || !isMp3(bytes)) {
      let response;
      try { response = JSON.parse(bytes.toString("utf8")); } catch {}
      const e = apiError(response, Number(status));
      if (/^2\d\d$/.test(status)) e.message = "未收到有效语音文件，请先核对订单。";
      e.http_status = parseInt(status, 10) || 0;
      const sc = e.http_status;
      if (sc === 400) { e.error_type = "bad_request"; e.retriable = false; e.charge_state = "not_charged"; }
      else if (sc === 401 || sc === 402 || sc === 403) { e.error_type = sc === 402 ? "quota" : "auth"; e.retriable = false; e.charge_state = "not_charged"; }
      else if (/已退款|已自动退回/i.test(response?.error?.message || response?.message || "")) { e.error_type = "upstream_error"; e.retriable = true; e.charge_state = "charged_refunded"; }
      else { e.error_type = "upstream_error"; e.retriable = false; e.charge_state = "unknown"; }
      throw e;
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

function main() {
  JSONMODE = process.argv.includes("--json");
  const args = parseArgs(process.argv.slice(2));
  QUIET = !!args.quiet; JSONMODE = !!args.json;
  if (args.help || process.argv.includes("-h")) { console.log("node gen-tts.mjs --text <文字> [--voice <音色>] [--model minimax-speech-2.8-turbo|minimax-speech-2.8-hd] [--dry-run] [--json]"); return; }
  const model = args.model ?? DEFAULT_MODEL;
  if (typeof model !== "string" || !model.trim()) fail("请指定配音模型。", 2);
  if (args["list-voices"]) {
    done({ ok: true, model, voices: VERIFIED_VOICES,
      aliases: VOICE_ALIASES, unverified_official_voices: UNVERIFIED_OFFICIAL_VOICES });
  }

  let text = typeof args.text === "string" ? args.text : typeof args.input === "string" ? args.input : args._.join(" ");
  if ((!text || !text.trim()) && !process.stdin.isTTY) {
    try { text = readFileSync(0, "utf8"); } catch {}
  }
  text = (text || "").trim();
  if (!text) fail("缺少要合成的文字（--text \"...\"，或管道 stdin）", 2);
  const charged = billableChars(text);
  if (charged > MAX_BILLABLE_CHARS)
    fail(`文本计费字符超限（${charged} > ${MAX_BILLABLE_CHARS}；汉字按 2、其他按 1 计）`, 2);

  if (args["dry-run"]) { console.log(JSON.stringify({ ok: true, dry_run: true, kind: "tts", billable_chars: charged,
    model, estimate_cny: Object.hasOwn(SPEECH_RATES, model) ? charged * SPEECH_RATES[model] / 100000 : null })); return; }
  const key = resolveKey(args);
  if (!hasCurl()) fail("语音合成需要系统 curl（Win10+ 自带）。装好 curl 后重试。", 1);
  const requestedVoice = (typeof args.voice === "string" && args.voice) || DEFAULT_VOICE;
  const voice = VOICE_ALIASES[requestedVoice] || (VERIFIED_VOICES.includes(requestedVoice) ? requestedVoice : DEFAULT_VOICE);
  if (voice !== requestedVoice) logE(`音色 ${requestedVoice} 未验证或为旧名，已映射/回退为 ${voice}`);
  const target = normalizeOut((typeof args.out === "string" && args.out) || `./uking-tts-${Date.now()}.mp3`);

  const t0 = Date.now();
  const out = saveMedia(target, "audio", temp => synthesize({ key, model, input: text, voice, out: temp }));
  let bytes = 0; try { bytes = statSync(out).size; } catch {}
  if (bytes < 3) fail("语音合成结果异常（文件为空）");
  done({ ok: true, file: resolve(out), model, voice, chars: text.length, billable_chars: charged,
    bytes, duration: durationOf(out), elapsed: ((Date.now() - t0) / 1000).toFixed(1) + "s" });
}
try { main(); } catch (e) { fail(e, e.exitCode || 1); }
