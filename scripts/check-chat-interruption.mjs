#!/usr/bin/env node
// 用真实打包界面重放本地 Channel 事件。仅访问构建目录，不启动服务、运行工具或请求模型。
import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const dist = path.resolve(process.env.UKING_TEST_DIST || "dist");
await access(path.join(dist, "index.html"));
const browser = await chromium.launch({ channel: process.env.UKING_TEST_CHANNEL });
const errors = [];
const editor = (page) => page.locator("textarea:visible").last();
const recovery = (page) => page.getByTestId("turn-recovery");

async function open(engine, options = {}, page) {
  page ??= await browser.newPage({ viewport: { width: 1080, height: 730 }, serviceWorkers: "block" });
  const files = new Map(Object.entries(options.files ?? {}));
  let version = 0;
  await page.exposeFunction("readPanel", taskId => files.get(taskId) ?? null);
  await page.exposeFunction("writePanel", ({taskId, raw, expectedRevision}) => {
    if ((files.get(taskId)?.revision ?? null) !== expectedRevision) throw Error("stale revision");
    if (files.get(taskId)?.raw === raw) return expectedRevision;
    const revision = (++version).toString(16).padStart(64, "0");
    files.set(taskId, { raw, revision });
    return revision;
  });
  page.setDefaultTimeout(10000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    const file = path.resolve(dist, "." + (url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname)));
    if (url.hostname !== "fixture.invalid" || !file.startsWith(dist + path.sep)) return route.abort();
    return route.fulfill({ path: file });
  });
  await page.addInitScript(({ engine, missing, broken, archive, nativeLegacy, repair, group, hasUpdate, blockMigration, quota }) => {
    const task = { id: "demo", name: "demo", dir: "D:/demo", tool: engine, order: 1,
      status: "idle", kind: "tool", last_opened_at: Date.now(), created_at: Date.now() };
    localStorage.setItem("uking.lang", "zh");
    if (!localStorage.getItem("fixture.started")) {
      localStorage.setItem("fixture.started", "1");
      localStorage.setItem("uking.lastChatEngine.demo", engine);
      if (repair) localStorage.setItem("uking.maint.sessions",JSON.stringify([{id:"maint-old",title:"old demo"}]));
      if (repair) sessionStorage.setItem("uking.repair-draft.demo", repair);
      if (broken) localStorage.setItem("uking.chatpanel.demo-" + engine, broken);
      if (nativeLegacy) localStorage.setItem("uking.chat.demo",nativeLegacy);
      if (archive) localStorage.setItem("fixture.archive", archive);
      if (quota) {
        localStorage.setItem("uking.chatpanel.model.claude", "demo");
        localStorage.setItem("uking.chatpanel.other-codex", "[]");
        const part = "中".repeat(100000);
        try { for (let i = 0; i < 60; i++) localStorage.setItem("filler" + i, part); }
        catch (e) { if (e.name === "QuotaExceededError") window.quotaReached = true; }
      }
      if (quota === "full") {
        // Fill the small remainder too. One failed large allocation need not block a preference.
        for (let n = 65536; n; n >>= 1) {
          try { localStorage.setItem("pad"+n, "中".repeat(n)); } catch {}
        }
        try { localStorage.setItem("uking.theme", "light"); }
        catch (e) { window.themeBlocked = e.name === "QuotaExceededError"; }
      }
      window.blockPanel = blockMigration;
    }
    window.savedPanels = {};
    window.turns = [];
    window.journal = JSON.parse(localStorage.getItem("fixture.journal") || "null");
    window.queries = [];
    window.acks = [];
    window.deliveryReports = [];
    window.finished = 0;
    window.stops = 0;
    window.files = [];
    window.installs = 0;
    window.archiveWrites = 0;
    window.archiveReads = 0;
    window.addEventListener("uking:reply-finished", () => window.finished++);
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
      convertFileSrc: () => window.badImage ? "data:,broken"
        : "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", transformCallback: () => 1, plugins: {},
      invoke: async (cmd, args) => {
        if (window.ptyEvent && ["term_window_plan", "term_attach", "term_open"].includes(cmd)) {
          const result = await window.ptyEvent(cmd, cmd === "term_open" ? [args.launchTicket,args.initialCmd] : args?.sessionId);
          if (cmd !== "term_window_plan") window.connected = true;
          return result;
        }
        switch (cmd) {
          case "term_write":
            (window.typed ??= []).push(args.data);
            return;
          case "term_open":
            (window.safety ??= []).push(["term_open",args.initialCmd ?? null]);
            return new Promise(resolve => { window.releaseOpen = () => resolve("mock"); });
          case "chat_session_archive": case "remove_task": case "term_close":
            window.safety?.push([cmd,args.sessionId ?? args.id]);
            return;
          case "panel_history_load": {
            const file = await window.readPanel(args.taskId);
            window.savedPanels[args.taskId] = file?.raw;
            return file;
          }
          case "panel_history_save":
            if (quota === "full" && args.migrating) await new Promise(resolve => setTimeout(resolve, 850));
            if (window.blockPanel) { window.denied++; throw Error("disk full"); }
            if (window.holdPanel) await new Promise(resolve => { window.releasePanel = resolve; });
            const revision = await window.writePanel(args);
            window.savedPanels[args.taskId] = args.raw;
            return revision;
          case "agent_journal_read": {
            if (!window.journal) return null;
            if (window.lateEvent) {
              window.turns.at(-1).push(window.lateEvent);
              window.lateEvent = null;
            }
            window.pages = (window.pages || 0) + 1;
            const rows = window.journal.filter(row => row.seq > args.afterSeq);
            return {entries: rows.slice(0,2), truncated: rows.length > 2};
          }
          case "agent_turn_receipt":
            window.queries.push(args);
            if (localStorage.getItem("fixture.hold")) return new Promise(resolve => { window.releaseReceipt = resolve; });
            return JSON.parse(localStorage.getItem("fixture.receipt") || "null");
          case "agent_turn_ack":
            window.acks.push(args);
            return;
          case "report_bug":
            if (args.kind === "turn_delivery") window.deliveryReports.push(args);
            return;
          case "produced_file_info":
            window.files.push([cmd, args.path]);
            if (window.holdFile) return new Promise(resolve => { window.releaseFile = resolve; });
            return { exists: args.path === "D:/demo/图片/完成 稿.png" && !localStorage.getItem("fixture.moved"),
              openable: true, size: 42, modifiedMs: 1700000000000 };
          case "allow_fs_preview":
            window.files.push([cmd, args.path, args.fileOnly]); return;
          case "open_produced_file": case "generate_image": case "generate_image_edit":
            window.files.push([cmd, args.path]); return;
          case "chat_send": case "claude_send": case "codex_send":
            await window.recordSend?.(args.messages);
            return new Promise((resolve) => window.turns.push({
              cmd, mode: args.approvalMode, workspace: args.workspace, task: args.taskId, id: args.turnId, fresh: args.freshContext, text: args.prompt ?? args.messages.at(-1).content,
              push: (event) => args.onEvent.onmessage(event), release: resolve,
            }));
          case "chat_interrupt": case "claude_interrupt": case "codex_interrupt":
            window.stops++;
            window.stopTarget = { task: args.taskId, id: args.turnId };
            return;
          case "chat_archive_load":
            if (args.sessionId === "maint-old") return [{type:"text",role:"assistant",content:"old response"}];
            return [];
          case "chat_archive_snapshot":
            window.archiveReads++;
            return { revision: String(window.archiveWrites).padStart(64,"0"),
              items: window.readArchive ? await window.readArchive() : JSON.parse(localStorage.getItem("fixture.archive") || "[]") };
          case "chat_archive_commit": {
            if (args.expectedRevision !== String(window.archiveWrites).padStart(64,"0")) throw Error("stale");
            if (window.saveBlocked) throw new Error("demo save failed");
            const last = args.items.findLast((row) => row.role === "user");
            if (last?.gap?.status === "pending" && last.content === window.holdPending) {
              window.pendingSnapshot = args.items;
              await new Promise((resolve, reject) => {
                window.releasePending = (ok) => {
                  window.holdPending = window.releasePending = undefined;
                  if (ok) resolve();
                  else reject(new Error("demo pending save failed"));
                };
              });
            }
            if (window.writeArchive) await window.writeArchive(args.items);
            else localStorage.setItem("fixture.archive", JSON.stringify(args.items));
            window.archiveWrites++;
            window.lastQueued = args.items.find((row) => row.queued)?.queued;
            return String(window.archiveWrites).padStart(64,"0");
          }
          case "list_tasks": return group ? [task, {...task,id:"other",name:"other"}] : [task];
          case "get_env": return { platform: "windows", home_dir: "D:/demo", installed: true };
          case "list_tools": return [{ id: "claude", name: "Claude Code", installed: !missing, action: "cli" }];
          case "get_driver_status": return { active: { codex: "official" }, codex_provider: "official" };
          case "detect_stack": return { claude: { found: !missing }, codex: { found: true } };
          case "get_device_key": return { key: "sk-demo", charged: true };
          case "get_setup_state": return { step: "done" };
          case "check_update": return hasUpdate
            ? { checked_ok: true, has_update: true, current: "1.0.0", latest: "1.0.1", notes: "demo" }
            : { has_update: false };
          case "action_run": return { ok: true, data: { handoffs: [] } };
          case "install_tool": window.installs++; return;
          case "action_parity_call":
            if (JSON.stringify(args).includes("runtime.aitool.install")) window.installs++;
            return { ok: true, result: { packs: [] } };
          default:
            if (cmd.startsWith("plugin:event|")) return 1;
            if (cmd.startsWith("list_") || cmd === "chat_archived_list") return [];
            return null;
        }
      },
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => Promise.resolve() };
  }, { engine, ...options });
  await page.goto("https://fixture.invalid/");
  await page.getByTestId("resume-session").click();
  await editor(page).waitFor();
  return page;
}

