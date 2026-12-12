// All network and curl calls are intercepted. Optional argument = exported skill's scripts directory.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const scripts = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL("../src-tauri/skills/aigc/scripts/", import.meta.url));
const preload = new URL("./fixtures/music-offline.mjs", import.meta.url).href;
const command = ["--prompt", "demo song"];
function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "music-check-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const jobs = join(dir, ".uking", "music-jobs");
  const log = join(dir, "calls");
  const calls = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map(s => JSON.parse(s)) : [];
  const posts = () => calls().filter(c => c.post);
  const state = () => join(jobs, readdirSync(jobs).find(f => f.endsWith(".json")));
  function run(script, scenario, args = command, success = true) {
    const env = { PATH: dir, HOME: dir, USERPROFILE: dir, TMPDIR: dir, TEMP: dir, TMP: dir,
      XIAPAN_API_KEY: "demo-private", MUSIC_FIXTURE: scenario };
    if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot;
    const r = spawnSync(process.execPath, ["--import", preload, join(scripts, script + ".mjs"), "--json", ...args],
      { cwd: dir, env, timeout: 6000, encoding: "utf8" });
    assert.ifError(r.error);
    assert.doesNotMatch(r.stdout + r.stderr, /demo-private/);
    assert.equal(r.status === 0, success, r.stdout.slice(0, 160) + r.stderr.slice(0, 130));
    const result = JSON.parse(r.stdout);
    assert.equal(result.ok, success);
    return result;
  }
  return { run, posts, calls, dir, jobs, state };
}

for (const script of ["gen-music", "gen-bgm"]) {
  test(script + " reuses the job with default, changed, and missing output", t => {
    const { run, posts, calls, state } = fixture(t);
    const first = run(script, "ok");
    assert.equal(run(script, "ok").file, first.file);
    const next = run(script, "ok", [...command, "--out", "new.mp3"]);
    assert.notEqual(next.file, first.file);
    rmSync(next.file);
    assert.ok(existsSync(run(script, "ok", [...command, "--out", "new.mp3"]).file));
    assert.equal(posts().length, 1);
    assert.ok(calls().every(c => !c.keyInArgs && (c.path.startsWith("/suno/") || c.path.startsWith("/v1/") ? c.auth : !c.auth)));
    assert.doesNotMatch(readFileSync(state(), "utf8"), /demo-private|demo song|https:/);
    run(script, "ok", [...command, "--force-new"]);
    assert.equal(posts().length, 2);
  });
  test(script + " rejects HTML masquerading as audio and keeps an existing file", t => {
    const { run, posts, dir } = fixture(t);
    const args = [...command, "--out", "song.mp3"];
    const old = join(dir, script === "gen-music" ? "song-1.mp3" : "song.mp3");
    writeFileSync(old, "old file");
    const failure = run(script, "bad-audio", args, false);
    assert.ok(failure.task_id);
    assert.equal(readFileSync(old, "utf8"), "old file");
    const saved = run(script, "ok", args);
    assert.ok(existsSync(saved.file));
    assert.equal(readFileSync(old, "utf8"), "old file");
    assert.equal(posts().length, 1);
  });
  test(script + " handles one transient poll error and explicitly resumes by ID without POST", t => {
    const { run, posts } = fixture(t);
    const result = run(script, "blip");
    assert.ok(result.task_id);
    assert.equal(run(script, "ok", ["--task-id", result.task_id, "--out", "resume.mp3"]).task_id, result.task_id);
    assert.equal(posts().length, 1);
    run(script, "ok", ["--task-id", result.task_id, "--force-new"], false);
    assert.equal(posts().length, 1);
  });
  test(script + " protects ambiguous submissions", t => {
    const { run, posts } = fixture(t);
    run(script, "uncertain", command, false);
    if (script === "gen-music") {
      run(script, "ok", command, false);
      assert.equal(posts().length, 1);
    } else {
      run(script, "ok");
      assert.ok(posts()[0].body.idempotency_key);
      assert.equal(posts()[0].body.idempotency_key, posts()[1].body.idempotency_key);
    }
  });
  test(script + " dry run has no side effects and permission errors do not recommend topping up", t => {
    const { run, posts, jobs } = fixture(t);
    assert.equal(run(script, "ok", [...command, "--dry-run"]).dry_run, true);
    assert.equal(posts().length, 0);
    assert.equal(existsSync(jobs), false);
    assert.match(run(script, "denied", command, false).error, /权限/);
  });
}

