#!/usr/bin/env node
// Exercise the actual CLI against a disposable home. No GUI, wallet or network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const exe = path.resolve(process.argv[2] || process.env.UKING_PARITY_EXE ||
  path.join(root, "src-tauri/target/debug", process.platform === "win32" ? "u-king-mini.exe" : "u-king-mini"));
assert(existsSync(exe), "Build U-King first, then pass the executable as the first argument");
const home = mkdtempSync(path.join(tmpdir(), "uking-skills-"));
const name = "uking-aigc";
const local = path.join(home, ".uking", "skills", name);
const pack = path.join(root, "src-tauri", "skills", "aigc");
const targets = [".claude/skills", ".codex/skills", ".agents/skills", ".openclaw/skills",
  ".hermes/skills/aigc", ".dsh/skills", ".gemini/config/skills"].map(dir => path.join(home, dir, name));
const env = {
  HOME: home, USERPROFILE: home, UKING_TEST_HOME: home, TMPDIR: home, TMP: home, TEMP: home,
  APPDATA: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: home, XDG_DATA_HOME: home,
  CODEX_HOME: path.join(home, "unused-codex"), HERMES_HOME: path.join(home, "unused-hermes"),
  DSH_HOME: path.join(home, "unused-dsh"), PATH: process.platform === "win32" ? "" : "/usr/bin:/bin",
  ...(process.platform === "win32" && { SystemRoot: process.env.SystemRoot }),
};
function run(command, args, expected = true) {
  const res = spawnSync(command, args, { cwd: home, env, encoding: "utf8", timeout: 20_000 });
  if (res.error) throw res.error;
  assert.equal(res.status === 0, expected, res.stderr + res.stdout);
  const json = JSON.parse(res.stdout.trim() || res.stderr.trim());
  assert.equal(json.ok, expected);
  return json;
}
function action(id, input, confirm, expected = true) {
  const args = ["action", "run", "runtime.skillpack." + id, "--json", "--no-input"];
  if (input) args.push("--input", JSON.stringify(input));
  if (confirm) args.push("--yes");
  const json = run(exe, args, expected);
  return expected ? json.data : json.error;
}
const inspect = () => action("inspect").packs.find(row => row.name === name);
try {
  writeFileSync(path.join(home, ".sandbox"), "");
  assert.equal(action("install", null, false, false).code, "confirmation_required");
  assert(!existsSync(local));
  const only = action("install", null, true);
  assert.equal(only.local_only, true);
  assert.deepEqual(only.installed, []);
  assert.equal(only.default_dir, local);
  assert.equal(inspect().installed, false);
  for (const dir of [".claude", ".codex", ".openclaw", ".pi", ".hermes", ".dsh", ".gemini/config"]) {
    mkdirSync(path.join(home, dir), { recursive: true });
  }
  const result = action("install", { name }, true);
  assert.equal(result.local_only, false);
  assert.deepEqual(result.installed.slice().sort(), [local, ...targets].sort());
  assert.deepEqual(result.tools.map(tool => tool.path).sort(), targets.slice().sort());
  assert.equal(inspect().dirs, targets.length);
  const files = readdirSync(pack, { recursive: true, withFileTypes: true })
    .filter(f => f.isFile() && !f.name.startsWith("."))
    .map(f => path.relative(pack, path.join(f.parentPath, f.name)));
  for (const dir of [local, ...targets]) {
    for (const rel of files) assert.ok(readFileSync(path.join(dir, rel)).equals(readFileSync(path.join(pack, rel))), rel);
    const script = path.join(dir, "scripts", "gen-music.mjs");
    assert.equal(run(process.execPath, [script, "--prompt", "demo", "--dry-run", "--json"]).dry_run, true);
  }
  // Check the published starter examples as argv, without invoking a shell.
  writeFileSync(path.join(home, "lyrics.txt"), "demo");
  writeFileSync(path.join(home, "recording.mp3"), "demo");
  const guide = readFileSync(path.join(local, "SKILL.md"), "utf8");
  const previews = guide.split("\n").filter(line => /^node scripts\/gen-.+ --dry-run --json$/.test(line));
  assert.equal(previews.length, 7);
  for (const line of previews) {
    const [, script, ...args] = line.match(/"[^"]*"|\S+/g);
    assert.match(script, /^scripts\/gen-(?:music|bgm|image|video|tts|asr)\.mjs$/);
    assert.equal(run(process.execPath, [path.join(local, script),
      ...args.map(arg => arg.replace(/^"|"$/g, ""))]).dry_run, true);
  }
  for (const doc of ["EXAMPLES.md", "MODELS.md"]) {
    assert.ok(guide.includes("](" + doc + ")") && existsSync(path.join(local, doc)));
  }
  const edited = path.join(home, ".dsh/skills", name, "SKILL.md");
  for (const label of ["user1", "user2"]) {
    writeFileSync(edited, label);
    const updated = action("install", null, true);
    assert.equal(updated.installed.length, targets.length);
    assert.deepEqual(readFileSync(edited), readFileSync(path.join(pack, "SKILL.md")));
  }
  assert.equal(action("uninstall", { name }, false, false).code, "confirmation_required");
  const removed = action("uninstall", { name }, true);
  assert.equal(removed.removed.length, targets.length);
  assert.equal(removed.backups.length, 1);
  const saved = removed.backups[0];
  assert.equal(path.dirname(saved), path.join(home, ".uking/skill-backups"));
  assert.equal(readFileSync(path.join(saved, "SKILL.md.uking-bak"), "utf8"), "user1");
  assert.equal(readFileSync(path.join(saved, "SKILL.md.uking-bak.2"), "utf8"), "user2");
  assert.equal(inspect().installed, false);
  assert.ok(targets.every(dir => !existsSync(dir)));
  assert.ok(existsSync(local));
  assert.deepEqual(action("uninstall", { name }, true).removed, []);
  console.log(`PASS confirmation, local-only, ${targets.length} installed tools, ${files.length} files per pack, ${previews.length} starter previews, sync, backups and uninstall`);
} finally {
  rmSync(home, { recursive: true, force: true });
}
