/**
 * Build first, then run with Playwright available to Node. Set UKING_TEST_CHANNEL=chrome
 * to use a local Chrome installation. No server, real Tauri commands, accounts or network.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { access } from "node:fs/promises";

const { chromium } = createRequire(import.meta.url)("playwright");
const dist = path.resolve("dist");
await access(path.join(dist, "index.html"));
const browser = await chromium.launch({ channel: process.env.UKING_TEST_CHANNEL });
const errors = [];

async function fixture(options = {}) {
  const page = await browser.newPage({
    viewport: { width: 1024, height: 690 },
    // 使用 Windows 的 DOM 渲染路径，直接读出 xterm 文本。
    ...(options.lite === "ask" ? { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" } : {}),
  });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    const file = path.resolve(dist, "." + (url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname)));
    if (url.hostname !== "fixture.invalid" || !file.startsWith(dist + path.sep)) return route.abort();
    return route.fulfill({ path: file });
  });
  await page.addInitScript(({ empty, slow, broken, mac, collapsed, legacy, lite }) => {
    if (legacy) Object.defineProperty(HTMLDialogElement.prototype, "showModal", { value: undefined });
    localStorage.setItem("uking.lang", mac ? "en" : "zh");
    localStorage.setItem("uking.theme", mac ? "dark" : "light");
    if (collapsed) localStorage.setItem("uworkspace.sidebar.collapsed", "1");
    const now = Date.now();
    const tasks = JSON.parse(localStorage.getItem("fixture.tasks") || "null") ?? (empty ? [] : [
      ["同名", "D:/demo/site", "claude", 9000],
      ["校对文档", "D:/demo/site", "codex", 1600],
      ["整理拍摄清单", "D:/demo/画册", "claude", 18],
      ["同名", "D:/user1/site", "codex", 60],
    ].map(([name, dir, tool, mins], i) => ({
      id: "demo-" + i, name, dir, tool, order: i + 1, status: "idle", kind: "tool",
      last_opened_at: now - mins * 60000, created_at: now - 10000 * 60000,
    })));
    if (lite) {
      localStorage.setItem("uking.lastChatEngine.demo-2", "uking");
      localStorage.setItem("uking.lite.approval", lite);
      window.outputs = [];
      window.opened = [];
      window.approvalId = 0;
    }
    if (legacy) {
      while (tasks.length < 346) {
        const n = tasks.length;
        tasks.push({ ...tasks[0], name: "demo " + n, dir: "D:/demo/project-" + n, id: "demo-" + n });
      }
    }
    let failed = broken;
    const detection = new Promise((resolve) => { window.finishDetection = resolve; });
    window.calls = [];
    window.addEventListener("uking:stack-updated", () => { window.detected = true; });
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
      convertFileSrc: (p) => p, transformCallback: () => 1, plugins: {},
      invoke: async (cmd, args) => {
        window.calls.push(cmd);
        switch (cmd) {
          case "panel_history_load": return null;
          case "panel_history_save": return "a".repeat(64);
          case "chat_send": {
            if (!lite) throw new Error("unexpected chat");
            window.lastTurn = [args.approvalMode, args.workspace, args.messages[0].content];
            for (const path of ["助手成果/纪要.docx", "助手成果/跟进表.xlsx"]) {
              if (args.approvalMode === "ask") {
                const approved = await new Promise(resolve => {
                  window.finishApproval = resolve;
                  args.onEvent.onmessage({ kind: "approval", id: "demo-" + ++window.approvalId, tool: "create_document", path });
                });
                if (!approved) break;
              }
              args.onEvent.onmessage({ kind: "tool", name: "create_document", phase: "result", path });
            }
            args.onEvent.onmessage({ kind: "done", status: "ok" });
            return null;
          }
          case "chat_approve":
            if (window.expired) {
              window.finishApproval(false);
              throw Error("expired");
            }
            window.finishApproval(args.approved);
            return null;
          case "term_open":
            setTimeout(() => args.onData.onmessage([...new TextEncoder().encode("report.docx")]), 50);
            return "demo-pty";
          case "produced_file_info":
            window.outputs.push(args.path);
            return { exists: true, openable: true, size: 1024 };
          case "open_produced_file":
            window.opened.push(args.path);
            return null;
          case "plugin:dialog|open": return window.projectFolder ?? null;
          case "list_tasks":
            if (failed) { failed = false; throw Error("demo"); }
            return tasks;
          case "record_task_activity":
            await window.beforeSave?.(args.updates);
            for (const [id, change] of args.updates) {
              const task = tasks.find((t) => t.id === id);
              if (change.opened) task.last_opened_at = change.opened;
              if (change.status) task.status = change.status;
            }
            break;
          case "upsert_task": tasks.unshift(args.task); break;
          case "rename_task": tasks.find((t) => t.id === args.id).name = args.name; break;
          case "get_env": return { platform: mac ? "macos" : "windows", home_dir: "D:/demo", installed: true };
          case "list_tools":
            if (slow) await detection;
            return empty ? [] : [{ id: "claude", name: "Claude Code", installed: true, action: "cli" }];
          case "get_driver_status": return { active: { claude: "xiapan" }, claude_base: "demo" };
          case "detect_stack": return { claude: { found: true } };
          case "get_device_key": return { key: "sk-demo", charged: !empty };
          case "get_setup_state": return { step: "done" };
          case "check_update": return { has_update: false };
          case "action_run": return { ok: true, data: { handoffs: [] } };
          case "action_parity_call": return { ok: true, result: { packs: [] } };
          default:
            if (cmd.startsWith("plugin:event|")) return 1;
            if (cmd === "chat_archive_snapshot") return {items:[],revision:"0".repeat(64)};
            if (cmd === "chat_archive_commit") return "1".repeat(64);
            if (cmd.startsWith("list_") || cmd === "chat_archived_list") return [];
            return null;
        }
        localStorage.setItem("fixture.tasks", JSON.stringify(tasks));
        return args.task;
      },
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => Promise.resolve() };
  }, options);
  await page.goto("https://fixture.invalid/");
  return page;
}

try {
  for (const [setting, expected] of [["full", "smart"], ["ask", "ask"]]) {
    // 连上真实表单和消息卡片，使用沙箱模拟两个助手成品。高权限不能在重开时悄悄恢复。
    const lite = await fixture({ lite: setting });
    await lite.getByTestId("resume-session").click();
    await lite.getByRole("button", { name: /写 Word 纪要/ }).first().click();
    const editor = lite.locator("textarea:visible").last();
    assert.match(await editor.inputValue(), /docx/);
    if (setting === "ask") {
      const terminal = lite.getByTitle("U-CLI（终端）", { exact: true });
      await terminal.click();
      const row = lite.locator(".xterm-rows:visible > div").filter({ hasText: "report.docx" }).first();
      await row.waitFor();
      await lite.getByTitle("U-Chat（对话）", { exact: true }).click();
      assert.equal(await row.isVisible(), false);
      assert.match(await editor.inputValue(), /docx/);
      await terminal.click();
      await row.waitFor();
      assert.deepEqual(await lite.evaluate(() => window.calls.filter(c => ["term_open", "term_close"].includes(c))), ["term_open"]);
      const box = await row.boundingBox();
      const x = box.x + 10, y = box.y + box.height / 2;
      await lite.mouse.move(x, y);
      await lite.waitForSelector(".xterm-cursor-pointer");
      await lite.mouse.click(x, y);
      await lite.waitForFunction(() => window.opened.length);
      assert.deepEqual(await lite.evaluate(() => window.opened.splice(0)), ["D:/demo/画册/report.docx"]);
      await lite.getByTitle("收起面板", { exact: true }).click();
    }
    await editor.fill("/Excel");
    await lite.getByRole("button", { name: /做 Excel 表格.*日常办公/ }).click();
    assert.match(await editor.inputValue(), /xlsx/);
    await editor.fill("demo");
    await lite.locator('button[title^="发送（"]:visible').last().click();
    const open = lite.getByTitle("用电脑上的默认程序打开", { exact: true });
    if (expected === "ask") {
      const approval = lite.getByRole("button", { name: "批准", exact: true });
      await approval.waitFor();
      assert.equal(await open.count(), 0);
      await approval.click();
      await open.first().waitFor();
      await approval.click();
    }
    await open.nth(1).waitFor();
    assert.equal(await lite.evaluate(() => window.calls.filter(c => c === "chat_approve").length),
      expected === "ask" ? 2 : 0);
    const [mode, dir, system] = await lite.evaluate(() => window.lastTurn);
    assert.equal(mode, expected);
    assert.match(system, /create_document/);
    assert.doesNotMatch(system, /generate_image|generate_video/);
    await open.nth(0).click();
    await open.nth(1).click();
    assert.deepEqual(await lite.evaluate(() => window.opened), [dir + "/助手成果/纪要.docx", dir + "/助手成果/跟进表.xlsx"]);
    if (expected === "ask") {
      await lite.evaluate(() => { window.expired = true; });
      await editor.fill("demo expired");
      await lite.locator('button[title^="发送（"]:visible').last().click();
      await lite.getByRole("button", { name: "批准", exact: true }).click();
      await lite.getByText("确认已失效，请检查任务状态", { exact: true }).waitFor();
      assert.equal(await lite.getByText("✅ 已批准", { exact: true }).count(), 2);
      assert.equal(await open.count(), 2);
    }
    await lite.close();
  }

  const p = await fixture({ slow: true });
  const resume = p.getByTestId("resume-session");
  await resume.waitFor();
  assert.match(await resume.innerText(), /整理拍摄清单/);
  assert.equal(await p.evaluate(() => calls.includes("chat_archive_snapshot")), false);
  await resume.click();
  await p.locator('[data-drop-session="demo-2"]').waitFor();
  await p.evaluate(() => window.finishDetection());
  await p.waitForFunction(() => window.detected);
  // A visible overlay owns the shortcut. A faded-out overlay left in the DOM must not block it.
  assert.deepEqual(await p.evaluate(() => {
    const overlay = document.createElement("div");
    overlay.className = "fixed inset-0";
    document.body.append(overlay);
    const press = () => document.body.dispatchEvent(new KeyboardEvent("keydown", {
      key: "k", ctrlKey: true, bubbles: true, cancelable: true,
    }));
    const visible = press();
    overlay.style.opacity = "0";
    const hidden = press();
    overlay.remove();
    return [visible, hidden];
  }), [true, false]);
  const input = p.getByRole("dialog").getByRole("combobox");
  await input.fill("不存在的对话");
  await p.keyboard.press("Enter");
  await p.getByText("没有匹配的会话").waitFor();
  await input.fill("同名");
  assert.equal(await p.getByRole("dialog").getByRole("option").count(), 2);
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true, keyCode: 229 });
  await p.getByRole("dialog").waitFor();
  await p.keyboard.press("Escape");
  await p.getByRole("dialog").waitFor({ state: "hidden" });
  await p.keyboard.press("Control+k");
  await input.fill("同名");
  await p.keyboard.press("ArrowDown");
  await p.keyboard.press("Enter");
  await p.waitForFunction(() => JSON.parse(localStorage.getItem("fixture.tasks"))[0].last_opened_at > Date.now() - 10000);
  assert.equal(await p.evaluate(() => calls.some((c) => /_send$|upsert_task|reorder_tasks/.test(c))), false);
  await p.reload();
  await resume.waitFor();
  assert.match(await resume.getAttribute("title"), /D:\/demo\/site/);
  await p.evaluate(() => window.finishDetection());
  await p.getByTestId("toolhub-tile").first().waitFor();
  assert.equal(await p.getByText("全部就绪").count(), 0);
  await p.keyboard.press("Control+k");
  await input.fill("user1 ＣＯＤＥＸ");
  await p.getByRole("dialog").getByRole("option").click();
  await p.locator('[data-drop-session="demo-3"]').waitFor();
  assert.equal(await p.locator("[data-drop-session]").first().getAttribute("data-drop-session"), "demo-0");
  await p.close();

  const mac = await fixture({ mac: true, collapsed: true });
  await mac.getByTestId("resume-session").click();
  await mac.getByTestId("recent-sessions").filter({ visible: true }).waitFor();
  await mac.keyboard.press("Meta+k");
  await mac.getByRole("dialog").getByRole("combobox").fill("校对");
  await mac.keyboard.press("Enter");
  await mac.getByText("校对文档", { exact: true }).filter({ visible: true }).first().waitFor();
  assert.equal(await mac.evaluate(() => localStorage.getItem("uworkspace.sidebar.collapsed")), "1");
  await mac.close();

  const many = await fixture({ legacy: true });
  await many.getByTestId("recent-sessions").filter({ visible: true }).click();
  const filter = many.getByRole("dialog").getByRole("combobox");
  await filter.fill("project-344");
  await filter.press("Enter");
  const current = many.locator('[data-drop-session="demo-344"][aria-current="true"]');
  await current.waitFor();
  const rect = await current.boundingBox();
  assert.ok(rect && rect.y >= 0 && rect.y + rect.height <= many.viewportSize().height);
  assert.equal(await many.evaluate(() => calls.filter((c) => c === "chat_archive_snapshot").length), 1);
  await many.close();

  const fresh = await fixture({ empty: true });
  await fresh.getByTestId("toolhub-go-setup").waitFor();
  assert.equal(await fresh.getByTestId("resume-session").count(), 0);
  assert.equal(await fresh.evaluate(() => calls.includes("upsert_task")), false);
  await fresh.getByTestId("toolhub-start").getByTestId("start-claude-chat").click();
  await fresh.waitForFunction(() => calls.includes("plugin:dialog|open"));
  assert.equal(await fresh.evaluate(() => calls.some((c) => c === "upsert_task" || c.endsWith("_send"))), false);
  await fresh.evaluate(() => { window.projectFolder = "D:/demo/选中的目录"; });
  await fresh.getByTestId("toolhub-start").getByTestId("start-claude-chat").click();
  const compose = fresh.locator("textarea:visible").first();
  assert.equal(await fresh.evaluate(() => JSON.parse(localStorage.getItem("fixture.tasks"))[0].dir), "D:/demo/选中的目录");
  assert.equal(await fresh.evaluate(() => calls.some((c) => c.endsWith("_send"))), false);
  await compose.fill("先起草一份通知");
  await compose.press("Control+Enter");
  await fresh.waitForFunction(() => calls.includes("claude_send"));
  assert.equal(await fresh.evaluate(() => JSON.parse(localStorage.getItem("fixture.tasks"))[0].name), "先起草一份通知");
  await fresh.close();

  const broken = await fixture({ broken: true });
  await broken.getByRole("button", { name: "重新读取", exact: true }).click();
  await broken.getByTestId("resume-session").waitFor();
  assert.equal(await broken.evaluate(() => calls.includes("upsert_task")), false);
  await broken.close();

  const disk = await fixture();
  await disk.getByTestId("resume-session").waitFor();
  await disk.evaluate(() => {
    window.batches = [];
    window.beforeSave = async (updates) => {
      window.batches.push(updates);
      if (window.batches.length === 1) {
        await new Promise((resolve) => { window.releaseWrite = resolve; });
        throw Error("temporarily busy");
      }
    };
  });
  await disk.getByTestId("resume-session").click();
  const row = (id) => disk.locator('[data-drop-session="demo-' + id + '"]');
  for (const id of [0, 1, 0]) await row(id).click();
  assert.equal(await disk.evaluate(() => window.batches.length), 1);
  await disk.evaluate(() => window.releaseWrite());
  await disk.waitForFunction(() => JSON.parse(localStorage.getItem("fixture.tasks"))?.[2].last_opened_at > Date.now() - 10000);
  assert.deepEqual(await disk.evaluate(() => window.batches[1].filter(([, change]) => change.opened).map(([id]) => id).sort()),
    ["demo-0", "demo-1", "demo-2"]);
  const warning = disk.getByText(/会话信息未能保存/);
  assert.equal(await warning.count(), 0);
  await disk.evaluate(() => { window.beforeSave = () => { throw Error("unwritable"); }; });
  await row(1).click();
  await warning.waitFor();
  await disk.close();
  assert.deepEqual(errors, []);
  console.log("Session navigation passed: terminal reuse and file link, smart and strict approvals, expiry, Word/Excel cards, shortcuts, startup, history, overlays, IME, reload, order, rail, first use, read retry, busy disk, save warning");
} finally {
  await browser.close();
}
