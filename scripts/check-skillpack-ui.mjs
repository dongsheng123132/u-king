#!/usr/bin/env node
// Offline, after pnpm build. Same Playwright setup as check-dsh-desktop.mjs.
// No server, real wallet, browser profile, or remote pages.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
const { chromium } = createRequire(import.meta.url)("playwright");
const dist = path.resolve("dist");
assert.ok(existsSync(path.join(dist, "index.html")), "Run pnpm build first");
const browser = await chromium.launch({ channel: process.env.UKING_TEST_CHANNEL || undefined });
const page = await browser.newPage({ viewport: { width: 1100, height: 760 }, serviceWorkers: "block" });
const errors = [];
page.on("pageerror", err => errors.push(err.message));
page.setDefaultTimeout(7000);
const demoKey = "sk-" + "demo-only-wallet-key";
try {
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    const file = path.resolve(dist, "." + (url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname)));
    if (url.origin !== "https://fixture.invalid" || !file.startsWith(dist + path.sep) || !existsSync(file)) return route.abort();
    return route.fulfill({ path: file });
  });
  await page.addInitScript(key => {
    localStorage.setItem("uking.lang", "zh");
    const calls = window.demoCalls = [];
    const clip = window.demoClip = [];
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async t => clip.push(t) } });
    let inspected = 0, installs = 0, installed = false;
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
      convertFileSrc: p => p, transformCallback: () => 1, plugins: {},
      invoke: async (cmd, args = {}) => {
        if (cmd.startsWith("plugin:event|")) return 1;
        switch (cmd) {
          case "prepare_music_runtime": return true;
          case "get_env": return { platform: "macos", home_dir: "/demo", installed: true };
          case "get_driver_status": return { active: {} };
          case "get_device_key": return { key, charged: true, balance: { text: "demo" } };
          case "get_setup_state": return { step: "done" };
          case "detect_stack": {
            const no = { found: false }, yes = { found: true, version: "demo" };
            return { git: yes, node: yes, npm: yes, claude: no, codex: no, codex_app: false, claude_desktop: false };
          }
          case "list_providers": return [{ id: "official", name: "Demo", model: "demo", anthropic_model: "demo", openai_base: "", anthropic_base: "" }, { id: "xiapan", name: "Demo wallet", model: "demo", anthropic_model: "demo", openai_base: "", anthropic_base: "", builtin_recharge: true }];
          case "install_skill_pack":
            calls.push("quick-install");
            installed = ++installs > 1;
            return { default_dir: "/demo/uking-aigc", installed: installed ? [{ tool: "DSH", path: "/demo/.dsh/skills/uking-aigc" }] : [] };
          case "action_parity_call": {
            const { action_id, input } = args.request;
            const ok = result => ({ ok: true, version: 1, action_id, execution_id: "demo", result });
            if (action_id === "runtime.creator.plan") {
              if (input.voice !== "Gentleman" || !input.text.includes("小狗：")) throw new Error("missing dialogue");
              return ok({ready:true,shots:3,estimate_cny:[0.104,0.104],cast:[
                {name:"旁白",voice:"Gentleman"},{name:"小猫",voice:"LittleGirl"},{name:"小狗",voice:"Marcus"}
              ]});
            }
            if (action_id === "runtime.skillpack.inspect") {
              if (!inspected++) throw new Error("demo-inspection-error");
              return ok({ packs: [{ name: "uking-aigc", what: "demo pack", dirs: installed ? 1 : 0, installed }] });
            }
            if (["runtime.skillpack.install", "runtime.skillpack.uninstall"].includes(action_id)) {
              calls.push([action_id, input.name]);
              installed = action_id.endsWith(".install");
              return ok({ backups: installed ? [] : ["/demo/skill-backups/original"] });
            }
            return ok({ targets: [] });
          }
          case "action_run": return { ok: true, data: { handoffs: [] } };
          default:
            if (cmd.startsWith("list_") || cmd === "chat_archived_list") return [];
            return null;
        }
      },
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => Promise.resolve() };
  }, demoKey);
  const click = id => page.getByTestId(id).click();
  const copied = () => page.evaluate(() => window.demoClip.at(-1));
  await page.goto("https://fixture.invalid/");
  await page.getByText("AI 创作", { exact: true }).first().click();
  await page.getByTestId("create-group-image").waitFor();
  assert.deepEqual(await page.locator('[data-testid^="create-group-"]').allTextContents(), ["做图片", "做视频", "做声音"]);
  assert.equal(await page.getByTestId("create-skillpack").isVisible(), false);
  await click("create-group-video");
  await page.getByRole("button",{name:"填入示例",exact:true}).click();
  const scene = await page.locator("textarea#reel").inputValue();
  const quality = page.getByLabel("配音音质");
  const voice = page.getByLabel("音色", { exact:true });
  assert.deepEqual(await voice.locator("option").allTextContents(), ["甜美女声", "清朗男声", "温润男声", "灵动童声"]);
  assert.equal(await quality.isVisible(), false);
  await voice.selectOption("Gentleman");
  await page.getByRole("button",{name:"免费预览费用",exact:true}).click();
  assert.match(await page.getByTestId("studio-cast").textContent(), /旁白 · 温润男声.*小猫 · 灵动童声.*小狗 · 清朗男声/);
  await click("studio-advanced");
  assert.equal(await quality.inputValue(), "minimax-speech-2.8-turbo");
  await quality.selectOption("minimax-speech-2.8-hd");
  assert.equal(await page.getByTestId("studio-cast").count(),0);
  await page.getByLabel("自动环境声").uncheck();
  await click("studio-advanced");
  assert.match(await page.getByTestId("studio-advanced").textContent(), /HD/);
  await click("create-group-sound");
  await page.locator("textarea#tts").waitFor();
  assert.equal(await quality.isVisible(), false);
  assert.equal(await voice.inputValue(), "Cherry");
  await voice.selectOption("LittleGirl");
  await page.getByText("童声语速较慢，适合短台词。").waitFor();
  await click("studio-advanced");
  assert.equal(await quality.inputValue(), "minimax-speech-2.8-turbo");
  await click("create-group-video");
  assert.equal(await page.locator("textarea#reel").inputValue(), scene);
  assert.equal(await voice.inputValue(), "Gentleman");
  assert.equal(await quality.isVisible(), false);
  await click("studio-advanced");
  assert.equal(await quality.inputValue(), "minimax-speech-2.8-hd");
  assert.equal(await page.getByLabel("自动环境声").isChecked(), false);
  console.log("PASS three creation entries, comic and voice defaults, draft and quality isolation");
  await click("create-more");
  await click("create-skillpack");
  const warning = page.getByRole("alert").filter({ hasText: "demo-inspection-error" });
  await warning.getByRole("button", { name: "重试" }).click();
  await page.getByText("demo pack", { exact: true }).waitFor();
  await click("install-creative-skill");
  await page.getByText(/请先打开一次要用的 AI 工具/).waitFor();
  await click("install-creative-skill");
  await page.getByText(/已装入：DSH/).waitFor();
  await click("copy-skill-instructions");
  assert.match(await copied(), /\/demo\/uking-aigc/);
  assert.match(await copied(), /gen-music\.mjs[\s\S]+gen-bgm\.mjs[\s\S]+--task-id/);
  await page.getByRole("button", { name: /写一首夏天/ }).click();
  assert.match(await copied(), /先给我看歌词/);
  await click("create-group-image");
  await click("create-more");
  await click("create-skillpack");
  await page.getByText(/已装入：DSH/).waitFor();
  await page.getByRole("button", { name: "同步技能" }).click();
  await page.locator('[data-action-id="runtime.skillpack.uninstall"]').click();
  await page.getByText("/demo/skill-backups/original").waitFor();
  assert.deepEqual(await page.evaluate(() => window.demoCalls), [
    "quick-install", "quick-install", ["runtime.skillpack.install", "uking-aigc"], ["runtime.skillpack.uninstall", "uking-aigc"],
  ]);
  console.log("PASS music tab, inspect retry, local export, DSH install, instructions, examples, tab state, sync and backup");
  await page.getByText("AI 设置", { exact: true }).first().click();
  await click("manager-subtab-account");
  await click("copy-config-instructions");
  assert.match(await copied(), /XIAPAN_API_KEY/);
  assert.ok(!(await page.evaluate(() => window.demoClip.join("\n"))).includes(demoKey));
  assert.ok(!(await page.locator("pre").allTextContents()).join("\n").includes(demoKey));
  assert.deepEqual(errors, []);
  console.log("PASS setup and skill clipboard, code examples contain no wallet key");
} catch (e) {
  console.error(errors, (await page.locator("body").innerText()).slice(0, 450));
  throw e;
} finally {
  await browser.close();
}
