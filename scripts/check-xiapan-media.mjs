import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const scripts = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL("../src-tauri/skills/aigc/scripts/", import.meta.url));
const preload = new URL("./fixtures/media-offline.mjs", import.meta.url).href;
function fixture(t, cmd = "video") {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "media-check-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, "calls");
  const calls = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map(s => JSON.parse(s)) : [];
  const posts = () => calls().filter(x => x.post);
  const defaultArgs = cmd === "tts" ? ["--text", "demo"] : cmd === "asr" ? ["--in", "in.mp3"] : ["--prompt", "demo"];
  writeFileSync(join(dir, "in.mp3"), Buffer.alloc(2048));
  function run(mode, more = [], expected = true) {
    const env = { MEDIA_FIXTURE: mode, HOME: dir, USERPROFILE: dir, TMPDIR: dir, TEMP: dir, TMP: dir, PATH: dir,
      XIAPAN_API_KEY: "demo-private" };
    if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot;
    const args = [...(more.includes("--task-id") ? [] : defaultArgs), ...more];
    const r = spawnSync(process.execPath, ["--import", preload, join(scripts, "gen-" + cmd + ".mjs"), "--json", ...args],
      { env, cwd: dir, timeout: 6500, encoding: "utf8" });
    assert.ifError(r.error);
    assert.doesNotMatch(r.stdout + r.stderr, /demo-private/);
    assert.equal(r.status === 0, expected, r.stdout.slice(0, 130) + r.stderr.slice(0, 120));
    const result = JSON.parse(r.stdout);
    assert.equal(result.ok, expected);
    return result;
  }
  return { dir, calls, posts, run };
}

for (const cmd of ["image", "video", "tts", "asr"]) {
  test(cmd + " keeps wallet out of argv and limits authentication to its API", t => {
    const { run, calls, posts } = fixture(t, cmd);
    const result = run("external");
    assert.equal(posts().length, 1);
    assert.ok(calls().every(c => !c.secretArg && c.auth === (c.host === "api.u-claw.org.cn")));
    if (cmd === "asr") assert.equal(result.text, "demo transcript");
    else assert.ok(existsSync(result.file));
  });
  if (cmd === "asr") continue;
  test(cmd + " rejects HTML and never overwrites an existing output", t => {
    const { dir, run, posts } = fixture(t, cmd);
    const name = "old." + ({ image: "png", video: "mp4", tts: "mp3" })[cmd];
    const old = join(dir, name);
    writeFileSync(old, "existing");
    run("html", ["--out", name], false);
    assert.equal(readFileSync(old, "utf8"), "existing");
    const result = run("ok", ["--out", name]);
    assert.notEqual(result.file, old);
    assert.ok(existsSync(result.file));
    assert.equal(readFileSync(old, "utf8"), "existing");
    if (cmd === "video") assert.equal(posts().length, 1);
  });
}

test("image validates both base64 and edited outputs", t => {
  const { run, dir } = fixture(t, "image");
  run("bad-b64", ["--out", "bad.png"], false);
  assert.equal(existsSync(join(dir, "bad.png")), false);
  const valid = run("b64");
  assert.ok(existsSync(run("b64", ["--ref", valid.file]).file));
});

for (const mode of ["failed", "error", "blip"]) {
  test("video " + mode + " never opens a new order from polling", t => {
    const { run, posts } = fixture(t);
    const result = run(mode, ["--retries", "2"], mode === "blip");
    assert.equal(result.task_id, "demo-video");
    assert.equal(posts().length, 1);
    if (mode !== "blip") assert.ok(run("ok").resumed);
    assert.equal(posts().length, 1);
  });
}

test("video keeps original order across default, missing and changed destinations", t => {
  const { run, posts, calls, dir } = fixture(t);
  const first = run("ok");
  assert.equal(run("ok").file, first.file);
  rmSync(first.file);
  assert.ok(existsSync(run("ok").file));
  assert.equal(run("ok", ["--out", "next.mp4"]).file, join(dir, "next.mp4"));
  assert.equal(posts().length, 1);
  assert.ok(calls().every(c => c.auth && c.host === "api.u-claw.org.cn"));
  run("ok", ["--force-new"]);
  assert.equal(posts().length, 2);
  assert.notEqual(posts()[0].id, posts()[1].id);
});

