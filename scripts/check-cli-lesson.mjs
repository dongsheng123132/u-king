// Offline regression against the built UI. No live accounts, network calls, PTY or clipboard.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
const { chromium } = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch({ channel: process.env.UKING_TEST_CHANNEL });
const dist = path.resolve("dist");
const errors = [];
const capture = async (page, name) => {
  if (process.env.UKING_PREVIEW) await page.screenshot({
    path: path.join(process.env.UKING_PREVIEW, name + ".png"), animations: "disabled",
  });
};
async function fixture(mode, search = "", lesson = null) {
  const page = await browser.newPage({ viewport: { width: 1180, height: 820 }, serviceWorkers: "block" });
  page.setDefaultTimeout(10000);
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    const file = path.resolve(dist, "." + (url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname)));
    if (url.origin !== "https://fixture.invalid" || !file.startsWith(dist + path.sep)) return route.abort();
    return route.fulfill({ path: file });
  });
  await page.addInitScript(({mode,lesson}) => {
    localStorage.setItem("uking.lang", "zh");
    localStorage.setItem("uking.lastChatEngine.old", "codex");
    localStorage.setItem("uking.termGuide", "1");
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.copied = text; } } });
    const calls = window.calls = [];
    let installed = mode === "old";
    const names = { "claude-code": "Claude Code CLI", codex: "Codex CLI", "antigravity-cli": "Antigravity CLI（agy）",
      pi: "Pi", hermes: "Hermes", dsh: "DeepSeek Harness", clawx: "ClawX", "codex-app": "Codex 桌面版", workbuddy: "WorkBuddy", "uu-remote": "UU 远程" };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: async () => {} };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
      convertFileSrc: p => p, transformCallback: () => 1, plugins: {},
      invoke: async (cmd, args) => {
        switch (cmd) {
          case "get_env": return { platform: mode === "old" ? "windows" : "macos", home_dir: "/fixture", installed: true };
          case "doctor_report": {
            const ok = { found: true, version: "demo" };
            return { stack: { node: ok, npm: ok, git: ok }, wallet: null, update: { checked_ok: true, has_update: false },
              tools: [{ target: "codex", label: "Codex", installed: true, state: "self-managed", can_auto_fix: false }] };
          }
          case "get_setup_state": return { next_step: "done" };
          case "get_driver_status": return { clawx_model: mode === "configured" ? "demo-model" : null, active: { claude: "official", codex: "official" }, state_version: "v1", claude_own_key: true, codex_own_key: true };
          case "get_device_key": return { key: "demo", charged: true, balance: { text: "¥ 10.00" } };
          case "detect_stack": return { node: {found:true}, npm: {found:true}, git: {found:true}, claude: {found:installed}, codex: {found:false} };
          case "install_tool": installed = true; calls.push([cmd,args.toolId]); return { ok:true, tool:args.toolId, version:"demo", attempts:1 };
          case "list_tools": return Object.entries(names).map(([id,name]) => ({
            id, name, target: id, config_target: id === "claude-code" ? "claude" : id === "codex" ? id : null, action: "install",
            installed: (mode === "agy" && id === "antigravity-cli") || (installed && id === "claude-code") || (mode === "old" && ["codex","clawx","workbuddy","codex-app","uu-remote"].includes(id)),
            kind: "standalone", summary: "", launch_cmd: id === "claude-code" ? "claude" : id, launch_app: ["codex-app","clawx","workbuddy","uu-remote"].includes(id) ? id : "",
          }));
          case "action_parity_call": {
            const { action_id: id, input, confirmed } = args.request;
            if (id === "runtime.tool.launch") {
              calls.push([id,input.tool_id]);
              return {ok:true,result:{next:"embedded_pty",launch_cmd:input.tool_id==="codex"?"codex":input.tool_id==="antigravity-cli"?"agy":"claude"}};
            }
            if (id.startsWith("runtime.lesson.")) {
              calls.push([id,input.lesson_id,confirmed]);
              return {ok:true,result:{cwd:"/fixture/market",output:window.done?"/fixture/market/待办清单.txt":null,pristine:!window.done}};
            }
            if (id === "runtime.driver.apply") calls.push([id]);
            return {ok:true,result:{packs:[]}};
          }
          case "action_run": return {ok:true,data:{handoffs:[]}};
          case "term_window_plan": return sessionStorage.getItem("used-launch")
            ? {cwd:"/fixture/market",cmd:null,ticket:null,opening:false,live:["fixture"],lesson_id:null}
            : {cwd:"/fixture/market",cmd:"codex",ticket:"fixture",opening:false,live:[],lesson_id:lesson};
          case "term_attach": calls.push([cmd,args.sessionId]); return args.sessionId;
          case "term_open":
            if (args.launchTicket === "fixture") sessionStorage.setItem("used-launch", "1");
            calls.push([cmd,args.initialCmd,args.cwd]);
            setTimeout(() => args.onData.onmessage([...new TextEncoder().encode("  U-CLI   /   离线预览     ·     未连接模型\r\n\r\n  > ")]), 50);
            return "fixture";
          case "open_terminal_window": calls.push([cmd,args]); return "opened";
          case "open_produced_file": calls.push([cmd,args.path]); return;
          case "upsert_task": calls.push([cmd]); return args.task;
          case "apply_provider": case "test_provider": case "apply_xiapan_everywhere":
          case "term_write": case "claude_send": case "codex_send": case "chat_send": calls.push([cmd]); return;
          default:
            if (cmd.startsWith("plugin:event|")) return 1;
            if (cmd.startsWith("list_") || cmd === "chat_archived_list") return [];
            return null;
        }
      },
    };
  }, {mode,lesson});
  await page.goto("https://fixture.invalid/" + search);
  return page;
}
const calls = page => page.evaluate(() => window.calls);
try {
  const fresh = await fixture("fresh");
  await fresh.getByTestId("toolhub-group-recommended").waitFor();
  const tiles = page => page.getByTestId("toolhub-tile").evaluateAll(els => els.map(e => e.dataset.toolId));
  assert.deepEqual(await tiles(fresh), ["claude-code","codex","antigravity-cli"]);
  await capture(fresh,"home");
  await fresh.getByTestId("toolhub-group-more").click();
  const all = await tiles(fresh);
  for (const id of ["pi","hermes","dsh"]) assert.ok(all.includes(id));
  for (const id of ["codex-app","workbuddy","clawx","uu-remote"]) assert.ok(!all.includes(id));
  await fresh.getByTestId("toolhub-batch-toggle").click();
  for (const id of ["codex-app","workbuddy","clawx","uu-remote"]) assert.ok(!(await tiles(fresh)).includes(id));
  await fresh.getByTestId("toolhub-batch-toggle").click();
  await fresh.getByTestId("lesson-toggle").click();
  await capture(fresh, "new");
  assert.deepEqual(await calls(fresh), []);
  await fresh.getByTestId("lesson-install").click();
  await fresh.getByRole("button",{name:"继续终端练习"}).click();
  await fresh.getByTestId("lesson-launch").waitFor();
  assert.deepEqual(await calls(fresh), [["install_tool","claude-code"]]);
  await fresh.getByRole("button",{name:/AI 设置/}).first().click();
  await fresh.getByText("对话工作台", {exact:true}).first().waitFor();
  assert.equal(await fresh.getByText("ClawX",{exact:true}).count(),0);
  await fresh.close();

  const configured = await fixture("configured");
  await configured.getByTestId("toolhub-group-recommended").waitFor();
  assert.ok(!(await tiles(configured)).includes("clawx"));
  await configured.getByRole("button",{name:/AI 设置/}).first().click();
  await configured.getByText("ClawX",{exact:true}).first().waitFor();
  assert.deepEqual(await calls(configured), []);
  await configured.close();

  const agy = await fixture("agy");
  await agy.getByTestId("lesson-toggle").click();
  await agy.getByText(/Google 账号登录 agy/).waitFor();
  assert.equal(await agy.getByText("查看模型设置").count(), 0);
  await agy.getByTestId("lesson-launch").click();
  await agy.getByTestId("lesson-check").waitFor();
  const agyCalls = await calls(agy);
  assert.deepEqual(agyCalls, [["runtime.tool.launch","antigravity-cli"], ["runtime.lesson.prepare",agyCalls[1][1],true],
    ["open_terminal_window",{lessonId:agyCalls[1][1],cmd:"agy"}]]);
  await agy.close();
  const old = await fixture("old");
  await old.getByTestId("toolhub-tile").first().waitFor();
  const existing = await tiles(old);
  assert.ok(!existing.includes("codex-app"));
  for (const id of ["workbuddy","clawx","uu-remote"]) assert.ok(existing.includes(id));
  const navigation = () => old.locator("aside nav button").evaluateAll(items => items.map(el => el.title));
  const expanded = await navigation();
  assert.deepEqual(expanded.map(text => text.split(" · ")[0]), ["工作台", "AI 创作", "我的 AI", "AI 优化大师", "AI 设置"]);
  await old.getByTitle(/^收起侧栏/).click();
  await old.reload();
  await old.getByTitle("展开侧栏", {exact:true}).waitFor();
  assert.deepEqual(await navigation(), expanded);
  await old.getByTitle("展开侧栏", {exact:true}).click();
  await old.getByTestId("toolhub-go-doctor").click();
  await old.getByText(/环境正常 · 刚检查/).click();
  await old.getByText("AI 一键体检", { exact: true }).waitFor();
  assert.equal(await old.getByTestId("clawx-repair").count(), 1);
  assert.equal(await old.getByText(/我装好的 AI 工具|还能装这些|开始用 AI 还差几步/).count(), 0);
  await old.getByTestId("myai-back-to-hub").click();
  await old.getByTestId("toolhub-tile").first().waitFor();
  assert.deepEqual(await tiles(old), existing);
  await old.getByTestId("lesson-toggle").click();
  await old.getByLabel("练习工具").selectOption("codex");
  await capture(old, "practice");
  assert.deepEqual(await calls(old), []);
  await old.getByTestId("lesson-launch").click();
  await old.getByTestId("lesson-check").waitFor();
  const id = (await calls(old))[1][1];
  assert.match(id,/^[a-f0-9]{16}$/);
  assert.deepEqual(await calls(old), [["runtime.tool.launch","codex"],["runtime.lesson.prepare",id,true],
    ["open_terminal_window",{lessonId:id,cmd:"codex"}]]);
  assert.equal(await old.evaluate(() => localStorage.getItem("uking.lastChatEngine.old")), "codex");
  await old.getByRole("button",{name:/AI 设置/}).first().click();
  await old.getByText("ClawX",{exact:true}).first().waitFor();
  assert.ok(!(await calls(old)).some(([name])=>["apply_provider","apply_xiapan_everywhere","install_tool"].includes(name)));
  await old.close();

  const term = await fixture("term", "?pane=terminal&cmd=ignored&cwd=/wrong&lesson=ignored", id);
  await term.waitForFunction(() => window.calls.some(([c])=>c==="term_open"));
  await term.setViewportSize({width:960,height:640});
  await term.getByTestId("lesson-guide").waitFor();
  await capture(term, "terminal-start");
  await term.getByTestId("lesson-copy").click();
  await term.getByText("已复制",{exact:true}).waitFor();
  assert.match(await term.evaluate(() => window.copied), /待办清单\.txt/);
  assert.deepEqual(await calls(term), [["term_open","codex --no-alt-screen","/fixture/market"]]);
  await term.getByTestId("lesson-check").click();
  await term.getByText(/未找到非空/).waitFor();
  await term.evaluate(() => {window.done=true;});
  await term.getByTestId("lesson-check").click();
  await term.getByText("打开待办清单").waitFor();
  await capture(term, "terminal");
  await term.getByTestId("lesson-check").click();
  await term.waitForFunction(()=>window.calls.some(([c])=>c==="open_produced_file"));
  assert.deepEqual((await calls(term)).map(c=>c[0]),["term_open",...Array(3).fill("runtime.lesson.inspect"),"open_produced_file"]);
  assert.equal(await term.evaluate(()=>localStorage.getItem("uking.termGuide")), "1");
  await term.getByTitle("新建终端").click();
  await term.getByTestId("lesson-guide").waitFor({state:"hidden"});
  await term.getByText("codex",{exact:true}).first().click();
  await term.getByTestId("lesson-guide").waitFor();
  await term.reload();
  await term.waitForFunction(() => window.calls.some(([name]) => name === "term_attach"));
  assert.deepEqual(await calls(term), [["term_attach","fixture"]]);
  assert.equal(await term.getByTestId("lesson-guide").count(), 0, "a reload must not replay a lesson from the URL");
  assert.deepEqual(errors,[]);
  console.log("PASS catalogue, sidebar, checkup, setup, account reuse, scope, terminal, copy-only, missing and ready output");
} finally { await browser.close(); }