for (const scenario of ["partial", "one-cdn"]) {
  test("song hands over the good clip when its sibling fails: " + scenario, t => {
    const { run, posts } = fixture(t);
    const result = run("gen-music", scenario);
    assert.equal(result.missing_clips, 1);
    assert.equal(result.files.length, 1);
    assert.ok(existsSync(result.file));
    run("gen-music", "ok");
    assert.equal(posts().length, 1);
  });
}
test("dead submitter, delayed cover, and damaged receipt never trigger another charge", t => {
  const { run, state, posts } = fixture(t);
  run("gen-music", "ok");
  writeFileSync(state().replace(/\.json$/, ".lock"), JSON.stringify({ pid: 2147483646 }));
  const cover = run("gen-music", "cover", [...command, "--cover"]);
  assert.ok(existsSync(cover.files[0].cover));
  writeFileSync(state(), "{");
  run("gen-music", "ok", command, false);
  assert.equal(posts().length, 1);
});
test("lyrics stay in the output file and are recoverable", t => {
  const { run, posts, state } = fixture(t);
  const args = [...command, "--gen-lyrics"];
  assert.equal(run("gen-music", "lyrics", args).lyrics, "test verse");
  assert.equal(run("gen-music", "lyrics", args).lyrics, "test verse");
  assert.doesNotMatch(readFileSync(state(), "utf8"), /test verse/);
  assert.equal(posts().length, 1);
});
test("model list separates music from chat and ASR from TTS; an API error is a failure", t => {
  const { run } = fixture(t);
  const { models } = run("list-models", "ok", []);
  assert.deepEqual(models.music, ["minimax-music-v2.6", "suno_lyrics", "suno_music"]);
  assert.deepEqual(models.asr, ["qwen-audio-asr"]);
  assert.equal(models.chat_count, 1);
  run("list-models", "no-access", [], false);
});

test("old rejected order can be retried, old ambiguous order is never resubmitted", t => {
  const { run, posts, state } = fixture(t);
  run("gen-music", "denied", command, false);
  const path = state();
  const old = { ...JSON.parse(readFileSync(path)), version: 1, status: "submit_unknown", task_id: "" };
  writeFileSync(path, JSON.stringify(old));
  run("gen-music", "ok", command, false);
  assert.equal(posts().length, 1);
  writeFileSync(path, JSON.stringify({ ...old, status: "failed" }));
  run("gen-music", "ok");
  assert.equal(posts().length, 2);
});

test("two callers share the submit and the download; discover a second variant arriving late", async t => {
  const { dir } = fixture(t);
  const before = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = process.env.USERPROFILE = dir;
  let job;
  try {
    const mod = pathToFileURL(join(scripts, "music-job.mjs"));
    job = (await import(mod.href + "?sandbox")).runMusicJob;
  } finally {
    for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  let posts = 0, gets = 0, transfers = 0;
  const clip = { id: "v1", status: "complete", audio_url: "https://cdn.example.com/1.mp3" };
  const args = {
    kind: "music", key: "demo", body: { prompt: "piano" }, defaultOutput: join(dir, "song"), pollMs: 2,
    request: async (_path, body) => {
      if (body) { posts++; return { data: "demo-double" }; }
      const both = ++gets > 2;
      await new Promise(r => setTimeout(r, 20));
      return { status: "SUCCESS", clips: both ? [clip, { ...clip, id: "v2" }] : [clip] };
    },
    transfer: async (_url, file) => {
      transfers++;
      await new Promise(r => setTimeout(r, 20));
      writeFileSync(file, Buffer.concat([Buffer.from("ID3"), Buffer.alloc(2048)]));
      return "audio/mpeg";
    },
  };
  const [a,b] = await Promise.all([job(args), job(args)]);
  assert.equal(posts, 1);
  assert.equal(a.files.length, 2);
  assert.deepEqual(a.files, b.files);
  assert.equal(transfers, 2);
});

test("legacy signed media uses the working domain and no bearer header", t => {
  const { run, calls } = fixture(t);
  const result = run("gen-music", "legacy-media");
  assert.ok(existsSync(result.file));
  const download = calls().find(c => c.path === "/media/x/demo/fake/clip.mp3");
  assert.equal(download.host, "api.u-claw.org.cn");
  assert.equal(download.auth, false);
});
