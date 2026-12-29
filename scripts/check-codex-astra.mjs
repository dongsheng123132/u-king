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
          case "upsert_task":
            if (mode === "restore-skill") sessionStorage.setItem("demo-task", JSON.stringify(args.task));
            return args.task;
          case "list_tasks":
            return mode === "restore-skill" && sessionStorage.getItem("demo-task") ? [JSON.parse(sessionStorage.getItem("demo-task"))] : [];
          case "chat_archive_snapshot": return {items:[],revision:"0".repeat(64)};
          case "chat_archive_commit": return "1".repeat(64);
          case "chat_send":
            calls.push(["chat", args.model, args.apiKey, args.baseUrl, args.workspace]);
            window.sent = args.messages;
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
              window.planned = input;
              calls.push(["plan", input.kind]);
              return { ok: true, result: { ready:true, shots:3, video_count:0, billable_chars:56, estimate_cny:[0.1012,0.1012],
                cast: input.kind==="reel" ? [{name:"旁白",voice:input.voice},{name:"小猫",voice:"LittleGirl"},{name:"小狗",voice:"Marcus"}] : [] } };
            }
            if (action_id === "runtime.creator.recent") {
              calls.push(["recent", input.kind]);
              return { ok: true, result: { items: [{file: "D:/demo/voice-0123456789abcdef.mp3", modified: 1789000000}] } };
            }
            if (["runtime.creator.reel.submit","runtime.creator.tts.submit"].includes(action_id)) {
              calls.push([action_id,input.text,confirmed]);
              return {ok:true,result:{ file:input.text.includes("桥") ? "D:/demo/comic.mp4" : "D:/demo/voice.mp3" }};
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
    const target = page.getByTestId("cloud-" + id);
    if (["draw", "cli", "reel", "tts", "video", "music"].includes(id) && !await target.isVisible()) {
      await page.getByTestId("cloud-creative").click();
    }
    await target.click();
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
  if (mode === "restore-skill") {
    await click("reel");
    await page.getByTestId("creation-intro").filter({hasText:"做短剧"}).waitFor();
    await page.reload();
    await button("工作台").click();
    await page.getByTestId("creation-intro").filter({hasText:"做短剧"}).waitFor();
    await button("我的 AI").click();
    await click("deepseek-flash");
    await page.getByPlaceholder(/告诉 U-King/).waitFor();
    assert.equal(await page.getByTestId("creation-intro").isVisible(), false);
    return finish();
  }
  if (mode === "canvas") {
    await page.setViewportSize({width:1180,height:800});
    await page.evaluate(()=>localStorage.setItem("uking.studio.last","reel"));
    await button("AI 创作").click();
    const canvas = page.getByTestId("create-canvas");
    const content = page.getByPlaceholder(/描述要画的画面/);
    await content.waitFor();
    await snap("draw");
    await content.fill("本地草稿不带到网页");
    await canvas.click();
    const opened = ["plugin:opener|open_url", "https://tu.u-claw.org.cn/"];
    assert.deepEqual(await calls(), [opened]);
    assert.equal(await content.inputValue(), "本地草稿不带到网页");
    await page.getByTestId("create-qrmerge").click();
    await button("网址/文字生成").click();
    await page.getByPlaceholder(/输入网址或文字/).fill("https://example.com");
    await button("生成二维码").click();
    const qr = page.getByAltText("二维码预览");
    await qr.waitFor();
    assert.match(await qr.getAttribute("src"), /^data:image\/png;base64,/);
    await page.getByTestId("create-draw").click();
    await page.getByTestId("create-qrmerge").click();
    assert.ok(await qr.isVisible(), "switching tools should keep the QR preview");
    await page.getByTestId("create-draw").click();
    assert.equal(await content.inputValue(), "本地草稿不带到网页");
    await page.setViewportSize({width:860,height:680});
    assert.ok(await canvas.isVisible());
    assert.ok(await page.getByTestId("create-skillpack").isVisible());
    assert.ok(await page.getByTestId("create-tools").evaluate(n => n.scrollWidth <= n.clientWidth));
    await snap("compact");
    await page.evaluate(()=>{window.canvasBlocked=true});
    await canvas.click();
    await page.getByText(/无法打开在线画布/).first().waitFor();
    await page.getByTestId("create-select").selectOption("music");
    await page.getByTestId("creation-intro").filter({hasText:"做歌曲"}).waitFor();
    expected.push(opened,opened);
    return finish();
  }
  if (["music","video","no-node","reel","tts","discussion"].includes(mode)) {
    const id = mode==="no-node" || mode==="discussion" ? "music" : mode;
    await page.setViewportSize({width:1120,height:760});
    if (mode==="no-node" || mode==="discussion") await click(id);
    else {
      await button("AI 创作").click();
      await page.getByTestId("create-"+id).click();
    }
    const editor = page.getByPlaceholder("说说你的想法，或粘贴已有内容");
    await editor.waitFor();
    assert.equal(await editor.inputValue(),"");
    assert.equal(await page.locator("#music-prompt, #reel, #tts").count(),0);
    await page.getByTestId("creation-intro").waitFor();
    if (mode===id) await snap(id+"-start");
    await page.getByTestId("creator-example").click();
    const prompt=await editor.inputValue();
    assert.ok(prompt.length>5);
    assert.deepEqual(await calls(),[]);
    const reply={
      reel:"石桥下，小猫捡起一封信 | 雨停了，信却还热着。\n它把信贴在耳边 | 信封里传来敲门声。\n小狗在桥头撑着红伞 | 小猫：是你写的？ | 小狗：嗯，我在等你。",
      tts:"欢迎来到周六市集。一起逛逛，找些新鲜的好东西。",
      music:"轻快的中文民谣，木吉他，温暖女声。\n清晨摊开一条小街，杏子滚到阳光里面。",
      video:"镜头从屋檐的一滴雨水缓缓拉远，晨光照亮铺着青石板的小街。"
    }[id];
    await page.evaluate(s=>{window.draftReply=s},mode==="discussion"?"想要什么曲风？":"<draft>"+reply+"</draft>");
    await editor.press("Control+Enter");
    await waitCall("chat");
    const sent=await page.evaluate(()=>window.sent);
    assert.equal(sent[0].role,"system");
    assert.match(sent[0].content,/uking-aigc/);
    assert.match(sent[0].content, {reel:/漫画短剧/,music:/歌曲创作/,video:/短视频/,tts:/语音配音/}[id]);
    assert.doesNotMatch(sent[0].content,/--yes|XIAPAN_API_KEY|gen-music\.mjs/);
    assert.equal(sent.at(-1).content,prompt);
    expected.push(["chat","deepseek-flash","sk-demo",null,null]);
    assert.deepEqual(await calls(),expected);
    if (mode==="discussion") {
      await page.getByText("想要什么曲风？",{exact:true}).waitFor();
      assert.equal(await page.locator('[data-action-id="runtime.creator.music.submit"]').count(),0);
      return finish();
    }
    if (id==="reel" || id==="tts") {
      const plan=button("免费预览费用");
      await plan.waitFor();
      if (id==="reel") {
        assert.equal(await page.getByLabel("配音音质").isVisible(),false);
        await page.getByTestId("studio-advanced").click();
        const voice=page.getByLabel("音色",{exact:true});
        assert.deepEqual(await voice.locator("option").allTextContents(),["甜美女声","清朗男声","温润男声","灵动童声"]);
        await voice.selectOption("Gentleman");
        await page.getByTestId("studio-advanced").click();
      }
      await plan.click();
      expected.push(["plan",id]);
      const submit=button(id==="reel"?"生成短剧":"生成配音");
      await submit.waitFor();
      assert.equal(await page.evaluate(()=>window.planned.text),reply);
      assert.equal(await page.evaluate(()=>window.planned.voice),id==="reel"?"Gentleman":"Cherry");
      assert.equal(await page.evaluate(()=>window.planned.speech_model),"minimax-speech-2.8-turbo");
      if (id==="reel") {
        assert.match(await page.getByTestId("studio-cast").innerText(), /旁白 · 温润男声.*小猫 · 灵动童声.*小狗 · 清朗男声/);
        assert.match(sent[0].content,/角色：台词/);
      }
      await snap(id+"-reply");
      await submit.click();
      await waitCall("confirm");
      expected.push(["confirm","确认付费生成？"]);
      assert.deepEqual(await calls(),expected);
      if (id==="reel") {
        await page.getByTestId("studio-advanced").click();
        await page.getByLabel("配音音质").selectOption("minimax-speech-2.8-hd");
        assert.equal(await submit.isVisible(),false);
        await plan.click();
        await submit.waitFor();
        assert.equal(await page.evaluate(()=>window.planned.speech_model),"minimax-speech-2.8-hd");
        expected.push(["plan",id]);
      }
      await page.evaluate(()=>{window.approved=true});
      await submit.click();
      await button(/^播放$/).waitFor();
      expected.push(["confirm","确认付费生成？"],["runtime.creator."+id+".submit",reply,true]);
      await page.getByTestId("creator-history").click();
      await waitCall("recent");
      expected.push(["recent",id]);
      await page.keyboard.press("Escape");
      return finish();
    }
    const song=id==="music";
    const submit=button(song?/^生成歌曲$/:/^生成视频$/);
    await submit.waitFor();
    if (mode===id) await snap(id+"-reply");
    await submit.click();
    await waitCall("confirm");
    if(mode==="no-node"){
      expected.push(["confirm","U-King"]);
      return finish();
    }
    const confirmation=["confirm",song?"确认付费生成歌曲？":"确认付费生成视频？"];
    expected.push(confirmation);
    assert.deepEqual(await calls(),expected);
    await page.evaluate(()=>{window.approved=true});
    await submit.click();
    await button(/^继续查询$/).click();
    expected.push(confirmation);
    if (song) {
      await button(/^播放$/).waitFor();
      expected.push(["run_music",reply,null,true],["run_music","","demo-1",false]);
    } else {
      await waitCall("resume_video");
      expected.push(["generate_video",reply],["resume_video",1]);
      assert.equal(await submit.isVisible(),false);
    }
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
    const support = page.getByTestId("manager-subtab-support");
    assert.equal(await support.innerText(), "Support");
    await support.click();
    await page.getByRole("heading", {name: "Contact us"}).waitFor();
    assert.equal(await support.getAttribute("aria-pressed"), "true");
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
    await snap("cli");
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
  for (const mode of modes.length ? modes : ["deepseek-flash", model, "gemini-4-neon", "recharge", "blocked", "support", "support-en", "no-node", "restore-skill", "canvas", "reel", "tts", "discussion", "music", "video", "cli", "clean", "existing", "byok", "blank", "cancel"]) await check(mode);
} finally {
  await browser.close();
}
