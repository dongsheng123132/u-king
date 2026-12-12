#!/usr/bin/env node
/** Offline DSH desktop regression for the public Tauri UI.
 * Build first (this script never builds or starts a server), then run:
 *   NODE_PATH="$(dirname "$(dirname "$(which playwright)")")/lib/node_modules" \
 *   UKING_TEST_CHANNEL=chrome node scripts/check-dsh-desktop.mjs
 * Serves only local dist/ through Playwright route interception and stubs
 * every Tauri invoke with demo data. No real user data, no external request. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
const { chromium } = createRequire(import.meta.url)("playwright");
const dist = path.resolve("dist");
if (!existsSync(path.join(dist, "index.html"))) {
  console.error("FAIL dist/index.html missing — build first (this script never builds).");
  process.exit(1);
}

const COMPAT_REASON = "当前是 macOS 12.7.6，升级到 macOS 13 或更高版本后可安装官方桌面版。";
const FAIL_REASON = "演示安装失败：官方清单不可达 (demo)";

async function openScenario(browser, opts) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    const file = path.resolve(dist, "." + (url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname)));
    if (url.hostname !== "fixture.invalid" || !file.startsWith(dist + path.sep) || !existsSync(file)) return route.abort();
    return route.fulfill({ path: file });
  });
  await page.addInitScript((o) => {
    localStorage.setItem("uking.lang", "zh");
    const calls = window.__calls = [];
    let installed = o.installed;
    let attempts = 0;
    const tool = () => {
      const desktop = o.mode === "desktop";
      return {
        id: "dsh",
        name: desktop ? "DeepSeek Harness（官方桌面版）" : "DeepSeek Harness（网页兼容版）",
        summary: desktop
          ? "使用 DeepSeek 官方桌面应用，独立窗口，无需安装 Node.js。"
          : o.reason,
        kind: "deep", installed, action: "install", target: "",
        launch_cmd: desktop ? "" : "dsh web",
        launch_app: desktop ? "dsh-desktop" : "",
        config_target: "dsh", hidden: false,
        version: installed ? "1.0.0-demo" : null,
        launch_mode: desktop ? "gui_app" : "route_tab",
      };
    };
    const driver = () => o.configured
      ? { active: { dsh: "official" }, dsh_model: "demo-model", dsh_installed: true }
      : { active: {} };
    const envelope = (req, result) => ({ ok: true, version: 1, action_id: req.action_id, execution_id: "demo", result });
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
      convertFileSrc: (p) => p, transformCallback: () => 1, plugins: {},
      invoke: async (cmd, args = {}) => {
        if (cmd.startsWith("plugin:event|")) return 1;
        switch (cmd) {
          case "list_tools": return [tool()];
          case "install_dsh_desktop":
            attempts += 1;
            calls.push(["install_dsh_desktop", attempts]);
            if (o.installMode === "fail-then-ok" && attempts === 1) throw o.failReason;
            installed = true;
            return "DSH 桌面版 demo 已安装。";
          case "install_tool": calls.push(["install_tool", args.toolId]); return { ok: true, tool: args.toolId, version: "demo", attempts: 1 };
          case "apply_provider": calls.push(["apply_provider", args.providerId, args.targets]); return {};
          case "launch_app": calls.push(["launch_app", args.app]); return null;
          case "get_env": return { platform: o.platform, home_dir: o.platform === "windows" ? "D:/demo" : "/Users/demo", installed: true };
          case "get_driver_status": return driver();
          case "get_device_key": return { key: "sk-demo", charged: true, balance: { text: "demo ¥1" } };
          case "get_setup_state": return { step: "done" };
          case "detect_stack": {
            const no = { found: false }, yes = { found: true, version: "demo" };
            return { git: yes, node: yes, npm: yes, claude: no, codex: no, codex_app: false, claude_desktop: false };
          }
          case "list_providers": return [{ id: "official", name: "官方直连" }, { id: "xiapan", name: "Demo wallet", builtin_recharge: true }];
          case "action_parity_call": {
            const req = args.request;
            calls.push(["action", req.action_id, req.input?.tool_id ?? null]);
            if (req.action_id === "runtime.tool.launch")
              return envelope(req, { next: "done", message: "demo desktop launched" });
            if (req.action_id === "runtime.provider.effective") return envelope(req, { targets: [] });
            return envelope(req, { packs: [], targets: [] });
          }
          case "action_run": return { ok: true, data: { handoffs: [] } };
          default:
            if (cmd.startsWith("list_") || cmd === "chat_archived_list") return [];
            return null;
        }
      },
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => Promise.resolve() };
  }, opts);
  await page.goto("https://fixture.invalid/");
  const tile = page.locator('[data-testid="toolhub-tile"][data-tool-id="dsh"]');
  await tile.waitFor();
  const detail = page.locator('#toolhub-detail-dsh');
  if (!opts.installed) await tile.click();
  await detail.waitFor();
  return { page, calls: () => page.evaluate(() => window.__calls), errors };
}

const waitAction = (page, id) =>
  page.waitForFunction((a) => window.__calls?.some((c) => c[0] === "action" && c[1] === a), id, { timeout: 15000 });
const settle = () => new Promise((r) => setTimeout(r, 400));

async function scenario(browser, name, opts, act) {
  let ctx;
  try {
    ctx = await openScenario(browser, opts);
    await act(ctx.page);
    await settle();
    const calls = await ctx.calls();
    assert.deepEqual(ctx.errors, [], `pageerrors: ${ctx.errors.join(" | ")}`);
    console.log(`passed ${name}`);
    return { name, ok: true, calls };
  } catch (e) {
    let evidence = "";
    try {
      const calls = ctx ? await ctx.calls().catch(() => "(calls unavailable)") : "(no page)";
      const text = ctx ? (await ctx.page.locator("body").innerText().catch(() => "")).slice(0, 600) : "";
      evidence = `\n  calls=${JSON.stringify(calls)}\n  pageerrors=${JSON.stringify(ctx?.errors)}\n  body(first 600)=${JSON.stringify(text)}`;
    } catch { /* evidence is best-effort */ }
    console.log(`FAIL ${name}: ${e.message}${evidence}`);
    return { name, ok: false };
  } finally {
    await ctx?.page.close().catch(() => {});
  }
}

