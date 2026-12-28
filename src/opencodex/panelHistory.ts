import { invoke } from "@tauri-apps/api/core";
import { panelChatKey } from "./session";
import { validStoredGap } from "./TurnRecovery";
import type { PanelItem } from "./panels/ChatPanel";

type Snapshot = { raw: string; revision: string };
const tails = new Map<string, Promise<void>>();

// Mount, background migration and saves share one queue per task, including across
// React remounts. Each open handle keeps its own revision to reject stale writers.
function serial<T>(taskId: string, run: () => Promise<T>): Promise<T> {
  const result = (tails.get(taskId) ?? Promise.resolve()).then(run);
  const tail = result.then(() => {}, () => {});
  tails.set(taskId, tail);
  void tail.then(() => { if (tails.get(taskId) === tail) tails.delete(taskId); });
  return result;
}

function parse(raw: string): PanelItem[] {
  const arr = JSON.parse(raw);
  if (!Array.isArray(arr) || !arr.every(it => {
    if (it?.kind === "text") return (it.role === "user" || it.role === "assistant") && typeof it.text === "string" && validStoredGap(it.gap);
    if (it?.kind === "tool") return typeof it.name === "string" && (it.output == null || typeof it.output === "string");
    return it?.kind === "usage" && typeof it.inTok === "number" && typeof it.outTok === "number";
  })) throw new Error("Invalid panel history");
  return arr;
}

function revision(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) throw new Error("Invalid history receipt");
  return value;
}

// A blocked drive must not freeze the composer indefinitely. A late write cannot
// authorise dispatch or remove a legacy key. The backend checks every revision.
async function withDeadline<T>(request: Promise<T>): Promise<T> {
  let timer: number | undefined;
  try {
    return await Promise.race([request, new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error("History I/O timeout")), 30000);
    })]);
  } finally {
    window.clearTimeout(timer);
  }
}

async function read(taskId: string) {
  const file = await withDeadline(invoke<Snapshot | null>("panel_history_load", { taskId }));
  if (file !== null) {
    revision(file.revision);
    if (typeof file.raw !== "string") throw new Error("Invalid history file");
  }
  return file;
}

async function write(taskId: string, raw: string, expectedRevision: string | null, migrating = false) {
  return revision(await withDeadline(invoke("panel_history_save", { taskId, raw, expectedRevision, migrating })));
}

async function migrate(taskId: string) {
  const key = panelChatKey(taskId);
  const legacy = localStorage.getItem(key);
  let file = await read(taskId);
  if (legacy !== null) {
    // Preserve the exact original (including old tool payloads). A crash between
    // committing and removing the key is safe. Diverging copies are never merged by guess.
    parse(legacy);
    if (file && file.raw !== legacy) throw new Error("History conflict");
    const saved = await write(taskId, legacy, file?.revision ?? null, true);
    file = await read(taskId);
    if (file?.revision !== saved) throw new Error("History verification failed");
    if (file.raw !== legacy || localStorage.getItem(key) !== legacy) throw new Error("History conflict");
    localStorage.removeItem(key);
  }
  return file;
}

export async function migratePanelSession(session: string) {
  for (const engine of ["claude", "codex"]) {
    const taskId = session + "-" + engine;
    await serial(taskId, async () => {
      if (localStorage.getItem(panelChatKey(taskId)) !== null) await migrate(taskId);
    });
  }
}

export async function migratePanelHistories() {
  // Collect before removal so adjacent keys are not skipped. Ignore model preferences.
  const ids: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      const match = key?.match(/^uking\.chatpanel\.([A-Za-z0-9_-][A-Za-z0-9._-]{0,119}-(?:claude|codex))$/);
      if (match && !match[1].startsWith("model.")) ids.push(match[1]);
    }
  } catch { return; }
  for (const taskId of ids) {
    try {
      await serial(taskId, async () => {
        if (localStorage.getItem(panelChatKey(taskId)) !== null) await migrate(taskId);
      });
    } catch { /* Preserve this key. Opening the panel shows a retry action. */ }
  }
}

// Limit new tool copies as before. Never trim a legacy record a second time.
function toolCopy(it: PanelItem): PanelItem {
  if (it.kind !== "tool") return it;
  // Avoid splitting a UTF-16 surrogate pair at the preview boundary.
  const end = it.output && it.output.length > 4000 && /[\uD800-\uDBFF]/.test(it.output[3999]) ? 3999 : 4000;
  const output = it.output && it.output.length > 4000 ? it.output.slice(0, end) + "\n…（历史已截断）" : it.output;
  if (it.input && JSON.stringify(it.input).length > 16384) {
    const input = Object.fromEntries(Object.entries(it.input).filter(([k, v]) =>
      (k === "file_path" || k === "path") && typeof v === "string" && v.length <= 2048));
    return { ...it, input, output, historyTrimmed: true };
  }
  return { ...it, output };
}

export function openPanelHistory(taskId: string) {
  return serial(taskId, async () => {
    const file = await migrate(taskId);
    let expected = file?.revision ?? null;
    const items = (file ? parse(file.raw) : []).map(it => it.kind === "tool" && !it.done
      ? { ...it, done: true, isError: true, unconfirmed: true } : it);
    const copies = new WeakMap<PanelItem, PanelItem>();
    for (const item of items) if (item.kind === "tool") copies.set(item, item);
    const save = (rows: PanelItem[]) => serial(taskId, async () => {
      const raw = JSON.stringify(rows.map(row => {
        if (row.kind !== "tool") return row;
        let copy = copies.get(row);
        if (!copy) { copy = toolCopy(row); copies.set(row, copy); }
        return copy;
      }));
      expected = await write(taskId, raw, expected);
    });
    return { items, save };
  });
}