async function send(page, text) {
  await editor(page).fill(text);
  await editor(page).press("Control+Enter");
  await page.waitForFunction((text) => window.turns.at(-1)?.text === text, text);
  // The native call can precede React committing the running state. Do not
  // mistake the previous turn's recovery card for this turn's result.
  if (await page.evaluate(() => window.turns.at(-1)?.cmd !== "chat_send")) {
    await page.getByTitle("停止这一轮").waitFor();
    await recovery(page).waitFor({ state: "hidden" });
  }
}

async function finish(page, events, status) {
  await page.evaluate(({ events, status }) => {
    const { push, release } = window.turns.at(-1);
    for (const event of events) push(event);
    if (status) push({ kind: "done", status, stall_secs: 300 });
    release();
  }, { events, status });
  await page.waitForFunction(() => window.finished === window.turns.length);
}

async function reload(page) {
  await page.reload();
  await page.getByTestId("resume-session").click();
  await recovery(page).waitFor();
  assert.equal(await page.evaluate(() => window.turns.length), 0);
}

async function checkPendingDispatch(accept) {
  const page = await open("uking");
  await send(page, "demo 首轮");
  for (const text of ["demo 队首", "demo 队尾"]) {
    await editor(page).fill(text);
    await editor(page).press("Control+Enter");
  }
  await page.waitForFunction(() => window.lastQueued?.length === 2);
  await page.evaluate(() => { window.holdPending = "demo 队首"; });
  await finish(page, [{ kind: "delta", text: "demo 首轮完成" }], "ok");
  await page.waitForFunction(() => !!window.releasePending);
  const pending = await page.evaluate(() => JSON.parse(JSON.stringify(window.pendingSnapshot)));
  assert.deepEqual(pending.at(-1), {
    type: "text", role: "user", content: "demo 队首", gap: { status: "pending", turnId: pending.at(-1).gap.turnId, received: 0 }, queued: ["demo 队尾"],
  });
  assert.ok(pending.at(-1).gap.turnId);
  assert.equal(pending[0].queued, undefined);
  assert.deepEqual(await page.evaluate(() => window.lastQueued), ["demo 队首", "demo 队尾"]);
  assert.equal(await page.evaluate(() => window.turns.length), 1);
  await page.evaluate((ok) => window.releasePending(ok), accept);
  if (!accept) {
    await page.getByText(/未能保存这次对话/).waitFor();
    await page.getByRole("button", { name: "demo 队尾" }).waitFor();
    assert.equal(await page.getByTitle("清空对话（这个会话从头开始）").count(), 0);
    assert.equal(await page.evaluate(() => window.turns.length), 1);
    await page.getByRole("button", { name: "demo 队首" }).click();
    await page.waitForFunction(() => window.lastQueued?.length === 1);
    // 手动取回后再次提交也必须经过同一扇门。拒绝写入后保留输入，用户可以重试。
    await page.evaluate(() => { window.holdPending = "demo 队首"; });
    await editor(page).press("Control+Enter");
    await page.waitForFunction(() => !!window.releasePending);
    assert.equal(await page.evaluate(() => window.turns.length), 1);
    await page.evaluate(() => window.releasePending(false));
    await page.waitForFunction(() => [...document.querySelectorAll("textarea")].some((el) => el.value === "demo 队首"));
    assert.equal(await page.evaluate(() => window.turns.length), 1);
    await send(page, "demo 队首");
  }
  await page.waitForFunction(() => window.turns.length === 2);
  assert.deepEqual(await page.evaluate(() => window.turns.map((turn) => turn.text)), ["demo 首轮", "demo 队首"]);
  const dispatched = await page.evaluate(() => JSON.parse(localStorage.getItem("fixture.archive")));
  const turnId = await page.evaluate(() => window.turns[1].id);
  if (!accept) assert.notEqual(turnId, pending.at(-1).gap.turnId);
  else assert.equal(turnId, pending.at(-1).gap.turnId);
  pending.at(-1).gap.turnId = turnId;
  assert.deepEqual(dispatched, pending);
  await reload(page);
  await page.getByRole("button", { name: "demo 队尾" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "demo 队首" }).count(), 0);
  assert.equal(await page.evaluate(() => window.turns.length), 0);
  await page.close();
}

async function checkFullStartupAndLateReceipt() {
  const old = JSON.stringify([
    {kind:"tool", id:"demo", name:"Read", output:"文".repeat(3000000), done:true},
    {kind:"text", role:"user", text:"demo pending", gap:{status:"pending"}},
  ]);
  const page = await open("claude", { broken:old, quota:"full" });
  await recovery(page).waitFor();
  assert.equal(await page.evaluate(() => window.themeBlocked), true);
  assert.equal(await page.evaluate(async () => (await window.readPanel("demo-claude")).raw), old);
  await page.evaluate(() => {
    window.holdPanel = true;
    const later = window.setTimeout.bind(window);
    window.setTimeout = (fn, ms, ...args) => later(fn, ms === 30000 ? 200 : ms, ...args);
  });
  await editor(page).fill("demo manual retry");
  await editor(page).press("Control+Enter");
  await page.waitForFunction(() => !!window.releasePanel);
  await page.getByText(/未能保存本轮请求/).waitFor();
  assert.equal(await editor(page).inputValue(), "demo manual retry");
  await page.evaluate(() => { window.holdPanel = false; window.releasePanel(); });
  await page.waitForFunction(() => window.savedPanels["demo-claude"].includes("demo manual retry"));
  assert.equal(await page.evaluate(() => window.turns.length), 0);
  await send(page,"demo manual retry");
  await finish(page,[{kind:"text",text:"demo recovered"}],"ok");
  await page.waitForFunction(() => window.acks.length === 1);
  assert.deepEqual(await page.evaluate(async () => {
    const rows = JSON.parse((await window.readPanel("demo-claude")).raw);
    return [window.turns.length,rows.length,rows.at(-1).text];
  }), [1,4,"demo recovered"]);
  await page.close();
  console.log("passed completely full startup, late receipt and explicit retry without replay");
}

async function checkPanelMigration() {
  const old = JSON.stringify([
    {kind:"text", role:"user", text:"demo imported"},
    {kind:"tool", id:"demo", name:"Write", done:true, input:{content:"文".repeat(30000)}, output:"demo saved"},
    {kind:"text", role:"assistant", text:"demo answer"},
  ]);
  const page = await open("claude", { broken: old, quota: true });
  await page.getByText("demo imported", {exact:true}).waitFor();
  await page.waitForFunction(() => !localStorage.getItem("uking.chatpanel.other-codex"));
  assert.deepEqual(await page.evaluate(async () => [
    window.quotaReached, localStorage.getItem("uking.chatpanel.demo-claude"),
    localStorage.getItem("uking.chatpanel.model.claude"),
    (await window.readPanel("other-codex")).raw, (await window.readPanel("demo-claude")).raw,
  ]), [true, null, "demo", "[]", old]);
  await page.evaluate(() => { window.holdPanel = true; });
  await editor(page).fill("demo after migration");
  await editor(page).press("Control+Enter");
  await page.waitForFunction(() => !!window.releasePanel);
  assert.equal(await page.evaluate(() => window.turns.length), 0);
  await page.evaluate(() => { window.holdPanel = false; window.releasePanel(); });
  await page.waitForFunction(() => window.turns.length === 1);
  await finish(page, [{kind:"text", text:"demo complete"}], "ok");
  await page.waitForFunction(() => window.acks.length === 1);
  const rows = await page.evaluate(async () => JSON.parse((await window.readPanel("demo-claude")).raw));
  assert.deepEqual(rows.slice(0,3), JSON.parse(old));
  assert.equal(rows.at(-1).text, "demo complete");
  await page.reload();
  await page.getByTestId("resume-session").click();
  await page.getByText("demo complete", {exact:true}).waitFor();
  assert.equal(await page.getByText("demo imported", {exact:true}).count(), 1);
  assert.equal(await page.evaluate(() => window.turns.length), 0);
  await page.close();

  const blocked = await open("codex", { broken: old, blockMigration: true });
  await blocked.getByText(/无法读取或迁移对话/).waitFor();
  assert.equal(await blocked.evaluate(() => localStorage.getItem("uking.chatpanel.demo-codex")), old);
  await blocked.evaluate(() => { window.blockPanel = false; });
  await blocked.getByRole("button", {name:"重新读取对话"}).click();
  await blocked.getByText("demo imported", {exact:true}).waitFor();
  assert.equal(await blocked.evaluate(() => localStorage.getItem("uking.chatpanel.demo-codex")), null);
  await blocked.close();

  for (const raw of [old, "[]"]) {
    const file = {raw, revision:"b".repeat(64)};
    const existing = await open("claude", { broken: old, files: {"demo-claude": file} });
    if (raw === old) await existing.getByText("demo imported", {exact:true}).waitFor();
    else await existing.getByText(/无法读取或迁移对话/).waitFor();
    assert.equal(await existing.evaluate(() => localStorage.getItem("uking.chatpanel.demo-claude")), raw === old ? null : old);
    assert.deepEqual(await existing.evaluate(() => window.readPanel("demo-claude")), file);
    assert.equal(await existing.evaluate(() => window.turns.length), 0);
    await existing.close();
  }
  console.log("passed quota exhaustion, unopened sessions, cold migration, no replay, write barrier, retry and conflicts");
}

