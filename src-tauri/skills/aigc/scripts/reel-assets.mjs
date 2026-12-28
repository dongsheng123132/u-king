// Durable receipts are scoped to one work directory and wallet. Never save prompts or credentials.
import { createHash } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync, readSync } from "node:fs";
import { basename, join } from "node:path";
import { checkedId, readReceipt, validMedia, withLock, writeReceipt } from "./xiapan-files.mjs";

const hash = value => createHash("sha256").update(value).digest("hex");
export function digest(file) {
  if (!lstatSync(file).isFile()) throw new Error("素材必须是本机普通文件。");
  const fd = openSync(file, "r");
  const chunk = Buffer.allocUnsafe(128 * 1024);
  const h = createHash("sha256");
  try {
    for (let n; (n = readSync(fd, chunk)) > 0;) h.update(chunk.subarray(0, n));
    return h.digest("hex");
  } finally { closeSync(fd); }
}

// Pass only the original task number when resuming a download. Images and speech have no
// lookup API. An interrupted submission must be reconciled before another paid request.
export function assetStore(work, key, run) {
  const wallet = hash(key);
  const dir = join(work, "assets");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw new Error("请检查漫剧素材目录。");
  return async function generate(kind, args) {
    const media = { image: "image", tts: "audio", video: "video", bgm: "audio" }[kind];
    const ext = { image: ".png", audio: ".mp3", video: ".mp4" }[media];
    const inputs = args.map((value, i) =>
      i % 2 === 1 && ["--ref", "--image"].includes(args[i - 1]) ? digest(value) : value);
    const fingerprint = hash(JSON.stringify([wallet, kind, inputs]));
    const file = join(dir, fingerprint + ".json");
    const target = join(dir, fingerprint + ext);
    return withLock(file, async () => {
      const old = readReceipt(file, fingerprint);
      if (old?.status === "saved" && old.name === basename(old.name)) {
        const saved = join(dir, old.name);
        if (validMedia(saved, media) && digest(saved) === old.digest)
          return { ok: true, file: saved, task_id: old.task_id, resumed: true };
      }
      const recover = old?.task_id && ["video", "bgm"].includes(kind);
      if (old && !recover && old.status !== "rejected")
        throw new Error("已有素材未能核实，请先核对原订单和本地文件，已暂停重复生成。");

      const input = recover ? ["--task-id", checkedId(old.task_id)] : args;
      if (!recover) writeReceipt(file, { fingerprint, status: "submitting" });
      const result = await run("gen-" + kind + ".mjs", [...input, "--out", target]);
      const task_id = old?.task_id || result.task_id;
      if (!result.ok) {
        if (task_id) writeReceipt(file, { fingerprint, status: "queued", task_id: checkedId(task_id) });
        else if (result.can_change_model || ["not_charged", "charged_refunded"].includes(result.charge_state))
          writeReceipt(file, { fingerprint, status: "rejected" });
        return result;
      }
      if (!result.file || !validMedia(result.file, media)) throw new Error("素材未保存完整，请核对原订单。");
      writeReceipt(file, { fingerprint, status: "saved", task_id, name: basename(result.file), digest: digest(result.file) });
      return result;
    });
  };
}
