// 金样回放：同一串后端统一事件，分别走「实时攒批路径」（与 ChatPanel 一致的 50ms 合批
// + 屏障 flush）和「逐事件路径」（刷新后按日志重放），投影结果必须逐字段一致，
// 且与手写期望一致。纯 Node 可跑：node --experimental-strip-types scripts/check-panel-reducer.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyDeltaBatch, reducePanelEvent, reduceStreamMode, settleStream } from "../src/opencodex/panelReducer.ts";

const fixtures = [
  ["claude", "src-tauri/src/agent/fixtures/claude_stream.expected.json"],
  ["codex", "src-tauri/src/agent/fixtures/codex_exec.expected.json"],
];

// 与 ChatPanel.applyEvent + flushPendingDeltas 相同的投影逻辑（仅消息项，不含命令条/提示）。
function liveProject(events) {
  let items = [];
  let stream = null;
  let pending = null;
  const flush = () => {
    if (!pending) return;
    const p = pending;
    pending = null;
    const next = applyDeltaBatch({ items, stream }, p.segments);
    items = next.items;
  };
  for (const ev of events) {
    const kind = ev.kind;
    const isDelta = (kind === "text" || kind === "thinking") && typeof ev.text === "string" && ev.text.length > 0;
    if (!isDelta) flush();
    const streamBefore = stream;
    if (isDelta) {
      const append = streamBefore === kind;
      stream = kind;
      pending ??= { segments: [] };
      const lastSeg = pending.segments[pending.segments.length - 1];
      if (lastSeg && lastSeg.kind === kind) lastSeg.text += ev.text;
      else pending.segments.push({ kind, append, text: ev.text });
      continue;
    }
    stream = reduceStreamMode(stream, ev);
    if (kind === "command" || kind === "notice" || kind === "session") continue;
    items = reducePanelEvent({ items, stream: streamBefore }, ev).items;
  }
  flush();
  return items;
}

// 刷新/重放路径：逐事件喂给同一个 reducer（command/session 收口当前流，notice 不动消息项）。
function replayProject(events) {
  let state = { items: [], stream: null };
  for (const ev of events) {
    if (ev.kind === "command" || ev.kind === "session") { state = { items: state.items, stream: null }; continue; }
    if (ev.kind === "notice") continue;
    state = reducePanelEvent(state, ev);
  }
  return state.items;
}

for (const [name, file] of fixtures) {
  const expected = JSON.parse(readFileSync(file, "utf8"));
  const live = liveProject(expected);
  const replay = replayProject(expected);
  assert.deepEqual(live, replay, `${name}: live 攒批与逐事件重放投影不一致`);
  const kinds = live.map(it => it.kind);
  assert.ok(!kinds.includes("user"), `${name}: fixture 不应产生 user 行`);
  const thinking = live.filter(it => it.kind === "thinking");
  assert.equal(thinking.length, 1, `${name}: 思考块应只有一块、不重复`);
  const text = live.filter(it => it.kind === "text");
  assert.equal(text.length, 1, `${name}: 同一轮正文应只有一块、不重复`);
  assert.equal(live.filter(it => it.kind === "tool").length, 1, `${name}: 工具卡应只有一张`);
  assert.equal(live.filter(it => it.kind === "tool")[0].done, true, `${name}: 工具卡应已收尾`);
  assert.equal(live.filter(it => it.kind === "usage").length, 1, `${name}: 应有且只有一条用量`);
  console.log(`ok ${name}: ${JSON.stringify(live)}`);
  // 流式中间态：只喂到 *_done 之前的增量事件，块内文本必须已完整且不重复。
  const beforeDone = expected.filter(ev => ev.kind !== "text_done" && ev.kind !== "thinking_done");
  const mid = replayProject(beforeDone);
  assert.deepEqual(mid.filter(it => it.kind === "thinking").map(it => it.text),
    [name === "claude" ? "先看文件。" : "先核对目录"], `${name}: 流式思考文本不重复`);
  assert.deepEqual(mid.filter(it => it.kind === "text").map(it => it.text),
    [name === "claude" ? "好的，这就改。" : "已改好"], `${name}: 流式正文文本不重复`);
}