async function checkPanelRecovery() {
  const page = await open("claude");
  await send(page, "demo saved first");
  const id = await page.evaluate(() => window.turns[0].id);
  const key = { taskId: "demo-claude", turnId: id, engine: "claude" };
  await page.evaluate(() => {
    const { push } = window.turns[0];
    push({ kind: "command" });
    push({ kind: "text", text: "demo beginning" });
    push({ kind: "usage" });
  });
  await page.waitForFunction(() => JSON.parse(window.savedPanels["demo-claude"])[0].gap.received === 3);
  await page.evaluate(() => {
    // A failed file commit must leave the previous checkpoint and receipt intact.
    window.denied = 0;
    window.blockPanel = true;
    const receipt = { events: 3, done: { kind: "done", status: "ok" }, finalText: "demo beginning and end" };
    localStorage.setItem("fixture.receipt", JSON.stringify(receipt));
    const { push, release } = window.turns[0];
    push(receipt.done);
    release(receipt);
  });
  await page.getByText("demo beginning and end", {exact:true}).waitFor();
  await page.getByText(/未能保存这次对话/).waitFor();
  assert.equal(await page.evaluate(() => window.denied), 1);
  assert.deepEqual(await page.evaluate(() => window.acks), []);
  await editor(page).fill("demo never sent");
  await editor(page).press("Control+Enter");
  await page.getByText(/尚未发送/).waitFor();
  assert.equal(await editor(page).inputValue(), "demo never sent");
  assert.equal(await page.evaluate(() => window.turns.length), 1);
  await page.reload();
  await page.getByTestId("resume-session").click();
  await page.getByText("demo beginning and end", {exact:true}).waitFor();
  await page.waitForFunction(() => window.acks.length === 1);
  assert.deepEqual(await page.evaluate(() => [window.queries, window.acks]), [[key], [key]]);
  const restored = await page.evaluate(async () => JSON.parse((await window.readPanel("demo-claude"))?.raw));
  assert.equal(restored[0].gap, undefined);
  assert.equal(restored.filter(row => row.role === "assistant").length, 1);
  assert.equal(restored[1].text, "demo beginning and end");
  assert.equal(await recovery(page).count(), 0);
  assert.equal(await page.evaluate(() => window.turns.length + window.deliveryReports.length), 0);
  await page.close();

  const partial = await open("claude");
  await send(partial, "demo missing steps");
  await reload(partial);
  await partial.waitForFunction(() => window.queries.length === 1);
  await partial.evaluate(() => localStorage.setItem("fixture.receipt", JSON.stringify({
    events: 3, done: {kind:"done", status:"ok"}, finalText: "demo late answer",
  })));
  await partial.getByTestId("review-turn").click();
  await partial.getByTestId("check-receipt").click();
  await partial.getByText("demo late answer", {exact:true}).waitFor();
  assert.equal(await recovery(partial).count(), 1);
  assert.equal(await partial.evaluate(() => window.turns.length + window.acks.length), 0);
  await reload(partial);
  await partial.getByText("demo late answer", {exact:true}).waitFor();
  assert.equal(await partial.evaluate(() => window.queries.length + window.acks.length), 0);
  await partial.close();

  const delayed = await open("claude");
  await send(delayed, "demo first");
  await delayed.evaluate(() => localStorage.setItem("fixture.hold", "1"));
  await reload(delayed);
  await delayed.waitForFunction(() => !!window.releaseReceipt);
  await send(delayed, "demo second");
  await delayed.evaluate(() => window.releaseReceipt({ events: 0, done: { kind: "done", status: "ok" }, finalText: "demo stale" }));
  await finish(delayed, [{kind:"text_done", text:"demo next"}], "ok");
  await delayed.waitForFunction(() => window.acks.length && window.savedPanels["demo-claude"]?.includes("demo next"));
  assert.equal(await delayed.getByText("demo stale").count(), 0);
  assert.equal(await delayed.evaluate(() => window.acks.length === 1 && window.acks[0].turnId === window.turns[0].id), true);
  await delayed.close();

  const codex = await open("codex");
  await send(codex, "demo only a tool");
  await codex.evaluate(() => {
    window.turns[0].push({kind:"tool_start", name:"Write", id:"demo"});
    localStorage.setItem("fixture.receipt", JSON.stringify({events:1, done:{kind:"done", status:"timeout"}, finalText:"demo forbidden"}));
  });
  await codex.waitForFunction(() => window.savedPanels["demo-codex"]?.includes('"received":1'));
  await reload(codex);
  await codex.getByText("上轮在使用工具时超时", {exact:true}).waitFor();
  assert.equal(await codex.getByText("demo forbidden").count(), 0);
  assert.equal(await codex.evaluate(() => window.acks.length), 0);
  await codex.close();

  const legacy = await open("claude", {broken: JSON.stringify([{kind:"text",role:"user",text:"demo old",gap:{status:"pending"}}])});
  await recovery(legacy).waitFor();
  await legacy.waitForFunction(() => window.deliveryReports.length === 1);
  assert.deepEqual(await legacy.evaluate(() => [window.queries.length, window.deliveryReports[0].detail]), [0, "received=unknown expected=unknown"]);
  await legacy.close();
  const corrupt = await open("claude", {broken: JSON.stringify([{kind:"text",role:"user",text:"demo",gap:{status:"pending",received:"demo private"}}])});
  await corrupt.getByText(/无法读取或迁移对话/).waitFor();
  assert.equal(await corrupt.evaluate(() => window.queries.length + window.deliveryReports.length), 0);
  await corrupt.close();
  console.log("passed disk failure, cold and late receipts, known gaps and stale turn isolation");
}

async function checkDoneOrdering() {
  const page = await open("uking");
  await send(page, "demo early done");
  await page.evaluate(() => {
    const { push, release } = window.turns[0];
    const done = { kind: "done", status: "ok" };
    push(done);
    release({ events: 2, done });
    setTimeout(() => {
      push({ kind: "delta", text: "demo late" });
      push({ kind: "delta", text: " body" });
    }, 30);
  });
  await page.getByText("demo late body", {exact:true}).waitFor();
  await page.waitForFunction(() => window.acks.length === 1);
  assert.equal(await recovery(page).count(), 0);
  for (const [status, events] of [["cancelled", 1], ["ok", -1], ["ok", 0]]) {
    await send(page, `demo conflict ${events}`);
    await editor(page).fill("demo paused");
    await editor(page).press("Control+Enter");
    await page.waitForFunction(() => window.lastQueued?.length === 1);
    await page.evaluate(({ status, events }) => {
      const { push, release } = window.turns.at(-1);
      push({kind:"delta", text:"demo uncertain"});
      push({kind:"done", status:"ok"});
      release({events, done:{kind:"done",status}});
    }, {status, events});
    await page.getByText("排队消息已暂停，点击放入输入框").waitFor();
    await page.getByRole("button", {name:"demo paused"}).click();
    await page.waitForFunction(() => !window.lastQueued);
    assert.equal(await page.evaluate(() => window.acks.length), 1);
  }
  assert.equal(await page.evaluate(() => window.turns.length), 4);
  await page.close();

  const reopened = await open("uking");
  await send(reopened, "demo local");
  await reopened.evaluate(() => window.turns[0].push({kind:"delta", text:"demo saved"}));
  await editor(reopened).fill("demo remain paused");
  await editor(reopened).press("Control+Enter");
  await reopened.waitForFunction(() => window.lastQueued?.length === 1);
  const turnId = await reopened.evaluate(() => {
    localStorage.setItem("fixture.receipt", JSON.stringify({events:1,done:{kind:"done",status:"ok"}}));
    return window.turns[0].id;
  });
  await reopened.reload();
  await reopened.getByTestId("resume-session").click();
  await reopened.getByText("排队消息已暂停，点击放入输入框").waitFor();
  await reopened.waitForFunction(() => window.acks.length === 1);
  assert.deepEqual(await reopened.evaluate(() => window.acks), [{engine:"chat", taskId:"demo", turnId}]);
  assert.equal(await recovery(reopened).count(), 0);
  assert.equal(await reopened.evaluate(() => window.turns.length), 0);
  await reopened.getByRole("button", {name:"demo remain paused"}).click();
  assert.equal(await editor(reopened).inputValue(), "demo remain paused");
  await reopened.close();
  console.log("passed done before body, conflicting status, invalid counts and paused queue after recovery");
}

