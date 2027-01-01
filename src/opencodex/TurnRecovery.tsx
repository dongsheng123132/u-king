import { Channel, invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useI18n } from "../i18n";

export type Stage = "startup" | "tool" | "await" | "stream";
type Engine = "claude" | "codex" | "chat";
const liveGap = Symbol("already reported");

// pending 只表明未收齐，不能据此断定工具没执行，也不能重发同一条任务。
export type TurnGap = {
  status: "pending" | "timeout" | "interrupted" | "incomplete";
  stage?: Stage;
  seconds?: number;
  apiRetry?: boolean;
  contextFull?: boolean;
  turnId?: string;
  received?: number;
  expected?: number;
  // 已知缺段或两路结论冲突。再次读取同一份回执不能补齐缺少的事件。
  uncertain?: boolean;
  [liveGap]?: boolean;
};

export function validStoredGap(gap?: TurnGap) {
  return gap === undefined || (!!gap && ["pending", "timeout", "interrupted", "incomplete"].includes(gap.status)
    && (gap.stage === undefined || ["startup", "tool", "await", "stream"].includes(gap.stage))
    && (gap.contextFull === undefined || (gap.status === "incomplete" && typeof gap.contextFull === "boolean"))
    && (gap.apiRetry === undefined || typeof gap.apiRetry === "boolean")
    && (gap.seconds === undefined || validCount(gap.seconds))
    && (gap.received === undefined || validCount(gap.received))
    && (gap.expected === undefined || validCount(gap.expected))
    && (gap.uncertain === undefined || typeof gap.uncertain === "boolean")
    && (gap.turnId === undefined || (typeof gap.turnId === "string" && !!gap.turnId && gap.turnId.length <= 512)));
}

export function pendingTurn() {
  const turnId = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return { status: "pending" as const, turnId, received: 0 };
}

export type TurnEnd = { kind: string; status?: string; message?: string; stall_secs?: number; api_retry?: boolean; context_full?: boolean; received?: number; expected?: number; uncertain?: boolean; finalText?: string };
export function turnGap(event: TurnEnd, stage: Stage): TurnGap | undefined {
  switch (event.status) {
    case "ok": return undefined;
    case "timeout": return { status: "timeout", stage, uncertain: event.uncertain, received: event.received,
      apiRetry: event.api_retry === true,
      seconds: validCount(event.stall_secs) ? event.stall_secs : undefined };
    case "interrupted":
    case "cancelled": return { status: "interrupted", uncertain: event.uncertain, received: event.received };
    case "error": return { status: "incomplete", uncertain: event.uncertain, received: event.received,
      contextFull: event.context_full === true && !event.uncertain };
    case "incomplete": return { status: "incomplete", uncertain: event.uncertain, received: event.received };
    default: return { status: "pending", stage, received: event.received, expected: validCount(event.expected) ? event.expected : undefined,
      uncertain: event.uncertain, [liveGap]: true };
  }
}

// 完整收尾后只在内存快照上带回执引用。Symbol 不写入 JSON，也不进模型上下文。
const ack = Symbol("turn saved");
type Row = { role?: string; gap?: TurnGap; [ack]?: { turnId: string } } | { kind: string } | { type: string };

export function lastUser(items: Row[]) {
  for (let i = items.length - 1; i >= 0; i--) {
    const row = items[i];
    if (row && typeof row === "object" && "role" in row && row.role === "user") return i;
  }
  return -1;
}

export function latestGap(items: Row[]) {
  const i = lastUser(items);
  const row = items[i];
  if (!row || !("gap" in row)) return undefined;
  // 只有错误气泡时按原错误指引处理。没有进度可核对，避免再建议一次询问。
  if (row.gap?.status === "incomplete" && !row.gap.contextFull && items.length === i + 2) {
    const last = items[i + 1];
    if ("role" in last && last.role === "assistant" &&
      (("detail" in last && last.detail) || ("isError" in last && last.isError === true))) return undefined;
  }
  return row.gap;
}