test("video retries a lost submit with its original idempotency key and refuses a corrupt receipt", t => {
  const { run, posts, dir } = fixture(t);
  run("lost", [], false);
  run("ok");
  const [a, b] = posts();
  assert.ok(a.id && a.id === b.id);
  const jobs = join(dir, ".uking", "video-jobs");
  const file = join(jobs, readdirSync(jobs).find(s => s.endsWith(".json")));
  assert.doesNotMatch(readFileSync(file, "utf8"), /demo-private|https:/);
  writeFileSync(file, "{");
  run("ok", [], false);
  assert.equal(posts().length, 2);
});

test("video validates ratio and resolution before charging and scopes receipts by ratio", t => {
  const { run, posts } = fixture(t);
  run("ok", ["--resolution", "1080p"], false);
  run("ok", ["--ratio", "invalid"], false);
  assert.equal(posts().length, 0);
  for (const ratio of ["9:16", "9:16", "16:9"]) run("ok", ["--ratio", ratio]);
  assert.equal(posts().length, 2);
});

test("video can fetch by ID only, no new flags or paid request", t => {
  const { run, posts, calls } = fixture(t);
  run("ok", ["--task-id", "../other"], false);
  run("ok", ["--task-id", "demo-video", "--force-new"], false);
  assert.equal(calls().length, 0);
  assert.equal(run("ok", ["--task-id", "demo-video"]).task_id, "demo-video");
  assert.equal(posts().length, 0);
});

for (const name of ["image", "video", "asr", "tts", "batch", "reel"]) {
  if (name === "reel" && !existsSync(join(scripts, "gen-reel.mjs"))) continue;
  test(name + " dry-run never contacts paid endpoints, even with audio and video requested", t => {
    const { run, calls } = fixture(t, name);
    const args = name === "reel" ? ["--shot", "demo::pan", "--narration", "demo", "--bgm-prompt", "demo"]
      : name === "batch" ? ["--type", "video"] : [];
    const result = run("ok", [...args, "--dry-run"]);
    assert.equal(result.dry_run, true);
    assert.deepEqual(calls(), []);
    if (name === "reel") assert.ok(result.narration && result.generate_bgm);
  });
}

test("ASR accepts a non-streamed response and preserves an existing transcript", t => {
  const { dir, run } = fixture(t, "asr");
  writeFileSync(join(dir, "demo.txt"), "existing");
  const result = run("json", ["--out", "demo.txt"]);
  assert.equal(result.text, "non-stream response");
  assert.equal(readFileSync(result.file, "utf8"), result.text);
  assert.equal(readFileSync(join(dir, "demo.txt"), "utf8"), "existing");
});

test("HD voice preview and synthesis use the same model", t => {
  const { run, posts } = fixture(t, "tts");
  const model = "minimax-speech-2.8-hd";
  run("ok", ["--model"], false);
  const plan = run("ok", ["--model", model, "--dry-run"]);
  assert.equal(plan.model, model);
  assert.equal(plan.estimate_cny, 0.0014);
  assert.deepEqual(posts(), []);
  assert.equal(run("ok", ["--model", model]).model, model);
  assert.deepEqual(posts().map(p => p.model), [model]);
});

test("story voices resolve exactly and unsupported voices stop before spending", t => {
  const { run, posts } = fixture(t, "tts");
  const aliases = { Cherry:"female-tianmei", Marcus:"male-qn-qingse", Gentleman:"Chinese (Mandarin)_Gentleman", LittleGirl:"lovely_girl" };
  assert.deepEqual(run("ok", ["--list-voices"]).aliases, aliases);
  for (const invalid of ["unknown", "toString", "cute_boy", ""]) {
    run("ok", ["--voice", invalid], false);
    run("ok", ["--voice", invalid, "--dry-run"], false);
  }
  run("ok", ["--voice"], false);
  run("ok", ["--voice=unknown"], false);
  assert.equal(run("ok", ["--voice=Gentleman", "--dry-run"]).voice, aliases.Gentleman);
  assert.deepEqual(posts(), []);
  for (const [name,id] of Object.entries(aliases)) {
    assert.equal(run("ok", ["--voice",name,"--dry-run"]).voice,id);
    assert.equal(run("ok", ["--voice",id,"--dry-run"]).voice,id);
    assert.equal(run("ok", ["--voice",name]).voice,id);
    assert.equal(posts().at(-1).voice,id);
  }
  assert.equal(posts().length,4);
});
