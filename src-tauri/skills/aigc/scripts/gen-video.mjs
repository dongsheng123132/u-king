#!/usr/bin/env node
// U-King AIGC · 文生视频 / 图生视频 —— 直连虾盘云视频（异步：提交→轮询→下载）。零 npm 依赖。
// 用法见同目录 ../SKILL.md。输出：--json 出 {ok,file,...}；退出码 0 成功 / 1 运行错 / 2 参数错。
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { parseArgs } from "node:util";
import { checkedId, readReceipt, saveMedia, validMedia, withLock, writeReceipt } from "./xiapan-files.mjs";
import { downloadTo, requestJson, resolveKey } from "./xiapan-http.mjs";
import { apiError } from "./xiapan-api.mjs";

// ── 输出路径归一化：弱模型常给 git-bash 风格 `/c/Users/...`（node 会错解成 C:\c\Users），
// 或指向还不存在的子目录 → 转成 Windows 绝对路径 + 自动建父目录，挡掉 ENOENT/路径穿帮。
function normalizeOut(p) {
  let s = String(p);
  const m = s.match(/^\/([A-Za-z])\/(.*)$/);
  if (m && process.platform === "win32") s = m[1].toUpperCase() + ":\\" + m[2].replace(/\//g, "\\");
  const abs = resolve(s);
  try { mkdirSync(dirname(abs), { recursive: true }); } catch {}
  return abs;
}

const BASE_PRICE_CNY = { "doubao-seedance-2-0-mini-260615": 2.9, "doubao-seedance-2-0-fast-260128": 4.9, "doubao-seedance-2-0-260128": 6.9 };
function estimateCost(model, durationSec, resolution) {
  const base = BASE_PRICE_CNY[model];
  if (!base) return null;
  const durMult = Math.max(1, durationSec / 5);
  // 480p 基准；720p ×1.5（实测定价）；1080p 更贵，这里给个粗略 ×2.5 提示（非精确账单，实扣以余额为准）。
  const resMult = resolution === "1080p" ? 2.5 : resolution === "720p" ? 1.5 : 1;
  return Math.round(base * durMult * resMult * 100) / 100;
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const hash = value => createHash("sha256").update(value).digest("hex");
const log = line => { if (!process.argv.includes("--quiet")) console.error(line); };

function options() {
  const flags = ["json", "quiet", "dry-run", "force-new", "help"];
  const strings = ["prompt", "model", "duration", "resolution", "image", "key", "out", "task-id", "retries"];
  const options = Object.fromEntries([...flags, ...strings].map(k => [k, { type: flags.includes(k) ? "boolean" : "string" }]));
  options.help.short = "h";
  let args;
  try { args = parseArgs({ options }).values; }
  catch { throw Object.assign(new Error("视频参数无法识别。请用 --help 查看用法。"), { exitCode: 2 }); }
  if (args.help) return args;
  if (Object.values(args).some(v => typeof v === "string" && !v.trim())) {
    throw Object.assign(new Error("参数值不能为空。"), { exitCode: 2 });
  }
  if (args["task-id"]) {
    if (["prompt", "image", "model", "resolution", "duration", "force-new"].some(k => k in args)) {
      throw Object.assign(new Error("按任务号取回时请去掉新建参数。"), { exitCode: 2 });
    }
    checkedId(args["task-id"]);
  } else if (!args.prompt) throw Object.assign(new Error("请用 --prompt 描述画面或用 --task-id 取回视频。"), { exitCode: 2 });
  return args;
}

function payload(args) {
  const { prompt, model = "doubao-seedance-2-0-mini-260615" } = args;
  const duration = Math.min(15, Math.max(5, parseInt(args.duration, 10) || 5));
  const resolution = ["720p", "1080p"].includes(args.resolution) ? args.resolution : "480p";
  const body = { model, prompt, duration, resolution };
  let imageHash = "";
  if (args.image) {
    const buf = readFileSync(args.image);
    imageHash = hash(buf);
    const mime = buf[0] === 255 && buf[1] === 216 ? "image/jpeg" : "image/png";
    body.image_url = `data:${mime};base64,${buf.toString("base64")}`;
  }
  return { body, identity: { model, prompt, duration, resolution, imageHash } };
}

function checkResponse(value) {
  if (value?.error || value?.success === false ||
      (value?.code != null && !/^(success|ok|0|200)$/i.test(value.code))) throw apiError(value);
  return value?.data ?? value;
}

// A failed lookup cannot justify a new paid POST. The task ID survives every error below.
async function query(id, key, retries) {
  const deadline = Date.now() + 20 * 60 * 1000;
  let failures = 0;
  while (Date.now() < deadline) {
    let task;
    try {
      const remaining = Math.max(1, deadline - Date.now());
      task = checkResponse(requestJson("/v1/video/generations/" + encodeURIComponent(id), key, null, Math.min(30000, remaining)));
      failures = 0;
    } catch (e) {
      if (e.permanent || ++failures > retries) throw e;
    }
    const state = String(task?.status || "").toUpperCase();
    if (/^(FAIL|FAILURE|FAILED|ERROR|CANCELLED|CANCELED|REJECTED|EXPIRED|TIMEOUT)$/.test(state)) {
      throw new Error("视频任务未成功，未自动重新生成。请先核对订单。");
    }
    if (/^(SUCCESS|SUCCEEDED|COMPLETE|COMPLETED|DONE)$/.test(state) && task.result_url) return task.result_url;
    log("视频仍在生成或等待下载链接。");
    await wait(Math.min(5000, Math.max(0, deadline - Date.now())));
  }
  throw new Error("等待视频超过 20 分钟，请稍后继续查询。");
}

function reusable(state, output) {
  return state?.status === "downloaded" && (!output || output === state.requested_output || output === state.out)
    && validMedia(state.out, "video");
}

async function main() {
  const args = options();
  if (args.help) {
    console.log("node gen-video.mjs --prompt <描述> [--image <首帧>] 或 --task-id <原任务号>\n" +
      "可选 --dry-run --model --duration --resolution --out --json --quiet。--retries 仅重试查询与下载，--force-new 会重新计费。");
    return;
  }
  const start = Date.now();
  const taskId = args["task-id"];
  const { body, identity } = taskId ? { identity: { task_id: taskId } } : payload(args);
  if (args["dry-run"]) return { ok: true, dry_run: true, kind: "video", task_id: taskId,
    model: body?.model, duration: body?.duration, resolution: body?.resolution, has_image: Boolean(args.image) };
  const key = resolveKey(args);
  const out = args.out && normalizeOut(args.out);
  const retries = Math.min(5, Math.max(0, Number.parseInt(args.retries ?? "2", 10) || 0));
  // Keep the v1 fingerprint field order. Destination changes never imply a new order.
  const fingerprint = hash(JSON.stringify({ ...identity, keyHash: hash(key) }));
  const dir = join(homedir(), ".uking", "video-jobs");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, fingerprint + ".json");
  const receipt = () => readReceipt(file, fingerprint);
  let resumed = true;
  const state = await withLock(file, () => {
    const old = args["force-new"] ? null : receipt();
    if (old?.task_id) {
      checkedId(old.task_id);
      return old;
    }
    if (taskId) {
      const record = { fingerprint, task_id: taskId, status: "queued" };
      writeReceipt(file, record);
      return record;
    }
    if (old && (old.status !== "submitting" || !/^[\w.-]{12,128}$/.test(old.request_id || ""))) {
      throw new Error("原视频任务单不完整，请先核对原订单。可用 --task-id 取回。");
    }
    resumed = Boolean(old);
    const { model, duration, resolution } = body;
    const record = old || { fingerprint, request_id: "ukv1-" + randomUUID(), status: "submitting",
      model, duration, resolution, attempts: 1, created_at: new Date().toISOString() };
    const estimate = estimateCost(model, duration, resolution);
    if (estimate != null) log(`预计费用约 ¥${estimate}，以实际订单为准。`);
    writeReceipt(file, record);
    let response, data;
    try {
      response = requestJson("/v1/video/generations", key, { ...body, idempotency_key: record.request_id }, 120000);
      data = checkResponse(response);
    } catch (error) {
      // Only a definite rejection of this new request permits a user-selected alternative.
      error.canChangeModel = !old && (error.notSent || error.httpStatus === 400);
      throw error;
    }
    record.task_id = checkedId(response.task_id || response.id || data?.task_id || data?.id);
    record.status = "queued";
    try { writeReceipt(file, record); }
    catch { throw Object.assign(new Error("未能保存任务号，请按原任务号继续查询。"), { taskId: record.task_id }); }
    return record;
  });

  const id = state.task_id;
  const result = path => ({ ok: true, file: path, task_id: id, model: state.model,
    attempts: state.attempts || 1, resumed, elapsed: ((Date.now() - start) / 1000).toFixed(1) + "s" });
  if (reusable(state, out)) return result(state.out);
  log("视频任务 " + id);
  try {
    const url = await query(id, key, retries);
    return await withLock(file.replace(/\.json$/, ".delivery.json"), async () => {
      const current = receipt();
      if (current?.task_id === id && reusable(current, out)) return result(current.out);
      const target = out || state.requested_output || state.out || resolve("uking-video-" + start + ".mp4");
      let saved;
      for (let attempt = 0; ; attempt++) {
        try {
          saved = saveMedia(target, "video", temp => downloadTo(url, key, temp, { timeout: 300000, limit: 1024 }));
          break;
        } catch (e) {
          if (e.code || attempt >= retries) throw e;
          await wait((attempt + 1) * 1000);
        }
      }
      await withLock(file, () => {
        // Don't replace a newer, explicitly requested variant or retain a signed URL.
        const latest = receipt();
        if (latest?.task_id !== id || latest.request_id !== state.request_id) return;
        const { result_url, error, ...keep } = state;
        writeReceipt(file, { ...keep, status: "downloaded", requested_output: target, out: saved });
      });
      return result(saved);
    });
  } catch (error) {
    throw Object.assign(new Error(error.message + " 可用 --task-id " + id + " 继续取回，无需新建。"), { taskId: id });
  }
}

const json = process.argv.includes("--json");
main().then(result => {
  if (result) console.log(json || result.dry_run ? JSON.stringify(result) : result.file);
}).catch(e => {
  if (json) console.log(JSON.stringify({ ok: false, error: e.message, task_id: e.taskId, can_change_model: e.canChangeModel }));
  else console.error("错误：" + e.message + (e.taskId && !e.message.includes(e.taskId) ? " 任务号 " + e.taskId : ""));
  process.exitCode = e.exitCode || 1;
});
