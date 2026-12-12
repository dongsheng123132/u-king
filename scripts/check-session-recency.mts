/**
 * 会话「最近优先 + 搜索」判据 —— src/opencodex/sessionRecency.ts 纯逻辑断言，无 DOM、不联网。
 *     node scripts/check-session-recency.mts
 * Node >= 22.18 自带类型剥离可直接 import .ts；退出码 0=全过。数据全虚构（demo/user1/example.com）。
 */
import assert from "node:assert/strict";
import { recentSessions, sessionTime } from "../src/opencodex/sessionRecency.ts";
import type { Task } from "../src/opencodex/types.ts";

const mk = (p: Partial<Task>): Task => ({
  id: "t-demo", name: "demo", dir: "/Users/user1/demo", status: "idle",
  source: "manual", assignee: null, external_ref: null,
  last_opened_at: 0, created_at: 0, ...p,
});
const ids = (ts: readonly Task[]) => ts.map((t) => t.id);
const S = 1_700_000_000; // 秒级时间戳（2023-11）
const M = S * 1000; // 毫秒级

// --- sessionTime：last_opened_at 正值优先，缺失/0/非有限回退 created_at，再无则 0；秒/毫秒统一毫秒
assert.equal(sessionTime(mk({ last_opened_at: M + 5, created_at: M })), M + 5);
assert.equal(sessionTime(mk({ last_opened_at: S + 5, created_at: M })), (S + 5) * 1000);
for (const bad of [0, NaN, Infinity, -Infinity, -1, undefined])
  assert.equal(sessionTime(mk({ last_opened_at: bad as number, created_at: M })), M, `last_opened_at=${bad}`);
assert.equal(sessionTime(mk({ last_opened_at: 0, created_at: S })), S * 1000);
assert.equal(sessionTime(mk({ last_opened_at: 0, created_at: 0 })), 0);
assert.equal(sessionTime(mk({ last_opened_at: NaN, created_at: Infinity })), 0);
assert.equal(sessionTime(mk({ last_opened_at: undefined as unknown as number, created_at: undefined as unknown as number })), 0);

// --- recentSessions 排序：最近降序、秒/毫秒混排、相同时间保持原手动次序、不修改输入
const a = mk({ id: "a", created_at: M - 3000, last_opened_at: 0 });
const b = mk({ id: "b", created_at: M - 9000, last_opened_at: S - 2 }); // 秒级 last_opened ≈ M-2000
const c = mk({ id: "c", created_at: M - 1000 });
const d1 = mk({ id: "d1", created_at: M - 5000 });
const d2 = mk({ id: "d2", created_at: M - 5000, last_opened_at: S - 5 }); // 与 d1 同为 M-5000
const input = [a, b, c, d1, d2];
const before = ids(input);
assert.deepEqual(ids(recentSessions(input)), ["c", "b", "a", "d1", "d2"]); // c(-1s)>b(-2s)>a(-3s)>d1=d2(-5s,原序)
assert.deepEqual(ids(input), before, "输入次序不得被修改");
assert.notEqual(recentSessions(input), input, "应返回新数组");
assert.deepEqual(recentSessions([]), []);
assert.deepEqual(ids(recentSessions(input, "")), ids(recentSessions(input)));
assert.deepEqual(ids(recentSessions(input, "  \t ")), ids(recentSessions(input)), "空白等同未过滤");

// --- 搜索：NFKC + 不分大小写、空格切词全部命中、跨 name/dir/tool、斜线方向通用
const tasks = [
  mk({ id: "n1", name: "Demo Project", dir: "C:\\Users\\user1\\demo-proj", tool: "codex", created_at: M - 1000 }),
  mk({ id: "n2", name: "demo project", dir: "/Users/user1/other", tool: "claude", created_at: M - 2000 }),
  mk({ id: "n3", name: "Report", dir: "/Users/user1/demo/reports", tool: null, created_at: M - 3000 }),
];
assert.deepEqual(ids(recentSessions(tasks, "DEMO")), ["n1", "n2", "n3"]); // 大小写不敏感 + 同名不同路径不合并、按时间降序
assert.deepEqual(ids(recentSessions(tasks, "ＤＥＭＯ")), ["n1", "n2", "n3"]); // NFKC：全角→半角
assert.deepEqual(ids(recentSessions(tasks, "demo codex")), ["n1"]); // 两词跨 name+tool，全部命中
assert.deepEqual(ids(recentSessions(tasks, "project claude")), ["n2"]);
assert.deepEqual(ids(recentSessions(tasks, "demo report")), ["n3"]); // name(Report)+dir(demo) 组合
assert.deepEqual(ids(recentSessions(tasks, "user1\\demo-proj")), ["n1"]); // 查询反斜杠命中正斜杠路径之外的反斜杠 dir
assert.deepEqual(ids(recentSessions(tasks, "user1/demo/reports")), ["n3"]); // 查询正斜杠命中正斜杠 dir
assert.deepEqual(ids(recentSessions(tasks, "user1\\other")), ["n2"]); // 查询反斜杠命中正斜杠 dir（斜线方向通用）
assert.deepEqual(ids(recentSessions(tasks, "  demo   codex  ")), ["n1"]); // 多空格容忍
assert.deepEqual(recentSessions(tasks, "demo nonexistent-term"), []); // 无命中为空（AND 语义）
assert.deepEqual(recentSessions(tasks, "zzz"), []);

console.log("check-session-recency: ALL PASSED");