// 与显示数据在同一条 React 更新队列里推进，不能用稍后才读出的 ref 给旧存档补计数。
export function recordEvent<T extends Row>(items: T[], stage: Stage, count = 1): T[] {
  const i = lastUser(items);
  const row = items[i];
  if (!row || !("gap" in row) || row.gap?.status !== "pending") return items;
  const next = [...items];
  next[i] = { ...row, gap: { ...row.gap, stage, received: (row.gap.received ?? 0) + count } };
  return next;
}

export function finishTurn<T extends Row>(items: T[], gap?: TurnGap): T[] {
  const i = lastUser(items);
  const row = items[i];
  if (!row || !("gap" in row)) return items;
  const { turnId, received } = row.gap ?? {};
  const next = [...items];
  // 失败也保留本轮的核对依据，只有 pending 状态可自动恢复。
  next[i] = { ...row, gap: gap ? { ...gap, turnId, received: gap.received ?? received } : undefined,
    [ack]: !gap && turnId ? { turnId } : undefined };
  return next;
}

const acknowledged = new WeakSet<object>();
/** Only acknowledge the exact snapshot whose write and revision check succeeded. */
export async function commitAndAck(items: Row[], taskId: string, engine: Engine, write: () => Promise<void>) {
  await write();
  for (const item of items) {
    if (!(ack in item) || !item[ack] || acknowledged.has(item[ack])) continue;
    const token = item[ack];
    acknowledged.add(token);
    void invoke<boolean>("agent_turn_ack", { taskId, engine, turnId: token.turnId })
      .then(ok => { if (ok === false) acknowledged.delete(token); })
      .catch(() => acknowledged.delete(token));
  }
}

type Receipt = { events: number; done: TurnEnd | null; finalText?: string };
type DeliveryIssue = "restored_pending" | "missing_done" | "missing_events" | "unknown_status" | "recovered_done" | "timeout" | "incomplete";

// 只发枚举和计数。后端统一落本地日志，并执行自动上报开关与节流。
function reportDelivery(command: string, reason: DeliveryIssue, received?: number, expected?: number) {
  const engine = command === "claude_send" ? "claude" : command === "codex_send" ? "codex" : "native";
  void invoke("report_bug", {
    kind: "turn_delivery",
    summary: `turn ${engine} ${reason}`,
    detail: `received=${validCount(received) ? received : "unknown"} expected=${validCount(expected) ? expected : "unknown"}`,
  }).catch(() => {});
}

function validCount(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}
function failure(end?: TurnEnd | null) {
  return end?.kind === "done" && ["error", "timeout", "interrupted", "cancelled", "incomplete"].includes(end.status ?? "");
}
function resultText(command: string, receipt?: Receipt | null) {
  return command === "claude_send" && receipt?.done?.kind === "done" && receipt.done.status === "ok" &&
    typeof receipt.finalText === "string" && receipt.finalText.trim() ? receipt.finalText : undefined;
}

