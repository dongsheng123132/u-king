#!/usr/bin/env node
/**
 * 发布后只读检查所有 Mac 下载源的 version.json 与 U-King-Mac.zip。
 * 每路核对：清单版本 == 预期版本、ZIP 内 U-King.app/Contents/Info.plist
 * 的 CFBundleShortVersionString == 预期版本、清单给了 mac_sha256 时 ZIP
 * 的 SHA-256 与它一致（没给跳过该项）；最后再核对所有 ZIP 哈希彼此一致。
 * 只用 Node + 系统 curl/unzip/plutil；仅抽 Info.plist 读版本，不运行下载内容；
 * 临时目录 finally 清理，不写用户状态。
 * 用法: node scripts/check-public-mac-downloads.mjs [预期版本] [--timeout <秒>]
 *       不给预期版本时取本机 package.json 的 version。
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

function macSources(root) {
  // 沿用自升级的下载清单，避免检查脚本长期遗漏某一条线路。
  const rust = readFileSync(join(root, "src-tauri/src/installer.rs"), "utf8");
  function urls(id) {
    const section = rust.split(`const ${id}:`)[1]?.split("];")[0];
    const lines = (section ?? "").split("\n").slice(1).map(s => s.trim()).filter(s => s && !s.startsWith("//"));
    const values = lines.map(line => line.match(/^"(https:\/\/[^"\s]+)",?$/)?.[1]);
    if (!values.length || values.some(v => !v)) throw new Error(`无法完整读取 installer.rs 中的 ${id}`);
    return values.map(s => new URL(s));
  }
  const manifests = new Map(urls("VERSION_URLS").map(url => [url.host, url.href]));
  const zips = urls("SELF_MAC_ZIP_URLS");
  const hosts = new Set(zips.map(url => url.host));
  if (hosts.size !== zips.length || [...manifests.keys()].some(host => !hosts.has(host))) {
    throw new Error("Mac 下载源有重复，或有版本清单缺少对应的 ZIP");
  }
  // OSS 仅作为下载主源，发布清单和 ZIP 在同一目录。
  return zips.map(url => [url.host, manifests.get(url.host) ?? new URL("version.json", url).href, url.href]);
}
const USAGE = "用法: node scripts/check-public-mac-downloads.mjs [预期版本] [--timeout <秒>]";

function parseArgs(argv) {
  let expected = null, timeoutSec = 180;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") { console.log(USAGE); process.exit(0); }
    if (a === "--timeout") {
      const v = Number(argv[++i]);
      if (!Number.isFinite(v) || v <= 0) throw new Error(`--timeout 需要正数秒数，收到: ${argv[i] ?? ""}`);
      timeoutSec = v;
    } else if (a.startsWith("--timeout=")) {
      const v = Number(a.slice("--timeout=".length));
      if (!Number.isFinite(v) || v <= 0) throw new Error(`--timeout 需要正数秒数: ${a}`);
      timeoutSec = v;
    } else if (a.startsWith("-")) throw new Error(`未知参数 ${a}\n${USAGE}`);
    else if (expected === null) expected = a;
    else throw new Error(`多余参数 ${a}\n${USAGE}`);
  }
  return { expected, timeoutSec };
}

function run(file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { encoding: "buffer", maxBuffer: 16 * 1024 * 1024, timeout: (opts.timeoutSec ?? 60) * 1000 }, (err, stdout, stderr) => {
      if (err) {
        err.tool = file; err.stderr = stderr;
        reject(err);
      } else resolve(stdout);
    });
  });
}
const txt = (b) => Buffer.isBuffer(b) ? b.toString("utf8") : String(b);
function curlHint(err) {
  const code = err.code;
  const tail = txt(err.stderr || "").trim().split("\n").filter(Boolean).pop() || "";
  const hints = { 6: "（DNS 解析失败，多半是网络不可达）", 7: "（连不上，多半是网络不可达）", 28: "（请求超时）", 22: "（HTTP 非 2xx）", 47: "（重定向过多）" };
  return `curl(${code}) ${tail} ${hints[code] || ""}`.trim();
}
function sha256File(path) {
  return new Promise((resolve, reject) => {
    const h = createHash("sha256");
    const s = createReadStream(path);
    s.on("data", (d) => h.update(d));
    s.on("error", reject);
    s.on("end", () => resolve(h.digest("hex")));
  });
}
function manifestMacHash(m) {
  const v = m.mac_sha256 ?? m.mac_zip_sha256 ?? m.macZipSha256 ?? m.mac_zip?.sha256 ?? null;
  if (v === null) return null;
  if (typeof v !== "string" || !/^[0-9a-f]{64}$/i.test(v.trim())) throw new Error("清单 mac_sha256 格式不对");
  return v.trim().toLowerCase();
}

let tmp = null;
try {
  const { expected: argExpected, timeoutSec } = parseArgs(process.argv.slice(2));
  if (process.platform !== "darwin") throw new Error(`此检查需要在 macOS 上运行（当前 ${process.platform}，无 plutil）`);
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const sources = macSources(root);
  const expected = argExpected || JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
  if (!/^\d+\.\d+\.\d+(?:[-+].*)?$/.test(expected)) throw new Error(`预期版本不像版本号: ${expected}`);
  for (const tool of ["curl", "unzip", "plutil"]) {
    try { await run(tool, tool === "plutil" ? ["-help"] : ["--version"], { timeoutSec: 10 }); }
    catch (e) { if (e.code === "ENOENT") throw new Error(`找不到系统工具 ${tool}`); /* plutil --help 非零退出属正常 */ }
  }

  tmp = mkdtempSync(join(tmpdir(), "uking-mac-check-"));
  const manifestTimeout = Math.min(timeoutSec, 30);
  console.log(`预期版本: ${expected}`);
  const results = [];
  let failed = false;

  const curl = ["-q", "-fsSL", "--proto", "=https", "--connect-timeout", "10"];
  for (const [name, manifestUrl, zipUrl] of sources) {
    const problems = [];
    let manifestVersion = "-", plistVersion = "-", manifestHash = "(清单未给)", zipHash = "-";
    try {
      const body = txt(await run("curl", [...curl, "--max-filesize", "1048576", "-m", String(manifestTimeout), manifestUrl], { timeoutSec: manifestTimeout + 5 }));
      let m;
      try { m = JSON.parse(body); } catch { throw new Error(`version.json 不是合法 JSON: ${manifestUrl}`); }
      manifestVersion = typeof m.version === "string" ? m.version : "-";
      if (manifestVersion !== expected) problems.push(`清单版本 ${manifestVersion} != 预期 ${expected}`);
      manifestHash = manifestMacHash(m) || "(清单未给)";

      const zipPath = join(tmp, `${name}.zip`);
      await run("curl", [...curl, "--max-filesize", "268435456", "--speed-limit", "8192", "--speed-time", "25",
        "--retry", "1", "--retry-max-time", String(timeoutSec), "-m", String(timeoutSec), "-o", zipPath, zipUrl], { timeoutSec: timeoutSec + 10 });
      zipHash = await sha256File(zipPath);
      if (manifestHash !== "(清单未给)" && zipHash !== manifestHash)
        problems.push(`ZIP SHA-256 与清单 mac_sha256 不一致（清单 ${manifestHash}）`);

      const listing = txt(await run("unzip", ["-Z1", zipPath], { timeoutSec: 60 }));
      const entry = "U-King.app/Contents/Info.plist";
      if (listing.split(/\r?\n/).filter(s => s === entry).length !== 1) throw new Error(`ZIP 顶层应用必须恰好有一个 ${entry}`);
      const plistPath = join(tmp, `${name}.Info.plist`);
      writeFileSync(plistPath, await run("unzip", ["-p", zipPath, entry], { timeoutSec: 60 }));
      plistVersion = txt(await run("plutil", ["-extract", "CFBundleShortVersionString", "raw", "-o", "-", plistPath], { timeoutSec: 15 })).trim() || "-";
      if (plistVersion !== expected) problems.push(`Info.plist 版本 ${plistVersion} != 预期 ${expected}`);
    } catch (e) {
      problems.push(e.tool === "curl" && typeof e.code === "number" ? curlHint(e) : (e.message || String(e)).split("\n")[0]);
    }
    if (problems.length) failed = true;
    results.push({ name, zipHash, problems });
    console.log(`${problems.length ? "FAIL" : "OK  "} ${name}: 清单=${manifestVersion} plist=${plistVersion} zipSha256=${zipHash} 清单mac_sha256=${manifestHash}`);
    for (const p of problems) console.log(`     - ${p}`);
  }

  const hashes = results.map((r) => r.zipHash).filter((h) => h !== "-");
  if (hashes.length === sources.length && new Set(hashes).size !== 1) {
    failed = true;
    console.log(`FAIL 各源 ZIP SHA-256 不一致: ${results.map((r) => `${r.name}=${r.zipHash}`).join(" ")}`);
  }
  console.log(failed ? `\n❌ 检查未通过（预期版本 ${expected}）` : `\n✅ 全部 ${sources.length} 个公开源通过（版本 ${expected}）`);
  process.exitCode = failed ? 1 : 0;
} catch (e) {
  console.error(`❌ ${String(e.message || e)}`);
  process.exitCode = 1;
} finally {
  if (tmp) { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* 清理失败不掩盖结果 */ } }
}