const desktopNotInstalled = { platform: "macos", mode: "desktop", installed: false, configured: false, installMode: "ok" };

const browser = await chromium.launch({ channel: process.env.UKING_TEST_CHANNEL });
const results = [];
try {
  // Apple-silicon Mac (Rust reports launch_app=dsh-desktop), not installed: install, then launch.
  results.push(await scenario(browser, "macos not-installed: install_dsh_desktop → runtime.tool.launch", desktopNotInstalled, async (page) => {
    const btn = page.getByTestId("toolhub-install-btn");
    await btn.waitFor();
    assert.match(await btn.innerText(), /安装并打开桌面版/);
    await btn.click();
    await waitAction(page, "runtime.tool.launch");
    const calls = await page.evaluate(() => window.__calls);
    const order = calls.map((c) => c[0] === "action" ? `action:${c[1]}` : c[0]);
    assert.equal(order.filter((c) => c === "install_dsh_desktop").length, 1, JSON.stringify(order));
    assert.ok(order.indexOf("install_dsh_desktop") < order.indexOf("action:runtime.tool.launch"), JSON.stringify(order));
    const launch = calls.find((c) => c[0] === "action" && c[1] === "runtime.tool.launch");
    assert.equal(launch[2], "dsh");
    assert.ok(!calls.some((c) => c[0] === "launch_app"), "desktop must go through runtime.tool.launch, not legacy launch_app");
    assert.ok(calls.some((c) => c[0] === "apply_provider" && c[1] === "xiapan" && JSON.stringify(c[2]) === JSON.stringify(["dsh"])), JSON.stringify(calls));
  }));

  // Windows desktop entry: same Rust launch_app=dsh-desktop contract.
  results.push(await scenario(browser, "windows not-installed: install_dsh_desktop → runtime.tool.launch",
    { ...desktopNotInstalled, platform: "windows" }, async (page) => {
      const btn = page.getByTestId("toolhub-install-btn");
      await btn.waitFor();
      assert.match(await btn.innerText(), /安装并打开桌面版/);
      await btn.click();
      await waitAction(page, "runtime.tool.launch");
      const calls = await page.evaluate(() => window.__calls);
      assert.equal(calls.filter((c) => c[0] === "install_dsh_desktop").length, 1, JSON.stringify(calls));
      assert.equal(calls.find((c) => c[0] === "action")?.[2], "dsh");
    }));

  // Already installed: direct open, never installs.
  results.push(await scenario(browser, "macos installed: direct runtime.tool.launch, no install",
    { platform: "macos", mode: "desktop", installed: true, configured: false, installMode: "ok" }, async (page) => {
      const launchBtn = page.getByTestId("toolhub-launch-main");
      await launchBtn.waitFor();
      assert.match(await launchBtn.innerText(), /打开/);
      await launchBtn.click();
      await waitAction(page, "runtime.tool.launch");
      await settle();
      const calls = await page.evaluate(() => window.__calls);
      assert.ok(!calls.some((c) => c[0] === "install_dsh_desktop"), JSON.stringify(calls));
      assert.equal(calls.filter((c) => c[0] === "action" && c[1] === "runtime.tool.launch").length, 1, JSON.stringify(calls));
    }));

  // Install fails: reason + retry in the status card, first attempt never falls back to Web (no launch, no Wizard tab).
  results.push(await scenario(browser, "macos install-fails: reason, retry, never Web",
    { ...desktopNotInstalled, installMode: "fail-then-ok", failReason: FAIL_REASON }, async (page) => {
      await page.getByTestId("toolhub-install-btn").click();
      const status = page.getByTestId("dsh-desktop-status");
      await status.waitFor();
      assert.match(await status.innerText(), /演示安装失败/);
      let calls = await page.evaluate(() => window.__calls);
      assert.ok(!calls.some((c) => c[0] === "action" && c[1] === "runtime.tool.launch"), JSON.stringify(calls));
      assert.ok(!calls.some((c) => c[0] === "install_tool"), JSON.stringify(calls));
      assert.match(await page.locator("body").innerText(), /我的 AI/, "must stay on the tool hub, not fall to the web wizard");
      await status.getByRole("button", { name: "重试" }).click();
      await waitAction(page, "runtime.tool.launch");
      calls = await page.evaluate(() => window.__calls);
      assert.deepEqual(calls.filter((c) => c[0] === "install_dsh_desktop"), [["install_dsh_desktop", 1], ["install_dsh_desktop", 2]], JSON.stringify(calls));
    }));

  // Already configured model/driver must never be overwritten by the auto-config on launch.
  results.push(await scenario(browser, "macos installed+configured: apply_provider never called",
    { platform: "macos", mode: "desktop", installed: true, configured: true, installMode: "ok" }, async (page) => {
      await page.getByTestId("toolhub-launch-main").click();
      await waitAction(page, "runtime.tool.launch");
      await settle();
      const calls = await page.evaluate(() => window.__calls);
      assert.ok(!calls.some((c) => c[0] === "apply_provider"), JSON.stringify(calls));
    }));

  // Old macOS: UI explains incompatibility, offers the web-compatible install, and never calls the desktop installer.
  results.push(await scenario(browser, "old macos: compat reason + web install, no desktop",
    { platform: "macos", mode: "compat", installed: false, configured: false, installMode: "ok", reason: COMPAT_REASON }, async (page) => {
      const detail = page.locator("#toolhub-detail-dsh");
      assert.match(await detail.innerText(), /升级到 macOS 13/);
      const btn = page.getByTestId("toolhub-install-btn");
      assert.match(await btn.innerText(), /安装网页兼容版/);
      assert.equal(await page.getByRole("button", { name: /安装并打开桌面版/ }).count(), 0);
      await btn.click();
      await page.getByRole("button", { name: /^安装 DeepSeek Harness$/ }).waitFor();
      const calls = await page.evaluate(() => window.__calls);
      assert.ok(!calls.some((c) => c[0] === "install_dsh_desktop" || (c[0] === "action" && c[1] === "runtime.tool.launch")), JSON.stringify(calls));
    }));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(failed.length ? `\n❌ ${failed.length}/${results.length} failed: ${failed.map((r) => r.name).join("; ")}` : `\n✅ all ${results.length} DSH desktop scenarios passed`);
process.exitCode = failed.length ? 1 : 0;
