#!/usr/bin/env node
// Run after building dist. No live model, updater, user history or customer machine.
import { spawnSync } from "node:child_process";
import { accessSync } from "node:fs";

accessSync("dist/index.html");
const checks = [
  "session-id.mts", "session-recency.mts", "yield-chain.mts",
  "term-input-queue.mjs", "term-paint-repair.mjs",
  "chat-interruption.mjs", "session-navigation.mjs", "codex-astra.mjs",
];
for (const check of checks) {
  const path = "scripts/check-" + check;
  console.log("Running", path);
  const result = spawnSync(process.execPath, [path], {
    stdio: "inherit", timeout: 360_000, env: { ...process.env, UKING_TEST_DIST:"dist" },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
console.log("Passed", checks.length, "workbench checks");
