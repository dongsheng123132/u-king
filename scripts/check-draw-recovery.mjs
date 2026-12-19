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
            return [...items];
          case "clear_draw_history": window.writes.push([cmd, args.expectedIds]); throw Error("demo");
          case "export_draw": window.writes.push([cmd, args.id]); return "D:/demo/另存.gif";
          case "generate_image": case "generate_image_edit":
            window.writes.push([cmd, args.prompt]);
            return new Promise((resolve) => {
              window.complete = () => {
                items = [{ ...base, id: 2, ts: 2, temporary: true, src: "data:image/gif;base64," + image }, ...items];
                resolve({ ...base, b64: image });
              };
            });
          case "action_run": return { ok: true, data: { handoffs: [] } };
          case "action_parity_call": return { ok: true, result: { packs: [] } };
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
  assert.deepEqual(errors, []);
  console.log("passed draw history retry, legacy download failure, remount, temporary image export and clear failure");
} finally {
  await browser.close();
}