// 真正终止本次启动的浏览器进程。存档走独立的临时文件，模拟桌面端 IPC 已确认的写入。
async function checkCrashRecovery() {
  const root = await mkdtemp(path.join(tmpdir(), "uking-chat-"));
  const profile = path.join(root, "profile");
  const archive = path.join(root, "demo.json");
  const requests = [];
  let context;
  async function start() {
    context = await chromium.launchPersistentContext(profile, {
      channel: process.env.UKING_TEST_CHANNEL, headless: true, serviceWorkers: "block",
      args: ["--enable-automation", "--disable-background-networking"], viewport: { width: 1080, height: 730 },
    });
    await context.exposeFunction("readArchive", async () => JSON.parse(await readFile(archive, "utf8")));
    await context.exposeFunction("writeArchive", async (rows) => {
      await writeFile(archive + ".tmp", JSON.stringify(rows));
      await rename(archive + ".tmp", archive);
    });
    await context.exposeFunction("recordSend", (messages) => { requests.push(messages); });
    return open("uking", {}, context.pages()[0]);
  }
  try {
    await writeFile(archive, "[]");
    const page = await start();
    await send(page, "demo 写一次");
    await page.evaluate(() => {
      const { push } = window.turns[0];
      push({ kind: "delta", text: "demo 已保存进度" });
      push({ kind: "tool", name: "write_file", phase: "start", path: "demo.txt" });
    });
    for (const text of ["demo 待发一", "demo 待发二"]) {
      await editor(page).fill(text);
      await editor(page).press("Control+Enter");
      await page.getByText(text, { exact: true }).waitFor();
    }
    await page.waitForFunction(() => window.lastQueued?.length === 2);
    const before = await readFile(archive, "utf8");
    assert.deepEqual(JSON.parse(before)[0].queued, ["demo 待发一", "demo 待发二"]);
    assert.match(before, /demo 已保存进度/);
    const cdp = await context.browser().newBrowserCDPSession();
    const command = await cdp.send("Browser.getBrowserCommandLine");
    assert.ok(command.arguments.includes("--user-data-dir=" + profile));
    const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
    const pid = processInfo.find((p) => p.type === "browser")?.id;
    assert.ok(Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid);
    const closed = context.waitForEvent("close", { timeout: 10000 });
    process.kill(pid, "SIGKILL");
    await closed;
    const reopened = await start();
    await recovery(reopened).waitFor();
    await reopened.getByText("demo 已保存进度", { exact: true }).waitFor();
    await reopened.getByText(/结果待核对.*demo\.txt/).waitFor();
    await reopened.getByText("排队消息已暂停，点击放入输入框").waitFor();
    await reopened.getByTestId("review-turn").click();
    await reopened.getByTestId("draft-progress-check").click();
    const draft = await editor(reopened).inputValue();
    assert.match(draft, /不要运行命令/);
    assert.equal(requests.length, 1);
    assert.equal(await reopened.evaluate(() => window.archiveWrites), 0);
    assert.equal(await readFile(archive, "utf8"), before);
    // 主动发送核对草稿也不能附带未发送队列，核对结束后仍须逐条取回。
    await send(reopened, draft);
    assert.doesNotMatch(JSON.stringify(requests[1]), /demo 待发/);
    await finish(reopened, [{ kind: "delta", text: "demo 已核对" }], "ok");
    await reopened.getByRole("button", { name: "demo 待发二" }).click();
    assert.equal(await editor(reopened).inputValue(), "demo 待发二");
    await reopened.getByRole("button", { name: "demo 待发一" }).waitFor();
    assert.equal(requests.length, 2);
    console.log("passed isolated browser kill, restart, saved progress and paused queue without replay");
  } finally {
    await context?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function checkDraftPerformance(engine, size) {
  const output = "demo-line\n".repeat(40);
  const rows = Array.from({ length: size }, (_, i) => engine === "uking"
    ? { type: "tool", phase: "done", name: "run_command", command: "demo", output }
    : { kind: "tool", id: String(i), name: "Read", input: { file_path: "demo.txt" }, output, done: true });
  const raw = JSON.stringify(rows);
  const page = await open(engine, engine === "uking" ? { archive: raw } : { broken: raw });
  if (size > 250) await page.getByTestId("earlier-history").click();
  await page.waitForFunction(n => document.querySelectorAll("button").length >= n, size);
  const result = await editor(page).evaluate(async (el, output) => {
    // 用工具输出的行数计算作探针，避免按开发机的绝对耗时判定 CI 成败。
    const split = String.prototype.split;
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    const times = [];
    let scans = 0;
    String.prototype.split = function (...args) {
      if (String(this) === output) scans++;
      return split.apply(this, args);
    };
    try {
      for (let i = 0; i < 29; i++) {
        const start = performance.now();
        set.call(el, el.value + "测");
        el.dispatchEvent(new InputEvent("input", { data: "测", bubbles: true }));
        await Promise.resolve();
        void el.offsetHeight;
        if (i >= 5) times.push(performance.now() - start);
      }
    } finally {
      String.prototype.split = split;
    }
    return { scans, medianMs: times.sort((a, b) => a - b)[12] };
  }, output);
  console.log("draft", engine, size, result);
  assert.equal(result.scans, 0);
  assert.equal(await editor(page).inputValue(), "测".repeat(29));
  assert.equal(await page.evaluate(() => window.turns.length), 0);
  await page.close();
}

async function checkBilling() {
  const page = await open("claude");
  await page.evaluate(() => {
    const api = window.__TAURI_INTERNALS__;
    const base = api.invoke;
    window.scans = 0;
    api.invoke = async (cmd, args) => {
      if (cmd === "query_usage_breakdown") {
        if (args.days === 7) throw new Error("demo offline");
        return { days: args.days, items: args.days === 1 ? [] : [{ cny: 1.25 }, { cny: 2.5 }] };
      }
      if (cmd === "query_local_usage") {
        window.scans++;
        const bill = { days: args.days, items: [{ model: "demo", count: 2, cny: args.days }] };
        if (args.days === 30) await new Promise(resolve => { window.resumeScan = resolve; });
        return bill;
      }
      if (cmd === "get_usage_trend") return { daily: [
        { date: "2026-01-01", observed_cny: null }, { date: "2026-01-02", observed_cny: 0.55 },
      ], today_tokens: 990000, week_tokens: 990000 };
      return base(cmd, args);
    };
  });
  await page.getByText("AI 设置", { exact: true }).first().click();
  const usage = page.getByText("用量账单", { exact: true });
  await usage.waitFor();
  assert.equal(await page.evaluate(() => window.scans), 0);
  await usage.click();
  for (const label of ["虾盘云钱包实扣", "¥0.00", "暂未查到", "¥3.75"]) {
    await page.getByText(label, { exact: true }).first().waitFor();
  }
  await page.getByText("¥0.55", { exact: true }).waitFor({ state: "attached" });
  assert.equal(await page.evaluate(() => window.scans), 0);
  await page.getByTestId("toggle-estimates").click();
  await page.waitForFunction(() => !!window.resumeScan);
  await page.getByRole("button", { name: "7 天", exact: true }).click();
  await page.getByText("¥7.00", { exact: true }).first().waitFor();
  assert.equal(await page.getByText("晒用量报告", { exact: true }).count(), 0);
  await page.evaluate(() => window.resumeScan());
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.getByText("¥30.00", { exact: true }).count(), 0);
  assert.equal(await page.getByText(/预估合计\s*¥7\.00/).count(), 1);
  await page.getByTestId("toggle-estimates").click();
  assert.equal(await page.getByText(/预估合计/).count(), 0);
  assert.equal(await page.evaluate(() => window.scans), 2);
  assert.equal(await page.evaluate(() => window.turns.length), 0);
  await page.close();
  console.log("passed billed totals, unavailable period and late local estimate");
}

async function checkUpdateHandoff() {
  const page = await open("claude", { hasUpdate: true });
  const button = page.getByTestId("sidebar-update");
  await button.waitFor();
  await page.evaluate(() => {
    const api = window.__TAURI_INTERNALS__;
    const previous = api.invoke;
    window.checks = window.updates = 0;
    api.invoke = async (cmd, args) => {
      if (cmd === "term_active_ids") {
        window.checks++;
        return new Promise(resolve => { window.allow = () => resolve([]); });
      }
      if (cmd === "plugin:event|listen" && args.event === "uking:update_progress" && window.checks === 1) {
        throw new Error("demo listener unavailable");
      }
      if (cmd === "self_update") {
        window.updates++;
        if (window.updates === 1) throw new Error("demo busy");
        return;
      }
      return previous(cmd, args);
    };
  });
  for (let i = 1; i <= 3; i++) {
    await button.evaluate(el => { el.click(); el.click(); });
    await page.getByRole("status").filter({ hasText: "检查中" }).waitFor();
    assert.equal(await button.isDisabled(), true);
    assert.equal(await page.evaluate(() => window.checks), i);
    await page.evaluate(() => window.allow());
    if (i < 3) await page.waitForFunction(() => !document.querySelector('[data-testid="sidebar-update"]').disabled);
    assert.equal(await page.evaluate(() => window.updates), i - 1);
  }
  await page.getByRole("status").filter({ hasText: "100%" }).waitFor();
  assert.equal(await button.isDisabled(), true);
  assert.deepEqual(errors, []);
  await page.close();
  console.log("passed update double click, listener failure, retry and restart handoff");
}

async function measureLongHistory() {
  const data = Array.from({length:5000}, (_,i) => i%4 === 0
    ? {kind:"tool", name:"Write", id:String(i), done:true, input:{content:"文".repeat(300)}, output:"ok-"+i}
    : i%4 === 1 ? {kind:"usage",inTok:i,outTok:10}
    : {kind:"text",role:i%2?"assistant":"user",text:"sample-"+i});
  const raw=JSON.stringify(data);
  const start=Date.now();
  const p=await open("claude", {files:{"demo-claude":{raw,revision:"a".repeat(64)}}});
  await p.getByText("sample-4999",{exact:true}).waitFor();
  console.log("long history", JSON.stringify({ms:Date.now()-start,bytes:Buffer.byteLength(raw),nodes:await p.locator("*").count()}));
  assert.equal(await p.getByText("sample-2",{exact:true}).count(),0);
  await send(p,"demo tail");
  // 统计整批真实片段，不用机器相关的耗时阈值判定 CI 结果。
  const burstMs = await p.evaluate(async () => {
    const {push} = window.turns.at(-1);
    const start = performance.now();
    for (let i=0;i<3000;i++) push({kind:"text",text:"a"});
    push({kind:"text_done",text:"demo persisted"});
    while (!document.body.textContent.includes("demo persisted")) {
      if (performance.now() - start > 10000) throw Error("stream did not settle");
      await new Promise(requestAnimationFrame);
    }
    return performance.now() - start;
  });
  console.log("5000 history rows + 3000 deltas", burstMs, "ms");
  await p.waitForFunction(() => window.savedPanels["demo-claude"]?.includes('"received":3001'));
  await finish(p,[],"ok");
  await p.waitForFunction(() => window.acks.length === 1);
  const saved = await p.evaluate(async () => JSON.parse((await window.readPanel("demo-claude")).raw));
  assert.deepEqual(saved.slice(0,data.length),data);
  assert.equal(saved.at(-1).text,"demo persisted");
  await p.reload();
  await p.getByTestId("resume-session").click();
  await p.getByText("demo persisted",{exact:true}).waitFor();
  await p.getByTestId("earlier-history").click();
  await p.getByText("sample-2",{exact:true}).waitFor();
  assert.equal(await p.evaluate(() => window.turns.length),0);
  await p.close();
  console.log("passed folded save and full 5000-row history after reload");
}

async function checkNativeConflict() {
  const nativeLegacy = JSON.stringify([{type:"text",role:"user",content:"demo original",extra:"preserve"}]);
  const conflict = await open("uking",{nativeLegacy,archive:JSON.stringify([
    {type:"text",role:"user",content:"other"},{type:"text",role:"assistant",content:"new answer"},
  ])});
  await conflict.waitForFunction(() => window.archiveReads >= 2);
  assert.deepEqual(await conflict.evaluate(() => [localStorage.getItem("uking.chat.demo"),window.archiveWrites,window.acks.length,window.turns.length]),[nativeLegacy,0,0,0]);
  await conflict.close();
  const p = await open("uking",{nativeLegacy});
  await p.waitForFunction(() => !localStorage.getItem("uking.chat.demo"));
  assert.equal(await p.evaluate(() => localStorage.getItem("fixture.archive")),nativeLegacy);
  await p.evaluate(() => { window.archiveWrites++; });
  await editor(p).fill("stale draft");
  await editor(p).press("Control+Enter");
  await p.getByText(/未能保存这次对话/).waitFor();
  assert.equal(await editor(p).inputValue(),"stale draft");
  assert.deepEqual(await p.evaluate(() => [window.turns.length,window.acks.length,localStorage.getItem("fixture.archive")]),[0,0,nativeLegacy]);
  await p.close();
  console.log("passed divergent native history, stale writer, draft retained, zero dispatch and zero ack");
}

async function checkRepairDraft() {
  const app = await readFile("src/App.tsx","utf8");
  assert.equal((app.match(/on(?:AskAI|AskAiToFix|HandoffToAssistant)=\{openRepairDraft\}/g) || []).length,4);
  const p = await open("uking", { repair:"demo repair" });
  assert.equal(await editor(p).inputValue(),"demo repair");
  await p.getByText("旧维护记录（只读）").click();
  await p.getByText("old demo").click();
  await p.getByText(/old response/).waitFor();
  assert.equal(await p.evaluate(() => window.archiveWrites),0);
  await editor(p).fill("demo edited");
  await p.waitForFunction(() => sessionStorage.getItem("uking.repair-draft.demo") === "demo edited");
  assert.equal(await p.evaluate(() => window.turns.length),0);
  await p.reload();
  await p.getByTestId("resume-session").click();
  await editor(p).waitFor();
  assert.equal(await editor(p).inputValue(),"demo edited");
  assert.equal(await p.evaluate(() => window.turns.length),0);
  await send(p,"demo edited");
  assert.deepEqual(await p.evaluate(() => window.turns.map(t => [t.mode,t.workspace])),[["ask",null]]);
  await p.close();
  console.log("passed four repair bindings, editable draft, reload, no inherited workspace and single manual send");
}

async function checkWorkspaceSafety() {
  for (const group of [false, true]) {
    const p = await open("claude", { group, broken: JSON.stringify([{kind:"text", role:"user", text:"demo terminal"}]) });
    await p.getByText("demo terminal", {exact:true}).waitFor();
    await p.getByTitle("U-CLI（终端）").click();
    await p.waitForFunction(() => window.releaseOpen);
    await p.getByTitle("U-Chat（对话）").click();
    const archive = group ? p.getByTitle(/^归档整个项目/).first() : p.getByTitle(/^归档这个会话/).first();
    await archive.evaluate(b => b.click());
    await p.getByText(group ? /已保留 1 个会话/ : /请先处理未发草稿/).first().waitFor();
    await p.evaluate(() => window.releaseOpen());
    await p.getByTitle("U-CLI（终端）").click();
    await p.getByTitle("U-Chat（对话）").click();
    await p.getByTitle(/^归档这个会话/).first().evaluate(b => b.click());
    assert.deepEqual(await p.evaluate(() => window.safety.filter(a => a[1] !== "other")), [["term_open",null]]);
    await p.getByTitle("U-CLI（终端）").click();
    if (!group) {
      await p.getByTitle("收起对话列，终端/预览全屏").click();
      await p.getByTitle("展开对话列").click();
      const paste = () => p.locator(".xterm-helper-textarea").first().evaluate(el => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain","echo 一\necho 二\n");
        el.dispatchEvent(new ClipboardEvent("paste", {clipboardData, bubbles:true, cancelable:true}));
      });
      await paste();
      const review = p.getByTestId("terminal-paste-review");
      await review.waitFor();
      await review.getByText("取消").click();
      assert.deepEqual(await p.evaluate(() => window.typed ?? []),[]);
      await paste();
      await review.locator("textarea").fill("echo 测试");
      await review.getByRole("button",{name:"贴到输入行"}).click();
      await p.waitForFunction(() => window.typed?.length);
      assert.equal(await p.evaluate(() => window.typed.join("")),"echo 测试");
    }
    await p.getByTitle("关闭此终端").first().evaluate(b => b.click());
    await p.waitForFunction(() => window.safety.some(a => a[0] === "term_close"));
    assert.deepEqual(await p.evaluate(() => window.safety.filter(a => a[1] !== "other")), [["term_open",null],["term_close","mock"]]);
    if (!group) {
      await p.getByTitle("U-Chat（对话）").click();
      await p.getByTitle(/^归档这个会话/).first().evaluate(b => b.click());
      await p.waitForFunction(() => window.safety.some(a => a[0] === "chat_session_archive"));
    }
    await p.close();
  }
  const p = await open("claude");
  const calls = [];
  await p.exposeFunction("ptyEvent", (cmd, arg) => {
    if (cmd === "term_window_plan") return calls.length
      ? {cwd:"D:/demo", live:["mock"]} : {cwd:"D:/demo", ticket:"single", cmd:"claude", live:[]};
    calls.push([cmd,arg]);
    return "mock";
  });
  await p.goto("https://fixture.invalid/index.html?pane=terminal&cmd=ignore");
  for (let n=0; n<4; n++) {
    if (n) await p.reload();
    await p.waitForFunction(() => window.connected);
  }
  assert.deepEqual(calls, [["term_open",["single","claude"]],...Array(3).fill(["term_attach","mock"])]);
  await p.close();
  console.log("passed pending/hidden terminal archive guards, explicit close and three detached reloads");
}

