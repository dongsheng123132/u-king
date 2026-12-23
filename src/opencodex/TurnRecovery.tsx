import { Channel, invoke } from "@tauri-apps/api/core";
import { useEffect } from "react";
import { useI18n } from "../i18n";

export type Stage = "startup" | "tool" | "await" | "stream";

// 只在本地用户消息上标记本轮是否收齐。重开时 pending 表示没有收到结束确认，
// 不能据此断定工具没执行，也不能把同一条任务再发给模型。
export type TurnGap = {
  status: "pending" | "timeout" | "interrupted" | "incomplete";
  stage?: Stage;
  seconds?: number;
};

export function turnGap(event: { status?: string; stall_secs?: number }, stage: Stage): TurnGap | undefined {
  switch (event.status) {
    case "ok": return undefined;
    case "timeout": return { status: "timeout", stage, seconds: event.stall_secs };
    case "interrupted":
    case "cancelled": return { status: "interrupted" };
    case "error":
    case "incomplete": return { status: "incomplete" };
    default: return { status: "pending", stage };
  }
}

type Row = { role?: string; gap?: TurnGap } | { kind: string } | { type: string };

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
  if (row.gap?.status === "incomplete" && items.length === i + 2) {
    const last = items[i + 1];
    if ("role" in last && last.role === "assistant" &&
      (("detail" in last && last.detail) || ("isError" in last && last.isError === true))) return undefined;
  }
  return row.gap;
}

export function finishTurn<T extends Row>(items: T[], gap?: TurnGap): T[] {
  const i = lastUser(items);
  if (i < 0) return items;
  const next = [...items];
  next[i] = { ...items[i], gap };
  return next;
}

type Receipt = { events: number; done: { kind: string; status?: string } | null; finalText?: string };
type DeliveryIssue = "restored_pending" | "missing_done" | "missing_events" | "unknown_status" | "recovered_done" | "timeout" | "incomplete";

// 只发枚举和计数。后端统一落本地日志，并执行自动上报开关与节流。
function reportDelivery(command: string, reason: DeliveryIssue, received = 0, expected?: number) {
  const engine = command === "claude_send" ? "claude" : command === "codex_send" ? "codex" : "native";
  void invoke("report_bug", {
    kind: "turn_delivery",
    summary: `turn ${engine} ${reason}`,
    detail: `received=${received} expected=${Number.isSafeInteger(expected) ? expected : "unknown"}`,
  }).catch(() => {});
}

// Channel 和命令可能乱序。先等发送槽释放，再用同一次调用的回执补齐结束事件。
// 旧版本返回空值时保持兼容。回复有缺段时不能仅凭 ok 放行后续排队操作。
export async function invokeTurn(
  command: string,
  args: Record<string, unknown>,
  receive: (event: any) => void,
) {
  const channel = new Channel<any>();
  let end: any;
  let received = 0;
  let receipt: Receipt | null = null;
  let wake: (() => void) | undefined;
  channel.onmessage = (event) => {
    if (end) return;
    if (event?.kind === "done") {
      end = event;
      wake?.();
    } else {
      received++;
      receive(event);
    }
  };
  try {
    receipt = await invoke<Receipt | null>(command, { ...args, onEvent: channel });
    if (!end) {
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 1000);
        wake = () => { window.clearTimeout(timer); resolve(); };
      });
    }
  } catch (err) {
    end ??= { kind: "done", status: "error", message: String(err) };
  }
  const expected = receipt?.events;
  const hasCount = typeof expected === "number" && Number.isSafeInteger(expected) && expected >= 0;
  const fallback = receipt?.done;
  let reason: DeliveryIssue | undefined;
  if (hasCount && expected !== received) {
    reason = "missing_events";
    // 明确的失败或中断仍要告诉用户。缺少正文时避免把成功回执当成完整结果。
    const outcome = end ?? fallback;
    if (outcome?.kind === "done" && ["error", "timeout", "interrupted", "cancelled", "incomplete"].includes(outcome.status)) {
      end = outcome;
    } else {
      // The local result may contain the answer, but it cannot prove all tool events arrived.
      const finalText = command === "claude_send" && fallback?.status === "ok" &&
        outcome?.status === "ok" && typeof receipt?.finalText === "string" ? receipt.finalText : undefined;
      end = { kind: "done", status: "unconfirmed", finalText };
    }
  } else if (!end && hasCount && fallback?.kind === "done") {
    end = fallback;
    reason = "recovered_done";
  }
  if (!end) {
    reason = "missing_done";
    end = { kind: "done", status: "unconfirmed" };
  } else if (!reason && (end.status === "timeout" || end.status === "incomplete")) {
    reason = end.status;
  } else if (reason !== "missing_events" && !["ok", "error", "timeout", "interrupted", "cancelled", "incomplete"].includes(end.status)) {
    reason = "unknown_status";
  }
  if (reason) reportDelivery(command, reason, received, expected);
  receive(end);
  window.dispatchEvent(new Event("uking:reply-finished"));
}

// 同一条未确认的归档消息在重渲染和再次挂载时只记录一次。
const reportedPending = new WeakSet<TurnGap>();

/** 仅填入可编辑的核对或续做草稿，不附加原任务、命令或图片，不触发发送。 */
export function TurnRecovery({ gap, draft, engine = "chat" }: { gap?: TurnGap; draft?: (text: string) => void; engine?: string }) {
  const { t } = useI18n();
  useEffect(() => {
    if (gap?.status === "pending" && !gap.stage && !reportedPending.has(gap)) {
      reportedPending.add(gap);
      reportDelivery(`${engine}_send`, "restored_pending");
    }
  }, [gap, engine]);
  if (!gap) return null;
  const label = gap.status === "timeout"
    ? gap.stage === "startup" ? t("上轮在启动时超时")
      : gap.stage === "tool" ? t("上轮在使用工具时超时")
      : gap.stage === "stream" ? t("上轮在输出途中超时") : t("上轮在等待回复时超时")
    : gap.status === "interrupted" ? t("上轮已中断")
    : gap.status === "incomplete" ? t("上轮未完成") : t("尚未收到上轮结束的确认");
  return (
    <div data-testid="turn-recovery" role="status" className="rounded-lg border border-warning-500/25 bg-warning-500/[0.06] px-3 py-2 text-[12px] text-ink-2">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <strong className="font-medium text-ink-1">{label}</strong>
        {draft && (
          <div className="flex flex-wrap gap-3">
            <button type="button" data-testid="draft-progress-check" className="font-medium text-accent hover:underline"
              onClick={() => draft(t("请只根据已有信息说明上次的进展和待确认事项。不要运行命令、修改文件或重复操作。如果缺少上下文，请先问我。"))}>
              {t("起草进度核对")}
            </button>
            <button type="button" data-testid="draft-resume" className="font-medium text-accent hover:underline"
              onClick={() => draft(t("请先核对上轮进度和已有文件，只继续未完成的部分。不要重复已执行的操作。若上下文不足、结果不确定，或需要覆盖文件、发送内容、付款或删除，请先停下来问我。"))}>
              {t("起草续做请求")}
            </button>
          </div>
        )}
      </div>
      {gap.seconds && gap.seconds > 0 ? t("已等待 {seconds} 秒，没有新进展。", { seconds: gap.seconds }) + " " : null}
      {t("请先核对上面的回复和文件，避免重复操作。")}
    </div>
  );
}
