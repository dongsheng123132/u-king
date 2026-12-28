// Run with a full local FFmpeg on PATH. Only the three offline fixtures below can be invoked.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { scriptShots } from "../src-tauri/skills/aigc/scripts/reel-cast.mjs";
import { camera, captions, comicAss, weather, measureSpeech } from "../src-tauri/skills/aigc/scripts/reel-finish.mjs";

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
  for (const name of ["gen-reel", "gen-stitch", "reel-cast", "reel-finish", "reel-assets", "xiapan-files", "xiapan-api", "xiapan-http"]) {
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
  run({ ...story, voice:"unknown" }, [], false);
  run(story, ["--voice=unknown"], false);
  run({ ...story, characters:{A:{voice:"bad"}} }, [], false);
  run({ ...story, characters:{A:{voice:"LittleGirl"}} }, ["--dry-run"]);
  run({ ...story, speech_model: "unlisted" }, ["--dry-run"], false);
  run({ ...story, ambience: "on" }, ["--dry-run"], false);
  const plan = run(story, ["--dry-run"]);
  assert.equal(plan.speech_model, "minimax-speech-2.8-turbo");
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
  assert.equal(calls()[0].includes("--model"), false);
  story.speech_model = "minimax-speech-2.8-turbo";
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

test("camera direction, pause alignment, speech headroom and dry scenes", () => {
  assert.match(camera(480,854,150,0), /1\+0\.105.*cos/);
  assert.match(camera(480,854,150,1), /0\.20\+0\.56/);
  assert.match(camera(480,854,150,0,"拉远"), /1\.12-0\.115/);
  assert.deepEqual(weather({ image: "小猫在雨夜跑过桥" }), { rain:true, steps:true });
  for (const image of ["无雨的晴天", "流星雨中奔跑", "雨后见彩虹", "running on a dry day"])
    assert.deepEqual(weather({ image }), { rain:false, steps:false });
  const { gain, pauses } = measureSpeech("silence_start: 1.74\nsilence_end: 2.1\nI: -28.0 LUFS\nPeak: -5.5 dBFS");
  assert.equal(gain, "3.00");
  const cues = captions({ text:"桥那头，小狗撑着伞，等它一起回家。", start:10, dur:4, pauses });
  assert.deepEqual(cues.map(c => c.text), ["桥那头，小狗撑着伞","等它一起回家"]);
  assert.equal(cues[0].end, 11.92);
  assert.equal(cues[1].start, cues[0].end);
  assert.equal(cues[1].end, 14);
  assert.match(comicAss(cues, true), /2\.2,1,2,30,30,152/);
});

test("HD reaches TTS, subtitles follow the actual pause, rain and fade are rendered locally", t => {
  const { story, run, calls, ff, dir, env } = local(t);
  ff("testsrc2=size=384x640", "-frames:v", "1", "demo.png");
  ff("sine=frequency=440:duration=3:sample_rate=32000", "-af",
    "volume='if(between(t,1.1,1.5),0,0.45)':eval=frame", "-b:a", "96k", "demo.mp3");
  story.shots = [{ image:"雨夜的石桥，猫跑过桥", lines:[{speaker:"A", text:"小猫在雨里捡到一封信，上面只有一个爪印。"}] }];
  const hd = "minimax-speech-2.8-hd";
  const wet = run(story, ["--speech-model", hd, "--keep"]);
  assert.deepEqual([wet.speech_model, wet.subtitles, wet.caption_count, wet.rain_shots], [hd, 1, 2, 1]);
  assert.equal(calls()[0][calls()[0].indexOf("--model") + 1], hd);
  const render = readdirSync(join(dir,"session")).find(s => s.startsWith(".render-"));
  const ass = readFileSync(join(dir,"session",render,"lines.ass"), "utf8");
  assert.match(ass, /Dialogue: 0,0:00:00\.00,0:00:01\.3\d/);
  function sample(file, at, args) {
    const result = spawnSync("ffmpeg", ["-v","error","-ss",String(at),"-i",file,...args,"-"],
      {cwd:dir, env, timeout:10000});
    assert.equal(result.status, 0, result.stderr.toString());
    assert.ok(result.stdout.length > 0);
    return result.stdout;
  }
  const tail = file => sample(file,3.6,["-t","0.5","-ar","8000","-ac","1","-f","s16le"]);
  assert.ok(tail(wet.file).some(x => x !== 0));
  const pixel = at => sample(wet.file,at,["-an","-frames:v","1","-vf","scale=1:1","-pix_fmt","gray","-f","rawvideo"])[0];
  assert.ok(pixel(4.93) < pixel(4.5) * 0.4);
  const dry = run({ ...story, speech_model: hd, ambience:"off" });
  assert.equal(dry.rain_shots, 0);
  assert.ok(tail(dry.file).every(x => x === 0));
  assert.deepEqual(calls().map(c => c[0]), ["tts", "image"]);
});

test("short narration sentences stay distinct with stereo ambience and an intact video", t => {
  const { story, run, ff, probe } = local(t);
  ff("testsrc2=size=320x240", "-frames:v", "1", "demo.png");
  ff("sine=frequency=440:duration=2:sample_rate=32000", "-b:a", "96k", "demo.mp3");
  const result = run({ ...story, shots: [{ image:"雨夜" }], narration:"快！回家。" });
  assert.deepEqual([result.subtitles, result.caption_count, result.rain_shots], [2, 2, 1]);
  const [video, audio] = probe(result.file);
  assert.ok(Math.abs(Number(video.duration) - 5) < 0.15);
  assert.ok(Math.abs(Number(audio.duration) - 5) < 0.15);
  assert.equal(audio.channels, 2);
});

test("overlong narration blocks image orders and delivery", t => {
  const { story, run, ff, calls, dir } = local(t);
  ff("sine=frequency=440:duration=6:sample_rate=32000", "-b:a", "96k", "demo.mp3");
  const result = run({ ...story, shots:[{ image:"晴天" }], narration:"太长了。" }, [], false);
  assert.match(result.error, /旁白过长/);
  assert.deepEqual(calls().map(c => c[0]), ["tts"]);
  assert.equal(existsSync(join(dir,"film.mp4")), false);
});

test("auto-casting respects named speakers, never reads labels, and reuses a line across shots", t => {
  const { story, run, calls, ff, dir } = local(t);
  ff("testsrc2=size=320x240", "-frames:v", "1", "demo.png");
  ff("sine=frequency=320:duration=1:sample_rate=32000", "-b:a", "96k", "demo.mp3");
  const board = { ...story, voice:"Gentleman", characters:{ 小猫:{}, 小狗:{} }, shots:[
    { image:"窗外", lines:[{text:"故事开始。"}, {speaker:"小猫",text:"是你写的？"}] },
    { image:"屋里", lines:[{speaker:"小猫",text:"是你写的？"}, {speaker:"小狗",text:"嗯，想和你一起回家。"}] },
  ] };
  const result = run(board, ["--keep"]);
  assert.equal(result.shots,2);
  assert.equal(result.subtitles,4);
  assert.equal(result.caption_count,4);
  assert.deepEqual(calls().filter(a=>a[0]==="tts").map(a=>[a[2],a[4]]),[
    ["故事开始。","Gentleman"],["是你写的？","LittleGirl"],["嗯，想和你一起回家。","Marcus"]
  ]);
  const render = readdirSync(join(dir,"session")).find(s => s.startsWith(".render-"));
  const ass = readFileSync(join(dir,"session",render,"lines.ass"), "utf8");
  assert.match(ass,/小狗：嗯，想和你一起回家/);
  assert.doesNotMatch(ass,/旁白：/);
});

test("voice hints are scoped to a whole script, narrator-only requests retain their original cache keys", () => {
  const speech = "露台 | 旁白：天亮了。 | 小猫：走吗？\n巷口｜小狗: 好！｜小猫（灵动童声）：来吧。";
  const board = scriptShots(speech, "Gentleman");
  assert.deepEqual(board.characters, {旁白:{voice:"Gentleman"},小猫:{voice:"LittleGirl"},小狗:{voice:"Marcus"}});
  assert.deepEqual(board.shots[1].lines, [{speaker:"小狗",text:"好！"},{speaker:"小猫",text:"来吧。"}]);
  assert.deepEqual(scriptShots("夜 | 灯亮了。", "Cherry"), {
    shots:[{image:"夜",lines:[{speaker:"A",text:"灯亮了。"}]}],characters:{A:{voice:"Cherry"}}
  });
  const roles = scriptShots("车站 | 甲：一 | 乙：二 | 丙：三 | 丁：四\n船 | 戊：五 | 甲：六","Marcus");
  assert.equal(new Set(Object.values(roles.characters).map(c=>c.voice)).size,4);
  assert.equal(roles.shots[1].lines[1].speaker,"甲");
  for (const text of ["家 | 兔子：", "车站 | 哥哥：--key", "桥 | 小猫：好 | 小狗（不明）：走", "家 | 甲（童声）：嗯 | 甲（女声）：好","河边 | a | b | c | d | e"])
    assert.throws(()=>scriptShots(text,"Gentleman"),e=>e.invalid);
});
