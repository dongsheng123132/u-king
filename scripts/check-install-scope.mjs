/** Offline installer regression. Build first, then run with Playwright available to Node.
 * Stub every Tauri command and serve only local dist files via Playwright interception. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
const { chromium } = createRequire(import.meta.url)("playwright");
const dist = path.resolve("dist");
const browser = await chromium.launch({ channel: process.env.UKING_TEST_CHANNEL });
const errors = [];

async function install(id, target, existing, wallet = false) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  page.setDefaultTimeout(12000);
  page.on("pageerror", (err) => errors.push(err.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    const file = path.resolve(dist, "." + (url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname)));
    if (url.hostname !== "fixture.invalid" || !file.startsWith(dist + path.sep)) return route.abort();
    return route.fulfill({ path: file });
  });
  await page.addInitScript(({ id, target, existing, wallet }) => {
    localStorage.setItem("uking.lang", "zh");
    const yes = { found: true, version: "demo" };
    const no = { found: false };
    const call = window.writes = [];
    let installed = false;
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
      convertFileSrc: (p) => p, transformCallback: () => 1, plugins: {},
      invoke: async (cmd, args) => {
        switch (cmd) {
          case "list_tools": return [{ id, config_target: target, action: "install", name: id,
            desc: "demo", target: id, installed, hidden: false, launch_mode: "embedded_pty",
            launch_cmd: id === "antigravity-cli" ? "agy" : id }];
          case "install_tool":
            installed = true;
            call.push(["install", args.toolId]);
            return { ok: true, tool: args.toolId, version: "demo", attempts: 1 };
          case "detect_stack": return { git: yes, node: yes, npm: yes,
            claude: existing && id !== "claude-code" ? yes : no, codex: existing && id !== "codex" ? yes : no,
            codex_app: false, claude_desktop: false };
          case "get_env": return { platform: "windows", home_dir: "D:/demo", installed: true };
          case "get_driver_status": return { active: {} };
          case "get_device_key": return { key: "sk-demo", charged: true, balance: { text: "demo" } };
          case "get_setup_state": return { step: "done" };
          case "list_providers": return [{ id: "official", name: "官方直连" },
            ...(wallet ? [{ id: "xiapan", name: "Demo wallet", builtin_recharge: true, recommended: false }] : [])];
          case "apply_provider":
            call.push(["apply", args.providerId, args.targets]);
            return {};
          case "apply_xiapan_everywhere": case "test_provider":
            call.push([cmd]);
            return {};
          case "action_run": return { ok: true, data: { handoffs: [] } };
          case "action_parity_call": return { ok: true, result: { packs: [] } };
          default:
            if (cmd.startsWith("plugin:event|")) return 1;
            if (cmd.startsWith("list_") || cmd === "chat_archived_list") return [];
            return null;
        }
      },
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => Promise.resolve() };
  }, { id, target, existing, wallet });
  try {
    await page.goto("https://fixture.invalid/");
    await page.getByTestId("toolhub-tile").first().click();
    await page.getByTestId("toolhub-install-btn").first().click();
    await page.getByRole("button", { name: /^安装 (pi|Antigravity|Hermes|Claude Code|Codex)/i }).first().click();
    const official = page.getByRole("button", { name: "还原官方直连", exact: true });
    const done = page.getByText(/所选软件安装流程已结束/);
    await official.or(done).first().waitFor();
    if (target === null) {
      assert.equal(await official.count(), 0);
      assert.equal(await done.count(), 1);
    } else {
      if (wallet) {
        await page.getByRole("button", { name: /Demo wallet/ }).first().click();
        await page.getByRole("button", { name: /用内置 Key/ }).first().click();
      } else await official.click();
      await page.waitForFunction(() => window.writes.some(([type]) => type === "apply"));
    }
    const expected = [["install", id]];
    if (target !== null) expected.push(["apply", wallet ? "xiapan" : "official", [target]]);
    assert.deepEqual(await page.evaluate(() => window.writes), expected);
    console.log("passed", id, existing ? "with other tools" : "clean", wallet ? "wallet" : "login");
  } finally {
    await page.close();
  }
}

try {
  for (const existing of [false, true]) {
    for (const [id, target] of [["pi", "pi"], ["antigravity-cli", null], ["hermes", "hermes"], ["claude-code", "claude"], ["codex", "codex"]]) {
      await install(id, target, existing);
    }
  }
  await install("pi", "pi", true, true);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
