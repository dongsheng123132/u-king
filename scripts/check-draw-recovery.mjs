/** Offline draw-history regression. All images and Tauri replies are fixtures.
 * Run after pnpm build with Playwright available to Node. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch({ channel: process.env.UKING_TEST_CHANNEL });
try {
  const page = await browser.newPage({ viewport: { width: 1152, height: 780 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const dist = path.resolve("dist");
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    const file = path.resolve(dist, "." + (url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname)));
    if (url.hostname !== "fixture.invalid" || !file.startsWith(dist + path.sep)) return route.abort();
    return route.fulfill({ path: file });
  });
  await page.addInitScript(() => {
    localStorage.setItem("uking.lang", "zh");
    const image = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
    const base = { model: "demo", size: "1x1", prompt: "demo" };
    let broken = true;
    let items = [{ ...base, id: 1, ts: 1, error: "传回来时网络中断，请点「重试」" }];
    const interrupted = "服务已返回结果，但图片未能完整下载。请先检查服务商的历史记录，重新生成可能再次计费。";
    window.writes = [];
    window.historyReads = 0;
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
      convertFileSrc: (p) => p, transformCallback: () => 1, plugins: {},
      invoke: async (cmd, args) => {
        switch (cmd) {
          case "get_env": return { platform: "windows", home_dir: "D:/demo", installed: true };
          case "get_setup_state": return { next_step: "done" };
          case "get_driver_status": return { active: {} };
          case "get_device_key": return { key: "sk-demo", charged: true };
          case "get_draw_route": return { builtin: true };
          case "list_draw_history":
            window.historyReads++;
            if (broken) { broken = false; throw Error("demo"); }
            return structuredClone(items);
          case "clear_draw_history": window.writes.push([cmd, args.expectedIds]); throw Error("demo");
          case "export_draw": window.writes.push([cmd, args.id]); return "D:/demo/另存.gif";
          case "generate_image": case "generate_image_edit":
            window.writes.push([cmd, args.prompt]);
            if (args.prompt !== "demo") {
              const id = items.length + 1;
              items.unshift({ ...base, prompt: args.prompt, id, ts: id, error: interrupted, retry_token: "demo-" + id });
              throw interrupted;
            }
            return new Promise((resolve) => {
              window.complete = () => {
                items = [{ ...base, id: 2, ts: 2, temporary: true, src: "data:image/gif;base64," + image }, ...items];
                resolve({ ...base, b64: image });
              };
            });
          case "action_run": return { ok: true, data: { handoffs: [] } };
          case "action_parity_call": {
            if (args.request.action_id !== "runtime.creator.image.retry_download") return { ok: true, result: { packs: [] } };
            window.writes.push([cmd, args.request]);
            const { id } = args.request.input;
            const row = items.find((it) => it.id === id);
            return new Promise((resolve) => {
              window.finishDownload = (status) => {
                window.finishDownload = null;
                if (status !== "wrong-account") row.retry_token = null;
                if (status === "wrong-account" || status === "expired") {
                  const message = status === "expired" ? "原图下载链接已失效，请查看服务商的历史记录。" : "请切回生成原图时的账号和作图服务。";
                  resolve({ ok: false, error: { message } });
                  return;
                }
                Object.assign(row, { error: null, src: "data:image/gif;base64," + image, temporary: status === "temporary" });
                resolve({ ok: true, result: { id, status } });
              };
            });
          }
          case "report_bug": window.writes.push([cmd, args.kind]); return null;
          default:
            if (cmd.startsWith("plugin:event|")) return 1;
            if (cmd.startsWith("list_") || cmd === "chat_archived_list") return [];
            return null;
        }
      },
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  });
  await page.goto("https://fixture.invalid/");
  const nav = (name) => page.getByText(name, { exact: true }).first().click();
  await nav("AI 创作");
  await page.getByText(/读取作图记录失败/).waitFor();
  await nav("重新读取");
  await page.getByText(/重新生成可能再次计费/).waitFor();
  assert.equal(await page.getByText(/请点「重试」/).count(), 0);
  const retry = page.locator('[data-action-id="runtime.creator.image.retry_download"]');
  assert.equal(await retry.count(), 0);
  assert.deepEqual(await page.evaluate(() => window.writes), []);
  const reads = await page.evaluate(() => window.historyReads);
  await page.evaluate(() => window.dispatchEvent(new Event("uking:draw-history-changed")));
  await page.waitForFunction((n) => window.historyReads === n + 1, reads);
  const input = page.locator("textarea:visible").last();
  await input.fill("demo");
  await input.press("Enter");
  await page.waitForFunction(() => !!window.complete);
  assert.equal(await page.getByRole("button", { name: "清空", exact: true }).isDisabled(), true);
  await nav("我的 AI");
  await nav("AI 创作");
  await page.getByText(/重新生成可能再次计费/).waitFor();
  await page.evaluate(() => window.complete());
  await page.getByText(/图片未能写入作图历史/).waitFor();
  await page.getByRole("img", { name: "AI 出图" }).evaluate((el) => el.decode());
  await nav("下载");
  await page.getByText(/另存.gif/).first().waitFor();
  await nav("清空");
  await page.getByText(/无法清空作图记录/).first().waitFor();
  await page.getByText(/图片未能写入作图历史/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.writes),
    [["generate_image", "demo"], ["export_draw", 2], ["clear_draw_history", [2, 1]]]);
  await page.evaluate(() => { window.writes = []; });
  const request = (id) => ["action_parity_call", {
    action_id: "runtime.creator.image.retry_download", input: { id, retry_token: "demo-" + id },
    confirmed: true, surface: "desktop",
  }];
  const finish = async (status, message) => {
    await page.waitForFunction(() => !!window.finishDownload);
    const reads = await page.evaluate(() => window.historyReads);
    await page.evaluate((s) => window.finishDownload(s), status);
    await page.getByText(message, { exact: true }).first().waitFor();
    await page.waitForFunction((n) => window.historyReads > n, reads);
  };
  await input.fill("demo generation");
  await input.press("Enter");
  await page.getByText("不会重新生成图片。", { exact: true }).waitFor();
  await page.getByRole("button", { name: "只下载原图", exact: true }).waitFor();
  await input.fill("demo draft");
  await retry.evaluate((button) => { button.click(); button.click(); });
  await page.getByRole("button", { name: "正在下载原图…" }).waitFor();
  assert.equal(await retry.isDisabled(), true);
  await nav("我的 AI");
  await nav("AI 创作");
  await page.getByRole("button", { name: "正在下载原图…" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "清空", exact: true }).isDisabled(), true);
  await finish("wrong-account", "请切回生成原图时的账号和作图服务。");
  await retry.click();
  await finish("saved", "原图已存入作图记录。");
  await retry.waitFor({ state: "detached" });
  assert.equal(await input.inputValue(), "demo draft");
  const images = page.getByRole("img", { name: "AI 出图" });
  assert.equal(await images.count(), 2);
  await page.getByRole("button", { name: "用它改图" }).last().click();
  await page.getByRole("button", { name: "改图", exact: true }).waitFor();
  await input.fill("demo edit");
  await input.press("Enter");
  await retry.click();
  await finish("temporary", "已找回原图，请在关闭应用前另存。");
  await retry.waitFor({ state: "detached" });
  assert.equal(await images.count(), 3);
  assert.equal(await page.getByText(/图片未能写入作图历史/).count(), 2);
  await input.fill("demo expired");
  await input.press("Enter");
  await retry.click();
  await finish("expired", "原图下载链接已失效，请查看服务商的历史记录。");
  await retry.waitFor({ state: "detached" });
  assert.equal(await images.count(), 3);
  assert.deepEqual(await page.evaluate(() => window.writes), [
    ["generate_image", "demo generation"], request(3), request(3),
    ["generate_image_edit", "demo edit"], request(4),
    ["generate_image", "demo expired"], request(5),
  ]);
  assert.deepEqual(errors, []);
  console.log("passed draw history, remount, temporary export, clear failure, download-only recovery for generation and edits, account mismatch and expiry");
} finally {
  await browser.close();
}
