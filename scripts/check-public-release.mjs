#!/usr/bin/env node
// 只读检查装机清单和虾盘云模型目录。提供 release-uking 的 manifest 时，
// 再比对每条更新线路的 version.json、Windows 主程序及覆盖安装包，不执行下载内容。
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { rustUrls } from "./lib/public-sources.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const run = promisify(execFile);
const hash = buf => createHash("sha256").update(buf).digest("hex");
const digest = s => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const windows = ["U-King.exe", "U-King-Setup.exe"];

export async function checks(manifest) {
  const installer = id => rustUrls(root, "installer.rs", id);
  const targets = [];
  for (const [name, urls, key] of [
    ["install-windows.json", installer("SKILL_URLS"), "installSkill"],
    ["xiapan-models.json", rustUrls(root, "model_catalog.rs", "CATALOG_URLS"), "modelCatalog"],
  ]) {
    const bytes = await readFile(join(root, "website/skills", name));
    const expected = { bytes: bytes.length, sha256: hash(bytes), version: JSON.parse(bytes).version };
    const frozen = manifest?.[key];
    if (frozen && (frozen.sha256 !== expected.sha256 || frozen.bytes !== expected.bytes ||
        (key === "modelCatalog" && frozen.version !== expected.version))) {
      throw new Error(name + " 和发布清单不一致，请在构建该版本的源码上核对");
    }
    for (const url of urls) targets.push({ url: url.href, ...expected });
  }
  if (manifest === undefined) return targets;
  const { version, websiteVersionSha256, artifacts } = manifest ?? {};
  if (manifest?.schemaVersion !== 1 || typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)
      || !digest(websiteVersionSha256) || !Array.isArray(artifacts)) throw new Error("发布清单格式错误");
  const binaries = windows.map(name => {
    const matches = artifacts.filter(a => a?.name === name);
    const a = matches[0];
    if (matches.length !== 1 || !digest(a.sha256) || !Number.isSafeInteger(a.bytes) || a.bytes <= 0
        || a.fileVersion !== version) throw new Error("发布清单的文件名、哈希、大小或版本有误 " + name);
    return { name, bytes: a.bytes, sha256: a.sha256 };
  });
  const dirs = new Map();
  for (const [index, id] of ["SELF_EXE_URLS", "SETUP_URLS"].entries()) {
    for (const url of installer(id)) {
      const dir = new URL(".", url).href;
      if (url.href !== dir + windows[index]) throw new Error(id + " 与发布文件名不一致");
      if (dirs.has(url.host) && dirs.get(url.host) !== dir) throw new Error("同一站点的 Windows 下载目录不一致");
      dirs.set(url.host, dir);
    }
  }
  const versions = new Map(installer("VERSION_URLS").map(u => [u.host, u.href]));
  if (manifest.macInstaller !== undefined) {
    const script = await readFile(join(root, "website/install-mac.sh"));
    if (hash(script) !== manifest.macInstaller?.sha256 || script.length !== manifest.macInstaller?.bytes) {
      throw new Error("Mac 安装脚本与发布快照不一致");
    }
    for (const base of versions.values()) {
      targets.push({ url: new URL("install-mac.sh", base).href, bytes: script.length, sha256: hash(script) });
    }
  }
  for (const host of versions.keys()) if (!dirs.has(host)) throw new Error(host + " 缺少 Windows 下载源");
  for (const [host, dir] of dirs) {
    targets.push({ url: versions.get(host) ?? new URL("version.json", dir).href, sha256: websiteVersionSha256, version });
  }
  // 先跨站点核对主程序，再核对安装包，避免同一条慢线路同时下载两个大文件。
  for (const b of binaries) {
    for (const dir of dirs.values()) targets.push({ url: new URL(b.name, dir).href, bytes: b.bytes, sha256: b.sha256 });
  }
  return targets;
}

async function download(url) {
  const dir = await mkdtemp(join(tmpdir(), "uking-check-"));
  try {
    const file = join(dir, "payload");
    const binary = url.endsWith(".exe");
    const limit = (binary ? 64 : 2) * 1024 * 1024;
    // 与 installer.rs 的便携版和覆盖安装下载时限一致。
    const timeout = url.endsWith("/U-King-Setup.exe") ? 300 : binary ? 180 : 20;
    const { stdout } = await run("curl", ["-q", "-sSL", "--proto", "=https", "--proto-redir", "=https",
      "--connect-timeout", "8", "-m", String(timeout), "--max-filesize", String(limit),
      "-o", file, "-w", "%{http_code}", url], { timeout: 1000 * (timeout + 3), windowsHide: true })
      .catch(e => {
        if (e.killed || e.code === 28) throw new Error("下载超时，整次请求上限 " + timeout + " 秒");
        throw new Error("curl " + e.code);
      });
    if (stdout !== "200") throw new Error("HTTP " + stdout);
    if ((await stat(file)).size > limit) throw new Error("文件超过检查上限");
    return await readFile(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function verify(targets, read = download) {
  async function one({ url, version, bytes, sha256 }) {
    const row = { url, ok: false };
    const started = performance.now();
    try {
      const body = await read(url);
      row.bytes = body.length;
      row.sha256 = hash(body);
      if (version !== undefined) {
        let actual;
        try { actual = JSON.parse(body).version; } catch { throw new Error("没有返回有效的 JSON 清单"); }
        if (typeof actual === "number" || (typeof actual === "string" && /^\d+[.\d]*$/.test(actual))) row.version = actual;
        if (actual !== version) throw new Error("清单版本不符，预期 " + version);
      }
      if (bytes !== undefined && bytes !== row.bytes) throw new Error("长度不符，预期 " + bytes);
      if (sha256 !== row.sha256) throw new Error("SHA-256 不符");
      row.ok = true;
    } catch (e) { row.error = e.message; }
    row.elapsedMs = Math.round(performance.now() - started);
    return row;
  }
  // 每次至多两个下载，控制慢镜像重试时间和读取安装包的内存占用。
  const rows = [];
  for (let i = 0; i < targets.length; i += 2) {
    rows.push(...await Promise.all(targets.slice(i, i + 2).map(one)));
  }
  return { ok: rows.length > 0 && rows.every(r => r.ok), rows };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const { values } = parseArgs({ options: { manifest: { type: "string" } } });
    const manifest = values.manifest === undefined ? undefined : JSON.parse(await readFile(values.manifest, "utf8"));
    const report = await verify(await checks(manifest));
    console.log(JSON.stringify({ ...report, scope: manifest ? "hot-files-and-windows" : "hot-files" }, null, 2));
    if (!report.ok) process.exitCode = 1;
  } catch (e) {
    console.log(JSON.stringify({ ok: false, error: e.message }));
    process.exitCode = 2;
  }
}
