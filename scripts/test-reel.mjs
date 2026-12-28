// Run with a full local FFmpeg on PATH. Only the three offline fixtures below can be invoked.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../src-tauri/skills/aigc/scripts/", import.meta.url));

function local(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "test reel ")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { HOME: dir, USERPROFILE: dir, TMPDIR: dir, TEMP: dir, TMP: dir, PATH: process.env.PATH,
    XIAPAN_API_KEY: "demo-only" };
  if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot;
  const exec = (cmd, args) => {
    const result = spawnSync(cmd, args, { cwd: dir, env, encoding: "utf8", timeout: 60000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  for (const name of ["gen-reel", "gen-stitch", "reel-assets", "xiapan-files", "xiapan-api", "xiapan-http"]) {
    copyFileSync(join(src, name + ".mjs"), join(dir, name + ".mjs"));
  }
  for (const kind of ["tts", "image", "video"]) {
    writeFileSync(join(dir, "gen-" + kind + ".mjs"), `
      import { appendFileSync, copyFileSync } from "node:fs";
      const args = process.argv.slice(2), kind = "${kind}";
      appendFileSync("calls", JSON.stringify([kind, ...args]) + "\\n");
      if (process.env.FAIL === kind) {
        console.log(JSON.stringify({ok:false,error:"lost", task_id:kind==="video"?"task-demo":undefined}));
        process.exit(1);
      }
      const file = args[args.indexOf("--out") + 1];
      copyFileSync(kind === "image" ? "demo.png" : kind === "tts" ? "demo.mp3" : "demo.mp4", file);
      console.log(JSON.stringify({ok:true,file}));
    `);
  }
  const calls = () => existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").trim().split("\n").map(s => JSON.parse(s)) : [];
  function run(board, args = [], ok = true) {
    writeFileSync(join(dir, "story.json"), JSON.stringify(board));
    const result = spawnSync(process.execPath, ["gen-reel.mjs", "--json", "--storyboard", "story.json",
      "--out", "film.mp4", "--work", "session", "--concurrency", "1", ...args], { cwd: dir, env, encoding: "utf8", timeout: 60000 });
    assert.ifError(result.error);
    assert.equal(result.status === 0, ok, result.stdout + result.stderr);
    const reply = JSON.parse(result.stdout);
    assert.equal(reply.ok, ok);
    return reply;
  }
  const ff = (...args) => exec("ffmpeg", ["-hide_banner", "-v", "error", "-f", "lavfi", "-i", ...args]);
  const probe = file => JSON.parse(exec("ffprobe", ["-v", "error", "-show_streams", "-of", "json", file])).streams;
  const story = { mode: "still", resolution: "480p", characters: { A: { voice: "Cherry" } },
    shots: ["one", "two", "three"].map(image => ({ image, lines: [{ speaker: "A", text: "台词 " + image }] })) };
  return { dir, story, env, ff, run, calls, probe };
}

test("preview rejects malformed shots, undeclared cast and flag-shaped text without making requests", t => {
  const { story, run, calls } = local(t);
  for (const shot of [{ image: "" }, { image: "x", cast: ["Z"] }, { image: "x", lines: [{ speaker: "Z", text: "x" }] },
    { image: "x", lines: [{ text: "  --key" }] }, { image: "-h" }]) {
    run({ ...story, shots: [...story.shots, shot] }, ["--dry-run"], false);
  }
  const plan = run(story, ["--dry-run"]);
  assert.deepEqual([plan.ratio, plan.image_count, plan.video_count, plan.subtitles], ["9:16", 3, 0, 3]);
  assert.equal(run({ ...story, mode: "video" }, ["--dry-run"]).video_count, 3);
  run(story, ["--bgm", "missing.mp3"], false);
  assert.deepEqual(calls(), []);
});

test("three shots, complete portrait movie, captions and audio, no video orders; unchanged shots survive edits", t => {
  const { story, run, calls, ff, probe } = local(t);
  ff("testsrc2=size=384x640", "-frames:v", "1", "demo.png");
  ff("anullsrc=r=24000:cl=mono", "-t", "1", "-b:a", "64k", "demo.mp3");
  const first = run(story);
  assert.deepEqual([first.clips, first.subtitles], [3, 3]);
  const [v, a] = probe(first.file);
  assert.deepEqual([v.width, v.height, v.codec_name, a.codec_name], [480, 854, "h264", "aac"]);
  assert.ok(Math.abs(Number(v.duration) - 15) < 0.25);
  assert.deepEqual(calls().map(c => c[0]), ["tts", "tts", "tts", "image", "image", "image"]);
  story.shots[0].image = "new";
  const second = run(story);
  assert.notEqual(first.file, second.file);
  assert.deepEqual(calls().slice(6).map(c => c[0]), ["image"]);
});

test("unknown still submission stops the project, no repost or partial movie", t => {
  const { story, dir, run, calls, ff, env } = local(t);
  ff("testsrc2=size=320x240", "-frames:v", "1", "demo.png");
  story.shots = [{ image: "one" }, { image: "two" }];
  env.FAIL = "image";
  run(story, [], false);
  delete env.FAIL;
  run(story, [], false);
  assert.equal(calls().length, 1);
  assert.equal(existsSync(join(dir, "film.mp4")), false);
});

test("dynamic shot sends the frame and ratio, resumes a paid task by ID; failed stitch never delivers one clip", t => {
  const { story, dir, run, calls, ff, env } = local(t);
  ff("testsrc2=size=320x240", "-frames:v", "1", "demo.png");
  ff("color=c=red:s=320x180:r=30:d=5", "-c:v", "libx264", "demo.mp4");
  Object.assign(story, { mode: "video", ratio: "16:9", shots: [{ image: "one" }, { image: "two" }] });
  env.FAIL = "video";
  run(story, [], false);
  delete env.FAIL;
  const req = calls().at(-1);
  assert.ok(req.includes("--image") && req[req.indexOf("--ratio") + 1] === "16:9");
  writeFileSync(join(dir, "gen-stitch.mjs"), 'console.log(JSON.stringify({ok:false,error:"stitch failed"})); process.exit(1);');
  run(story, [], false);
  assert.deepEqual(calls()[3].slice(0, 3), ["video", "--task-id", "task-demo"]);
  assert.equal(existsSync(join(dir, "film.mp4")), false);
  copyFileSync(join(src, "gen-stitch.mjs"), join(dir, "gen-stitch.mjs"));
  assert.equal(run(story).clips, 2);
  assert.equal(calls().length, 5);
});
