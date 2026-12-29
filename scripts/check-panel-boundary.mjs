/**
 * 「一个面板炸 ≠ 整个产品白掉」这条的跑道 —— 真 PanelBoundary + 真 ErrorBoundary + 真卸载。
 *
 * ## 它盯的是什么
 * 2026-08-16 盘点：最痛的三条 bug 是同一个形状 —— **一个叶子模块的故障，半径是整个产品**。
 *  - #402/#403：切大脑 → 卸 TermPanel → xterm dispose 抛错 → 冒到根 ErrorBoundary → 整棵树被卸
 *    → 客户报「U-King 自己重启了」（进程一直活着，被换掉的是整个界面）。
 *  - 0.9.99/0.9.100 Mac 白屏：两条正则 lookbehind 顶层求值 → 整个前端起不来。
 *
 * 根因是逐个修的（#403 的根因已由 50d0dc6 收掉），**半径是一次性压的**。
 * `PanelBoundary` 就是那一次性的一刀：下一个还没出现的抛错，不该再享受「拆掉整个界面」的待遇。
 *
 * ## 判据（非视觉，可自动判）
 * 让面板里的组件**必抛**，分渲染期 / 卸载期两种时机，各跑两档：
 *  - `legacy` 档：**变异验证** —— 同样的树，但**不包** PanelBoundary。根 ErrorBoundary 必须接管
 *    （「界面已停止」出现、侧栏消失）。它证明这条跑道真的会红。
 *  - `fixed`  档：包上 PanelBoundary。侧栏和兄弟面板**必须还活着**，「界面已停止」**不许**出现。
 *
 * 没有 legacy 档，fixed 档绿了说明不了任何事 —— 一条永远不红的断言等于没有断言。
 * （同 `check-term-teardown.mjs`；那条盯的是「别抛」，这条盯的是「抛了也只炸一块」。两件事。）
 *
 * 另外两条顺带钉死的：
 *  - 上报带面板名 —— #403 出来时「无人认领」，掉进「多半是没装好/驱动没配对」那句写死的猜测里；
 *  - 「重试」只重挂这一块 —— 不是 location.reload()，其他面板的 PTY / 会话不受影响。
 *
 * **验不到**：真 WebView2 里的原生崩溃（渲染进程整个没了）—— 那不是 JS 错误，任何 JS 边界都接不住，
 * 归 term_ping 心跳 + Rust 侧收尸管。这条跑道只钉「JS 抛错的爆炸半径」。
 *
 * 用法：先 `pnpm dev`，再 `node scripts/check-panel-boundary.mjs`（换端口用 UKING_DEV_URL=）。
 */
import ts from "typescript";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
import { writeFileSync, unlinkSync, readFileSync } from "node:fs";

const URL = process.env.UKING_DEV_URL || "http://localhost:1430/";

