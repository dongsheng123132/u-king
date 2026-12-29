#!/usr/bin/env node
// Offline downgrade aid. Never modify the original files or repopulate a WebView.
import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve, relative, isAbsolute, sep } from "node:path";
import { createHash } from "node:crypto";

const [source, output] = process.argv.slice(2);
if (!source || !output) throw Error("Usage: node scripts/export-workbench-history.mjs <chats> <new-directory>");
const root = resolve(source), dest = resolve(output);
const rel = relative(root, dest);
if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep)) throw Error("Choose a location outside chats");
if (!(await lstat(root)).isDirectory()) throw Error("Invalid chat directory");
const manifest = [];
await mkdir(dest, { mode: 0o700 });
for (const sub of ["", "archived", "panels"]) {
  const dir = join(root, sub);
  const stat = await lstat(dir).catch(e => { if (e.code !== "ENOENT") throw e; });
  if (!stat) continue;
  if (!stat.isDirectory()) throw Error("Unexpected chat directory");
  if (sub) await mkdir(join(dest, sub), { mode: 0o700 });
  for (const entry of await readdir(dir, { withFileTypes:true })) {
    const name = entry.name;
    if (!/\.(jsonl|json|json\.legacy)$/.test(name)) continue;
    if (!entry.isFile()) throw Error("Unexpected chat file");
    const file = join(sub, name);
    const bytes = await readFile(join(root, file));
    const copy = join(dest, file);
    await writeFile(copy, bytes, { flag:"wx", mode:0o600 });
    if (!bytes.equals(await readFile(copy))) throw Error("Export verification failed");
    manifest.push({file, bytes:bytes.length, sha256:createHash("sha256").update(bytes).digest("hex")});
  }
}
await writeFile(join(dest,"export-index.json"), JSON.stringify(manifest,null,2), {flag:"wx", mode:0o600});
console.log(JSON.stringify({ok:true,files:manifest.length}));
