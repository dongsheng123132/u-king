/**
 * 对话面板的纯投影（reducer）—— 输入是后端统一事件（`protocol.rs` / `codex.rs` 产出），
 * 输出是 UI 消息项。**不依赖 React / Tauri / 浏览器**，可被 Node 直接回放金样测试。
 *
 * 后端 `turn_journal.rs` 的追加式事件日志是权威事实，这里的投影与实时 Channel 使用
 * 同一份函数：实时长出来的界面、刷新后按日志重放出来的界面必然一致。
 */
import type { TurnGap } from "./TurnRecovery";

export type ToolItem = {
  kind: "tool";
  id: string;
  name: string;
  input?: unknown;
  output?: string;
  isError?: boolean;
  done: boolean;
  unconfirmed?: boolean;
  historyTrimmed?: boolean;
};
export type TextItem = { kind: "text"; gap?: TurnGap; role: "user" | "assistant"; text: string; detail?: string; needRecharge?: boolean };
/** 思考块（扩展思考 / reasoning）：只展示过程，不算正文。 */
export type ThinkingItem = { kind: "thinking"; text: string };
export type UsageItem = { kind: "usage"; inTok: number; outTok: number; cacheRead: number; cacheWrite: number; costUsd: number; ms: number };
export type PanelItem = TextItem | ThinkingItem | ToolItem | UsageItem;

export type StreamMode = "text" | "thinking" | null;
export type DeltaSegment = { kind: "text" | "thinking"; append: boolean; text: string };
export type PanelState = { items: PanelItem[]; stream: StreamMode };

export function closeUnconfirmedTools(items: PanelItem[]): PanelItem[] {
  return items.map((it) => it.kind === "tool" && !it.done
    ? { ...it, done: true, isError: true, unconfirmed: true } : it);
}

/** text_done / thinking_done 落定：流式中的尾块直接替换；完成事件可能晚于另一种块、
 *  工具卡或别的小块（先思考后正文、工具卡插在中间等），所以在本轮范围内往回找
 *  同类且文本是完整文本前缀（或已相等）的块原地替换，绝不重复插入一块。
 *  但**已收尾的工具卡是硬边界**：工具返回之后的新正文属于下一段回复，不能跨过去
 *  覆写工具调用之前的旧气泡（否则「好的」+ 工具 + 「好的，已修改完成」会把前文吞掉）。 */
export function settleStream(prev: PanelItem[], kind: "text" | "thinking", text: string, append: boolean): PanelItem[] {
  const last = prev[prev.length - 1];
  if (append && kind === "text" && last?.kind === "text" && last.role === "assistant") {
    return [...prev.slice(0, -1), { ...last, text: text || last.text }];
  }
  if (append && kind === "thinking" && last?.kind === "thinking") {
    return [...prev.slice(0, -1), { ...last, text: text || last.text }];
  }
  if (!text) return prev;
  let boundary = false;
  for (let i = prev.length - 1; i >= 0; i--) {
    const it = prev[i];
    if (it.kind === "text" && it.role === "user") break;
    // 已收尾的工具卡/用量是硬边界：越过它之后只允许「完全相等」的幂等落定
    // （迟到的同一块完成事件），不许以「前缀扩展」为由改写工具调用之前的旧气泡。
    if ((it.kind === "tool" && it.done) || it.kind === "usage") { boundary = true; continue; }
    if (kind === "text") {
      if (it.kind !== "text" || it.role !== "assistant") continue;
    } else if (it.kind !== "thinking") continue;
    if (it.text === text) {
      const next = [...prev];
      next[i] = { ...it, text };
      return next;
    }
    if (!boundary && it.text && text.startsWith(it.text)) {
      const next = [...prev];
      next[i] = { ...it, text };
      return next;
    }
  }
  return [...prev, kind === "text" ? { kind: "text", role: "assistant", text } : { kind: "thinking", text }];
}