async function checkPanelDraft(engine) {
  const p = await open(engine, {group:true});
  await send(p, "demo running");
  const stage = p.getByTestId("turn-stage");
  const field = editor(p);
  const draft = "demo 下一条";
  await stage.filter({hasText:"正在启动"}).waitFor();
  await field.fill("/");
  await field.dispatchEvent("keydown", {key:"Enter", isComposing:true});
  assert.equal(await field.inputValue(), "/");
  await field.fill(draft);
  await p.getByTestId("next-turn-draft").waitFor();
  await field.press("Control+Enter");
  await field.press("Meta+Enter");
  await field.dispatchEvent("keydown", { key: "Enter", ctrlKey: true, isComposing: true });
  assert.equal(await field.inputValue(), draft);
  // 当前轮次在后台运行，切换任务后草稿各自保留。
  await p.getByText("other", {exact:true}).first().click();
  await p.waitForFunction(() => Array.from(document.querySelectorAll("textarea")).some(t => t.offsetWidth && !t.value));
  await field.fill("demo other draft");
  await p.getByText("demo running", {exact:true}).first().click();
  await p.getByTitle("停止这一轮").waitFor();
  assert.equal(await field.inputValue(), draft);
  const step = async (event, label) => {
    await p.evaluate(e => window.turns[0].push(e), event);
    await stage.filter({hasText:label}).waitFor();
  };
  await step({kind:"session"}, "正在等待回复");
  await step({kind:"thinking", text:"demo thinking"}, "正在思考");
  await step({kind:"tool_start", name:"Read", id:"a"}, "查看文件");
  await step({kind:"tool_start", name:"Bash", id:"b"}, "运行命令");
  await step({kind:"tool_end", id:"b"}, "查看文件");
  await step({kind:"tool_end", id:"a"}, "正在等待回复");
  await step({kind:"text", text:"demo answer"}, "正在回复");
  await finish(p, [], "ok");
  await p.waitForFunction(() => window.acks.length === 1);
  assert.equal(await field.inputValue(), draft);
  assert.equal(await p.evaluate(() => window.turns.length), 1);
  // 按住快捷键跨过收尾时，自动重复的按键不应发送草稿。
  await field.dispatchEvent("keydown", {key:"Enter", ctrlKey:true, repeat:true});
  assert.equal(await field.inputValue(), draft);
  await field.press("Control+Enter");
  await p.waitForFunction(() => window.turns.length === 2);
  assert.equal(await p.evaluate(() => window.turns[1].text), draft);
  await field.fill("demo keep");
  await p.getByTitle("停止这一轮").click();
  await finish(p, [{kind:"text",text:"demo partial"}], "interrupted");
  await recovery(p).waitFor();
  assert.equal(await field.inputValue(), "demo keep");
  assert.equal(await p.evaluate(() => window.turns.length), 2);
  await p.close();
  console.log("passed busy draft, explicit dispatch, parallel tools and stop", engine);
}

