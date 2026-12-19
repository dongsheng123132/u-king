import { Channel, invoke } from "@tauri-apps/api/core";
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
    default: return { status: "pending" };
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
    if ("role" in last && last.role === "assistant" && ("detail" in last || "isError" in last)) return undefined;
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

// Channel 和命令的返回可能乱序。收到 done 后不再接受迟到事件，等命令返回
// （后端已释放发送槽）才开放下一轮。反序时给末尾事件留出时间，丢失时保守收尾。
export async function invokeTurn(
  command: string,
  args: Record<string, unknown>,
  receive: (event: any) => void,
) {
  const channel = new Channel<any>();
  let end: any;
  let wake: (() => void) | undefined;
  channel.onmessage = (event) => {
    if (end) return;
    if (event?.kind === "done") {
      end = event;
      wake?.();
    } else {
      receive(event);
    }
  };
  try {
    await invoke(command, { ...args, onEvent: channel });
    if (!end) {
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 1000);
        wake = () => { window.clearTimeout(timer); resolve(); };
      });
    }
  } catch (err) {
    end ??= { kind: "done", status: "error", message: String(err) };
  }
  end ??= { kind: "done", status: "unconfirmed" };
  receive(end);
  window.dispatchEvent(new Event("uking:reply-finished"));
}

/** 仅填入可编辑的核对草稿，不附加原任务、命令或图片，不触发发送。 */
export function TurnRecovery({ gap, draft }: { gap?: TurnGap; draft?: (text: string) => void }) {
  const { t } = useI18n();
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
          <button type="button" data-testid="draft-progress-check" className="font-medium text-accent hover:underline"
            onClick={() => draft(t("请只根据已有信息说明上次的进展和待确认事项。不要运行命令、修改文件或重复操作。如果缺少上下文，请先问我。"))}>
            {t("起草进度核对")}
          </button>
        )}
      </div>
      {gap.seconds && gap.seconds > 0 ? t("已等待 {seconds} 秒，没有新进展。", { seconds: gap.seconds }) + " " : null}
      {t("请先核对上面的回复和文件，避免重复操作。")}
    </div>
  );
}
