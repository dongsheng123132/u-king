#!/usr/bin/env node
// U-King AIGC · 文生图 / 图生图 —— 直连虾盘云作图。零 npm 依赖（仅 node 内置 + 系统 curl）。
// 用法见同目录 ../SKILL.md。输出：--json 出 {ok,file,...}；退出码 0 成功 / 1 运行错 / 2 参数错。
import { spawnSync } from "node:child_process";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import https from "node:https";
import { BASE, resolveKey, requestJson, requestArgs, downloadTo } from "./xiapan-http.mjs";
import { apiError } from "./xiapan-api.mjs";
import { saveMedia } from "./xiapan-files.mjs";

// 同步出图慢（文字多的海报上游要画 2~4 分钟），与后端 providers.rs::IMAGE_GEN_TIMEOUT_S 对齐到 600s。
const GEN_TIMEOUT_MS = 600000;

// ── 参数解析（--flag value；--json/--quiet 为布尔；--ref/--image 可重复成数组）──
const BOOL = new Set(["json", "quiet", "dry-run", "help"]);
const REPEAT = new Set(["ref", "image"]);
function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      if (BOOL.has(k)) { out[k] = true; continue; }
      const v = i + 1 < argv.length && !argv[i + 1].startsWith("--") ? argv[++i] : true;
      if (REPEAT.has(k)) (out[k] ??= []).push(v);
      else out[k] = v;
    } else out._.push(a);
  }
  return out;
}