async function checkJournalOrdering() {
  for (const mode of ["reorder", "missing", "tail", "gap", "duplicate", "invalid", "afterDone", "foreign", "conflict"]) {
    const p = await open("claude");
    await send(p, "demo journal");
    await p.evaluate(mode => {
      const { id, push, release } = window.turns[0];
      const events = ["甲","乙","丙"].map((text,i) => ({kind:"text",text,seq:i+41}));
      const done = { kind:"done", status:"ok", seq:44 };
      const entries = [...events,done].map(event => ({turnId:id,seq:event.seq,event:{...event}}));
      if (mode === "missing") window.lateEvent = {kind:"text",text:"demo late",seq:45};
      if (mode === "gap") entries.splice(1,1);
      if (mode === "invalid") entries[1].event.text = 1;
      if (mode === "afterDone") entries.push({turnId:id,seq:45,event:{kind:"text",text:"demo late"}});
      if (mode === "duplicate") entries[1].seq = entries[1].event.seq = 41;
      if (mode === "foreign") entries[1].turnId = "demo-stale";
      if (mode === "conflict") entries[3].event.status = "timeout";
      window.journal = entries;
      push(events[0]); push(events[0]);
      if (mode !== "tail") push(events[2]);
      if (mode === "reorder") push(events[1]);
      push(done);
      release({events:3, done});
    }, mode);
    await p.waitForFunction(() => window.finished === 1);
    if (["reorder","missing","tail"].includes(mode)) {
      await p.waitForFunction(() => window.acks.length === 1);
      assert.equal(await p.getByText("甲乙丙", {exact:true}).count(), 1);
      assert.equal(await p.evaluate(() => window.pages), 2);
      assert.equal(await p.evaluate(() => window.deliveryReports.length), 0);
    } else {
      await recovery(p).waitFor();
      assert.equal(await p.getByText("甲丙", {exact:true}).count(), 1);
      assert.equal(await p.evaluate(() => window.acks.length), 0);
    }
    assert.equal(await p.evaluate(() => window.turns.length), 1);
    await p.close();
  }
  console.log("passed reordered, duplicate, missing, paged, malformed, foreign and conflicting events");
}

async function checkColdJournal() {
  for (const mode of ["ok", "conflict", "short", "timeout", "noDone"]) {
    const p = await open("claude");
    await send(p, "demo restore");
    await p.evaluate(mode => {
      const {id, push} = window.turns[0];
      push({kind:"text", text:"demo local", seq:11});
      const status = ["timeout","noDone"].includes(mode) ? "timeout" : "ok";
      const events = [{kind:"text",text:"demo local"}, {kind:"text",text:" complete"},
        {kind:"done", status:mode === "conflict" ? "timeout" : status}];
      if (mode === "noDone") events.pop();
      if (mode === "short") events.splice(0,1);
      localStorage.setItem("fixture.journal", JSON.stringify(events.map((event,i) =>
        ({turnId:id, seq:i+11, event}))));
      localStorage.setItem("fixture.receipt", JSON.stringify({events:2,done:{kind:"done",status}}));
    }, mode);
    await p.waitForFunction(() => window.savedPanels["demo-claude"]?.includes("demo local"));
    await p.reload();
    await p.getByTestId("resume-session").click();
    if (mode === "ok") {
      await p.waitForFunction(() => window.acks.length === 1);
      await p.getByText("demo local complete", {exact:true}).waitFor();
      assert.equal(await p.evaluate(() => window.deliveryReports.length), 0);
    } else if (mode === "timeout") {
      await p.getByText("demo local complete", {exact:true}).waitFor();
      await p.waitForFunction(() => window.savedPanels["demo-claude"]?.includes('"status":"timeout"'));
      const gap = await p.evaluate(() => JSON.parse(window.savedPanels["demo-claude"])[0].gap);
      assert.equal(gap.received, 2);
      assert.equal(gap.uncertain, false);
      assert.equal(await p.evaluate(() => window.acks.length), 0);
    } else {
      await p.waitForFunction(() => window.savedPanels["demo-claude"]?.includes('"uncertain":true'));
      await p.getByText("demo local", {exact:true}).waitFor();
      assert.equal(await p.evaluate(() => window.acks.length), 0);
    }
    assert.equal(await p.evaluate(() => window.turns.length), 0);
    await p.close();
  }
  console.log("passed cold journal recovery without false reports, conflicting or short logs keep local text");
}

async function checkTimeoutStage() {
  for (const replay of [false,true]) {
    const p = await open("codex");
    await send(p, "demo tools");
    await p.evaluate(replay => {
      const {id, push, release} = window.turns[0];
      const events = [
        {kind:"tool_start",name:"Read",id:"demo-a",seq:1},
        {kind:"tool_start",name:"Bash",id:"demo-b",seq:2},
        {kind:"tool_end",id:"demo-b",output:"demo",seq:3},
      ];
      const done = {kind:"done",status:"timeout",seq:4};
      window.journal = [...events,done].map(event => ({turnId:id,seq:event.seq,event}));
      for (const ev of events.slice(replay ? 1 : 0)) push(ev);
      push(done);
      release({events:3,done});
    },replay);
    await p.getByText("上轮在使用工具时超时", {exact:true}).waitFor();
    await p.close();
  }
  console.log("passed parallel tool timeout live and after journal replay");
}

async function checkPanelSmoke() {
  await checkPanelDraft("claude");
  await checkPanelDraft("codex");
  await checkJournalOrdering();
  await checkColdJournal();
  await checkTimeoutStage();
  await checkDoneOrdering();
  assert.deepEqual(errors, []);
}

try {
  await checkPanelSmoke();
  if (!process.argv.includes("--chat-smoke")) await checkAll();
} finally {
  await browser.close();
}

