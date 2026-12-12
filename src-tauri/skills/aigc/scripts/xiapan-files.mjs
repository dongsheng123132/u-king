// Local task records and exclusive publication shared by the portable media commands.
import { randomUUID } from "node:crypto";
import {
  closeSync, constants, copyFileSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  readSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync,
} from "node:fs";
import { dirname, extname, join } from "node:path";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function checkedId(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,191}$/.test(value)) {
    throw new Error("任务号格式不正确。");
  }
  return value;
}

export function readReceipt(file, fingerprint) {
  let raw;
  try { raw = readFileSync(file, "utf8"); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
  let receipt;
  try { receipt = JSON.parse(raw); } catch {}
  if (!receipt || receipt.fingerprint !== fingerprint || !receipt.status) {
    throw new Error("原任务单不完整。为防止重复扣费，已暂停提交。可用原任务号取回。");
  }
  return receipt;
}

export function writeReceipt(file, data) {
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(tmp, JSON.stringify({ ...data, version: 2, updated_at: new Date().toISOString() }),
      { flag: "wx", mode: 0o600, flush: true });
    renameSync(tmp, file);
  } finally { rmSync(tmp, { force: true }); }
}

function deadOwner(lock) {
  try {
    let pid;
    try { pid = JSON.parse(readFileSync(lock, "utf8")).pid; } catch {}
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 2147483647) {
      // An empty file can be a live process between exclusive creation and write.
      return Date.now() - statSync(lock).mtimeMs > 10000;
    }
    try { process.kill(pid, 0); return false; }
    catch (e) { return e.code === "ESRCH"; }
  } catch { return false; }
}

export async function withLock(file, fn) {
  const lock = file.replace(/\.json$/, ".lock");
  const owner = JSON.stringify({ pid: process.pid, nonce: randomUUID() });
  const deadline = Date.now() + 215000;
  for (;;) {
    try { writeFileSync(lock, owner, { flag: "wx", mode: 0o600 }); break; }
    catch (e) { if (e.code !== "EEXIST") throw e; }
    if (deadOwner(lock)) {
      // Serialize reclaimers and recheck. A second waiter must not remove a new owner's lock.
      const recovery = lock + ".recover";
      let acquired = false, removed = false;
      try {
        writeFileSync(recovery, owner, { flag: "wx", mode: 0o600 });
        acquired = true;
        if (deadOwner(lock)) { unlinkSync(lock); removed = true; }
      } catch (e) { if (!["EEXIST", "ENOENT"].includes(e.code)) throw e; }
      finally { if (acquired) rmSync(recovery, { force: true }); }
      if (removed) continue;
    }
    if (Date.now() >= deadline) throw new Error("同一任务正在处理，请稍后重试。本次未新建任务。");
    await sleep(100);
  }
  try { return await fn(); }
  finally {
    try { if (readFileSync(lock, "utf8") === owner) unlinkSync(lock); } catch {}
  }
}

export function validMedia(file, kind = "audio") {
  let fd;
  try {
    const info = statSync(file);
    if (!info.isFile() || info.size < (kind === "image" ? 256 : 1024) || info.size > (kind === "video" ? 1024 : 128) * 1024 * 1024) return false;
    const head = Buffer.alloc(16);
    fd = openSync(file, "r");
    if (readSync(fd, head, 0, 16, 0) !== 16) return false;
    const h = head.toString("latin1");
    if (kind === "video") return h.slice(4, 8) === "ftyp" || h.startsWith("\x1a\x45\xdf\xa3");
    if (kind === "image") return h.startsWith("\xff\xd8\xff") || h.startsWith("\x89PNG\r\n\x1a\n") ||
      /^GIF8[79]a/.test(h) || (h.startsWith("RIFF") && h.slice(8, 12) === "WEBP");
    return /^(ID3|fLaC|OggS)/.test(h) || (head[0] === 255 && (head[1] & 0xe0) === 0xe0)
      || (h.startsWith("RIFF") && h.slice(8, 12) === "WAVE") || h.slice(4, 8) === "ftyp";
  } catch { return false; }
  finally { if (fd !== undefined) closeSync(fd); }
}

// Atomic publish on hard-link capable volumes. Removable disks may require an exclusive copy.
export function publish(file, target) {
  const ext = extname(target);
  const base = target.slice(0, target.length - ext.length);
  for (let i = 0; i < 1000; i++) {
    const path = i ? `${base} (${i + 1})${ext}` : target;
    try {
      try { linkSync(file, path); }
      catch (e) {
        if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "EACCES", "EXDEV", "ENOSYS"].includes(e.code)) throw e;
        copyFileSync(file, path, constants.COPYFILE_EXCL);
      }
      return path;
    } catch (e) { if (e.code !== "EEXIST") throw e; }
  }
  throw new Error("同名文件过多，请更换保存位置。");
}

export function staging(target) {
  mkdirSync(dirname(target), { recursive: true });
  return mkdtempSync(join(dirname(target), ".xiapan-"));
}

// Put partial bytes on the target volume. Only publish after validating the actual contents.
export function saveMedia(target, kind, write) {
  const dir = staging(target);
  try {
    const file = join(dir, "part");
    const type = write(file);
    if (/html|json|^text\//i.test(type || "") || !validMedia(file, kind)) throw new Error("未收到有效的媒体文件。");
    return publish(file, target);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
