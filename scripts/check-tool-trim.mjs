// Run after pnpm build. Only serve local assets. All desktop calls are intercepted.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { readdirSync } from "node:fs";
const { chromium } = createRequire(import.meta.url)("playwright");
const jsQR = createRequire(import.meta.url)("jsqr");
const dist = path.resolve("dist");
const chunks = readdirSync(path.join(dist, "assets"));
assert(!chunks.some(name => /^(DemoUninstaller|LocalLLM|CodexZone|MaintenanceAssistant)-/.test(name)));
const browser = await chromium.launch({ channel: process.env.UKING_TEST_CHANNEL });
const errors = [];

async function fixture(platform, installed, existingRoute = false, delayed = false) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 730 }, serviceWorkers: "block" });
  page.setDefaultTimeout(6000);
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", route => {
    const u = new URL(route.request().url());
    const file = path.resolve(dist, "." + (u.pathname === "/" ? "/index.html" : decodeURIComponent(u.pathname)));
    if (u.origin !== "https://fixture.invalid" || !file.startsWith(dist + path.sep)) return route.abort();
    return route.fulfill({ path: file });
  });
  await page.addInitScript(({ platform, installed, existingRoute, delayed }) => {
    localStorage.setItem("uking.lang", "zh");
    const writes = window.writes = [];
    window.inspections = 0;
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.copied = text; } } });
    const no = { found: false };
    let fixed = false;
    let proxy = { on_proxy: existingRoute, running: existingRoute, direct: existingRoute, model: "demo" };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      convertFileSrc: p => p, plugins: {}, transformCallback: () => 1,
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
      invoke: async (cmd, args) => {
        switch (cmd) {
          case "upsert_task": return args.task;
          case "get_env": return { platform, installed: true, home_dir: "/fixture" };
          case "list_tools": return ["codex", "uu-remote"].map(id => ({
            id, name: id, installed, config_target: id === "codex" ? "codex" : null, kind: "standalone",
            launch_cmd: id === "codex" ? id : "", launch_app: id === "codex" ? "" : id,
            launch_mode: id === "codex" ? "route_tab" : "gui_app", action: "install", target: id,
          }));
          case "get_driver_status": return { active: {}, state_version: "demo" };
          case "get_device_key": throw Error("offline");
          case "get_setup_state": return { next_step: "install_tool", hint: "unrelated-install-prompt" };
          case "detect_stack": return { git:no, npm:no, node:no, codex:no, claude:no };
          case "agent_launch_probe": return [];
          case "fetch_optimize_advice": throw Error("offline");
          case "airuntime_doctor": return JSON.stringify({
            tool: platform === "windows" ? "ukrt" : "macopt", version: "demo", score: fixed ? 94 : 76, rank_tier: fixed ? 1 : 3,
            checks: [{ id: "git", name: "Git demo", detail: "demo", status: fixed ? "pass" : "warn" }],
          });
          case "metrics_report": return {
            days:30, events:1, models:[], errors:[], daily:[], notes:[], compare:null,
            advice:[{ id:"git_missing", severity:"high", title:"Demo advice", detail:"read only", evidence:"demo", action:"fix" }],
          };
          case "plugin:dialog|message": return window.approve ? "Ok" : "Cancel";
          case "airuntime_run": writes.push(args.action); fixed = args.action !== "undo"; return "demo";
          case "optimize_env": writes.push(cmd); return { node:"ok", git:"ok", pwsh:"skip", command_guard:"skip" };
          case "resolve_site_url":
            if (!window.site) throw Error("offline");
            return window.site;
          case "plugin:opener|open_url": window.library = args.url; return;
          case "list_providers":
            if (delayed && args?.tool === "claude") {
              await new Promise(resolve => {window.releaseClaude = resolve;});
              return [{id:"legacy",name:"outdated demo source",model:"demo",api_key:"demo"}];
            }
            return ["one","two"].map(id => ({
            id, name:id, openai_base:"https://example.invalid", model:id, api_key:"demo", anthropic_base:"",
          }));
          case "test_provider": case "probe_endpoint":
            writes.push([cmd, args.providerId || args.model]); return { ok:true, reply:"demo", latency_ms:10 };
          case "codex_proxy_status": return window.lostStatus ? null : proxy;
          case "codex_proxy_start":
            writes.push([cmd, args.route.kind]);
            proxy = { on_proxy:true, running:true, direct:args.route.kind === "xiapan", model:args.route.model };
            return proxy;
          case "codex_proxy_stop": writes.push(cmd); proxy = { on_proxy:false }; return proxy;
          case "action_parity_call":
            if (args.request.action_id === "runtime.optimizer.rank") {
              (window.ranks ??= []).push(args.request);
              throw Error("unexpected ranking submission");
            }

            if (args.request.action_id === "runtime.localllm.inspect") {
              if (args.request.confirmed) writes.push("unexpected write");
              window.inspections++;
              if (window.inspections === 2) return {ok:false};
              if (window.inspections === 3) return {ok:true, result:{engines:[]}};
              return {ok:true, result:{engines:[
                {id:"ollama", endpoint:"http://127.0.0.1:11434/v1", models:[
                  "new-model:q4","remote:cloud","remote:20b-cloud","-help","bad&exec","../oops","lab/next:v2"
                ]},
                {id:"llamacpp", endpoint:"http://127.0.0.1:8080/v1"},
              ]}};
            }
            if (args.request.action_id === "runtime.tool.launch") {
              window.routeCalls = (window.routeCalls || 0) + 1;
              return {ok:true, result:{next:"route_tab", route:window.route}};
            }
            if (args.request.confirmed) writes.push(args.request.action_id);
            return {ok:false};
          case "action_run": return {ok:true, data:{handoffs:[]}};
          case "uu_remote_status": return { installed:false, can_auto_install:true };
          case "report_bug": writes.push("error"); return;
          default:
            if (/^(airuntime_report_score|install_|localllm_|apply_|.*_send$)/.test(cmd)) writes.push(cmd);
            if (cmd.startsWith("plugin:event|")) return 1;
            if (cmd.startsWith("list_") || cmd === "chat_archived_list") return [];
            return null;
        }
      },
    };
  }, { platform, installed, existingRoute, delayed });
  await page.goto("https://fixture.invalid/");
  await page.getByTestId("toolhub-tile").first().waitFor();
  return page;
}
const nav = (page, name) => page.locator("nav").getByText(name, {exact:true}).click();
const writes = page => page.evaluate(() => window.writes);
const button = (root, name) => root.getByRole("button", {name, exact:true});
const approve = page => page.evaluate(() => { window.approve = true; });
const capture = async (page, name) => {
  if (process.env.UKING_PREVIEW) await page.screenshot({path:path.join(process.env.UKING_PREVIEW, name + ".png")});
};

