// Loaded only by check-xiapan-music.mjs inside a fresh, empty user home.
import { syncBuiltinESMExports } from "node:module";
import child from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import assert from "node:assert/strict";

const scenario = process.env.MUSIC_FIXTURE;
assert.ok(scenario && process.cwd() === fs.realpathSync(process.env.HOME));
globalThis.fetch = net.Socket.prototype.connect = () => { throw new Error("unexpected network"); };
const delay = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => delay(fn, Math.min(ms, 2), ...args);
const record = (entry) => fs.appendFileSync("calls", JSON.stringify(entry) + "\n");
const reply = (x) => ({ status: 0, stdout: JSON.stringify(x) + "\n200" });
const audio = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(2030)]);
const clip = { id: "demo-1", status: "complete", title: "Demo", audio_url: "https://cdn.example.com/1.mp3" };
let reads = 0;
child.spawnSync = (cmd, args, opts = {}) => {
  assert.equal(cmd, "curl");
  if (args.includes("--version")) return { status: 0 };
  const input = String(opts.input || "");
  const url = args.find(a => /^https:/.test(a)) || input.match(/url\s*=\s*"(https:[^"]+)"/)?.[1];
  const path = new URL(url).pathname;
  const post = args.includes("POST");
  const out = args.includes("-o") ? args[args.indexOf("-o") + 1] : "";
  const data = args.includes("--data") ? args[args.indexOf("--data") + 1] : "";
  let body;
  if (post && data.startsWith("@")) body = JSON.parse(fs.readFileSync(data.slice(1), "utf8"));
  record({ host: new URL(url).hostname, path, post, body, keyInArgs: args.join(" ").includes("demo-private"), auth: /Authorization:/i.test(input + args.join(" ")) });
  if (out) {
    const bad = scenario === "bad-audio" || (scenario === "one-cdn" && path === "/1.mp3");
    const img = path.endsWith(".jpeg");
    const content = bad ? Buffer.from("  <html>" + "x".repeat(2500)) : img ? Buffer.concat([Buffer.from([255,216,255]), Buffer.alloc(512)]) : audio;
    fs.writeFileSync(out, content);
    return { status: 0, stdout: "200\n" + (img ? "image/jpeg" : "audio/mpeg") };
  }
  if (path === "/v1/models") return reply(scenario === "no-access"
    ? { error: { type: "permission_denied", message: "secret demo-private" } }
    : { data: ["suno_lyrics", "suno_music", {id:"suno_music"}, "minimax-music-v2.6", "qwen-audio-asr", "demo-chat"] });
  if (post) {
    if (scenario === "uncertain") return { status: 28, stderr: "timeout demo-private" };
    if (scenario === "denied") return reply({ error: { type: "permission_denied", message: "secret demo-private" } });
    if (scenario === "lyrics") return reply({ code: "success", data: "demo-lyrics" });
    if (path.startsWith("/suno/")) return reply({ code: "success", data: "demo-song" });
    return reply({ id: "demo-bgm", status: scenario === "blip" ? "processing" : "completed" });
  }
  reads++;
  if (scenario === "blip" && reads === 1) return { status: 28 };
  if (path.startsWith("/v1/music/")) return reply({ id: "demo-bgm", status: "completed" });
  if (scenario === "lyrics") return reply({ data: { status:"SUCCESS", data: { title:"Demo", text:"test verse" } } });
  const second = { ...clip, id: "demo-2", audio_url: "https://cdn.example.com/2.mp3" };
  const clips = scenario === "legacy-media" ? [{ ...clip, audio_url: "https://api.u-claw.org/media/x/demo/fake/clip.mp3" }]
    : scenario === "partial" ? [{ status:"failed" }, second]
    : scenario === "one-cdn" ? [clip, second]
    : scenario === "cover" ? [{ ...clip, image_url: "https://cdn.example.com/demo.jpeg" }]
    : [clip];
  return reply({ code:"success", data:{ status:"SUCCESS", data:clips } });
};
syncBuiltinESMExports();