const SHIM = () => {
  window.__reports = [];
  window.__TAURI_INTERNALS__ = {
    invoke: (cmd, args) => {
      if (cmd === "report_bug") window.__reports.push({ ...(args || {}) });
      if (cmd?.startsWith("plugin:event|")) return Promise.resolve(1);
      return Promise.resolve(null);
    },
    transformCallback: (cb) => {
      const id = Math.floor(Math.random() * 1e9);
      window[`_${id}`] = cb;
      return id;
    },
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    plugins: {},
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
};

const PROBE_NAME = `__panel-boundary-probe-${process.pid}.html`;
const PROBE_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>panel boundary probe</title></head>
<body style="margin:0"><div id="root"></div><script type="module">
import React from "react";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "/src/components/ErrorBoundary";
import { PanelBoundary } from "/src/components/PanelBoundary";

const q = new URLSearchParams(location.search);
const mode = q.get("mode") || "fixed";     // fixed = 包 PanelBoundary；legacy = 不包（变异档）
const when = q.get("when") || "render";    // render = 渲染期抛；unmount = 卸载 cleanup 抛

// 复刻 #403 的那个 TypeError，连消息都一样 —— 让跑道盯的是真实现场那一类错。
const BOOM = () => new TypeError("Cannot read properties of undefined (reading '_isDisposed')");

window.__boom = true;   // 「重试」档会把它关掉，用来验证重试真的重挂了子树

/** 渲染期抛：最常见的一类（数据形状变了、上游返回 null）。 */
function BoomOnRender() {
  if (window.__boom) throw BOOM();
  return React.createElement("div", { id: "panel-ok" }, "PANEL-OK");
}

/** 卸载期抛：#403 的真实形状 —— effect cleanup 里抛，React 一样会往上冒。 */
function BoomOnUnmount() {
  React.useEffect(() => () => {
    if (window.__boom) throw BOOM();
  }, []);
  return React.createElement("div", { id: "panel-ok" }, "PANEL-OK");
}

function Panel() {
  return React.createElement(when === "unmount" ? BoomOnUnmount : BoomOnRender);
}

function Shell() {
  // unmount 档：先正常挂着，等探针喊 __unmount() 再拆 —— 边界比它守的东西活得久，才接得住卸载期的错
  const [mounted, setMounted] = React.useState(true);
  window.__unmount = () => setMounted(false);
  window.__ready = true;

  const panel = mounted ? React.createElement(Panel) : React.createElement("div", { id: "panel-gone" }, "GONE");
  const guarded =
    mode === "legacy"
      ? panel                                                    // 变异档：裸奔，错直冲根边界
      : React.createElement(PanelBoundary, { name: "probe-panel" }, panel);

  return React.createElement(
    "div",
    { id: "shell" },
    React.createElement("div", { id: "sidebar" }, "SIDEBAR-ALIVE"),
    React.createElement("div", { id: "slot", style: { height: "300px" } }, guarded),
    React.createElement("div", { id: "sibling" }, "SIBLING-ALIVE"),
  );
}

createRoot(document.getElementById("root")).render(
  React.createElement(ErrorBoundary, null, React.createElement(Shell)),
);
</script></body></html>`;

const fails = [];
writeFileSync(PROBE_NAME, PROBE_HTML, { flag: "wx" });
process.on("exit", () => {
  try {
    unlinkSync(PROBE_NAME);
  } catch {
    /* ignore */
  }
});

const browser = await chromium.launch({ channel: process.env.UKING_TEST_CHANNEL });

/** 跑一档：挂上 →（必要时）卸载 → 回答「谁接管了、侧栏还在不在」。 */
async function run(mode, when) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  await page.addInitScript(SHIM);
  await page.goto(`${URL}${PROBE_NAME}?mode=${mode}&when=${when}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(400);
  if (when === "unmount") {
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 15000 }).catch(() => {});
    await page.evaluate(() => window.__unmount?.());
    await page.waitForTimeout(400);
  }
  const r = await page.evaluate(() => ({
    text: document.body.innerText,
    sidebar: !!document.getElementById("sidebar"),
    sibling: !!document.getElementById("sibling"),
    reports: window.__reports || [],
  }));
  return { page, ...r, wholeAppDown: r.text.includes("界面已停止"), panelCard: r.text.includes("这一块出问题了") };
}