// Read the rendered pixels, including cropping and scaling, without opening the link.
async function readQr(locator) {
  const png = await locator.screenshot();
  const { pixels, width, height } = await locator.evaluate(async (_, base64) => {
    const image = new Image();
    image.src = "data:image/png;base64," + base64;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    const {width, height, data} = ctx.getImageData(0, 0, image.width, image.height);
    return {pixels: Array.from(data), width, height};
  }, png.toString("base64"));
  const result = jsQR(new Uint8ClampedArray(pixels), width, height);
  assert.ok(result?.data, "WeChat QR must be readable");
  return result.data;
}

try {
  for (const platform of ["macos", "windows"]) {
    const p = await fixture(platform, false);
    assert.equal(await p.locator('[data-tool-id="uu-remote"]').count(), 0);
    // 探测不可用时仍打开国内官网，国内探测失败时尊重后端选出的海外镜像。
    await button(p, "官网").click();
    await p.waitForFunction(() => window.library === "https://www.u-claw.org.cn/uking/");
    await p.evaluate(() => { window.site = "https://www.u-king.org/"; });
    await button(p, "官网").click();
    await p.waitForFunction(() => window.library === window.site);
    await nav(p, "AI 优化大师");
    await p.getByText("Demo advice").waitFor();
    await p.getByText("Git demo", {exact:true}).waitFor();
    assert.doesNotMatch(await p.locator("body").innerText(), /超过.*参评成绩|去修复|白名单|unrelated-install-prompt/);
    const score = p.getByRole("meter", {name:"AI 战斗力"});
    assert.equal(await score.getAttribute("aria-valuenow"), "76");
    assert.equal(await button(p, "查看排名").count(), 0);
    assert.equal(await p.getByTestId("optimizer-rank").innerText(), "预估排位 · 第 3 档");
    await p.getByText(/本机估算，共 10 档/).waitFor();
    assert.equal(await p.evaluate(() => window.ranks?.length ?? 0), 0);
    await capture(p, "optimizer-" + platform);
    await p.evaluate(() => { window.approve = false; });
    await button(p, "一键优化").click();
    assert.deepEqual(await writes(p), []);
    await approve(p);
    await button(p, "一键优化").click();
    await button(p, "未发现待优化项").waitFor();
    assert.equal(await score.getAttribute("aria-valuenow"), "94");
    assert.equal(await p.getByTestId("optimizer-rank").innerText(), "预估排位 · 第 1 档");
    await p.getByText(/优化前后.*76.*94/).waitFor();
    await capture(p, "after-" + platform);
    assert.equal(await p.evaluate(() => window.ranks?.length ?? 0), 0);
    await p.evaluate(() => { window.approve = false; });
    await button(p, "一键复原").click();
    assert.deepEqual(await writes(p), ["fix", "optimize", "optimize_env"]);
    await approve(p);
    await button(p, "一键复原").click();
    await button(p, "一键优化").waitFor();
    assert.deepEqual(await writes(p), ["fix", "optimize", "optimize_env", "undo"]);
    const width = platform === "macos" ? 1120 : 900;
    await p.setViewportSize({width, height: width === 900 ? 600 : 720});
    await nav(p, "我的 AI");
    await p.getByTestId("toolhub-tile").first().waitFor();
    await p.locator("main").last().evaluate(el => { el.scrollTop = el.scrollHeight; });
    await nav(p, "AI 设置");
    assert.equal(await p.locator("main").last().evaluate(el => el.scrollTop), 0);
    // 统一设置入口（2026-12-31）：侧栏顶部齿轮打开弹层，外观 / 语言 / 更新 / 支持全在里面。
    await p.getByTestId("sidebar-settings").click();
    await p.getByTestId("settings-dialog").waitFor();
    await p.getByTestId("settings-theme-dark").click();
    assert.equal(await p.evaluate(() => document.documentElement.classList.contains("dark")), true);
    await p.getByTestId("settings-theme-light").click();
    assert.equal(await p.evaluate(() => document.documentElement.classList.contains("dark")), false);
    await p.getByTestId("settings-lang-en").click();
    await p.getByText("Appearance", {exact:true}).waitFor();
    await p.getByTestId("settings-lang-zh").click();
    await p.keyboard.press("Escape");
    await p.getByTestId("settings-dialog").waitFor({state: "detached"});
    await p.evaluate(() => { window.lostStatus = true; });
    await p.getByTestId("manager-subtab-advanced").click();
    await p.getByText("工具状态", {exact:true}).waitFor();
    assert.equal(await p.getByTestId("codex-route").count(), 0);
    const support = p.getByTestId("manager-subtab-support");
    const top = await support.boundingBox();
    assert.ok(top.y >= 0 && top.y < 100 && top.x + top.width <= width);
    await support.click();
    const qr = p.getByTestId("support-wechat-qr");
    await qr.waitFor();
    assert.equal(await support.getAttribute("aria-pressed"), "true");
    const submit = await button(p, "一键提交反馈").boundingBox();
    assert.ok(submit.y + submit.height <= p.viewportSize().height, "submit must fit the first screen");
    await p.getByText(platform === "macos" ? /⌘V/ : /Ctrl\+V/).first().waitFor();
    if (process.env.UKING_PREVIEW) {
      await p.getByText(/已执行复原/).waitFor({state:"hidden"});
      await capture(p, "support-" + width);
    }
    const code = await readQr(qr.locator("span").first());
    await qr.click();
    const dialog = p.getByRole("dialog", { name: "微信二维码" });
    await dialog.waitFor();
    assert.equal(await readQr(dialog.locator("img")), code);
    await p.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    for (const title of ["点此复制微信号", "点此复制邮箱"]) {
      const contact = p.getByTitle(title);
      await contact.click();
      assert.equal(await p.evaluate(() => window.copied), await contact.innerText());
    }
    const form = p.getByLabel("报告问题或建议");
    await form.fill("demo local draft");
    await p.getByTestId("manager-subtab-local").click();
    await p.getByTestId("local-models").waitFor();
    // 2026-12-31 统一入口：技术支持从设置弹层进（以前是 AI 设置页底那行小字）。
    await p.getByTestId("sidebar-settings").click();
    await p.getByTestId("settings-dialog").getByRole("button", { name: "技术支持 · 报告问题" }).click();
    await form.waitFor();
    await p.getByTestId("settings-dialog").waitFor({ state: "detached" });
    assert.equal(await form.inputValue(), "demo local draft");
    assert.equal(await p.getByRole("checkbox", {name:/附带诊断日志/}).isChecked(), false);
    assert.ok((await qr.boundingBox()).y < 200, "footer shortcut must return to contact details");
    assert.equal(await p.evaluate(() => document.querySelector("main").scrollTop), 0);
    console.log("PASS support navigation, rendered QR, copy and draft", width);
    await p.getByText("远程协助（需要时再开）", {exact:true}).click();
    await p.getByText(/帮我下载安装/).click();
    assert.equal((await writes(p)).at(-1), "install_uu_remote");
    await p.close();
    console.log("PASS offline diagnostics, cancel, optimize, undo and support", platform);
  }

  const first = await fixture("windows", true, false, true);
  await first.setViewportSize({width:900, height:600});
  await nav(first, "AI 设置");
  const tool = id => first.getByTestId("manager-tool-" + id);
  await tool("codex").waitFor();
  assert.equal(await tool("codex").getAttribute("aria-pressed"), "true");
  assert.equal(await first.getByText("充值开通",{exact:true}).count(),0);
  await tool("claude").click();
  await first.waitForFunction(() => typeof window.releaseClaude === "function");
  await tool("codex").click();
  await first.getByText("one", {exact:true}).first().waitFor();
  await first.evaluate(() => window.releaseClaude());
  await first.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await first.getByText("outdated demo source").count(),0);
  assert.equal(await tool("codex").getAttribute("aria-pressed"), "true");
  await first.getByText("one",{exact:true}).first().click();
  await button(first,"测试连通").first().waitFor();
  await first.getByTestId("manager-subtab-account").click();
  await first.getByText("充值开通", {exact:true}).first().waitFor();
  await first.getByTestId("manager-subtab-local").click();
  await first.getByTestId("local-models").waitFor();
  assert.equal(await first.getByText("充值开通",{exact:true}).count(),0);
  assert.deepEqual(await writes(first), []);
  await first.close();
  console.log("PASS settings selects installed Codex, ignores late Claude results, no writes or paid tests");

  const previous = await fixture("windows", false, true);
  await nav(previous, "AI 设置");
  await previous.getByTestId("manager-subtab-advanced").click();
  const stale = previous.getByTestId("codex-route");
  await button(stale, "关闭路由并恢复配置").waitFor();
  assert.equal(await button(stale, "自定义端点").count(), 0);
  await approve(previous);
  await button(stale, "关闭路由并恢复配置").click();
  await stale.getByText("未启用").waitFor();
  assert.deepEqual(await writes(previous), ["codex_proxy_stop"]);
  await previous.close();
  console.log("PASS restore an existing route after Codex was removed");

  const p = await fixture("windows", true);
  await p.locator('[data-tool-id="uu-remote"]').first().waitFor();
  async function deepLink(route) {
    await nav(p, "我的 AI");
    await p.evaluate(id => { window.route = id; window.routeCalls = 0; }, route);
    await p.locator('[data-testid="toolhub-tile"][data-tool-id="codex"]').dblclick();
    await p.waitForFunction(() => window.routeCalls === 1);
  }
  for (const id of ["guide", "xiapan"]) {
    await deepLink(id);
    await p.getByText("充值后怎么用", {exact:true}).waitFor();
    assert.equal(await p.getByText("官网 · 充值说明", {exact:true}).count(), 0);
  }
  await deepLink("localllm");
  const local = p.getByTestId("local-models");
  await local.waitFor();
  await p.getByTestId("manager-subtab-advanced").click();
  assert.equal(await local.count(), 0);
  await p.getByTestId("manager-subtab-local").click();
  assert.equal(await p.evaluate(() => window.library), undefined);
  await local.getByText(/浏览 Ollama 模型库/).click();
  assert.equal(await p.evaluate(() => window.library), "https://ollama.com/library");
  assert.equal(await p.getByText("unrelated-install-prompt").count(), 0);
  assert.equal(await p.evaluate(() => window.inspections), 0);
  await button(local, "检测本机模型").click();
  await button(local, "复制 Ollama 命令").click();
  assert.equal(await p.evaluate(() => window.copied), "ollama run new-model:q4");
  assert.deepEqual(await local.locator("option").allTextContents(), ["new-model:q4","lab/next:v2"]);
  await local.getByRole("combobox").selectOption("lab/next:v2");
  await capture(p, "local-models");
  await button(local, "复制 Codex 命令").click();
  assert.equal(await p.evaluate(() => window.copied), "codex --oss --local-provider ollama -m lab/next:v2");
  await button(local, "复制 llama.cpp 地址").click();
  assert.equal(await p.evaluate(() => window.copied), "http://127.0.0.1:8080/v1");
  await button(local, "重新检测").click();
  await local.getByText(/检测失败/).waitFor();
  assert.equal(await local.locator("code").count(), 0, "a failed refresh must clear commands");
  await button(local, "检测本机模型").click();
  await local.getByText(/未检测到本机服务/).waitFor();
  assert.deepEqual(await writes(p), []);
  await p.getByTestId("manager-subtab-tools").click();
  await button(p, "测试连通").first().waitFor();
  assert.equal(await button(p, "全部测速").count(), 0);
  assert.deepEqual(await writes(p), []);
  await button(p, "测试连通").first().evaluate(el => { el.click(); el.click(); });
  await p.getByTestId("manager-subtab-providers").click();
  await button(p, "试连（可能计费）").first().evaluate(el => { el.click(); el.click(); });
  assert.equal(await button(p, "测试速度").count(), 0);
  assert.deepEqual(await writes(p), [["test_provider","one"],["probe_endpoint","one"]]);

  await deepLink("codex");
  const card = p.getByTestId("codex-route");
  await button(card, "虾盘云直连").click();
  assert.equal((await writes(p)).length, 2);
  await approve(p);
  await button(card, "虾盘云直连").click();
  await button(card, "关闭路由并恢复配置").waitFor();
  await button(card, "自定义端点").click();
  await card.getByLabel("Base URL").fill("https://example.invalid/v1");
  await card.getByLabel("模型名").fill("demo-model");
  await button(card, "接入自定义端点").click();
  assert.equal((await writes(p)).length, 3, "missing custom key must not fall back to the wallet");
  await card.getByLabel("API Key").fill("demo");
  await button(card, "接入自定义端点").click();
  await card.getByText(/本地代理 · demo-model/).waitFor();
  await capture(p, "routing");
  await button(card, "关闭路由并恢复配置").click();
  await card.getByText("未启用").waitFor();
  await p.evaluate(() => { window.lostStatus = true; });
  await deepLink("codex");
  await card.getByText("无法读取路由状态").waitFor();
  assert(await button(card, "虾盘云直连").isDisabled());
  await p.evaluate(() => { window.lostStatus = false; });
  await button(card, "重试").click();
  await card.getByText("未启用").waitFor();
  for (const id of ["setup", "missing-page"]) {
    await deepLink(id);
    await p.getByTestId("toolhub-go-doctor").waitFor();
    assert.doesNotMatch(await p.locator("body").innerText(), /安装与配置|AI 工具市场/);
  }
  for (const id of ["music", "video"]) {
    await deepLink(id);
    const intro = p.locator('[data-testid="creation-intro"]:visible');
    await intro.filter({ hasText: id === "music" ? "做歌曲" : "做视频" }).waitFor();
    assert.equal(await intro.count(), 1);
    console.log("PASS legacy skill link", id);
  }
  assert.deepEqual((await writes(p)).slice(2), [["codex_proxy_start","xiapan"],["codex_proxy_start","custom"],"codex_proxy_stop"]);
  assert.deepEqual(errors, []);
  console.log("PASS legacy routes, single-provider tests, proxy controls and install scope");
} finally {
  await browser.close();
}
