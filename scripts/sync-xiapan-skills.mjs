// One portable source. Deploy only the required modules to a separate plugin checkout.
// Read-only by default. Example: node scripts/sync-xiapan-skills.mjs --studio <dir> --dsh <dir> --media <dir> [--write]
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  studio: { type: "string" }, dsh: { type: "string" }, media: { type: "string" }, write: { type: "boolean" },
} });
if (!values.studio && !values.dsh && !values.media) throw new Error("请提供 --studio、--dsh 或 --media 的本地仓库路径。");
const source = fileURLToPath(new URL("../src-tauri/skills/aigc/scripts", import.meta.url));
const shared = ["music-job", "xiapan-api", "xiapan-files"];
const cli = [...shared, "gen-image", "gen-video", "gen-tts", "gen-asr", "gen-batch", "gen-bgm", "gen-music", "list-models", "music-cli", "xiapan-http"];
// Wallet implementations belong to the plugin checkout. Compare them only when both targets are supplied.
if (values.studio && values.dsh) cli.push("wallet");
const changes = [];
const targets = [
  ["studio", "scripts", cli, "scripts/studio.mjs"],
  ["dsh", "lib", shared, "lib/music.mjs"],
  ["media", "lib", ["xiapan-api"], "lib/video-core.mjs"],
];
for (const [key, sub, files, marker] of targets) {
  if (!values[key]) continue;
  const root = resolve(values[key]);
  if (!existsSync(join(root, marker)) ||
      !lstatSync(join(root, sub)).isDirectory()) throw new Error("请检查目标仓库 " + key);
  for (const name of files) {
    const rel = sub + "/" + name + ".mjs", path = join(root, rel);
    const canonical = name === "wallet" ? join(resolve(values.dsh), "lib", "wallet.mjs") : join(source, name + ".mjs");
    const data = readFileSync(canonical);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) throw new Error("跳过非普通文件 " + rel);
    if (stat && data.equals(readFileSync(path))) continue;
    console.error(key + " 需要同步 " + rel);
    if (values.write && stat) {
      const dirty = execFileSync("git", ["status", "--porcelain", "--", rel], { cwd: root, timeout: 10000 });
      if (dirty.length) throw new Error("目标有本地改动，请先检查 " + rel);
    }
    changes.push({ path, data, mode: stat?.mode ?? 0o644 });
  }
}
if (!changes.length) console.log("共享脚本与目标文件一致。");
else if (!values.write) process.exitCode = 1;
else for (const { path, data, mode } of changes) {
  const tmp = path + ".sync-" + process.pid;
  writeFileSync(tmp, data, { mode, flag: "wx" });
  try { renameSync(tmp, path); } finally { rmSync(tmp, { force: true }); }
}