// Channel 和命令可能乱序。先等发送槽释放，再等齐本次回执里的非 done 事件。
// `replace` 可选：Channel 丢了**中间**事件时，逐条补在尾部会把工具卡/正文顺序拼错，
// 此时改用它把权威日志整轮重放替换本轮投影（ChatPanel 传入；老调用方可省略）。
export async function invokeTurn(
  command: string,
  args: Record<string, unknown>,
  receive: (event: any) => void,
  replace?: (events: any[]) => void,
) {
  const channel = new Channel<any>();
  let end: TurnEnd | undefined;
  let received = 0;
  let receipt: Receipt | null = null;
  let wake: (() => void) | undefined;
  let closed = false;
  let conflict = false;
  let output = false;
  const tools = new Set<string>();
  const seenSeq = new Set<number>();
  let maxSeq = 0;
  let minSeq = Infinity;
  let outOfOrder = false;
  // 记账并去重；返回 true 表示这条事件应转给界面。
  const account = (event: any): boolean => {
    if (event?.kind === "done") {
      if (end && end.status !== event.status) conflict = true;
      if (!end || failure(event)) end = event;
      return false;
    }
    if (typeof event?.kind !== "string") { conflict = true; return false; }
    if (validCount(event.seq)) {
      if (seenSeq.has(event.seq)) return false;
      // 迟到的前段不能拼到尾部。先留在日志中，只有核对全轮后才替换。
      minSeq = Math.min(minSeq, event.seq);
      if (event.seq < maxSeq) {
        outOfOrder = true;
        return false;
      }
      seenSeq.add(event.seq);
      if (event.seq > maxSeq) maxSeq = event.seq;
    }
    received++;
    if (["text", "text_done", "delta", "thinking", "thinking_done"].includes(event.kind)) {
      if (typeof event.text !== "string") { conflict = true; return false; }
      if (event.kind !== "thinking" && event.kind !== "thinking_done" && event.text.trim()) output = true;
    }
    if (event.kind === "tool_start" || event.kind === "tool_input") tools.add(event.id);
    if (event.kind === "tool_end") { tools.delete(event.id); output = true; }
    if (event.kind === "tool") {
      if (event.phase === "start") tools.add(event.name);
      if (event.phase === "result" || event.phase === "error") { tools.delete(event.name); output = true; }
    }
    return true;
  };
  const handle = (event: any) => {
    if (account(event)) receive(event);
  };
  channel.onmessage = (event) => {
    if (closed) return;
    handle(event);
    wake?.();
  };
  try {
    receipt = await invoke<Receipt | null>(command, { ...args, onEvent: channel });
    const ready = () => !!end && (!validCount(receipt?.events) || received >= receipt.events);
    if (!ready()) {
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 1000);
        wake = () => { if (ready()) { window.clearTimeout(timer); resolve(); } };
      });
    }
  } catch (err) {
    if (!failure(end)) end = { kind: "done", status: "error", message: String(err) };
  }
  // 宽限期后冻结实时输入，防止翻页时又把迟到事件写入同一轮。
  closed = true;
  // Channel 丢包/漏掉 done 时，用 Rust 权威日志按 seq 补齐（同一 seq 只收一次）。
  if (outOfOrder || !end || (validCount(receipt?.events) && receipt.events !== received)) {
    const engine = command === "claude_send" ? "claude" : command === "codex_send" ? "codex" : command === "chat_send" ? "chat" : null;
    const turnId = typeof args.turnId === "string" ? args.turnId : "";
    const taskId = typeof args.taskId === "string" ? args.taskId : "";
    if (engine && turnId && taskId) {
      const replayed = await readTurnJournal(engine, taskId, turnId);
      if (replayed) {
        const evs = replayed.events;
        const expected = receipt?.events;
        const mismatch = replayed.done && [end, receipt?.done].some(
          e => e && e.status !== replayed.done.status);
        if (mismatch) conflict = true;
        // 读日志时已核对序号连续，覆盖首尾即覆盖所有已收片段。无序号的事件不能混算。
        const coversLive = received === 0 || (seenSeq.size === received && evs.length > 0
          && evs[0].seq <= minSeq && evs[evs.length - 1].seq >= maxSeq);
        const complete = !conflict && coversLive && validCount(expected) && evs.length === expected;
        const hole = evs.some(ev => ev.seq < maxSeq && !seenSeq.has(ev.seq));
        if (complete && replace && (hole || outOfOrder)) {
          outOfOrder = false;
          // 权威日志完整：按日志从头重算本轮记账，并让界面整轮重放。
          received = 0; output = false; minSeq = Infinity; maxSeq = 0;
          tools.clear(); seenSeq.clear();
          for (const ev of evs) account(ev);
          if (replayed.done) account(replayed.done);
          replace(evs);
        } else if (complete && !hole && !outOfOrder) {
          // 纯尾部缺失（所有漏收事件都比已收序号新）：按顺序增量补上即可。
          for (const ev of evs) {
            // 不完整的日志或未提供 replace 时只补纯尾部：旧序号的空洞事件不按乱序追加喂给界面。
            if (validCount(ev?.seq) && (seenSeq.has(ev.seq) || ev.seq <= maxSeq)) continue;
            handle(ev);
          }
          if (replayed.done) handle(replayed.done);
        }
      }
    }
  }
  conflict ||= outOfOrder;
  const expected = receipt?.events;
  const fallback = receipt?.done;
  const missing = validCount(expected) && expected !== received;
  // 旧版空返回仍支持 Channel；带回执时两路必须一致，失败始终优先。
  conflict ||= receipt != null && (!validCount(expected) || fallback?.kind !== "done" || (!!end && fallback.status !== end.status));
  const outcome = failure(end) ? end : failure(fallback) ? fallback : end ?? fallback;
  const finalText = !conflict ? resultText(command, receipt) : undefined;
  let reason: DeliveryIssue | undefined;
  if (missing) reason = "missing_events";
  else if (!outcome) reason = "missing_done";
  else if (conflict || (outcome.status !== "ok" && !failure(outcome))) reason = "unknown_status";
  else if (outcome.status === "ok" && (tools.size || (!output && !finalText))) reason = "incomplete";
  else if (!end) reason = "recovered_done";
  else if (outcome.status === "timeout" || outcome.status === "incomplete") reason = outcome.status;
  if (reason) reportDelivery(command, reason, received, expected);
  if (failure(outcome)) receive({ ...outcome, received, uncertain: missing || conflict });
  else if (reason && reason !== "recovered_done") {
    receive({ kind: "done", status: "unconfirmed", received, expected, finalText,
      uncertain: missing || conflict || reason === "incomplete" || reason === "unknown_status" });
  } else receive({ ...outcome, finalText });
  window.dispatchEvent(new Event("uking:reply-finished"));
}

