/** After building dist, run with Playwright on NODE_PATH. No real Tauri commands or network. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch({ channel: process.env.UKING_TEST_CHANNEL });
const dist = path.resolve("dist");
const model = "gpt-6.3-astra";

async function check(mode) {
  const page = await browser.newPage({ viewport: { width: 1024, height: 650 }, serviceWorkers: "block" });
  const errors = [];
  page.setDefaultTimeout(12000);
  page.on("pageerror", (err) => errors.push(err.message));
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    const file = path.resolve(dist, "." + (url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname)));
    if (url.origin !== "https://fixture.invalid" || !file.startsWith(dist + path.sep)) return route.abort();
    return route.fulfill({ path: file });
  });
  await page.addInitScript(mode => {
    localStorage.setItem("uking.lang", mode === "support-en" ? "en" : "zh");
    const calls = window.calls = [];
    const yes = { found: true, version: "demo" };
    let installed = mode !== "clean";
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: async () => {} };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
      convertFileSrc: p => p, transformCallback: () => 1, plugins: {},
      invoke: async (cmd, args) => {
        switch (cmd) {
          case "get_env": return { platform: "windows", home_dir: "D:/demo", installed: true };
          case "get_setup_state": return { next_step: "done" };
          case "get_device_key": return { key: "sk-demo", charged: true, balance: { text: "¥ 10.00" }, recharge_url: "https://fixture.invalid/recharge?key=demo" };
          case "upsert_task": return args.task;
          case "chat_archive_load": return [];
          case "chat_send":
            calls.push(["chat", args.model, args.apiKey, args.baseUrl, args.workspace]);
            if (window.draftReply) args.onEvent.onmessage({kind:"delta", text:window.draftReply});
            args.onEvent.onmessage({ kind: "done", status: "ok" });
            return null;
          case "plugin:opener|open_url": case "plugin:shell|open": case "open_recharge":
            calls.push([cmd, args.url ?? args.path]);
            if (mode === "blocked" || window.canvasBlocked) throw new Error("demo-blocked");
            return null;
          case "plugin:dialog|confirm": case "plugin:dialog|message":
            calls.push(["confirm", args.title ?? args.options?.title]);
            return window.approved === true ? "Ok" : "Cancel";
          case "prepare_music_runtime":
            if (args.confirmed) calls.push([cmd]);
            return mode !== "no-node" || args.confirmed;
          case "run_music":
            calls.push([cmd, args.prompt, args.taskId, args.confirmed]);
            return { task_id: "demo-1", files: args.taskId ? ["demo-1.mp3"] : [] };
          case "generate_video":
            calls.push([cmd, args.prompt]);
            window.video = { id: 1, prompt: args.prompt, model: args.model, status: "running", task_id: "demo-2", have_video: false };
            throw new Error("timeout");
          case "list_video_history": return window.video ? [window.video] : [];
          case "resume_video": calls.push([cmd, args.id]); return args.id;
          case "submit_feedback":
            calls.push([cmd, args]);
            if (mode === "support-en" && !window.acceptFeedback) throw new Error("HTTP 503");
            return "123";
          case "get_driver_status": return { active: { codex: "official" }, state_version: "v1", codex_own_key: true };
          case "list_tools": return [{ id: "codex", action: "install", name: "Codex CLI", config_target: "codex", installed, target: "codex", desc: "demo" }];
          case "list_providers": return [{ id: "xiapan", name: "Demo", builtin_recharge: true, key_hint: "demo-key" }, { id: "official", name: "Official" }];
          case "detect_stack": return { git: yes, node: yes, npm: yes, claude: yes, codex: installed ? yes : { found: false }, codex_app: true };
          case "install_tool":
            installed = true;
            calls.push(["install", args.toolId]);
            return { ok: true, tool: args.toolId, version: "demo", attempts: 1 };
          case "test_provider":
            calls.push(["test", args.providerId, args.model, args.api, args.apiKey]);
            return { ok: true, api: args.api, latency_ms: 1, reply: mode === "blank" ? " " : "demo" };
          case "action_parity_call": {
            const { action_id, input, confirmed } = args.request;
            if (action_id === "runtime.creator.plan") {
              calls.push(["plan", input.kind]);
              return { ok: true, result: { ready:true, shots:3, video_count:0, billable_chars:64, estimate_cny:[0.1028,0.1028] } };
            }
            if (action_id === "runtime.creator.recent") {
              calls.push(["recent", input.kind]);
              return { ok: true, result: { items: [{file: "D:/demo/voice-0123456789abcdef.mp3", modified: 1789000000}] } };
            }
            if (action_id.startsWith("runtime.creator.")) { calls.push(["unexpected", action_id]); return {ok:true,result:{}}; }
            if (action_id === "runtime.driver.apply") {
              calls.push(["apply", input.provider_id, input.model, input.targets, input.api_key, input.expected_state_version, confirmed]);
              return { ok: true, result: { applied: { codex: "demo" }, state_version: "v2" } };
            }
            return { ok: true, result: { packs: [] } };
          }
          case "action_run": return { ok: true, data: { handoffs: [] } };
          case "apply_provider": case "apply_xiapan_everywhere": case "codex_send": case "claude_send":
            calls.push(["unexpected", cmd]); return {};
          default:
            if (cmd.startsWith("plugin:event|")) return 1;
            if (cmd.startsWith("list_") || cmd === "chat_archived_list") return [];
            return null;
        }
      },
    };
  }, mode);
  const calls = () => page.evaluate(() => window.calls);
  const button = name => page.getByRole("button", { name }).first();
  const expected = [];
  await page.goto("https://fixture.invalid/");
  const click = async id => {
    const tab = { music: "tts", video: "reel" }[id] ?? id;
    const target = page.getByTestId("cloud-" + tab);
    if (["draw", "cli", "reel", "tts"].includes(tab) && !await target.isVisible()) {
      await page.getByTestId("cloud-creative").click();
    }
    await target.click();
    if (tab !== id) await page.getByTestId("create-" + id).click();
  };
  const waitCall = cmd => page.waitForFunction(c => window.calls.some(([key]) => key === c), cmd);
  const finish = async () => {
    assert.deepEqual(await calls(), expected, mode);
    assert.deepEqual(errors, [], mode);
    await page.close();
    console.log("passed", mode);
  };
  const snap = async name => {
    if (process.env.UKING_PREVIEW) await page.screenshot({path:path.join(process.env.UKING_PREVIEW, name + ".png"), animations:"disabled"});
  };
  if (mode === "canvas") {
    await click("reel");
    const canvas = page.getByTestId("create-canvas");
    const active = page.getByTestId("create-reel");
    const content = page.locator("#reel");
    await content.fill("本地草稿不带到网页");
    assert.ok((await canvas.boundingBox()).y < (await active.boundingBox()).y);
    assert.match(await canvas.innerText(), /在线画布/);
    await canvas.click();
    const opened = ["plugin:opener|open_url", "https://tu.u-claw.org.cn/"];
    assert.deepEqual(await calls(), [opened]);
    assert.equal(await content.inputValue(), "本地草稿不带到网页");
    await page.setViewportSize({width:860,height:680});
    await page.getByTestId("create-select").selectOption("music");
    await page.locator("#music-prompt").waitFor();
    await page.getByTestId("create-select").selectOption("reel");
    assert.equal(await content.inputValue(), "本地草稿不带到网页");
    assert.ok(await canvas.isVisible());
    assert.equal(await active.isVisible(), false);
    assert.ok(await page.getByTestId("create-tools").evaluate(n => n.scrollWidth <= n.clientWidth));
    await snap("compact");
    await page.evaluate(()=>{window.canvasBlocked=true});
    await canvas.click();
    await page.getByText(/无法打开在线画布/).first().waitFor();
    expected.push(opened,opened);
    return finish();
  }
  if (mode === "draft-reel" || mode === "draft-song") {
    const comic = mode === "draft-reel";
    const source = comic ? "雨天，小猫捡到一封没有署名的信。" : "给周六的市集写一首轻快的民谣。";
    const response = comic ? "桥下的石阶 | 雨停了，小猫捡到一封信。\n灯下的信封 | 信封里传来敲门声。" : "轻快民谣，木吉他和女声。清晨的市集，摊开六月的风。";
    await page.setViewportSize({width:1120,height:760});
    await click(comic?"reel":"music");
    const field = page.locator(comic?"#reel":"#music-prompt");
    await field.fill(source);
    if (comic) {
      await button("免费预览费用").click();
      await button("生成漫剧").waitFor();
      expected.push(["plan","reel"]);
    } else {
      assert.equal(await page.locator("#music-task").isVisible(),false);
      await snap("song");
      await page.getByTestId("music-retrieve").click();
      await page.locator("#music-task").waitFor();
    }
    await page.getByTestId("creator-discuss").click();
    const editor = page.getByPlaceholder(/告诉 U-King/);
    await editor.waitFor();
    assert.ok((await editor.inputValue()).startsWith(source));
    assert.deepEqual(await calls(),expected);
    assert.ok(!await page.evaluate(s=>JSON.stringify(localStorage).includes(s),source));
    await button("AI 创作").click();
    if (!comic) await page.getByTestId("create-music").click();
    await page.getByTestId("creator-discuss").click();
    await editor.waitFor();
    assert.equal(await page.locator("textarea[placeholder*='告诉 U-King']").count(),1);
    assert.deepEqual(await calls(),expected);
    await page.evaluate(s=>{window.draftReply=s},response);
    await editor.press("Control+Enter");
    const use = page.getByTestId("creator-use-draft");
    await use.waitFor();
    const chat = (await calls()).at(-1);
    assert.equal(chat[0],"chat");
    assert.equal(chat[4],null);
    expected.push(chat);
    await snap(comic?"comic-chat":"song-chat");
    await use.click();
    await waitCall("confirm");
    assert.ok(await editor.isVisible());
    const confirm = ["confirm","使用这版草稿？"];
    expected.push(confirm);
    await page.evaluate(()=>{window.approved=true});
    await use.click();
    await field.waitFor();
    expected.push(confirm);
    assert.equal(await field.inputValue(),response);
    if (comic) await snap("comic-back");
    if (comic) assert.equal(await button("生成漫剧").isVisible(), false);
    await button("恢复原稿").click();
    assert.equal(await field.inputValue(),source);
    return finish();
  }
  if (mode === "studio") {
    await page.setViewportSize({width:1120,height:760});
    await page.getByTestId("cloud-creative").click();
    assert.deepEqual(await page.getByTestId("cloud-start").locator("details:has([data-testid=cloud-creative]) button").allTextContents(), ["做图片", "做视频", "做声音", "CLI 与技能"]);
    await snap("create-home");
    await click("reel");
    await button("填入示例").waitFor();
    await snap("first");
    await button("填入示例").click();
    const story = await page.locator("#reel").inputValue();
    assert.equal(story.split("\n").length,3);
    await button("免费预览费用").click();
    await button("生成漫剧").waitFor();
    assert.deepEqual(await calls(), [["plan","reel"]]);
    await snap("reel");
    await button("生成漫剧").click();
    await waitCall("confirm");
    assert.deepEqual((await calls()).map(row=>row[0]), ["plan","confirm"]);
    await page.getByTestId("studio-advanced").click();
    await page.getByLabel("配音音质").selectOption("minimax-speech-2.8-hd");
    assert.equal(await button("生成漫剧").isVisible(), false);
    assert.equal(await button("免费预览费用").isEnabled(), true);
    await button("AI 写分镜").click();
    await page.waitForFunction(()=>window.calls.length===3);
    assert.equal(await page.locator("#reel").inputValue(),story);
    await button("我的 AI").click();
    await click("tts");
    await page.locator("#tts").fill("unsaved local draft");
    await page.getByTestId("create-reel").click();
    assert.equal(await page.locator("#reel").inputValue(),story);
    await page.getByTestId("create-tts").click();
    assert.equal(await page.locator("#tts").inputValue(),"unsaved local draft");
    await page.waitForFunction(()=>localStorage.getItem("uking.studio.last")==="tts");
    assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(localStorage)), /unsaved local draft|小猫在雨里/);
    assert.deepEqual((await calls()).map(row=>row[0]),["plan","confirm","confirm"]);
    await page.reload();
    await page.getByTestId("cloud-start").waitFor();
    await button("AI 创作").click();
    await page.locator("#tts").waitFor();
    assert.equal(await page.locator("#tts").inputValue(),"");
    assert.deepEqual(await calls(),[]);
    await page.getByTestId("studio-recent").click();
    await page.getByText("voice-0123456789abcdef.mp3").waitFor();
    await snap("voice-return");
    await page.getByTestId("create-reel").click();
    await page.locator("#reel").waitFor();
    assert.equal(await page.getByText("voice-0123456789abcdef.mp3").count(),0);
    await button("我的 AI").click();
    await click("draw");
    assert.equal(await page.getByTestId("create-draw").getAttribute("aria-pressed"),"true");
    await page.waitForFunction(()=>localStorage.getItem("uking.studio.last")===null);
    await page.getByPlaceholder(/描述要画的画面/).waitFor();
    await snap("draw");
    expected.push(["recent","tts"]);
    return finish();
  }
  if (["deepseek-flash", model, "gemini-4-neon"].includes(mode)) {
    assert.equal(await page.getByTestId("cloud-tts").isVisible(), false);
    const visible = await page.getByTestId("cloud-start").evaluate(el => [...el.querySelectorAll("button")].every(b => {
      const r = b.getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && r.top >= 0;
    }));
    assert.ok(visible, "all shortcuts fit on a small screen");
    if (process.env.UKING_FIXTURE_SCREEN && mode === model) {
      await page.getByTestId("cloud-start").screenshot({ path: process.env.UKING_FIXTURE_SCREEN });
    }
    await click(mode);
    const editor = page.getByPlaceholder(/告诉 U-King/);
    await editor.waitFor();
    const picker = page.getByTestId("cloud-chat-model");
    assert.equal(await picker.inputValue(), "xiapan::" + mode);
    assert.match(await picker.locator("option:checked").innerText(), mode === model ? /GPT-6\.3 Astra/ : mode === "deepseek-flash" ? /DeepSeek/ : /Gemini 4 Neon/);
    assert.equal(await picker.locator(`option[value="xiapan::${mode}"]`).count(), 1);
    assert.deepEqual(await calls(), []);
    if (process.env.UKING_PREVIEW && mode === "deepseek-flash") {
      await page.setViewportSize({width:1120,height:760});
      await editor.fill("帮我写一条周六市集的招募通知，语气轻松，控制在 80 字以内。");
      await page.screenshot({path:path.join(process.env.UKING_PREVIEW, "chat.png"), animations:"disabled"});
    }
    await editor.fill("demo");
    await editor.press("Control+Enter");
    await waitCall("chat");
    expected.push(["chat", mode, "sk-demo", null, null]);
    return finish();
  }
  if (mode === "recharge" || mode === "blocked") {
    await click("recharge");
    await page.getByText(mode === "blocked" ? /充值页未能打开/ : /已打开充值页/).first().waitFor();
    for (const cmd of ["plugin:opener|open_url", "plugin:shell|open", "open_recharge"]) {
      expected.push([cmd, "https://fixture.invalid/recharge?key=demo"]);
      if (mode === "recharge") break;
    }
    return finish();
  }
  if (mode === "support") {
    await click(mode);
    await page.getByPlaceholder(/例如：装 Claude/).fill("demo");
    await page.getByLabel(/回复邮箱/).fill("demo@example.com");
    await button(/一键提交反馈/).click();
    await waitCall("submit_feedback");
    await page.locator('p[role="status"]').filter({ hasText: "工单号 #123" }).waitFor();
    expected.push(["submit_feedback", { message: "demo", contact: "demo@example.com", includeDiagnostics: false, shotData: [] }]);
    return finish();
  }
  if (mode === "support-en") {
    await button(/AI Settings/).click();
    const support = page.locator("#uking-appearance").getByRole("button", { name: "Support · Report an issue" });
    await support.click();
    const form = page.locator("textarea:visible").last();
    await form.fill("demo");
    const request = ["submit_feedback", { message: "demo", contact: null, includeDiagnostics: false, shotData: [] }];
    await button(/Submit feedback/).click();
    await page.getByRole("alert").filter({ hasText: /HTTP 503/ }).waitFor();
    assert.equal(await form.inputValue(), "demo");
    assert.deepEqual(await calls(), [request]);
    await page.evaluate(() => { window.acceptFeedback = true; });
    await button(/Submit feedback/).click();
    await page.locator('p[role="status"]').filter({ hasText: "ticket #123" }).waitFor();
    assert.equal(await form.inputValue(), "");
    expected.push(request, request);
    return finish();
  }
  if (mode === "cli") {
    await click(mode);
    const text = await page.getByTestId("creative-cli").innerText();
    for (const type of ["music", "video"]) assert.ok(text.includes(`action run runtime.creator.${type}.submit --input-file request.json`));
    for (const type of ["music", "bgm", "video"]) assert.match(text, new RegExp(`gen-${type}\\.mjs .*--dry-run --json`));
    assert.ok(!text.includes("sk-demo"));
    return finish();
  }
  if (mode === "no-node") {
    await click("music");
    await page.locator("#music-prompt").fill("demo");
    await button(/^生成歌曲$/).click();
    await waitCall("confirm");
    expected.push(["confirm", "U-King"]);
    return finish();
  }
  if (mode === "music" || mode === "video") {
    await click(mode);
    const song = mode === "music";
    const input = song ? page.locator("#music-prompt") : page.getByPlaceholder(/描述要生成的视频画面/);
    const submit = button(song ? /^生成歌曲$/ : /^生成视频$/);
    await input.fill("demo");
    await submit.click();
    await waitCall("confirm");
    const confirmation = ["confirm", song ? "确认付费生成歌曲？" : "确认付费生成视频？"];
    assert.deepEqual(await calls(), [confirmation]);
    await page.evaluate(() => { window.approved = true; });
    await submit.click();
    await button(/继续查询/).click();
    await waitCall(song ? "run_music" : "resume_video");
    expected.push(confirmation, confirmation);
    if (song) {
      await button(/^播放$/).waitFor();
      expected.push(["run_music", "demo", null, true], ["run_music", "", "demo-1", false]);
    } else {
      expected.push(["generate_video", "demo"], ["resume_video", 1]);
      assert.equal(await input.inputValue(), "");
    }
    return finish();
  }
  await page.getByTestId("cloud-codex").click();
  if (mode === "clean") {
    await button(/装 Codex 命令行版/).waitFor();
    assert.deepEqual(await calls(), []);
    await button(/装 Codex 命令行版/).click();
    expected.push(["install", "codex"]);
  }
  await page.getByText(/旗舰模型按用量计费/).first().waitFor();
  await button(/Codex · gpt-6\.3-astra/).click();
  const key = mode === "byok" ? "sk-demo-own" : "sk-demo";
  if (mode === "byok") {
    await button(/换我自己的 Key/).click();
    await page.getByPlaceholder("demo-key").fill(key);
    await page.getByPlaceholder("demo-key").press("Enter");
  } else await button(/用内置 Key/).click();
  await button(/确认配置并测试/).waitFor();
  assert.deepEqual(await calls(), expected, "no probe or write before confirmation");
  if (mode === "cancel") {
    await button(/暂不配置/).click();
    await button(/去「我的 AI」启动工具/).waitFor();
  } else {
    await button(/确认配置并测试/).click();
    expected.push(["test", "xiapan", model, "openai", key]);
    if (mode === "blank") await button(/重新验证/).waitFor();
    else {
      await page.getByText(/测试通过，已将 Codex 切换到/).first().waitFor();
      expected.push(["apply", "xiapan", model, ["codex"], key, "v1", true]);
    }
  }
  await finish();
}

try {
  const modes = process.argv.slice(2);
  for (const mode of modes.length ? modes : ["deepseek-flash", model, "gemini-4-neon", "recharge", "blocked", "support", "support-en", "no-node", "studio", "canvas", "draft-reel", "draft-song", "music", "video", "cli", "clean", "existing", "byok", "blank", "cancel"]) await check(mode);
} finally {
  await browser.close();
}
