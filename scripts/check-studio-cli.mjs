// End-to-end: debug host -> bundled skill -> isolated curl fixture -> real FFmpeg.
// Never submit jobs on platforms where curl is forced to a system path.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const win = process.platform === "win32";
const exe = resolve(process.env.UKING_PARITY_EXE || "src-tauri/target/debug/u-king-mini" + (win ? ".exe" : ""));
const text = "雨夜的街道 | 雨落下来。\n橘猫进门 | 猫回家了。";

test("preview, approval, failed delivery, replay and complete voiced comic via desktop actions", t => {
  const home = mkdtempSync(join(tmpdir(), "studio test "));
  t.after(() => rmSync(home, { force: true, recursive: true }));
  const env = { HOME: home, USERPROFILE: home, UKING_TEST_HOME: home, TMPDIR: home, TEMP: home, TMP: home,
    UKING_DISABLE_AUTO_REPORT: "1", PATH: home, XIAPAN_API_KEY: "demo-external" };
  if (win) Object.assign(env, { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH });
  const run = (id, input, pay = false, code) => {
    writeFileSync(join(home,"request.json"), JSON.stringify(input));
    const r = spawnSync(exe, ["action", "run", "runtime.creator." + id, "--no-input", "--json",
      "--input-file", join(home,"request.json"), ...(pay ? ["--yes"] : [])], { cwd: home, env, timeout: 60000, encoding: "utf8" });
    assert.ifError(r.error);
    assert.doesNotMatch(r.stdout + r.stderr, /demo-wallet|demo-external/);
    const result = JSON.parse(r.stdout || r.stderr.trim().split("\n").at(-1));
    assert.equal(result.ok, !code, JSON.stringify(result));
    assert.equal(r.status === 0, !code);
    if (code && code !== true) assert.equal(result.error.code, code);
    return result.data;
  };
  for (const id of ["tts.submit", "reel.submit", "reel.script"])
    run(id, { text, confirm: true }, false, "confirmation_required");
  if (win) return;
  symlinkSync(process.execPath, join(home, "node"));
  for (const tool of ["ffmpeg","ffprobe"]) {
    const path = process.env.PATH.split(":").map(dir => join(dir, tool)).find(p => existsSync(p));
    assert.ok(path);
    symlinkSync(path,join(home,tool));
  }
  const log = join(home, "calls");
  const calls = () => existsSync(log) ? readFileSync(log,"utf8").trim().split("\n") : [];
  writeFileSync(join(home, "package.json"), '{"type":"commonjs"}');
  writeFileSync(join(home,"curl"), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2), home = process.env.HOME;
if (args[0] === '--version') process.exit(0);
const url = new URL(args.at(-1));
if (!fs.readFileSync(0,'utf8').includes('Bearer demo-wallet') || args.some(a=>a.includes('demo-wallet'))) process.exit(1);
if (url.hostname !== 'api.u-claw.org.cn') process.exit(1);
fs.appendFileSync(home+'/calls',url.pathname+'\\n');
const body = JSON.parse(fs.readFileSync(args[args.indexOf('--data')+1].slice(1),'utf8'));
if (url.pathname === '/v1/audio/speech') {
  fs.appendFileSync(home+'/models',body.model+'\\n');
  if (body.input === 'timeout') process.exit(28);
  const lines = new Map([['雨停了。','Chinese (Mandarin)_Gentleman'],['是你写的？','lovely_girl'],['嗯，想和你一起回家。','male-qn-qingse']]);
  if (body.voice !== (lines.get(body.input) || 'male-qn-qingse')) process.exit(1);
  fs.copyFileSync(home+'/line.mp3',args[args.indexOf('-o')+1]);
  process.stdout.write('200\\naudio/mpeg');
} else if (url.pathname === '/v1/images/generations') {
  process.stdout.write(JSON.stringify({data:[{b64_json:fs.readFileSync(home+'/frame.png').toString('base64')}]})+'\\n200');
} else if (url.pathname === '/v1/chat/completions') {
  if (!body.messages[0].content.includes("灵动童声")) process.exit(1);
  process.stdout.write(JSON.stringify({choices:[{message:{content:'街灯 | 雨停了。 | 阿禾（灵动童声）：是你写的？ | 小狗：嗯，想和你一起回家。'}}]})+'\\n200');
} else process.exit(1);
`, { mode:0o700 });
  const voice = { kind:"tts", text:"你好", voice:"Marcus" };
  const comic = { kind:"reel", text, voice:"Marcus" };
  const hd = "minimax-speech-2.8-hd";
  const voiceHD = { ...voice, speech_model:hd };
  const comicHD = { ...comic, speech_model:hd };
  for (const id of ["Gentleman","LittleGirl"]) {
    assert.equal(run("plan",{...voice,voice:id}).voice,id);
    assert.equal(run("plan",{...comic,voice:id}).voice,id);
  }
  run("plan",{...voice,voice:"unknown"},false,"invalid_input");
  assert.deepEqual(run("plan",voice).estimate_cny,[0.0008,0.0008]);
  assert.deepEqual(run("plan",voiceHD).estimate_cny,[0.0014,0.0014]);
  assert.equal(run("plan",voice).billable_chars,4);
  assert.equal(run("plan",comicHD).speech_model,hd);
  assert.equal(run("plan",comicHD).rain_shots,1);
  assert.equal(run("plan",{...comicHD,ambience:"off"}).rain_shots,0);
  for (const bad of [{...voice,speech_model:"premium"}, {...comic,ambience:"unknown"}, {...voice,ambience:"off"}])
    run("plan",bad,false,"invalid_input");
  assert.equal(run("plan",comic).video_count,0);
  assert.equal(run("plan",{...comic,mode:"video"}).video_count,2);
  run("reel.submit",voice,true,"invalid_input");
  run("plan",{ kind:"reel",text:"a||b" },false,"invalid_input");
  assert.deepEqual(calls(),[]);
  mkdirSync(join(home,".uking"), {recursive:true});
  writeFileSync(join(home,".uking/device.json"), JSON.stringify({key:"demo-wallet"}));
  const fixture = (...args) => {
    const r = spawnSync("ffmpeg",["-v","error","-f","lavfi","-i", ...args],{ cwd:home,env,timeout:10000 });
    assert.equal(r.status,0,String(r.stderr));
  };
  fixture("anullsrc=r=44100:cl=mono","-t","1","line.mp3");
  fixture("testsrc=s=450x800","-frames:v","1","frame.png");
  const scene = run("reel.script",{text:"demo"},true).text;
  assert.match(scene,/街灯/);
  const audio = run("tts.submit",voice,true);
  assert.equal(run("tts.submit",voice,true).file,audio.file);
  assert.deepEqual(run("recent",{kind:"tts"}).items.map(item=>item.file),[audio.file]);
  assert.deepEqual(run("recent",{kind:"reel"}).items,[]);
  for (let i=0;i<2;i++) run("tts.submit",{ ...voice,text:"timeout" },true,true);
  assert.equal(calls().length,3);
  const film = run("reel.submit",comic,true);
  assert.equal(film.duration,10);
  assert.deepEqual(run("recent",{kind:"reel"}).items.map(item=>item.file),[film.file]);
  assert.equal(film.subtitles,2);
  assert.equal(run("reel.submit",comic,true).reused,true);
  assert.equal(calls().length,7);
  assert.equal(calls().filter(x => x === "/v1/images/generations").length,2);
  assert.ok(!calls().some(x => x.includes("video")));
  const second = run("tts.submit",voiceHD,true);
  assert.notEqual(audio.file,second.file);
  assert.equal(run("tts.submit",voiceHD,true).reused,true);
  const upgraded = run("reel.submit",comicHD,true);
  assert.notEqual(upgraded.file,film.file);
  assert.equal(upgraded.caption_count,2);
  assert.equal(run("reel.submit",comicHD,true).reused,true);
  assert.deepEqual(calls().slice(7), Array(3).fill("/v1/audio/speech"));
  assert.deepEqual(readFileSync(join(home,"models"),"utf8").trim().split("\n").slice(-3),[hd,hd,hd]);
  const dialogue = {kind:"reel",text:scene,voice:"Gentleman"};
  const preview = run("plan",dialogue);
  assert.deepEqual(preview.cast,[{name:"旁白",voice:"Gentleman"},{name:"阿禾",voice:"LittleGirl"},{name:"小狗",voice:"Marcus"}]);
  assert.equal(preview.billable_chars,34);
  assert.equal(preview.image_count,1);
  assert.deepEqual(preview.estimate_cny,[0.0368,0.0368]);
  run("reel.submit",{...dialogue,text:"伞 | 阿禾（未知）：你好"},true,"invalid_input");
  assert.equal(calls().length,10);
  const acted = run("reel.submit",dialogue,true);
  assert.equal(acted.shots,1);
  assert.equal(acted.subtitles,3);
  assert.deepEqual(acted.cast,preview.cast);
  assert.equal(run("reel.submit",dialogue,true).reused,true);
  assert.equal(calls().length,14);
});
