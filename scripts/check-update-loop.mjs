#!/usr/bin/env node
// node scripts/check-update-loop.mjs（与 check-chat-interruption 共用 Playwright 环境）
// --html 可将同一离线复现页重定向到临时文件。无需启动应用、服务或访问用户数据。
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = fileURLToPath(new URL("../", import.meta.url));
const entry = fileURLToPath(new URL("../composer-probe.jsx", import.meta.url));
const source = `
  import { useRef, useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import { I18nProvider } from './src/i18n';
  import { Composer } from './src/opencodex/Composer';
  import { useComposerMenu } from './src/opencodex/ComposerMenu';

  function Probe() {
    const [value, setValue] = useState('');
    const textareaRef = useRef(null);
    const menu = useComposerMenu({value, setValue, textareaRef});
    return <><Composer {...menu} value={value} onChange={setValue} textareaRef={textareaRef}
      onSend={() => { throw Error('unexpected submit'); }} />
      <output>{value}</output></>;
  }
  createRoot(document.getElementById('root')).render(<I18nProvider><Probe /></I18nProvider>);
`;

const [bundle] = await build({
  root, logLevel: "error",
  plugins: [{ name: "composer-probe", resolveId: id => id === entry ? entry : null,
    load: id => id === entry ? source : null }],
  define: { "process.env.NODE_ENV": '"production"' },
  build: { write: false, lib: { entry, name: "ComposerProbe", formats: ["iife"] } },
});

function check() {
  window.addEventListener("error", e => { window.failure = e.message; });
  requestAnimationFrame(function ready() {
    const field = document.querySelector("textarea");
    if (!field) return requestAnimationFrame(ready);
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    const output = document.querySelector("output");
    field.focus();
    function input(value) {
      // 同一任务连续触发原生 input，不让分批键入或等待重绘掩盖更新积压。
      set.call(field, value);
      field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
      if (window.failure) throw Error(window.failure);
      if (output.textContent !== value || field.value !== value) throw Error(`lost input at ${value.length}`);
    }
    for (const prefix of ["", "@", "/"]) {
      for (let i = 1; i <= 130; i++) input(prefix + "文".repeat(i));
      input("");
    }
    input("/");
    const menuOpen = () => !!document.querySelector(".bottom-full button");
    if (!menuOpen()) throw Error("slash menu did not open");
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    input("/a");
    if (menuOpen()) throw Error("dismissed menu reopened");
    input("");
    input("/");
    if (!menuOpen()) throw Error("slash menu cannot reopen");
    window.passed = true;
  });
}

const html = `<!doctype html><meta charset="utf-8"><div id="root"></div><script>
  (${check})();
  ${bundle.output[0].code.replace(/<\/script/gi, "<\\/script")}
</script>`;
if (process.argv.includes("--html")) {
  process.stdout.write(html);
} else {
  const { chromium } = createRequire(import.meta.url)("playwright");
  const browser = await chromium.launch({ channel: process.env.UKING_TEST_CHANNEL });
  try {
    const page = await browser.newPage();
    await page.setContent(html);
    await page.waitForFunction(() => window.passed || window.failure, undefined, { timeout: 10000 });
    assert.equal(await page.evaluate(() => window.failure || window.passed), true);
    console.log("PASS: 3 × 130 synchronous inputs, slash menu and Escape");
  } finally {
    await browser.close();
  }
}