// Claude 金样具体值：完成事件晚于工具卡和 another-kind delta，仍原地替换。
{
  const evs = JSON.parse(readFileSync(fixtures[0][1], "utf8"));
  assert.deepEqual(replayProject(evs), [
    { kind: "thinking", text: "先看文件。" },
    { kind: "text", role: "assistant", text: "好的，这就改。" },
    { kind: "tool", id: "demo-tool-1", name: "Bash", input: { command: "ls" }, output: "demo.txt", isError: false, done: true },
    { kind: "usage", inTok: 10, outTok: 5, cacheRead: 2, cacheWrite: 0, costUsd: 0.001, ms: 200 },
  ]);
}

// 乱序/交错落定：同类块只在有前缀关系时原地替换，不同文本各成一块，不重复。
{
  const base = [
    { kind: "text", role: "user", text: "q" },
    { kind: "thinking", text: "先看文件。" },
    { kind: "text", role: "assistant", text: "甲乙丙" },
    { kind: "tool", id: "t", name: "Bash", done: true },
  ];
  const a = settleStream(base, "thinking", "先看文件。", false);
  assert.deepEqual(a.map(it => it.kind === "thinking" ? it.text : it.kind), ["text", "先看文件。", "text", "tool"]);
  const b = settleStream(a, "thinking", "直接成块", false);
  assert.deepEqual(b.filter(it => it.kind === "thinking").map(it => it.text), ["先看文件。", "直接成块"]);
  // 已收尾的工具卡之后的新正文另起一段，不再以「前缀扩展」覆写工具调用之前的旧气泡
  const c = settleStream(b, "text", "甲乙丙丁", false);
  assert.deepEqual(c.filter(it => it.kind === "text" && it.role === "assistant").map(it => it.text), ["甲乙丙", "甲乙丙丁"]);
  // 未越过工具卡时，前缀扩展仍原地替换
  const c2 = settleStream([{ kind: "text", role: "user", text: "q" }, { kind: "text", role: "assistant", text: "甲乙丙" }], "text", "甲乙丙丁", false);
  assert.deepEqual(c2.filter(it => it.kind === "text" && it.role === "assistant").map(it => it.text), ["甲乙丙丁"]);
  // 不跨过 user 行去替换上一轮
  const d = settleStream([{ kind: "text", role: "user", text: "q1" }, { kind: "text", role: "assistant", text: "旧" }, { kind: "text", role: "user", text: "q2" }], "text", "旧回答", false);
  assert.deepEqual(d.filter(it => it.kind === "text").map(it => it.text), ["q1", "旧", "q2", "旧回答"]);
  // 空文本不产生空块
  assert.deepEqual(settleStream(base, "thinking", "", false), base);
  // 不跨过已收尾的工具卡去覆写工具调用之前的旧气泡
  const e = settleStream([
    { kind: "text", role: "user", text: "q" },
    { kind: "text", role: "assistant", text: "好的" },
    { kind: "tool", id: "t", name: "Edit", done: true },
  ], "text", "好的，已修改完成。", false);
  assert.deepEqual(e.map(it => it.kind === "text" ? it.text : it.kind), ["q", "好的", "tool", "好的，已修改完成。"]);
  // 工具卡尚未收尾（tool_start 后到达的完成事件）仍原地替换
  const f = settleStream([
    { kind: "text", role: "user", text: "q" },
    { kind: "text", role: "assistant", text: "好的" },
    { kind: "tool", id: "t", name: "Bash", done: false },
  ], "text", "好的，这就改。", false);
  assert.deepEqual(f.filter(it => it.kind === "text").map(it => it.text), ["q", "好的，这就改。"]);
}

// 流式合并：连续同类 append 合并成一个块；切换 kind 自动新开块。
{
  const segs = [
    { kind: "thinking", append: false, text: "想" },
    { kind: "thinking", append: true, text: "一下" },
    { kind: "text", append: false, text: "好" },
    { kind: "text", append: true, text: "的" },
  ];
  const out = applyDeltaBatch({ items: [], stream: null }, segs);
  assert.equal(out.stream, "text");
  assert.deepEqual(out.items, [{ kind: "thinking", text: "想一下" }, { kind: "text", role: "assistant", text: "好的" }]);
}

console.log("PANEL REDUCER GOLDEN PASSED");