const reportedPending = new WeakSet<TurnGap>();

// 回执和文件信息均只读。到时返回未知，迟到的结果不会覆盖本轮判断。
export async function readForReview<T>(request: Promise<T>): Promise<T | null> {
  let timer: number | undefined;
  try {
    return await Promise.race([request, new Promise<null>(resolve => {
      timer = window.setTimeout(() => resolve(null), 4000);
    })]);
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

function readReceipt(taskId: string, engine: Engine, turnId: string) {
  return readForReview(invoke<Receipt | null>("agent_turn_receipt", { taskId, engine, turnId }));
}

/** 读 Rust 权威 JSONL 日志里某一轮的完整事件序列（含可能漏收的尾部与 done）。
 *  同一任务的事件连续编号，用 afterSeq 游标翻页；读不到返回 null 由调用方按原路径收尾。 */
export async function readTurnJournal(engine: Engine, taskId: string, turnId: string): Promise<{ events: any[]; done: any | null } | null> {
  const events: any[] = [];
  let done: any = null;
  let afterSeq = 0;
  for (let page = 0; page < 200; page++) {
    const res = await readForReview(invoke<{ entries?: any[]; latest?: number; truncated?: boolean }>(
      "agent_journal_read", { engine, taskId, afterSeq, turnId, limit: 500 }));
    // 翻页中途超时/失败：返回 null 让调用方按「读不到」处理，绝不把半截日志当完整。
    if (!res) return null;
    const entries = Array.isArray(res.entries) ? res.entries : [];
    if (!entries.length) return null;
    let last = afterSeq;
    for (const entry of entries) {
      const seq = entry?.seq;
      const raw = entry?.event;
      // Rust 已按轮次过滤。首条可以从任意正序号开始，后面必须连续且 done 必须在最后。
      if (!validCount(seq) || !seq || (last && seq !== last + 1) || entry.turnId !== turnId
        || done || typeof raw?.kind !== "string" || (raw.seq !== undefined && raw.seq !== seq)) return null;
      if (["text", "text_done", "thinking", "thinking_done", "delta"].includes(raw.kind)
        && typeof raw.text !== "string") return null;
      last = seq;
      const ev = { ...raw, seq };
      if (ev.kind === "done") done = ev;
      else events.push(ev);
    }
    if (!res.truncated) break;
    // 还有下一页但游标没前进，或已到翻页上限仍未读完：按不完整处理。
    if (last <= afterSeq || page === 199) return null;
    afterSeq = last;
  }
  return events.length || done ? { events, done } : null;
}

/** 只读本地回执。核对和续做按钮只填写可编辑的草稿，不附加原任务、命令或图片。 */
export function TurnRecovery({ gap, draft, onHandoff, engine = "chat", taskId, restore, hasOutput, hasOpenTools, files }: {
  files: ReactNode;
  onHandoff?: () => void;
  gap?: TurnGap; draft?: (text: string) => void; engine?: Engine; taskId: string;
  restore: (gap: TurnGap, end: TurnEnd) => void | Promise<boolean | undefined>; hasOutput: boolean; hasOpenTools: boolean;
}) {
  const { t } = useI18n();
  const [attempt, setAttempt] = useState(0);
  const [checking, setChecking] = useState(false);
  const [expanded, setExpanded] = useState<TurnGap>();
  const canCheck = gap?.status === "pending" && !!gap.turnId && !gap.uncertain;
  useEffect(() => {
    if (gap?.status !== "pending" || gap.uncertain) return;
    const command = `${engine}_send`;
    const report = () => {
      if (gap[liveGap] || reportedPending.has(gap)) return;
      reportedPending.add(gap);
      reportDelivery(command, "restored_pending", gap.received, gap.expected);
    };
    if (!gap.turnId) { if (!gap.stage) report(); return; }
    let alive = true;
    setChecking(true);
    void readReceipt(taskId, engine, gap.turnId).then(async (r) => {
      if (!alive) return;
      if (!r || !validCount(r.events) || r.done?.kind !== "done" || (!failure(r.done) && r.done.status !== "ok")) {
        setChecking(false);
        report();
        return;
      }
      const finalText = resultText(command, r);
      const complete = r.events === gap.received && !hasOpenTools && (hasOutput || !!finalText);
      const end = failure(r.done) || complete ? { ...r.done, finalText }
        : { kind: "done", status: "unconfirmed", received: gap.received, expected: r.events, uncertain: true, finalText };
      // 先核对磁盘上的事件，已完整补齐的轮次不再上报为缺失。
      const recovered = await restore(gap, { ...end, expected: r.events,
        ...(failure(end) && r.events !== gap.received ? { uncertain: true } : {}) });
      if (!alive) return;
      setChecking(false);
      if (!failure(r.done) && (recovered === false || (engine === "chat" && !complete))) {
        reportDelivery(command, gap.received === r.events ? "incomplete" : "missing_events", gap.received, r.events);
      }
    }).catch(() => {
      if (!alive) return;
      setChecking(false);
      report();
    });
    return () => { alive = false; };
  }, [gap, engine, taskId, restore, attempt, hasOutput, hasOpenTools]);
  if (!gap) return null;
  const open = expanded === gap;
  const full = gap.contextFull && !gap.uncertain && engine === "claude";
  const label = full ? t("在新对话中继续")
    : gap.status === "timeout"
    ? gap.stage === "startup" ? t("上轮在启动时超时")
      : gap.stage === "tool" ? t("上轮在使用工具时超时")
      : gap.stage === "stream" ? t("上轮在输出途中超时") : t("上轮在等待回复时超时")
    : gap.status === "interrupted" ? t("上轮已中断")
    : gap.status === "incomplete" ? t("上轮未完成")
    : gap.uncertain ? t("上轮记录不完整，结果待核对") : t("尚未收到上轮结束的确认");
  return (
    <div data-testid="turn-recovery" role="status" className="rounded-lg border border-warning-500/25 bg-warning-500/[0.06] px-3 py-2 text-[12px] text-ink-2">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <strong className="font-medium text-ink-1">{label}</strong>
        <button type="button" data-testid="review-turn" aria-expanded={open}
          className="rounded-md bg-accent/10 px-3 py-1.5 font-medium text-accent hover:bg-accent/20"
          onClick={() => setExpanded(open ? undefined : gap)}>
          {open ? t("收起核对结果") : t("查看本轮结果")}
        </button>
      </div>
      {gap.seconds && gap.seconds > 0 ? t("已等待 {seconds} 秒，没有新进展。", { seconds: gap.seconds }) + " " : null}
      {gap.apiRetry && t("超时前模型接口正在重试，请检查网络和模型服务状态。")}
      {full ? (
        <div data-testid="compact-recovery" className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>{t("旧记录仍可查看。下次发送不会自动带入旧对话。")}</span>
          {onHandoff && (
            <button type="button" onClick={onHandoff}
              className="py-1 font-medium text-accent hover:underline">
              {t("起草交接说明（不发送）")}
            </button>
          )}
        </div>
      ) : t("本地核对不调用模型，不重跑任务。")}
      {open && <TurnReview gap={gap} taskId={taskId} engine={engine} hasOpenTools={hasOpenTools}
          hasOutput={hasOutput} files={files} draft={draft}>
        {canCheck && <button type="button" data-testid="check-receipt" disabled={checking}
          className="font-medium text-accent hover:underline" onClick={() => setAttempt(n => n + 1)}>
          {checking ? t("正在核对本地回执…") : t("再次核对本地回执")}
        </button>}
      </TurnReview>}
    </div>
  );
}

// 只展示核对结果，不改写结束状态、不确认清除回执、不重发。
function TurnReview({ gap, taskId, engine, hasOpenTools, hasOutput, draft, files, children }: {
  gap: TurnGap; taskId: string; engine: Engine; hasOpenTools: boolean; hasOutput: boolean;
  draft?: (text: string) => void; files: ReactNode; children: ReactNode;
}) {
  const { t } = useI18n();
  const panel = useRef<HTMLDivElement>(null);
  const read = !gap.uncertain && gap.status !== "pending" && validCount(gap.received) && gap.turnId;
  const [receipt, setReceipt] = useState<"checking" | "missing" | "conflict" | "matched">(read ? "checking" : "missing");
  useEffect(() => {
    panel.current?.scrollIntoView({ block: "nearest" });
    if (!read) return;
    let active = true;
    void readReceipt(taskId, engine, read).then(r => {
      if (!active) return;
      if (!r || !validCount(r.events) || r.done?.kind !== "done") {
        setReceipt("missing");
        return;
      }
      const end = turnGap(r.done, gap.stage ?? "await");
      setReceipt(end?.status === gap.status && r.events === gap.received ? "matched" : "conflict");
    });
    return () => { active = false; };
  }, [gap, taskId, engine, read]);
  const conflict = gap.uncertain || receipt === "conflict";
  const canResume = hasOutput && !conflict && !hasOpenTools && receipt === "matched";
  return (
    <div ref={panel} data-testid="turn-review" className="mt-2 space-y-2 border-t border-ink-5/30 pt-2">
      <div className="flex flex-wrap items-center gap-2">
        <strong>{conflict ? t("记录有缺失或冲突，无法确认结果。")
          : hasOpenTools ? t("工具未返回完整结果，请先核对原文件。")
          : receipt === "checking" ? t("正在核对本地回执…")
          : receipt === "matched" ? t("回执与本轮状态一致，任务未确认完成。")
          : hasOutput ? t("有部分输出，尚未确认完成。") : t("暂无可确认的结果。")}</strong>
        {children}
      </div>
      {files}
      <p className="text-ink-3">{t("本轮实扣未确认。起草不会发送，发送后可能计费。")}</p>
      {draft && receipt !== "checking" && <div className="flex flex-wrap gap-3">
          {!canResume ? (
            <button type="button" data-testid="draft-progress-check" className="font-medium text-accent hover:underline"
              onClick={() => draft(t("请只根据已有信息说明上次的进展和待确认事项。不要运行命令、修改文件或重复操作。如果缺少上下文，请先问我。"))}>
              {t("起草进度核对")}
            </button>
          ) : (
            <button type="button" data-testid="draft-resume" className="font-medium text-accent hover:underline"
              onClick={() => draft(t("请先核对上轮进度和已有文件，只继续未完成的部分。不要重复已执行的操作。若上下文不足、结果不确定，或需要覆盖文件、发送内容、付款或删除，请先停下来问我。"))}>
              {t("起草续做请求")}
            </button>
          )}
        </div>}
    </div>
  );
}