for (const when of ["render", "unmount"]) {
  const label = when === "render" ? "渲染期抛错" : "卸载期抛错（#403 的形状）";

  console.log(`\n[${when}] 变异验证：不包边界时，${label} 必须打崩整个界面 —— 证明这条跑道会红…`);
  {
    const r = await run("legacy", when);
    if (!r.wholeAppDown)
      fails.push(`[${when}/legacy] 没包边界却也没崩 —— 故障没注进去，那么 fixed 档绿了不能证明任何事`);
    else if (r.sidebar)
      fails.push(`[${when}/legacy] 根边界接管了但侧栏还在？探针树写错了，对比不成立`);
    else console.log(`     ✓ 如期整屏崩掉（根 ErrorBoundary 接管，侧栏一起没了）`);
    await r.page.close();
  }

  console.log(`[${when}] 包上 PanelBoundary：只许炸那一块，外壳必须活着…`);
  {
    const r = await run("fixed", when);
    if (r.wholeAppDown) fails.push(`[${when}/fixed] 整个界面仍被根边界接管 —— 边界没兜住，等于没加`);
    if (!r.sidebar) fails.push(`[${when}/fixed] 侧栏没了 —— 外壳被一起拆掉`);
    if (!r.sibling) fails.push(`[${when}/fixed] 兄弟面板没了 —— 隔离不成立`);
    if (!r.panelCard) fails.push(`[${when}/fixed] 没渲染出面板级兜底卡片，用户会看到一块空白而无从判断`);
    const rep = r.reports.find((x) => x.kind === "ui_panel_crash");
    if (!rep) fails.push(`[${when}/fixed] 没上报 ui_panel_crash —— 崩了没人知道，等于回到 #403 之前`);
    else if (!String(rep.summary || "").includes("probe-panel"))
      fails.push(`[${when}/fixed] 上报里没有面板名（summary=${rep.summary}）—— #403「无人认领」的原病复发`);
    if (!fails.length || !fails.some((f) => f.includes(`[${when}/fixed]`)))
      console.log(`     ✓ 只炸一块（侧栏 + 兄弟面板都在，兜底卡片就位，上报带面板名 probe-panel）`);
    await r.page.close();
  }
}

console.log(`\n[retry] 「重试」只重挂这一块，不是 reload 整个 U-King…`);
{
  const r = await run("fixed", "render");
  await r.page.evaluate(() => {
    window.__boom = false;
  });
  const btn = r.page.getByRole("button", { name: /重试/ });
  if ((await btn.count()) === 0) fails.push("[retry] 兜底卡片上没有「重试」按钮");
  else {
    await btn.first().click();
    await r.page.waitForTimeout(300);
    const back = await r.page.evaluate(() => !!document.getElementById("panel-ok"));
    if (!back) fails.push("[retry] 点了重试面板没回来 —— 用户只能重启整个 U-King，等于没修");
    else console.log("     ✓ 面板自己回来了（没有 location.reload，其他面板的 PTY/会话不受影响）");
  }
  await r.page.close();
}

// 直接检查 JSX 祖先关系，避免把邻居的边界当成本页的保护。
for (const file of ["src/App.tsx", "src/opencodex/Chat.tsx"]) {
  const app = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  const chrome = new Map([["TitleBar", "titlebar"], ["Sidebar", "sidebar"], ["StatusLine", "statusline"]]);
  const pages = new Set(file.endsWith("Chat.tsx") ? ["ChatPanel","TermPanel"] : [...chrome.keys(), "UWorkspace", "TerminalPage", "ToolAppView", "ToolHub", "DoctorCard", "Create", "Manager", "Wizard"]);
  const seen = new Set();
  let boundaries = 0;
  function visit(node, boundary) {
    const tag = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null;
    const name = tag?.tagName.getText(app);
    if (name === "PanelBoundary") {
      boundaries++;
      boundary = tag;
    }
    if (pages.has(name)) {
      seen.add(name);
      const prop = key => boundary?.attributes.properties.find(p => p.name?.text === key)?.initializer?.text;
      if (!boundary) fails.push(`<${name}> 缺少 PanelBoundary`);
      else if (chrome.has(name) && (prop("name") !== chrome.get(name) || prop("variant") !== "chrome"))
        fails.push(`<${name}> 需要独立的常驻栏边界`);
    }
    ts.forEachChild(node, child => visit(child, boundary));
  }
  visit(app);
  for (const name of pages) if (!seen.has(name)) fails.push(`请核对 ${file} 的 <${name}> 挂载点`);
  if (boundaries < (file.endsWith("Chat.tsx") ? 2 : 7)) fails.push(`${file} 的 PanelBoundary 仅剩 ${boundaries} 处`);
  console.log(`[静态] ${file} 检查了 ${seen.size} 个页面与常驻栏，${boundaries} 处边界`);
}

await browser.close();
if (fails.length) {
  console.error("\n❌ " + fails.length + " 条不达标：");
  for (const f of fails) console.error("  - " + f);
  process.exit(1);
}
console.log("\n✅ 爆炸半径已压到一个面板：不包必崩（变异验过），包上只炸一块，重试能自愈，入口无遗漏");
