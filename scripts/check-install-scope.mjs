/** Offline installer regression. Build first, then run with Playwright available to Node.
 * Stub every Tauri command and serve only local dist files via Playwright interception. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
const { chromium } = createRequire(import.meta.url)("playwright");
const dist = path.resolve("dist");
const browser = await chromium.launch({ channel: process.env.UKING_TEST_CHANNEL });
const errors = [];

async function fixture({ id, target, existing, wallet, mode }) {
  const page = await browser.newPage({
    ...(mode === "windows" ? { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" } : {}),
    viewport: { width: 1100, height: 800 } });
  page.setDefaultTimeout(12000);
  page.on("pageerror", (err) => errors.push(err.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    const file = path.resolve(dist, "." + (url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname)));
    if (url.hostname !== "fixture.invalid" || !file.startsWith(dist + path.sep)) return route.abort();
    return route.fulfill({ path: file });
  });
  await page.addInitScript(({ id, target, existing, wallet, mode }) => {
    localStorage.setItem("uking.lang", "zh");
    const yes = { found: true, version: "demo" };
    const no = { found: false };
    const call = window.writes = [];
    window.newTasks = [];
    window.dialogs = 0;
    if (mode === "clean") localStorage.setItem("uking.chatpanel.model.claude", "demo-legacy-model");
    localStorage.setItem("uking.lastChatEngine.demo-old", "codex");
    let installed = mode === "existing" || mode === "oauth" || mode === "official" || mode === "custom";
    const home = mode?.startsWith("home");
    if (home) installed = true;
    let version = 0;
    let active = mode === "official" ? { claude: "official" } : {};
    let failOnce = ["retry", "rotate", "restore"].includes(mode);
    const disconnected = mode === "offline";
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
      convertFileSrc: (p) => p, transformCallback: () => 1, plugins: {},
      invoke: async (cmd, args) => {
        switch (cmd) {
          case "plugin:dialog|open": window.dialogs++; return window.folder ?? null;
          case "list_tasks": return mode === "clean" ? [{ id: "demo-old", kind: "tool", tool: "codex",
            dir: "D:/demo/旧任务", name: "demo-old", status: "idle", last_opened_at: 10, created_at: 10 }] : [];
          case "upsert_task": window.newTasks.push(args.task); return args.task;
          case "panel_history_load": return window.panel?.taskId === args.taskId ? window.panel : null;
          case "panel_history_save": {
            if (args.expectedRevision !== (window.panel?.revision ?? null)) throw Error("stale history write");
            const revision = String((window.panel?.count ?? 0) + 1).padStart(64, "0");
            window.panel = {taskId:args.taskId, raw:args.raw, revision, count:(window.panel?.count ?? 0) + 1};
            return revision;
          }
          case "claude_send": case "codex_send": case "chat_send":
            window.historyAtSend = window.panel;
            call.push(["send", cmd, args.cwd, args.model]); return;
          case "list_tools": return [{ id, config_target: target, action: "install", name: id,
            desc: "demo", target: id, installed: mode && !home ? false : installed, hidden: false, launch_mode: "embedded_pty",
            launch_cmd: id === "antigravity-cli" ? "agy" : id }];
          case "install_tool":
            installed = mode !== "skip";
            call.push(["install", args.toolId]);
            return { ok: installed, tool: args.toolId, version: "demo", attempts: 1 };
          case "detect_stack": return { git: yes, node: yes, npm: yes,
            claude: (installed || (existing && id !== "claude-code")) ? yes : no, codex: existing && id !== "codex" ? yes : no,
            codex_app: false, claude_desktop: false };
          case "get_env": return { platform: "windows", home_dir: "D:/demo", installed: true };
          case "install_capability_tool": call.push(["env", args.id]); return "ok";
          case "get_driver_status":
            if (mode === "unknown") throw Error("offline");
            return { active, last_reply_at: mode === "home-reply" && !window.changed
              ? { [target]: 1740000000 } : {}, state_version: window.changed ? "changed" : "v" + version,
              claude_own_key: mode === "oauth", claude_base: mode === "custom" ? "https://example.com" : null,
              codex_own_key: existing };
          case "get_device_key":
            if (mode === "rotate" && !failOnce) return { key: "sk-replaced", charged: true, balance: { text: "demo" } };
            if ((disconnected || mode === "home-offline") && !window.reconnected) return { key: "sk-demo", charged: false, balance: null };
            return { key: "sk-demo", charged: true, balance: { text: "demo" } };
          case "get_setup_state": return mode === "home-offline" ? { next_step: "recharge", hint: "stale" } : { next_step: "done" };
          case "list_providers": return [{ id: "official", name: "官方直连" },
            ...(wallet ? [{ id: "xiapan", name: "Demo wallet", anthropic_base: "https://example.com", builtin_recharge: true, recommended: false }] : [])];
          case "apply_provider":
            call.push(["apply", args.providerId, args.targets]);
            return {};
          case "test_provider":
            call.push(["test", args.api]);
            if (["switch", "stale"].includes(mode)) return { ok: false, error: "403 forbidden" };
            if (call.filter(([kind]) => kind === "test").length === 1) {
              const error = {
                credit: "HTTP 403 用户额度不足",
                forbidden: "供应商拒绝访问，请检查账号权限。HTTP 403 forbidden to read credit balance",
                auth: "HTTP 401 invalid_api_key",
                missing: "HTTP 404 model_not_found",
              }[mode];
              if (error) return { ok: false, error };
            }
            return { ok: true, latency_ms: 2, reply: mode === "blank" ? " " : "demo" };
          case "apply_xiapan_everywhere":
            call.push([cmd, args.targets]);
            return {};
          case "action_run": return { ok: true, data: { handoffs: [] } };
          case "action_parity_call": {
            const { action_id: action, input, confirmed } = args.request;
            if (action !== "runtime.driver.apply") return { ok: true, result: { packs: [] } };
            if (!confirmed || input.expected_state_version !== "v" + version || window.changed) {
              call.push(["conflict"]);
              return { ok: false, error: { message: "conflict" } };
            }
            call.push(["apply", input.provider_id, input.targets]);
            if (failOnce) { failOnce = false; return { ok: false, error: { message: "demo" } }; }
            active = { claude: input.provider_id };
            return { ok: true, result: { applied: {}, state_version: "v" + ++version } };
          }
          default:
            if (cmd.startsWith("plugin:event|")) return 1;
            if (cmd.startsWith("list_") || cmd === "chat_archived_list") return [];
            return null;
        }
      },
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => Promise.resolve() };
  }, { id, target, existing, wallet, mode });
  await page.goto("https://fixture.invalid/");
  return page;
}

async function install(id, target, existing, wallet = false) {
  const page = await fixture({ id, target, existing, wallet });
  try {
    if (["pi", "hermes"].includes(id)) await page.getByTestId("toolhub-group-more").click();
    await page.getByTestId("toolhub-tile").first().click();
    await page.getByTestId("toolhub-install-btn").first().click();
    const names = { pi: "pi", "antigravity-cli": "Antigravity CLI（agy）", hermes: "Hermes Agent", "claude-code": "Claude Code CLI", codex: "Codex CLI" };
    await page.getByRole("button", { name: `安装 ${names[id]}`, exact: true }).click();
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

async function recommended(mode) {
  const page = await fixture({ id: "claude-code", target: "claude", existing: true, wallet: true, mode });
  const button = (name) => page.getByRole("button", { name }).first();
  const preinstalled = ["existing", "oauth", "official", "custom"].includes(mode);
  const expected = preinstalled ? [] : [["install", "claude-code"]];
  if (mode === "windows") expected.push(...["windows-terminal", "pwsh", "git"].map((id) => ["env", id]));
  const writes = () => page.evaluate(() => window.writes);
  try {
    // The stack may find an existing CLI that was missed by the initial tool list.
    await page.getByTestId("toolhub-go-setup").click();
    if (mode === "skip") await button(/跳过它/).click();
    await page.waitForFunction(() => window.writes.some(([kind]) => !["install", "env"].includes(kind))
      || /Demo wallet|保留现有|未检测到可用|无法确认 Claude Code/.test(document.body.innerText));
    assert.deepEqual(await writes(), expected, mode + " must not write or test automatically");
    if (mode === "skip") await page.getByText(/未检测到可用/).first().waitFor();
    else if (mode === "unknown") await page.getByText(/无法确认 Claude Code/).first().waitFor();
    else if (["oauth", "official", "custom"].includes(mode)) await page.getByText(/保留现有/).first().waitFor();
    else if (mode === "cancel") {
      await button(/暂不配置/).click();
      await button(/去「我的 AI」启动工具/).waitFor();
    } else if (mode === "restore") {
      await button(/还原官方直连/).click();
      await button(/^重新验证$/).click();
      await page.getByText(/已为 Claude Code 还原官方直连/).waitFor();
      expected.push(["apply", "official", ["claude"]], ["apply", "official", ["claude"]]);
    } else {
      await button(/Demo wallet/).click();
      if (mode === "offline") {
        await page.getByText(/暂时无法查询设备钱包余额/).first().waitFor();
        assert.equal(await button(/去充值/).count(), 0);
        await page.evaluate(() => { window.reconnected = true; });
        await button(/^重新选择服务$/).click();
        await button(/Demo wallet/).click();
        await button(/用内置 Key/).waitFor();
      } else {
        await button(/用内置 Key/).click();
        expected.push(["apply", "xiapan", ["claude"]]);
        if (mode === "rotate") {
          await button(/^重新验证$/).click();
          await page.getByText(/设备钱包已变更/).waitFor();
        } else if (["credit", "forbidden", "auth", "missing"].includes(mode)) {
          const topUp = mode === "credit";
          const hint = { credit: /当前额度不足以发起请求/, forbidden: /请检查账号和模型访问权限/,
            auth: /请核对登录状态或 Key/, missing: /请检查模型名称和接口地址/ }[mode];
          const retry = button(topUp ? /我已充好，重新验证/ : /^重新验证$/);
          await page.getByText(hint).first().waitFor();
          await retry.waitFor();
          assert.equal(await button(/立即充值/).count(), topUp ? 1 : 0);
          assert.equal(await page.getByText(/管理员身份/).count(), 0);
          assert.equal(await button(/选文件夹，开始 Claude 对话/).count(), 0);
          expected.push(["test", "anthropic"]);
          assert.deepEqual(await writes(), expected);
          await retry.click();
          await page.getByText(/连通测试通过/).waitFor();
          expected.push(["test", "anthropic"]);
        } else if (mode === "blank") {
          expected.push(["test", "anthropic"]);
          await button(/^重新验证$/).waitFor();
          assert.equal(await page.getByText(/连通测试通过/).count(), 0);
          assert.equal(await page.getByText(/选文件夹，开始 Claude 对话/).count(), 0);
        } else if (mode === "switch" || mode === "stale") {
          expected.push(["test", "anthropic"]);
          await button(/换一个驱动/).click();
          if (mode === "stale") await page.evaluate(() => { window.changed = true; });
          await button(/还原官方直连/).click();
          if (mode === "stale") {
            await page.getByText(/检测到设置已变化/).waitFor();
          } else {
            await page.getByText(/已为 Claude Code 还原官方直连/).waitFor();
            expected.push(["apply", "official", ["claude"]]);
          }
        } else {
          if (mode === "retry") {
            await button(/^重新验证$/).click();
            expected.push(["apply", "xiapan", ["claude"]]);
          }
          await page.getByText(/连通测试通过/).waitFor();
          expected.push(["test", "anthropic"]);
          if (mode === "clean") {
            const start = button(/选文件夹，开始 Claude 对话/);
            await start.waitFor();
            assert.equal(await page.evaluate(() => window.newTasks.length + window.dialogs), 0);
            await start.click();
            await page.waitForFunction(() => window.dialogs === 1);
            assert.equal(await page.evaluate(() => window.newTasks.length), 0);
            await page.evaluate(() => { window.folder = "D:/demo/新项目"; });
            await start.click();
            await page.waitForFunction(() => window.newTasks.length === 1);
            const editor = page.locator("textarea:visible").first();
            await editor.waitFor();
            const [task] = await page.evaluate(() => window.newTasks);
            assert.equal(task.tool, "claude");
            assert.equal(task.status, "idle");
            assert.equal(task.dir, "D:/demo/新项目");
            assert.notEqual(task.id, "demo-old");
            assert.equal(await page.evaluate(() => localStorage.getItem("uking.lastChatEngine.demo-old")), "codex");
            assert.deepEqual(await writes(), expected);
            await editor.fill("demo");
            await editor.press("Control+Enter");
            await page.waitForFunction(() => window.writes.some(([type]) => type === "send"));
            const saved = await page.evaluate(() => window.historyAtSend);
            assert.equal(saved.taskId, task.id + "-claude");
            assert.ok(JSON.parse(saved.raw).some(item => item.role === "user" && item.text === "demo"), "the new draft must be saved before dispatch");
            expected.push(["send", "claude_send", task.dir, null]);
            assert.equal(await page.evaluate(() => localStorage.getItem("uking.chatpanel.model.claude")), "demo-legacy-model");
          }
        }
      }
    }
    assert.deepEqual(await writes(), expected);
    console.log("passed recommended", mode);
  } finally { await page.close(); }
}

async function home(id, target, mode = "home") {
  const page = await fixture({ id, target, mode, existing: true, wallet: true });
  try {
    await page.getByTestId("toolhub-tile").first().waitFor();
    await page.getByTestId("toolhub-start").getByTestId("start-claude-chat").waitFor();
    assert.equal(await page.getByText("全部就绪").count(), 0);
    assert.equal(await page.getByTestId("toolhub-go-setup").count(), id === "uu-remote" ? 1 : 0);
    if (id === "antigravity-cli") await page.getByText("打开并检查 Google 登录").waitFor();
    if (id === "pi") await page.getByText("打开并检查配置").waitFor();
    if (mode === "home-reply") {
      await page.getByTestId("toolhub-tile").first().click();
      const status = page.getByTestId("tool-reply-status");
      await status.filter({ hasText: /工作台上次收到回复/ }).waitFor();
      await page.evaluate(() => { window.changed = true; window.dispatchEvent(new Event("focus")); });
      await status.filter({ hasText: /尚无工作台回复记录/ }).waitFor();
    }
    if (mode === "home-offline") {
      const wallet = page.getByTestId("toolhub-wallet");
      await wallet.getByText("余额暂不可用").waitFor();
      assert.equal(await page.getByText("stale").count(), 0);
      assert.equal(await wallet.getByText("充值").count(), 0);
      await page.evaluate(() => { window.reconnected = true; });
      await wallet.getByText("重新查询").click();
      await wallet.getByText(/设备钱包余额 demo/).waitFor();
    }
    assert.deepEqual(await page.evaluate(() => window.writes), []);
    console.log("passed home", id, mode);
  } finally { await page.close(); }
}

try {
  await home("uu-remote", null);
  await home("antigravity-cli", null);
  await home("pi", "pi");
  await home("claude-code", "claude", "home-offline");
  await home("claude-code", "claude", "home-reply");
  await home("codex", "codex", "home-reply");
  for (const mode of ["credit", "forbidden", "auth", "missing", "windows", "blank", "rotate", "restore", "switch", "stale", "clean", "existing", "oauth", "official", "custom", "skip", "unknown", "cancel", "offline", "retry"]) await recommended(mode);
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
