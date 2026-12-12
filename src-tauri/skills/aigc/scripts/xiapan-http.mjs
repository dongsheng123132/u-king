import { apiError, mediaURL } from "./xiapan-api.mjs";
// Transport shared by the portable commands. Never put the wallet key in curl's argv.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export const BASE = "https://api.u-claw.org.cn";
export function resolveKey(args) {
  let key = args.key || process.env.XIAPAN_API_KEY;
  if (!key) {
    try { key = JSON.parse(readFileSync(join(homedir(), ".uking", "device.json"), "utf8")).key; } catch {}
  }
  if (typeof key !== "string" || !key.trim() || /[\x00-\x1f\x7f]/.test(key)) {
    throw Object.assign(new Error("找不到可用的虾盘云密钥，请在钱包中设置，或设置 XIAPAN_API_KEY。"), { exitCode: 2 });
  }
  return key.trim();
}

export function curlResult(url, key, args, timeout, maxBuffer = 16 * 1024 * 1024) {
  if (key && (typeof key !== "string" || /[\x00-\x1f\x7f]/.test(key))) throw new Error("请检查钱包密钥。");
  // curl config input is quoted and contains no literal newlines from caller input.
  const auth = key && new URL(url).origin === BASE ? `header = "Authorization: Bearer ${key.replace(/["\\]/g, "\\$&")}"\n` : "";
  const { XIAPAN_API_KEY, ...env } = process.env;
  return spawnSync("curl", ["-q", "-g", "-sS", "-m", String(Math.ceil(timeout / 1000)),
    "--proto", "=https", "--config", "-", ...args, url], {
    input: auth, env, timeout: timeout + 5000, maxBuffer, encoding: "utf8", windowsHide: true,
  });
}

function curl(url, key, args, timeout, maxBuffer) {
  const r = curlResult(url, key, args, timeout, maxBuffer);
  if (r.error || r.status !== 0) {
    const missing = r.error?.code === "ENOENT";
    throw Object.assign(new Error(missing ? "需要系统 curl，请安装后重试。" : `网络请求未完成（curl ${r.status ?? "超时"}）`),
      { notSent: missing || [5, 6, 7, 35].includes(r.status) });
  }
  return r.stdout;
}

export function requestJson(path, key, body = null, timeout = 40000) {
  const args = [];
  let dir;
  try {
    if (body) {
      dir = mkdtempSync(join(tmpdir(), "xiapan-music-"));
      const file = join(dir, "body.json");
      writeFileSync(file, JSON.stringify(body), { mode: 0o600 });
      args.push("-X", "POST", "-H", "Content-Type: application/json", "--data", "@" + file);
    }
    return requestArgs(path, key, args, timeout);
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

export function requestArgs(path, key, args, timeout) {
  const max = path.startsWith("/v1/images/") ? 64 : 16;
  const response = curl(BASE + path, key, [...args, "-w", "\n%{http_code}"], timeout, max * 1024 * 1024);
  const end = response.lastIndexOf("\n");
  const status = Number(response.slice(end + 1));
  let json;
  try { json = JSON.parse(response.slice(0, end)); } catch {}
  if (status < 200 || status >= 300 || !json || typeof json !== "object") {
    // Error bodies may contain a key, signed URL or upstream diagnostics. Do not echo them.
    throw apiError(json, status);
  }
  return json;
}

// File lives in a unique temporary directory. No partial output ever replaces a user's file.
export function downloadTo(url, key, file, { timeout = 180000, limit = 128 } = {}) {
  const u = mediaURL(url);
  // Signed assets and third-party links need no wallet, even if they share the API host.
  const scoped = /^\/v1\/(music\/generations|videos)\/[^/]+\/content$/.test(u.pathname);
  const meta = curl(u.href, scoped ? key : null, ["-L", "--proto-redir", "=https", "--max-redirs", "5", "--http1.1",
    "--max-filesize", String(limit * 1024 * 1024), "-o", file, "-w", "%{http_code}\n%{content_type}"], timeout);
  const [status, type] = meta.split(/\r?\n/);
  if (status !== "200") throw new Error(`取文件失败（HTTP ${status}）`);
  return type || "";
}