// ── 输出路径归一化：弱模型常给 git-bash 风格 `/c/Users/...`（node 会错解成 C:\c\Users），
// 或指向还不存在的子目录 → 转成 Windows 绝对路径 + 自动建父目录，挡掉 ENOENT/路径穿帮。
function normalizeOut(p) {
  let s = String(p);
  const m = s.match(/^\/([A-Za-z])\/(.*)$/); // /c/Users/... → C:\Users\...
  if (m && process.platform === "win32") s = m[1].toUpperCase() + ":\\" + m[2].replace(/\//g, "\\");
  const abs = resolve(s);
  try { mkdirSync(dirname(abs), { recursive: true }); } catch {}
  return abs;
}

let QUIET = false, JSONMODE = false;
function logE(...m) { if (!QUIET) process.stderr.write(m.join(" ") + "\n"); }
// stdout 只出结果（--json 出契约 JSON，否则出文件路径）；错误走 stderr + 退出码。
function done(obj, code = 0) {
  if (JSONMODE) process.stdout.write(JSON.stringify(obj) + "\n");
  else if (obj.ok) process.stdout.write((obj.file || "") + "\n");
  else process.stderr.write("错误：" + (obj.error || "未知") + "\n");
  process.exit(code);
}
function fail(msg, code = 1) {
  const rejected = msg?.notSent || [400, 401, 402, 403].includes(msg?.httpStatus);
  done({ ok: false, error: String(msg?.message || msg), charge_state: rejected ? "not_charged" : "unknown" }, code);
}

// ── HTTP：主路径 spawn 系统 curl（对齐后端踩坑）；缺 curl 时 JSON 调用退 node:https ──
function hasCurl() {
  try { return spawnSync("curl", ["--version"], { stdio: "ignore", timeout: 5000, windowsHide: true }).status === 0; }
  catch { return false; }
}
const CURL = hasCurl();

function httpsRequest(method, url, { auth, json } = {}, timeoutMs = 185000) {
  return new Promise((res, rej) => {
    const u = new URL(url);
    const data = json ? Buffer.from(JSON.stringify(json)) : null;
    const req = https.request(
      {
        method, hostname: u.hostname, port: 443, path: u.pathname + u.search,
        headers: {
          ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
          ...(data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}),
        },
        timeout: timeoutMs,
      },
      (r) => {
        const chunks = [];
        r.on("data", (c) => chunks.push(c));
        r.on("end", () => {
          const txt = Buffer.concat(chunks).toString("utf8");
          try { res(JSON.parse(txt)); } catch { rej(new Error("作图服务没有返回有效结果。")); }
        });
      }
    );
    req.on("error", rej);
    req.on("timeout", () => req.destroy(new Error("请求超时")));
    if (data) req.write(data);
    req.end();
  });
}
async function main() {
  const args = parseArgs(process.argv.slice(2));
  QUIET = !!args.quiet; JSONMODE = !!args.json;
  if (args.help || process.argv.includes("-h")) { console.log("node gen-image.mjs --prompt <描述> [--ref <参考图>] [--dry-run] [--json]"); return; }
  const prompt = typeof args.prompt === "string" ? args.prompt : "";
  if (!prompt) fail("缺少 --prompt（要画的内容）", 2);
  const model = (typeof args.model === "string" && args.model) || "gpt-image-2";
  const size = (typeof args.size === "string" && args.size) || "1024x1024";
  // --n：一次出几张（文生图，1~4；gpt-image-2 已实测支持）。图生图 edits 固定 1 张。
  const n = Math.max(1, Math.min(4, parseInt(args.n, 10) || 1));
  // --quality：low/medium/high/auto（gpt-image-2 已实测生效；low 最省最快，high 最精细）。
  const quality = typeof args.quality === "string" && ["low", "medium", "high", "auto"].includes(args.quality) ? args.quality : "";
  const refs = [...(args.ref || []), ...(args.image || [])].filter((x) => typeof x === "string");
  const out = normalizeOut((typeof args.out === "string" && args.out) || `./uking-image-${Date.now()}.png`);
  if (args["dry-run"]) { console.log(JSON.stringify({ ok: true, dry_run: true, kind: "image", model, size, count: refs.length ? 1 : n, references: refs.length })); return; }
  const key = resolveKey(args);

  const t0 = Date.now();
  let resp;
  if (refs.length) {
    // 图生图：multipart edits（必须 curl）。prompt 落临时文件用 -F prompt=<file，避中文/特殊字符。
    // 注：edits 固定 1 张（多图输出未验证）；--n 只作用于文生图。
    if (!CURL) fail("图生图需要系统 curl（multipart 上传），本机未检测到 curl。请按 SKILL.md 的 curl 文档手调。", 1);
    if (n > 1) logE("提示：--n 只对文生图有效，图生图仍出 1 张。");
    logE(`图生图：${refs.length} 张参考图，模型 ${model}${quality ? "，质量 " + quality : ""}…`);
    const dir = mkdtempSync(join(tmpdir(), "uking-edit-"));
    const pf = join(dir, "prompt.txt");
    writeFileSync(pf, prompt);
    const a = ["-X", "POST", "--form-string", `model=${model}`, "-F", `prompt=<${pf}`,
      "--form-string", "n=1", "--form-string", `size=${size}`];
    if (quality) a.push("--form-string", `quality=${quality}`);
    const field = refs.length === 1 ? "image" : "image[]";
    for (const path of refs) {
      // Quote file separators used in multipart syntax. One reference means one file.
      const name = resolve(path).replace(/["\\]/g, "\\$&");
      a.push("-F", `${field}=@"${name}"`);
    }
    try { resp = requestArgs("/v1/images/edits", key, a, GEN_TIMEOUT_MS); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  } else {
    logE(`文生图：模型 ${model}，尺寸 ${size}${n > 1 ? "，" + n + " 张" : ""}${quality ? "，质量 " + quality : ""}…`);
    const body = { model, prompt, n, size, response_format: "b64_json" };
    if (quality) body.quality = quality;
    resp = CURL ? requestJson("/v1/images/generations", key, body, GEN_TIMEOUT_MS)
      : await httpsRequest("POST", BASE + "/v1/images/generations", { auth: key, json: body }, GEN_TIMEOUT_MS);
  }

  if (resp.error || resp.success === false || (resp.code && !/^(success|0|200)$/i.test(resp.code))) throw apiError(resp);
  const items = (resp && Array.isArray(resp.data) ? resp.data : []).filter((x) => x && (x.b64_json || x.url));
  if (!items.length) fail("作图服务没有返回图片。请先核对订单，再决定是否重新生成。");

  // 多张时：第一张写 --out，其余在扩展名前插 -2/-3…（out.png → out-2.png）。
  const withSuffix = (p, i) => (i === 0 ? p : p.replace(/(\.[^./\\]+)?$/, (m) => `-${i + 1}${m || ""}`));
  const files = [];
  for (let i = 0; i < items.length; i++) {
    const p = withSuffix(out, i);
    files.push(saveMedia(p, "image", temp => {
      if (items[i].b64_json) {
        writeFileSync(temp, Buffer.from(items[i].b64_json, "base64"), { flag: "wx", mode: 0o600 });
        return;
      }
      return downloadTo(items[i].url, null, temp, { timeout: 60000 });
    }));
  }

  done({
    ok: true, file: files[0], files, count: files.length, model,
    revised_prompt: items[0].revised_prompt || null,
    elapsed: ((Date.now() - t0) / 1000).toFixed(1) + "s",
  });
}
main().catch(err => fail(err, err.exitCode || 1));