async function checkAll() {
  await measureLongHistory();
  await checkNativeConflict();
  await checkRepairDraft();
  await checkWorkspaceSafety();
  await checkUpdateHandoff();
  await checkDraftPerformance("claude", 242);
  await checkDraftPerformance("claude", 1000);
  await checkDraftPerformance("codex", 242);
  await checkDraftPerformance("uking", 242);
  await checkBilling();
  // Burst synchronous inputs in a single browser task. Yielding between events masks React #185.
  for (const [engine, prefix] of [["claude", "/"], ["codex", "@"], ["uking", "demo "]]) {
    const page = await open(engine);
    await editor(page).evaluate((field, prefix) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      for (let i = 1; i <= 130; i++) {
        setter.call(field, prefix + "x".repeat(i));
        field.dispatchEvent(new InputEvent("input", { bubbles: true, data: "x" }));
      }
    }, prefix);
    assert.equal(await editor(page).inputValue(), prefix + "x".repeat(130));
    assert.equal(await page.evaluate(() => window.turns.length), 0);
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("passed React input bursts, 3 x 130");
  await checkFullStartupAndLateReceipt();
  await checkPanelMigration();
  await checkPanelRecovery();
  const long = await open("claude");
  await send(long, "demo first");
  await finish(long, [{ kind: "text_done", text: "demo earlier report" }], "ok");
  await send(long, "demo too much context");
  await long.evaluate(() => window.turns.at(-1).push({kind: "notice", compact: "begin"}));
  await long.getByText("正在压缩对话历史…", {exact:true}).waitFor();
  await long.evaluate(() => window.turns.at(-1).push({kind: "notice", compact: "end"}));
  await long.getByText("历史已压缩，正在等待回复…", {exact:true}).waitFor();
  await finish(long, [
    {kind:"tool_start", id:"demo", name:"Read"},
    {kind:"tool_end", id:"demo", name:"Read", output:"demo-private-tool"},
    {kind:"done", status:"error", context_full:true, message:"Your input exceeds the context window of this model."},
  ], null);
  await long.getByTestId("compact-recovery").waitFor();
  const history = () => long.evaluate(async () => JSON.parse((await window.readPanel("demo-claude")).raw));
  await long.waitForFunction(() => window.savedPanels["demo-claude"]?.includes('"contextFull":true'));
  const beforeHandoff = await history();
  assert.ok(beforeHandoff.some(row => row.kind === "tool" && row.output === "demo-private-tool"));
  await reload(long);
  const handoff = recovery(long).getByTestId("compact-recovery");
  await handoff.waitFor();
  await recovery(long).getByText("在新对话中继续", {exact:true}).waitFor();
  await editor(long).fill("demo existing draft");
  await handoff.getByRole("button").waitFor({state: "hidden"});
  assert.equal(await editor(long).inputValue(), "demo existing draft");
  await editor(long).fill("");
  await handoff.getByRole("button").click();
  const draft = await editor(long).inputValue();
  assert.match(draft, /demo earlier report/);
  assert.doesNotMatch(draft, /demo-private-tool|too much context|input exceeds/);
  assert.equal(await long.evaluate(() => window.turns.length), 0);
  await long.getByText("demo earlier report", {exact:true}).first().waitFor();
  assert.deepEqual(await history(), beforeHandoff);
  await send(long, "demo check progress only");
  assert.equal(await long.evaluate(() => window.turns[0].text), "demo check progress only");
  assert.deepEqual((await history()).slice(0, beforeHandoff.length), beforeHandoff);
  assert.equal(await long.evaluate(() => window.turns.at(-1).fresh), true);
  await finish(long, [{kind:"text_done",text:"demo saved"}], "ok");
  await send(long, "demo next");
  assert.equal(await long.evaluate(() => window.turns.at(-1).fresh), undefined);
  await finish(long, [{kind:"done",status:"error",message:"context canceled"}], null);
  assert.equal(await long.getByTestId("compact-recovery").count(), 0);
  assert.deepEqual((await history()).slice(0, beforeHandoff.length), beforeHandoff);
  await long.close();
  console.log("passed local compaction handoff and fresh manual send");
  for (const [message, label] of [
    ["API Error: 524 [upstream_timeout]", "模型服务等待超时"],
    ["API Error: 502 [upload_interrupted]", "本轮连接中断"],
    ["API Error: 413 [upload_too_large]", "本轮请求过大"],
  ]) {
    const problem = await open("claude");
    await send(problem, "demo request");
    await finish(problem, [{kind:"done",status:"error",message}], null);
    await problem.getByText(label, {exact:false}).first().waitFor();
    assert.equal(await problem.getByTestId("compact-recovery").count(), 0);
    assert.equal(await problem.evaluate(() => window.turns.length), 1);
    await problem.close();
  }
  console.log("passed upload and provider failures without replay");
  const slow = await open("claude");
  await send(slow, "demo slow reply");
  await finish(slow, [{ kind: "session" }, { kind: "done", status: "timeout", stall_secs: 630 }], null);
  assert.match(await recovery(slow).innerText(), /上轮在等待回复时超时.*630 秒/s);
  assert.doesNotMatch(await recovery(slow).innerText(), /模型接口正在重试/);
  await send(slow, "demo retry");
  await finish(slow, [{ kind: "session" }, { kind: "done", status: "timeout", stall_secs: 300, api_retry: true }], null);
  assert.match(await recovery(slow).innerText(), /300 秒.*模型接口正在重试/s);
  await reload(slow);
  assert.match(await recovery(slow).innerText(), /模型接口正在重试/);
  await slow.close();
  console.log("passed Claude extended wait and retry timeout");

  const panel = await open("claude");
  await send(panel, "demo 写文件");
  await finish(panel, [
    { kind: "session" },
    { kind: "tool_start", id: "demo", name: "Write" },
    { kind: "tool_input", id: "demo", name: "Write", input: { file_path: "demo.txt", content: "demo" } },
    { kind: "tool_end", id: "demo", name: "Write", output: "demo saved" },
    { kind: "text", text: "demo 部分" }, { kind: "text", text: "结果" },
  ], "timeout");
  assert.match(await recovery(panel).innerText(), /上轮在输出途中超时.*300 秒/s);
  await reload(panel);
  await panel.getByText("demo 部分结果", { exact: true }).waitFor();
  assert.equal(await panel.getByTestId("draft-progress-check").count(), 0);
  await panel.getByTestId("review-turn").click();
  await panel.getByTestId("review-files").getByText(/demo\.txt/).waitFor();
  await panel.getByTestId("review-files").getByText(/文件无法访问或为空/).waitFor();
  await panel.getByTestId("draft-progress-check").waitFor();
  const inspected = await panel.evaluate(() => window.queries.at(-1));
  assert.ok(inspected?.turnId && inspected.taskId === "demo-claude" && inspected.engine === "claude");
  await panel.getByTestId("review-turn").click();
  await panel.evaluate(() => localStorage.setItem("fixture.receipt", JSON.stringify({
    events: 6, done: { kind: "done", status: "timeout" },
  })));
  await panel.getByTestId("review-turn").click();
  await panel.getByTestId("draft-resume").waitFor();
  await panel.getByTestId("review-turn").click();
  await panel.evaluate(() => localStorage.setItem("fixture.receipt", JSON.stringify({
    events: 6, done: { kind: "done", status: "ok" },
  })));
  await panel.getByTestId("review-turn").click();
  await panel.getByText(/记录有缺失或冲突/).waitFor();
  assert.equal(await panel.getByTestId("draft-resume").count(), 0);
  await panel.evaluate(() => localStorage.removeItem("fixture.receipt"));
  await panel.getByTestId("draft-progress-check").click();
  assert.match(await editor(panel).inputValue(), /不要运行命令/);
  assert.equal(await panel.evaluate(() => window.turns.length), 0);
  await send(panel, "demo 核对");
  assert.deepEqual(await panel.evaluate(() => window.turns.map((t) => [t.cmd, t.task])), [["claude_send", "demo-claude"]]);
  await panel.getByTitle("停止这一轮").click();
  await panel.evaluate(() => window.turns[0].push({ kind: "done", status: "interrupted" }));
  assert.equal(await editor(panel).isDisabled(), false);
  await panel.getByTitle("停止这一轮").waitFor();
  await finish(panel, [], null);
  assert.match(await recovery(panel).innerText(), /已中断/);
  assert.equal(await panel.evaluate(() => window.stops), 1);
  await panel.getByTestId("review-turn").click();
  await recovery(panel).getByText(/本轮未识别到输出文件路径/).waitFor();
  assert.equal(await panel.getByTestId("review-files").count(), 0);
  assert.equal(await panel.evaluate(() => {
    const turn = window.turns[0];
    return !!turn.id && window.stopTarget.id === turn.id && window.stopTarget.task === turn.task;
  }), true);
  await send(panel, "demo 继续");
  assert.equal(await panel.evaluate(() => window.turns[0].id !== window.turns[1].id), true);
  await panel.evaluate(() => {
    window.turns[0].push({ kind: "text", text: "demo stale" });
    window.turns[0].push({ kind: "done", status: "error" });
  });
  await finish(panel, [{ kind: "text", text: "demo 正常" }, { kind: "text_done", text: "demo 正常" }], "ok");
  await panel.getByText("demo 正常", { exact: true }).waitFor();
  assert.equal(await recovery(panel).count(), 0);
  assert.equal(await panel.getByText("demo stale").count(), 0);
  assert.equal(await panel.evaluate(async () => JSON.parse((await window.readPanel("demo-claude"))?.raw)
    .filter((it) => it.kind === "tool" && it.output === "demo saved").length), 1);
  // 模拟应用在写了部分内容、尚未收到任何结束通知时被重新加载。
  await send(panel, "demo 等待重载");
  await panel.evaluate(() => {
    const { push } = window.turns.at(-1);
    push({ kind: "text", text: "demo 重载前" });
    push({ kind: "tool_start", id: "demo", name: "Write" });
  });
  await panel.waitForFunction(() => window.savedPanels["demo-claude"]?.includes('"done":false'));
  await reload(panel);
  assert.match(await recovery(panel).innerText(), /尚未收到上轮结束的确认/);
  await panel.getByText("demo 重载前", { exact: true }).waitFor();
  await panel.waitForFunction(() => window.deliveryReports.some(r => r.summary === "turn claude restored_pending"));
  await panel.getByText("结果待核对", { exact: true }).waitFor();
  await panel.close();
  console.log("passed Claude timeout, mid-stream reload, draft, late events and stop lock");

  const lost = await open("claude");
  await send(lost, "demo missing tools");
  await lost.evaluate(() => {
    const turn = window.turns.at(-1);
    turn.push({ kind: "tool_input", id: "demo", name: "Write", input: {file_path:"D:/demo/a.md",content:"x".repeat(20000)} });
    turn.push({ kind: "text", text: "demo partial" });
    turn.release({ events: 9, done: { kind: "done", status: "ok" }, finalText: "demo partial answer recovered" });
  });
  await lost.getByText("demo partial answer recovered", { exact:true }).waitFor();
  assert.equal(await recovery(lost).count(), 1);
  assert.deepEqual(await lost.evaluate(() => window.deliveryReports.at(-1)), {
    kind: "turn_delivery", summary: "turn claude missing_events", detail: "received=2 expected=9",
  });
  await reload(lost);
  await lost.getByText("demo partial answer recovered", {exact:true}).waitFor();
  assert.equal(await lost.evaluate(async () => (await window.readPanel("demo-claude"))?.raw.includes("x".repeat(20000))), false);
  assert.equal(await lost.evaluate(() => window.turns.length), 0);
  await lost.close();

  const image = await open("claude");
  await send(image, "demo 本地图片");
  await finish(image, [
    { kind: "tool_start", id: "img", name: "Write" },
    { kind: "tool_input", id: "img", name: "Write", input: { file_path: "./图片/完成 稿.png" } },
    { kind: "tool_end", id: "img", name: "Write", output: "demo" },
  ], "timeout");
  const thumb = image.getByRole("img", { name: "完成 稿.png" });
  await thumb.waitFor();
  await thumb.evaluate((el) => el.decode());
  assert.deepEqual(await image.evaluate(() => window.files.filter(([cmd]) => cmd === "allow_fs_preview")),
    [["allow_fs_preview", "D:/demo/图片/完成 稿.png", true]]);
  await image.evaluate(() => {
    window.holdFile = true;
    localStorage.setItem("fixture.hold", "1");
  });
  await image.getByTestId("review-turn").click();
  await image.waitForFunction(() => window.releaseReceipt && !!window.releaseFile);
  const reviewed = image.getByTestId("review-files");
  await reviewed.getByText(/文件无法访问或为空/).waitFor();
  await image.getByTestId("draft-progress-check").waitFor();
  await image.evaluate(() => {
    window.holdFile = false;
    localStorage.removeItem("fixture.hold");
    window.releaseFile({ exists: true, size: 99, openable: true });
    window.releaseReceipt({ events: 3, done: { kind: "done", status: "timeout" } });
  });
  await reviewed.getByText("重新检查文件").click();
  await reviewed.getByText("42 B").waitFor();
  await reviewed.getByText(/修改于/).waitFor();
  assert.equal(await image.getByTestId("draft-resume").count(), 0);
  assert.deepEqual(await image.evaluate(() => [window.turns.length, window.acks.length,
    window.files.filter(([cmd]) => cmd !== "produced_file_info").length]), [1, 0, 1]);
  await image.getByTestId("review-turn").click();
  await thumb.click();
  assert.deepEqual(await image.evaluate(() => window.files.filter(([cmd]) => cmd === "open_produced_file")),
    [["open_produced_file", "D:/demo/图片/完成 稿.png"]]);
  await image.evaluate(() => localStorage.setItem("fixture.moved", "1"));
  await reload(image);
  await image.getByText(/未找到原图或文件为空/).waitFor();
  assert.equal(await thumb.count(), 0);
  assert.equal(await image.evaluate(() => window.files.some(([cmd]) => cmd === "allow_fs_preview")), false);
  await image.evaluate(() => { localStorage.removeItem("fixture.moved"); window.badImage = true; });
  const retryImage = image.getByRole("button", { name: "重新检查文件" });
  await retryImage.click();
  await image.getByText(/无法显示缩略图/).waitFor();
  await image.evaluate(() => { window.badImage = false; });
  await retryImage.click();
  await thumb.waitFor();
  await thumb.evaluate((el) => el.decode());
  assert.equal(await image.evaluate(() => window.turns.length || window.files.some(([cmd]) =>
    ["generate_image", "generate_image_edit", "open_produced_file"].includes(cmd))), false);
  await image.close();
  console.log("passed relative image path, reload after move, invalid thumbnail and local recheck");

  const codex = await open("codex");
  for (const [events, expected] of [
    [[], "上轮在启动时超时"],
    [[{ kind: "session" }], "上轮在等待回复时超时"],
    [[{ kind: "tool_start", id: "demo", name: "Bash" }], "上轮在使用工具时超时"],
  ]) {
    await send(codex, expected);
    await finish(codex, events, "timeout");
    assert.ok((await recovery(codex).innerText()).includes(expected));
  }
  await codex.getByText("结果待核对", { exact: true }).waitFor();
  await send(codex, "demo 工具未收尾");
  await finish(codex, [{ kind: "tool_start", id: "demo", name: "Write" }], "incomplete");
  assert.match(await recovery(codex).innerText(), /上轮未完成/);
  await send(codex, "demo Channel");
  await finish(codex, [{ kind: "text", text: "demo 无结束事件" }], null);
  assert.match(await recovery(codex).innerText(), /尚未收到上轮结束的确认/);
  await reload(codex);
  await codex.getByText("demo 无结束事件", { exact: true }).waitFor();
  // 命令先返回，Channel 异步补到 done。不可误判为中断。
  await send(codex, "demo 事件乱序");
  await codex.evaluate(() => {
    const { push, release } = window.turns[0];
    release();
    setTimeout(() => {
      push({ kind: "text_done", text: "demo 后到" });
      push({ kind: "done", status: "ok" });
    }, 20);
  });
  await codex.waitForFunction(() => window.finished === 1);
  await codex.getByText("demo 后到", { exact: true }).waitFor();
  await send(codex, "demo 续聊说明");
  await finish(codex, [
    { kind: "text", text: "demo 本地提示" },
    { kind: "session" },
    { kind: "text_done", text: "demo 正文" },
  ], "ok");
  await codex.getByText("demo 本地提示", { exact: true }).waitFor();
  await codex.getByText("demo 正文", { exact: true }).waitFor();
  await recovery(codex).waitFor({ state: "hidden" });
  await send(codex, "demo secret prompt");
  await codex.evaluate(() => {
    const { push, release } = window.turns.at(-1);
    push({ kind: "text_done", text: "demo recovered" });
    release({ events: 1, done: { kind: "done", status: "ok" } });
  });
  await codex.waitForFunction(() => window.finished === window.turns.length);
  await codex.getByText("demo recovered", { exact: true }).waitFor();
  assert.equal(await recovery(codex).count(), 0);
  assert.deepEqual(await codex.evaluate(() => window.deliveryReports.at(-1)), {
    kind: "turn_delivery", summary: "turn codex recovered_done", detail: "received=1 expected=1",
  });
  await send(codex, "demo omitted output");
  await codex.evaluate(() => window.turns.at(-1).release({ events: 2, done: { kind: "done", status: "ok" } }));
  await recovery(codex).waitFor();
  assert.equal(await codex.evaluate(() => window.deliveryReports.at(-1).summary), "turn codex missing_events");
  const beforeDraft = await codex.evaluate(() => window.turns.length);
  await codex.getByTestId("review-turn").click();
  assert.equal(await codex.getByTestId("draft-resume").count(), 0);
  await codex.getByTestId("draft-progress-check").click();
  assert.match(await editor(codex).inputValue(), /不要运行命令/);
  assert.doesNotMatch(await editor(codex).inputValue(), /demo/);
  assert.equal(await codex.evaluate(() => window.turns.length), beforeDraft);
  await codex.close();
  console.log("passed Codex startup, wait, tool, missing done");

  const lite = await open("uking");
  await send(lite, "demo 轻助手");
  await editor(lite).fill("demo 排队");
  await editor(lite).press("Control+Enter");
  await lite.getByText("demo 排队", { exact: true }).waitFor();
  await finish(lite, [
    { kind: "delta", text: "demo 写入前" },
    { kind: "tool", name: "run_command", phase: "start", command: "demo" },
    { kind: "tool", name: "run_command", phase: "output", chunk: "demo 半截" },
  ], "cancelled");
  await lite.getByText("排队消息已暂停，点击放入输入框").waitFor();
  await lite.getByRole("button", { name: "demo 排队", exact: true }).click();
  assert.equal(await editor(lite).inputValue(), "demo 排队");
  assert.equal(await lite.evaluate(() => window.turns.length), 1);
  await lite.waitForFunction(() => localStorage.getItem("fixture.archive")?.includes('"interrupted"'));
  await reload(lite);
  await lite.getByText("demo 半截", { exact: true }).waitFor();
  await lite.getByTestId("review-turn").click();
  await recovery(lite).getByText(/工具未返回完整结果/).waitFor();
  assert.equal(await lite.getByTestId("draft-resume").count(), 0);
  assert.equal(await lite.evaluate(() => window.turns.length), 0);
  assert.equal(await lite.getByTitle("停止这一轮").count(), 0);
  await send(lite, "demo 第一轮");
  await editor(lite).fill("demo 第二轮");
  await editor(lite).press("Control+Enter");
  await lite.getByText("demo 第二轮", { exact: true }).waitFor();
  await lite.evaluate(() => {
    window.turns[0].push({ kind: "delta", text: "demo 已完成" });
    window.turns[0].push({ kind: "done", status: "ok" });
    window.turns[0].release();
  });
  await lite.waitForFunction(() => window.turns.length === 2);
  assert.equal(await lite.evaluate(() => window.turns[1].text), "demo 第二轮");
  await finish(lite, [{ kind: "delta", text: "demo 已完成 2" }], "ok");
  await lite.close();
  console.log("passed lite paused and normal queues, partial tool output and reload");

  const blocked = await open("uking");
  await send(blocked, "demo 首条");
  await editor(blocked).fill("demo 不自动发送");
  await editor(blocked).press("Control+Enter");
  await blocked.waitForFunction(() => window.lastQueued?.length === 1);
  await blocked.evaluate(() => { window.saveBlocked = true; });
  await finish(blocked, [{ kind: "delta", text: "demo 完成" }], "ok");
  await blocked.getByText(/未能保存这次对话/).waitFor();
  await blocked.getByText("排队消息已暂停，点击放入输入框").waitFor();
  assert.equal(await blocked.evaluate(() => window.turns.length), 1);
  await reload(blocked);
  await blocked.getByRole("button", { name: "demo 不自动发送" }).waitFor();
  await blocked.close();
  console.log("passed failed final save, paused dispatch and restart");
  await checkPendingDispatch(true);
  await checkPendingDispatch(false);
  console.log("passed delayed and failed pending saves before automatic and manual dispatch");

  // 上轮成功与下一条出队之间关窗，存档里没有 gap，也必须停下来。
  const ready = await open("uking", { archive: JSON.stringify([
    { type: "text", role: "user", content: "demo 上轮", queued: ["demo 未确认"] },
    { type: "text", role: "assistant", content: "demo 完成" },
  ]) });
  await ready.getByRole("button", { name: "demo 未确认" }).click();
  assert.equal(await editor(ready).inputValue(), "demo 未确认");
  await ready.waitForFunction(() => window.archiveWrites === 1 && !window.lastQueued);
  await ready.reload();
  await ready.getByTestId("resume-session").click();
  await ready.getByText("demo 完成", { exact: true }).waitFor();
  assert.equal(await ready.getByText("demo 未确认").count(), 0);
  assert.equal(await ready.evaluate(() => window.turns.length + window.archiveWrites), 0);
  await ready.close();

  const empty = await open("claude", { missing: true, broken: "{" });
  await empty.getByText(/无法读取或迁移对话/).waitFor();
  await empty.getByRole("button", { name: "先用内置轻助手直接聊" }).waitFor();
  assert.equal(await empty.evaluate(() => localStorage.getItem("uking.chatpanel.demo-claude")), "{");
  assert.equal(await empty.evaluate(() => window.installs + window.turns.length), 0);
  await empty.close();
  const malformed = await open("claude", { broken: "[{}]" });
  await malformed.getByText(/无法读取或迁移对话/).waitFor();
  assert.equal(await malformed.evaluate(() => localStorage.getItem("uking.chatpanel.demo-claude")), "[{}]");
  await malformed.close();
  const invalidLite = await open("uking", { archive: "[null]" });
  await invalidLite.waitForFunction(() => window.archiveReads === 2);
  await editor(invalidLite).fill("demo 保留草稿");
  await editor(invalidLite).press("Control+Enter");
  await invalidLite.waitForFunction(() => window.archiveReads === 4);
  assert.equal(await editor(invalidLite).inputValue(), "demo 保留草稿");
  assert.equal(await invalidLite.evaluate(() => window.turns.length + window.archiveWrites), 0);
  await invalidLite.close();
  await checkCrashRecovery();
  assert.deepEqual(errors, []);
  console.log("passed malformed archive protection and explicit engine choice");
}
