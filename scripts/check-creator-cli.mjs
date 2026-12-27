// Run against a local debug build. All home directories and wallet data are temporary.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const windows = process.platform === "win32";
const exe = resolve(process.env.UKING_PARITY_EXE || `src-tauri/target/debug/u-king-mini${windows ? ".exe" : ""}`);
const home = mkdtempSync(join(tmpdir(), "uking demo "));
const env = { HOME: home, USERPROFILE: home, UKING_TEST_HOME: home, UKING_DISABLE_AUTO_REPORT: "1",
  PATH: home, TMPDIR: home, TEMP: home, TMP: home, XIAPAN_API_KEY: "sk-demo-unrelated" };
if (windows) Object.assign(env, { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH });

function run(media, input, confirm = false, error) {
  const result = spawnSync(exe, ["action", "run", `runtime.creator.${media}.submit`, "--json", "--no-input",
    "--input", JSON.stringify(input), ...(confirm ? ["--yes"] : [])], { env, cwd: home, timeout: 18000, encoding: "utf8" });
  if (result.error) throw result.error;
  const raw = result.stdout || result.stderr.trim().split("\n").at(-1);
  assert.ok(!raw.includes("sk-demo"));
  const parsed = JSON.parse(raw);
  assert.equal(parsed.ok, !error, raw);
  assert.equal(result.status === 0, !error);
  if (error) assert.equal(parsed.error.code, error, raw);
  return parsed;
}

try {
  for (const media of ["music", "video"]) {
    run(media, { prompt: "demo", confirm: true }, false, "confirmation_required");
  }
  run("music", { task_id: "../invalid" }, true, "invalid_input");
  run("music", { task_id: "demo", prompt: "demo" }, true, "invalid_input");
  console.log("PASS CLI confirmation, invalid and mixed requests");
  // Windows forces the system curl executable. Only run a simulated delivery where
  // a dedicated PATH containing exactly two tools can replace all HTTP transport.
  if (!windows) {
    symlinkSync(process.execPath, join(home, "node"));
    // Keep the extensionless curl fixture in CommonJS even when TMPDIR is inside an ESM project.
    writeFileSync(join(home, "package.json"), JSON.stringify({ type: "commonjs" }));
    const wallet = join(home, ".uking");
    mkdirSync(wallet, { recursive: true });
    const log = join(home, "requests");
    writeFileSync(join(home, "curl"), `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const url = new URL(args.at(-1));
const auth = fs.readFileSync(0, 'utf8');
fs.appendFileSync(path.join(process.env.HOME, 'requests'), url.pathname + '\\n');
if (args.some(a => a.includes('sk-demo'))) process.exit(1);
if (url.hostname === 'cdn.example.com' && !auth && args.includes('-o')) {
  fs.writeFileSync(args[args.indexOf('-o') + 1], Buffer.concat([Buffer.from('ID3'), Buffer.alloc(2048)]));
  process.stdout.write('200\\naudio/mpeg');
} else if (auth.includes('Bearer sk-demo-wallet')) {
  const clips = [1,2].map(i => ({id:'demo'+i, status:'complete', audio_url:'https://cdn.example.com/'+i+'.mp3'}));
  if (url.pathname === '/suno/submit/music') {
    const body = JSON.parse(fs.readFileSync(args[args.indexOf('--data') + 1].slice(1), 'utf8'));
    if (body.gpt_description_prompt === 'demo uncertain') process.exit(28);
    process.stdout.write(JSON.stringify({code:'success', data:'demo-1'})+'\\n200');
  } else if (url.pathname === '/suno/fetch/demo-1') {
    process.stdout.write(JSON.stringify({code:'success',data:{data:clips}})+'\\n200');
  } else process.exit(1);
} else process.exit(1);
`, { mode: 0o700 });
    const missing = run("music", { task_id: "demo-1" }, true, "music_not_delivered");
    assert.match(missing.error.message, /task_id=demo-1/);
    writeFileSync(join(wallet, "device.json"), JSON.stringify({ key: "sk-demo-wallet" }));
    const job = { prompt: "夏天的海边" };
    let initialFiles;
    for (const request of [job, job, { task_id: "demo-1" }]) {
      const { data } = run("music", request, true);
      assert.equal(data.task_id, "demo-1");
      assert.equal(data.files.length, 2);
      for (const path of data.files) {
        assert.ok(path.startsWith(join(wallet, "music", "uking-music-")));
        assert.ok(statSync(path).size > 2000);
      }
      if (!initialFiles) initialFiles = data.files;
      else if (request === job) assert.deepEqual(data.files, initialFiles);
    }
    assert.equal(readFileSync(log, "utf8").split("\n").filter(p => p === "/suno/submit/music").length, 1);
    console.log("PASS missing wallet, two clips, repeat, retrieval and single simulated order");
    for (let i = 0; i < 2; i++) {
      const { error } = run("music", { prompt: "demo uncertain" }, true, "music_order_unknown");
      assert.equal(error.retriable, false);
      assert.match(error.hint, /勿自动重提/);
    }
    assert.equal(readFileSync(log, "utf8").split("\n").filter(p => p === "/suno/submit/music").length, 2);
    console.log("PASS ambiguous order blocks resubmission");
  }
} finally {
  assert.ok(home.startsWith(join(tmpdir(), "uking demo ")));
  rmSync(home, { recursive: true, force: true });
}
