// Run only in a temporary home. No real child process, model, network, or credentials.
import { syncBuiltinESMExports } from "node:module";
import child from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import assert from "node:assert/strict";

const mode = process.env.MEDIA_FIXTURE;
assert.ok(mode && process.cwd() === fs.realpathSync(process.env.HOME));
globalThis.fetch = net.Socket.prototype.connect = () => { throw new Error("unexpected network"); };
const delay = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => delay(fn, Math.min(ms, 3), ...args);
const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(2048)]);
const mp4 = Buffer.concat([Buffer.from("000000186674797069736f6d", "hex"), Buffer.alloc(2048)]);
const mp3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(2048)]);
const html = Buffer.from("<!doctype html>" + "demo ".repeat(800));
let reads = 0;
child.spawnSync = (cmd, args, opts = {}) => {
  if (cmd === "ffmpeg") {
    if (args[0] !== "-version") fs.writeFileSync(args.at(-1), mp3);
    return { status: 0 };
  }
  if (cmd === "ffprobe") return { status: 0, stdout: "3.0\n" };
  assert.equal(cmd, "curl");
  if (args.includes("--version")) return { status: 0 };
  const arg = opt => args.includes(opt) ? args[args.indexOf(opt) + 1] : "";
  const url = new URL(args.find(s => /^https?:/.test(s)));
  const path = url.pathname;
  const post = args.includes("POST");
  const out = arg("-o");
  const input = String(opts.input || "");
  const secret = process.env.XIAPAN_API_KEY;
  const body = arg("--data").startsWith("@") ? JSON.parse(fs.readFileSync(arg("--data").slice(1))) : {};
  fs.appendFileSync("calls", JSON.stringify({ host: url.hostname, path, post, id: body.idempotency_key, model: body.model, voice: body.voice,
    secretArg: args.some(s => s.includes(secret)), auth: input.includes("Bearer " + secret) }) + "\n");
  const reply = (obj, status = 200) => {
    const raw = JSON.stringify(obj);
    if (out) fs.writeFileSync(out, raw);
    return { status: 0, stdout: (out ? "" : raw) + (arg("-w") ? "\n" + status : "") };
  };
  if (path.includes("/chat/completions")) {
    if (mode === "json") {
      fs.writeFileSync(out, JSON.stringify({ choices: [{message: { content: "non-stream response" }}] }));
      return { status: 0, stdout: "200" };
    }
    fs.writeFileSync(out, 'data: {"choices":[{"delta":{"content":"demo transcript"}}]}\n\ndata: [DONE]\n');
    return { status: 0, stdout: "200" };
  }
  if (path.includes("/images/")) return reply({ data: [mode === "b64" ? { b64_json: png.toString("base64") }
    : mode === "bad-b64" ? { b64_json: html.toString("base64") } : { url: "https://cdn.example.com/out.png" }] });
  if (path.includes("/video/generations")) {
    if (post) {
      if (mode === "lost") return { status: 28 };
      return reply({ task_id: "demo-video" });
    }
    if (mode === "failed") return reply({ data: { status: "FAILED" } });
    if (mode === "error" || (mode === "blip" && ++reads === 1)) {
      return reply({ error: { message: "temporary " + secret } });
    }
    const host = mode === "external" ? "cdn.example.com" : "api.u-claw.org";
    return reply({ data: { status: "SUCCESS", result_url: "https://" + host + "/v1/videos/demo-video/content" } });
  }
  assert.ok(out);
  const image = path.endsWith(".png");
  const audio = path.endsWith("/audio/speech");
  const bytes = mode === "html" ? html : image ? png : audio ? mp3 : mp4;
  fs.writeFileSync(out, bytes);
  return { status: 0, stdout: "200\n" + (image ? "image/png" : audio ? "audio/mpeg" : "video/mp4") + "\n" + bytes.length };
};
syncBuiltinESMExports();