function appendSegment(items: PanelItem[], seg: DeltaSegment): PanelItem[] {
  if (!seg.text) return items;
  const last = items[items.length - 1];
  if (seg.kind === "text") {
    if (seg.append && last?.kind === "text" && last.role === "assistant") {
      return [...items.slice(0, -1), { ...last, text: last.text + seg.text }];
    }
    return [...items, { kind: "text", role: "assistant", text: seg.text }];
  }
  if (seg.append && last?.kind === "thinking") {
    return [...items.slice(0, -1), { ...last, text: last.text + seg.text }];
  }
  return [...items, { kind: "thinking", text: seg.text }];
}

/** 把一批已合并的流式片段按顺序落进消息流（合并渲染批次的落点）。 */
export function applyDeltaBatch(state: PanelState, segments: DeltaSegment[]): PanelState {
  let items = state.items;
  let stream = state.stream;
  for (const seg of segments) {
    if (!seg.text) continue;
    items = appendSegment(items, seg);
    stream = seg.kind;
  }
  return { items, stream };
}

function reduceTool(items: PanelItem[], ev: any): PanelItem[] {
  // 工具 id 可能跨轮重复。已收尾的文件卡和历史结果不接受新一轮的更新。
  const i = items.findIndex((it) => it.kind === "tool" && !it.done && it.id === ev.id);
  const next = [...items];
  const item = i >= 0 ? next[i] as ToolItem : { kind: "tool" as const, id: ev.id, name: ev.name, done: false };
  const kind = ev.kind;
  next[i >= 0 ? i : next.length] = kind === "tool_end"
    ? { ...item, done: true, output: ev.output, isError: ev.is_error }
    : kind === "tool_input" ? { ...item, input: ev.input } : item;
  return next;
}

/** 事件会把「当前流式块」切成什么。非流式事件返回 null（收口当前块）。 */
export function reduceStreamMode(stream: StreamMode, ev: any): StreamMode {
  switch (ev?.kind) {
    case "text":
    case "thinking":
      return typeof ev.text === "string" && ev.text.length > 0 ? ev.kind : stream;
    case "text_done":
    case "thinking_done":
    case "tool_start":
    case "tool_input":
    case "tool_end":
    case "usage":
    case "session":
    case "command":
      return null;
    default:
      return stream;
  }
}

/**
 * 单个统一事件 → 新投影状态。`done` / `command` / `notice` 等非消息项事件不在此处理
 * （调用方另有状态：流转圈、结束回执、报错气泡、命令条与瞬时提示）。
 */
export function reducePanelEvent(state: PanelState, ev: any): PanelState {
  const kind = ev?.kind;
  if (kind === "text" || kind === "thinking") {
    const text = typeof ev.text === "string" ? ev.text : "";
    if (!text) return state;
    const k = kind as "text" | "thinking";
    const append = state.stream === k;
    return { items: appendSegment(state.items, { kind: k, append, text }), stream: k };
  }
  switch (kind) {
    case "text_done":
    case "thinking_done": {
      const k = kind === "text_done" ? "text" as const : "thinking" as const;
      const append = state.stream === k;
      return { items: settleStream(state.items, k, typeof ev.text === "string" ? ev.text : "", append), stream: null };
    }
    case "tool_start":
    case "tool_input":
    case "tool_end":
      return { items: reduceTool(state.items, ev), stream: null };
    case "usage": {
      const inTok = ev.input_tokens ?? 0, outTok = ev.output_tokens ?? 0;
      const cr = ev.cache_read_input_tokens ?? ev.cache_read_tokens ?? 0;
      const cw = ev.cache_creation_input_tokens ?? ev.cache_write_tokens ?? 0;
      return {
        items: [...state.items, {
          kind: "usage", inTok, outTok, cacheRead: cr, cacheWrite: cw,
          costUsd: ev.cost_usd ?? 0, ms: ev.duration_ms ?? 0,
        }],
        stream: null,
      };
    }
    case "session":
      return { items: state.items, stream: null };
    default:
      return state;
  }
}
