import { apiError, mediaURL } from "./xiapan-api.mjs";
// Shared job receipts. Keep the original Suno request fingerprint so upgrades can resume old jobs.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { checkedId, publish, readReceipt, staging, validMedia, withLock, writeReceipt } from "./xiapan-files.mjs";
export { checkedId };
import { homedir } from "node:os";
import { extname, join } from "node:path";

const hash = value => createHash("sha256").update(value).digest("hex");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const text = x => typeof x === "string" ? x.trim() : "";
const ok = s => /^(success|succeeded|complete|completed|finished|done)$/i.test(s);
const bad = s => /^(fail|failure|failed|error|cancelled|canceled|rejected|timeout|expired)$/i.test(s);
const status = obj => text(obj?.status) || text(obj?.state);
const jobDir = join(homedir(), ".uking", "music-jobs");

export function taskIdOf(v) {
  for (const id of [v?.task_id, v?.taskId, v?.id, v?.data, v?.data?.task_id, v?.data?.taskId,
    v?.data?.id, v?.data?.data?.task_id, v?.data?.data?.taskId, v?.data?.data?.id]) {
    if (text(id)) return checkedId(text(id));
  }
  throw new Error("提交响应缺少任务号。");
}

async function download(url, target, transfer, cover, delayMs) {
  const u = mediaURL(url);
  const dir = staging(target);
  try {
    for (let attempt = 1; ; attempt++) {
      const file = join(dir, "part-" + attempt);
      try {
        const type = await transfer(u.href, file);
        if (/html|json|^text\//i.test(type) || !validMedia(file, cover ? "image" : "audio")) throw new Error("没有取得有效媒体文件。");
      } catch {
        if (attempt >= 3) throw new Error(cover ? "封面下载失败" : "未下载到有效音频");
        await sleep(delayMs * attempt);
        continue;
      }
      return publish(file, target);
    }
  } finally { rmSync(dir, { force: true, recursive: true }); }
}

export function musicBody({ prompt, lyrics, tags, title, instrumental, mv }) {
  if (lyrics) {
    if (instrumental) throw new Error("纯音乐不能带歌词。");
    return { prompt: lyrics, mv, ...(tags && { tags }), ...(title && { title }) };
  }
  if (!prompt) throw new Error("需要歌曲描述、歌词或原任务号。");
  return { gpt_description_prompt: prompt, mv, ...(instrumental && { prompt: "", make_instrumental: true }) };
}

function problem(v) {
  return !!v?.error || v?.success === false || (typeof v?.code === "number" && ![0, 200].includes(v.code)) ||
    (typeof v?.code === "string" && v.code !== "" && !ok(v.code) && !["0", "200"].includes(v.code));
}

export function readTask(v, kind = "music") {
  const levels = [];
  for (let p = v; p && typeof p === "object" && levels.length < 6; p = p.data) levels.push(p);
  const states = levels.map(status).filter(Boolean);
  const taskStatus = states[0] || "";
  const progress = text(v?.data?.progress) || text(v?.progress);
  const result = { taskStatus, progress, state: "pending", clips: [] };
  const terminal = states.some(ok);
  const failed = states.some(bad);
  if (kind === "bgm") {
    result.state = failed ? "failed" : terminal ? "completed" : "pending";
  } else if (kind === "lyrics") {
    const row = levels.find(p => text(p.text));
    if (failed) result.state = "failed";
    else if (row && (terminal || !states.length)) {
      result.state = "completed";
      result.lyrics = { text: text(row.text), title: text(row.title),
        tags: Array.isArray(row.tags) ? row.tags.map(text).filter(Boolean).join(", ") : text(row.tags) };
    }
  } else {
    // The uploads endpoint can finish with a clip ID alone, unlike generated songs.
    const direct = kind === "upload" ? levels.filter(p => text(p.clip_id)) : [];
    const list = levels.flatMap(p => [p, p.clips, p.items]).find(x => Array.isArray(x) && x.length) || direct;
    const all = list.filter(c => c && typeof c === "object").sort((a, b) => (a.batch_index ?? 1e9) - (b.batch_index ?? 1e9));
    const clips = all.filter(c => (!status(c) || ok(status(c))) &&
      (kind === "upload" ? text(c.clip_id || c.id) : text(c.audio_url || c.audioUrl || c.url)));
    result.clips = clips;
    result.missing = all.length - clips.length;
    const settled = all.every(c => ok(status(c)) || bad(status(c)) || (!status(c) && (terminal || !states.length)));
    if (clips.length && (settled || terminal || failed)) result.state = "completed";
    else if (failed || (all.length && all.every(c => bad(status(c))))) result.state = "failed";
    // The second Suno variant may not even have a placeholder in the first poll.
    result.single = all.length === 1 && clips.length === 1;
    result.waitForMore = result.single || all.some(c => !bad(status(c)) && !clips.includes(c));
  }
  return result;
}

async function waitForResult({ kind, request, id, submitted, log, pollMs, maxPollMs }) {
  const deadline = Date.now() + maxPollMs;
  const path = (kind === "bgm" ? "/v1/music/generations/" : "/suno/fetch/") + encodeURIComponent(id);
  let grace = 0, partial;
  for (;;) {
    let value;
    try {
      value = submitted || await request(path, null, Math.max(1, Math.min(deadline - Date.now(), 30000)));
      submitted = null;
      if (problem(value)) throw apiError(value);
    } catch (error) {
      if (error.permanent) throw error;
      value = null;
    }
    if (value) {
      const result = readTask(value, kind);
      if (result.state === "failed") {
        if (partial) return partial;
        throw Object.assign(new Error("云端未能生成作品，已保留任务号。"), { upstreamFailed: true });
      }
      if (result.state === "completed") {
        if (!result.waitForMore || ++grace >= 3) return result;
        partial = result;
      }
      log(`等待作品就绪 ${result.progress || result.taskStatus}`);
    }
    if (Date.now() >= deadline) break;
    await sleep(Math.min(pollMs, partial?.single ? 2000 : pollMs, deadline - Date.now()));
  }
  if (partial) return partial;
  throw new Error("还没有拿到成品，请稍后继续查询。");
}

function cached(receipt, output, kind, cover) {
  if (receipt?.status !== "downloaded" || receipt.missing_clips) return null;
  const match = !output || receipt.requested_output === output ||
    (kind === "music" ? receipt.out_prefix : receipt.out_file) === output;
  if (!match) return null;
  const file = receipt.out_file;
  if (kind === "lyrics") {
    if (!file || !existsSync(file) || statSync(file).size > 1024 * 1024) return null;
    const bytes = readFileSync(file);
    if (receipt.version === 1 && receipt.result?.lyrics && bytes.toString("utf8").trim() === receipt.result.lyrics) {
      const { lyrics, title, tags } = receipt.result;
      return { file, lyrics, title, tags };
    }
    if (hash(bytes) !== receipt.text_hash) return null;
    return { file, lyrics: bytes.toString("utf8").trim(), title: receipt.title, tags: receipt.tags };
  }
  if (kind === "bgm") return file && validMedia(file) ? { file, bytes: statSync(file).size } : null;
  if (!Array.isArray(receipt.files) || !receipt.files.length ||
      receipt.files.some(f => !validMedia(f.path) || (cover && !validMedia(f.cover, "image")))) return null;
  const files = receipt.files.map(({path, clip_id, title, duration, cover}) => ({path, clip_id, title, duration, ...(cover && {cover})}));
  return { file: files[0].path, files };
}

function extension(url, cover = false) {
  const ext = extname(new URL(url).pathname).toLowerCase();
  if (cover) return /^\.(jpeg|jpg|png|webp)$/.test(ext) ? ext : ".jpeg";
  return /^\.(mp3|wav|m4a|ogg|flac|aac|opus)$/.test(ext) ? ext : ".mp3";
}

async function deliver({ kind, result, id, target, transfer, cover, delayMs, log, base, previous }) {
  if (kind === "lyrics") {
    const dir = staging(target);
    try {
      const temp = join(dir, "lyrics.txt");
      const { text, title, tags } = result.lyrics;
      writeFileSync(temp, text + "\n", { flag: "wx", mode: 0o600 });
      return { file: publish(temp, target), title, tags, lyrics: text };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  if (kind === "bgm") {
    const url = base + "/v1/music/generations/" + encodeURIComponent(id) + "/content";
    const file = await download(url, target, transfer, false, delayMs);
    return { file, bytes: statSync(file).size };
  }
  const files = [];
  for (const [i, c] of result.clips.entries()) {
    const url = text(c.audio_url || c.audioUrl || c.url);
    const clip_id = text(c.clip_id || c.id);
    const existing = clip_id && previous?.files?.find(f => f.clip_id === clip_id);
    const prefix = target + "-" + (i + 1);
    try {
      const path = existing && validMedia(existing.path) ? existing.path
        : await download(url, prefix + extension(url), transfer, false, delayMs);
      const item = { path, clip_id, title: text(c.title || c.name), duration: c.duration ?? c.metadata?.duration ?? null };
      const image = text(c.image_large_url || c.image_url);
      if (existing?.cover && validMedia(existing.cover, "image")) item.cover = existing.cover;
      else if (cover && image) {
        try { item.cover = await download(image, prefix + extension(image, true), transfer, true, delayMs); }
        catch { log("封面暂时未取到，已保留音频。"); }
      }
      files.push(item);
    } catch { log(`第 ${i + 1} 首暂时未下载成功。`); }
  }
  if (!files.length) throw new Error("未下载到有效音频。");
  const missing = result.missing + result.clips.length - files.length;
  if (missing) log(`已保存 ${files.length} 首，另有 ${missing} 首暂未取到，可继续查询原任务。`);
  return { file: files[0].path, files, ...(missing && { missing_clips: missing }) };
}

// request and transfer are adapters (system curl in the skill, async fetch in DSH).
// Only hold the lock over submit and receipt changes. A second caller can fetch the same ID.
export async function runMusicJob({
  kind, key, body, request, transfer, output, defaultOutput, cover, forceNew, taskId,
  base = "https://api.u-claw.org.cn", log = () => {}, pollMs = 10000, maxPollMs = 600000, delayMs = 2000,
}) {
  if (taskId && forceNew) throw new Error("取回任务不能同时要求新建任务。");
  const path = { music: "/suno/submit/music", lyrics: "/suno/submit/lyrics", bgm: "/v1/music/generations" }[kind];
  const bgm = kind === "bgm";
  const fingerprint = hash(JSON.stringify({ path, body: taskId ? { task_id: checkedId(taskId) } : body,
    keyHash: hash(key), ...(base !== "https://api.u-claw.org.cn" && { base }) }));
  mkdirSync(jobDir, { recursive: true, mode: 0o700 });
  const file = join(jobDir, fingerprint + ".json");
  let resumed = false, submitted, id, receipt, reuse;
  try {
    await withLock(file, async () => {
      const old = forceNew ? null : readReceipt(file, fingerprint);
      if (old?.task_id) {
        id = checkedId(old.task_id);
        resumed = true;
        receipt = old;
        reuse = cached(old, output, kind, cover);
        return;
      }
      receipt = { fingerprint, kind, created_at: new Date().toISOString() };
      if (taskId) {
        resumed = true;
        id = checkedId(taskId);
      } else {
        // MiniMax supports idempotent replay. Suno has no replay key: an uncertain POST must stop.
        // v1 marked a rejected or never-sent submission "failed" with an empty ID.
        const rejectedV1 = old?.version === 1 && old.status === "failed" && old.task_id === "";
        if (old && !rejectedV1 && old.status !== "rejected" && old.status !== "not_sent") {
          if (!bgm || !/^[\w.-]{12,128}$/.test(old.request_key || "")) {
            throw new Error("上次提交结果不明，请核对原订单。为防止重复扣费，已暂停提交。");
          }
          resumed = true;
        }
        if (bgm) receipt.request_key = resumed ? old.request_key : "music-" + randomUUID();
        writeReceipt(file, { ...receipt, status: "submitting" });
        try {
          const payload = bgm ? { ...body, idempotency_key: receipt.request_key } : body;
          const response = await request(path, payload, bgm ? 200000 : 60000);
          if (problem(response)) throw apiError(response);
          id = taskIdOf(response);
          if (bgm) submitted = response;
        } catch (e) {
          // A later auth/network failure cannot prove an earlier ambiguous request was never accepted.
          const status = resumed ? "submit_unknown" : e.notSent ? "not_sent" : e.permanent ? "rejected" : "submit_unknown";
          writeReceipt(file, { ...receipt, status });
          if (status === "submit_unknown") {
            const advice = bgm ? "重跑同一命令将使用原请求号。" : "请先核对原订单，不要重复下单。";
            throw new Error("提交结果不明。" + advice);
          }
          throw e;
        }
      }
      receipt.task_id = id;
      receipt.status = "queued";
      writeReceipt(file, receipt);
    });

    let result;
    // A successful one-clip response can be provisional. Check once on a later invocation
    // without delaying delivery or losing the cached file when the service is offline.
    if (reuse?.files?.length === 1) {
      try {
        const update = readTask(await request("/suno/fetch/" + encodeURIComponent(id), null, 8000));
        if (update.clips.length > 1) result = update;
      } catch {}
    }
    if (reuse && !result) return { ...reuse, task_id: id, resumed };
    log('任务 ' + id + (resumed ? '（继续）' : '（已提交）'));
    result ??= await waitForResult({ kind, request, id, submitted, log, pollMs, maxPollMs });
    // Polls can run concurrently. Serialize only delivery and recheck the winner's receipt.
    return await withLock(file.replace(/\.json$/, ".delivery.json"), async () => {
      const current = readReceipt(file, fingerprint);
      if (current?.task_id === id) {
        const other = cached(current, output, kind, cover);
        if (other && (kind !== "music" || other.files.length >= result.clips.length)) {
          return { ...other, task_id: id, resumed: true };
        }
        receipt = current;
      }
      const target = output || receipt.requested_output || receipt.out_prefix || receipt.out_file || defaultOutput;
      const previous = (receipt.requested_output || receipt.out_prefix) === target ? receipt : null;
      const saved = await deliver({ kind, result, id, target, transfer, cover, delayMs, log, base, previous });
      await withLock(file, () => {
        // A force-new in another window may have replaced this receipt while we were downloading.
        if (readReceipt(file, fingerprint)?.task_id !== id) return;
        const record = { kind, fingerprint, task_id: id, request_key: receipt.request_key, created_at: receipt.created_at,
          requested_output: target, status: saved.missing_clips ? "partial" : "downloaded" };
        if (kind === "music") Object.assign(record, { files: saved.files, out_prefix: target, missing_clips: saved.missing_clips });
        else record.out_file = saved.file;
        if (kind === "lyrics") Object.assign(record, { text_hash: hash(saved.lyrics + "\n"), tags: saved.tags, title: saved.title });
        writeReceipt(file, record);
      });
      return { ...saved, task_id: id, resumed };
    });
  } catch (error) {
    if (!id) throw error;
    throw Object.assign(new Error(`${error.message} 原任务号 ${id}，可用原任务号继续查询，无需新建。`), { taskId: id });
  }
}
