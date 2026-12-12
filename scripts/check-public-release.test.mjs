import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { checks, verify } from "./check-public-release.mjs";

const sha = buf => createHash("sha256").update(buf).digest("hex");
const version = "1.2.3";
const samples = {
  "version.json": Buffer.from(JSON.stringify({ version, notes: "demo" })),
  "U-King.exe": Buffer.from("demo-portable"),
  "U-King-Setup.exe": Buffer.from("demo-installer"),
};
for (const name of ["install-windows.json", "xiapan-models.json"]) {
  samples[name] = await readFile(new URL("../website/skills/" + name, import.meta.url));
}
const read = url => samples[new URL(url).pathname.split("/").pop()];
const manifest = {
  schemaVersion: 1, version, websiteVersionSha256: sha(samples["version.json"]),
  artifacts: ["U-King.exe", "U-King-Setup.exe"].map(name => ({
    name, bytes: samples[name].length, sha256: sha(samples[name]), fileVersion: version,
  })),
};

test("a hot-file check never fetches binaries and detects a single missing mirror", async () => {
  const list = await checks();
  assert.ok(list.every(t => /\/(install-windows|xiapan-models)\.json$/.test(t.url)));
  const missing = list.find(t => t.url.endsWith("xiapan-models.json")).url;
  const report = await verify(list, url => {
    if (url === missing) throw new Error("HTTP 404");
    return read(url);
  });
  assert.equal(report.ok, false);
  assert.deepEqual(report.rows.filter(r => !r.ok).map(r => [r.url, r.error]), [[missing, "HTTP 404"]]);
  assert.ok(report.rows.every(r => r.elapsedMs >= 0));
  assert.equal(report.rows.length, list.length);
});

test("every public Windows source must serve both binaries and its version manifest", async () => {
  const list = await checks(manifest);
  const sites = list.filter(t => t.url.endsWith("/version.json")).map(t => new URL(t.url).host);
  assert.ok(sites.length >= 4);
  for (const name of ["U-King.exe", "U-King-Setup.exe"]) {
    assert.deepEqual(list.filter(t => t.url.endsWith("/" + name)).map(t => new URL(t.url).host), sites);
  }
  assert.equal((await verify(list, read)).ok, true);
});

test("same byte count with different contents fails even when every site agrees", async () => {
  const list = await checks(manifest);
  for (const name of ["U-King.exe", "U-King-Setup.exe", "version.json", "xiapan-models.json"]) {
    const changed = Buffer.from(samples[name]);
    if (name === "version.json") changed.write("Demo", changed.indexOf("demo"));
    else if (name === "xiapan-models.json") changed.write("Xiapan", changed.indexOf("xiapan-models"));
    else changed[0] ^= 1;
    const report = await verify(list, u => u.endsWith("/" + name) ? changed : read(u));
    assert.equal(report.ok, false, name);
    assert.ok(report.rows.filter(r => r.url.endsWith("/" + name)).every(r => r.error === "SHA-256 不符"));
  }
});

test("HTML, an old version and a truncated installer each fail with an actionable result", async () => {
  const list = await checks(manifest);
  const report = await verify(list, url => {
    if (url.endsWith("/version.json")) return Buffer.from('{"version":"1.2.2"}');
    if (url.endsWith("/install-windows.json")) return Buffer.from("<html>demo</html>");
    if (url.endsWith("/U-King-Setup.exe")) return read(url).subarray(2);
    return read(url);
  });
  assert.equal(report.ok, false);
  assert.ok(report.rows.some(r => r.version === "1.2.2" && r.error.includes("版本不符")));
  assert.ok(report.rows.some(r => r.error?.includes("JSON")));
  assert.ok(report.rows.some(r => r.error?.includes("长度不符")));
  assert.equal((await verify([], read)).ok, false);
});

test("incomplete or stale release inputs fail before making any request", async () => {
  for (const bad of [
    null, {}, { ...manifest, schemaVersion: 2 }, { ...manifest, websiteVersionSha256: "demo" },
    { ...manifest, version: "1.2.4" }, { ...manifest, artifacts: manifest.artifacts.slice(1) },
    { ...manifest, artifacts: [...manifest.artifacts, manifest.artifacts[0]] },
    { ...manifest, installSkill: { bytes: 10, sha256: "a".repeat(64) } },
    { ...manifest, modelCatalog: { version: -1 } },
  ]) await assert.rejects(checks(bad));
});

test("a release with an installer checks its exact script on every website", async () => {
  const body = await readFile(new URL("../website/install-mac.sh", import.meta.url));
  const macInstaller = { sha256: sha(body), bytes: body.length };
  const urls = (await checks({ ...manifest, macInstaller })).filter(t => t.url.endsWith("/install-mac.sh"));
  assert.ok(urls.length >= 3);
  assert.ok((await verify(urls, () => body)).ok);
  const changed = Buffer.from(body);
  changed[changed.length - 1] ^= 1;
  assert.equal((await verify(urls, () => changed)).ok, false);
  await assert.rejects(checks({ ...manifest, macInstaller: { ...macInstaller, sha256: "b".repeat(64) } }));
});
