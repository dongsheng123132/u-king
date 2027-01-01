/**
 * 任务对话面板 —— Codex 式结构化对话。Claude Code 走 stream-json，渲染成卡片而非裸终端。
 *
 * 后端 agent/claude.rs 发统一事件（kind: session/text/text_done/thinking/thinking_done/tool_start/tool_input/tool_end/usage/done），
 * 经 claude_send 的 Channel 流回。前端据此拼消息流：用户气泡 + assistant 文本 + 工具卡片 + 内联 diff + 用量。
 *
 * 会话历史存组件内 state；面板靠 PanelArea 的 display 切换保活（切任务不丢历史）。
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { Bot, Brain, FileEdit, Terminal as TermIcon, Eye, Globe, Wrench, RotateCcw, AlertTriangle, Copy, Check, X, ChevronDown, ChevronRight, Info, Play, Loader2, FolderOpen, Cpu, File as FileIcon, Sparkles } from "lucide-react";
import { resolvePath } from "../term/fileLinks";
import { useHistoryWindow } from "../HistoryWindow";
import { usePanelHistory } from "./usePanelHistory";
import { TurnRecovery, finishTurn, invokeTurn, lastUser, latestGap, pendingTurn, readForReview, readTurnJournal, recordEvent, turnGap, type TurnEnd, type TurnGap, type Stage } from "../TurnRecovery";
import { applyDeltaBatch, closeUnconfirmedTools, reducePanelEvent, reduceStreamMode, type PanelItem, type StreamMode, type ThinkingItem } from "../panelReducer";
export type { PanelItem } from "../panelReducer";
import { DiffView } from "./DiffView";
import { copyToClipboard } from "../../lib/clipboard";
import { useDropZone, pathsToText } from "../../lib/fileDrop";
import { describeImages, fileLabel, ImageDescribeError, isImageFile, visionErrorText } from "../../lib/vision";
import { PendingImageChips, usePasteImages, usePendingImages } from "../PendingImages";
import { MiniMd } from "../../lib/miniMd";
import { QuickPrompts } from "../QuickPrompts";
import { useComposerMenu } from "../ComposerMenu";
import { AttachButton, Composer, ComposerSelect } from "../Composer";
import { priceyModelHint } from "../../lib/models";
import { useXiapanModels } from "../../lib/useXiapanModels";
import { AnchoredMenu } from "../../components/AnchoredMenu";
// 「哪些扩展名 redline 渲染得了」的唯一真相源，别在本文件再抄一份
import { REDLINE_EXTS } from "../../vendor/redline-core";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/cn";
import { useViewport } from "../../lib/useViewport";
import { getSessionUiState, patchSessionUiState } from "../sessionSaveBus";

/* ---- 输入框工具条上的「模型」和「权限」---------------------------------------
 * 两样都必须说这台机器上**真发生的事**，不能照着别家 UI 摆好看的：
 *
 * 模型：`claude_send` / `codex_send` 本来就收 `model: Option<String>`（agent/claude.rs 转
 *   `--model`、agent/codex.rs 转 `-m`），以前前端一直传 null —— 能力在，只是没有入口。
 *   空串 = 不传 = 跟着驱动配置走（虾盘云 preset 的 deepseek-v4-flash）。
 *
 *   Claude 侧直接复用 `lib/models.ts` 那份清单：Manager 的「换模型」写的就是 ANTHROPIC_MODEL，
 *   跟 `--model` 是同一个口径，别在这儿再抄一份（宪法第 8 条）。
 *   Codex 侧**不能**用那份：它走 /v1/responses，只有挂了 type=1 直连渠道的 `-codex` 名调得通，
 *   国产裸名会 500 convert_request_failed（见 components/ProviderSwitch.tsx 那段实测注释）。
 *   所以这里只收两个有实测背书的。
 *
 * 权限：Claude Code 在工作台里是 `--permission-mode bypassPermissions` 写死的
 *   （agent/claude.rs），**做成下拉就是骗** —— 只读展示，并说清楚想逐条确认该去哪。
 *   Codex 那侧我们一个 sandbox/approval flag 都没传，事实就是「跟它自己的默认走」，照实说。
 * -------------------------------------------------------------------------- */
const CODEX_MODELS: { id: string; label: string }[] = [
  { id: "deepseek-v4-flash-codex", label: "DeepSeek V4 Flash · 最快最省（默认）" },
  { id: "gpt-5.3-codex", label: "GPT-5.3 Codex · 更强（约 6 倍价）" },
];
const MODEL_KEY = "uking.chatpanel.model.";

/** 界面先提醒，实际等待时限由后端按模型、压缩、工具和重试阶段决定。 */
const IDLE_HINT_SECS = 90;

// 实时、重放和冷恢复共用阶段判断，避免某个并行工具结束后误报整轮已转入等待。
function advanceStage(stage: Stage, tools: Map<string, string>, ev: any): Stage {
  const kind = ev.kind;
  if (kind === "tool_start" || kind === "tool_input") tools.set(ev.id, ev.name || tools.get(ev.id) || "");
  if (kind === "tool_end") tools.delete(ev.id);
  if (tools.size) return "tool";
  if (kind === "tool_end" || kind === "session") return "await";
  if (kind === "text" || kind === "thinking" || kind === "text_done" || kind === "thinking_done") return "stream";
  return stage;
}

function progressText(tools: Map<string, string>, stage: Stage, stream: StreamMode, t: ReturnType<typeof useI18n>["t"]) {
  if (tools.size) {
    const name = Array.from(tools.values())[tools.size - 1];
    const label = Object.prototype.hasOwnProperty.call(TOOL_LABELS, name) ? t(TOOL_LABELS[name]) : t("工具");
    return t("正在使用工具 · {name}", { name: label });
  }
  if (stage === "startup") return t("正在启动");
  if (stream === "thinking") return t("正在思考");
  if (stream === "text") return t("正在回复");
  return t("正在等待回复");
}

function fmtDur(sec: number, lang: string): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (lang === "en") return m ? (s ? `${m}m ${s}s` : `${m}m`) : `${s}s`;
  return m ? (s ? `${m} 分 ${s} 秒` : `${m} 分钟`) : `${s} 秒`;
}

/** 45600 → "45.6k"；1200000 → "1.2M"。对话里 token 数动辄几十万，原样打出来没人读得出量级。
 *  没复用 Meter.tsx 的 fmtTokens：那个用「万/亿」且中文写死在函数里，进不了 i18n。 */
function fmtTok(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(n);
}

/** 「看命令」：后端 agent/cmdline.rs 每轮发来的真实命令 + 终端交互式等价写法。 */
type CmdInfo = { display: string; teach: string; program: string; prompt_inlined: boolean };

type Item = PanelItem;

function validCount(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

function completePanelTurn(items: Item[], gap: TurnGap | undefined, text?: string): Item[] {
  const next = finishTurn(closeUnconfirmedTools(items), gap);
  if (!text?.trim()) return next;
  // result 可能只有命令回执能拿到。跳过用量尾注，在同一轮里补全尾段并去重。
  const start = lastUser(next);
  if (start < 0) return next;
  let i = next.length - 1;
  while (i > start && next[i].kind === "usage") i--;
  const last = next[i];
  if (last?.kind === "text" && last.role === "assistant" && text.startsWith(last.text)) {
    next[i] = { ...last, text };
  } else if (!next.slice(start + 1).some(it => it.kind === "text" && it.text.trim() === text.trim())) {
    next.splice(i + 1, 0, { kind: "text", role: "assistant", text });
  }
  return next;
}

/** 用权威日志重放本轮投影（刷新恢复、实时中间丢包补齐共用同一份）。
 *  只替换最后一条用户消息之后的行；用户行上的 gap.received 从 0 重新计数，
 *  日志里的每条事件（含 command/notice/session）都算一次 received，与实时一致。 */
function replayTurnItems(prev: Item[], events: any[]): Item[] {
  const start = lastUser(prev);
  if (start < 0) return prev;
  // 重放时只处理本轮，避免每个片段复制整份历史。
  const user = prev[start];
  let items: Item[] = [user];
  if (user.kind === "text" && user.gap) items[0] = { ...user, gap: { ...user.gap, received: events.length } };
  let stream: StreamMode = null;
  for (const ev of events) {
    const kind = ev?.kind;
    if (kind === "command" || kind === "session") { stream = null; continue; }
    if (kind === "notice") continue;
    const next = reducePanelEvent({ items, stream }, ev);
    items = next.items;
    stream = next.stream;
  }
  return prev.slice(0, start).concat(items);
}

/**
 * 工具名 → 人话。小白在对话里看到的一屏 `Bash` / `Glob` / `Grep` 是天书，
 * 而这些卡片**每一轮都出现** —— 翻译它的收益比任何一处文案都高。
 *
 * **认不出的原样返回**：MCP 工具、上游新加的工具名，瞎翻会把人带偏 ——
 * 一个看不懂的英文名比一个编出来的中文名诚实。
 */
const TOOL_LABELS: Record<string, string> = {
  Bash: "运行命令",
  BashOutput: "看后台输出",
  KillShell: "停掉后台命令",
  Read: "查看文件",
  Write: "新建文件",
  Edit: "修改文件",
  NotebookEdit: "改笔记本",
  Glob: "查找文件",
  Grep: "搜索内容",
  WebFetch: "打开网页",
  WebSearch: "上网搜索",
  Task: "派了个小助手",
  TodoWrite: "列执行计划",
  ExitPlanMode: "确认方案",
  SlashCommand: "执行指令",
  Wrench: "调用外部工具", // codex 的 mcp_tool_call 映射过来的名字
};

/**
 * 报错人话化 —— 返回 `[人话, 该怎么办]`，认不出就返回 `null` 让调用方走通用引导。
 *
 * 以前不管什么错都硬贴一句「多半是没接驱动 / 没装」。那是**一句写死的猜测**：
 * 真因是余额用完时，这句话会把客户支去重装驱动，越搞越远。
 * 认得出就给准话，认不出就说「认不出」——不许拿一个猜测冒充诊断。
 */
/** 人话化的结果：`[是什么, 怎么办, 文案里 {占位符} 的取值]`。
 *
 * 第三项是后加的：带数字的那句必须是**模板 + 参数**，不能把数字拼进字符串再喂给 `t()` ——
 * 拼出来的串在词典里永远匹配不到，等于这句话对英文用户直接消失。而漏翻闸门也照不到它：
 * 它只认参数是字符串字面量的那种调用，拼出来的串对它是隐形的，所以会一路报绿。 */
export type Humanized = [string, string, Record<string, string | number>?];

export type BillingSource = "xiapan" | "official" | "other" | "unknown";

export function isQuotaErrorText(raw: string): boolean {
  const s = (raw || "").toLowerCase();
  return [
    "quota is not enough",
    "need quota",
    "credit balance",
    "insufficient_quota",
    "insufficient balance",
    "余额不足",
    "quota exceeded",
  ].some((k) => s.includes(k));
}

export function humanizeError(raw: string, account: boolean | BillingSource = false): Humanized | null {
  const s = (raw || "").toLowerCase();
  const has = (...keys: string[]) => keys.some((k) => s.includes(k));
  const billing: BillingSource = account === true ? "official" : account === false ? "unknown" : account;
  const ownAccount = billing === "official" || billing === "other";
  if (has("[upstream_timeout]") || /\b(?:http|api error)\s*:?\s*524\b/.test(s))
    return ["模型服务等待超时", "请先核对本轮结果和消费记录，确认哪些步骤还没完成，再决定是否继续。"];
  if (has("[upload_interrupted]"))
    return ["本轮连接中断", "请先核对已有文件和任务进度。若附件较大，可以按页或章节分开发送。"];
  if (has("[upload_too_large]"))
    return ["本轮请求过大", "请按页或章节拆分附件，已有记录仍可查看。"];
  if (has("[empty_stream]"))
    return ["上游未返回有效回复", "请先核对已有文件和执行进度，避免重复操作。"];
  if (has("input exceeds the context window", "context_length_exceeded", "prompt is too long",
    "context window exceeded", "maximum context length", "输入超过模型上下文上限", "request too large (max 32mb)"))
    return ["本轮输入超过上下文上限", "请缩短输入，按页或章节读取大文件。已有记录仍可查看。"];

  /* 「起都起不来」和「跑起来又挂了」是两件事，处置完全相反 —— 前者才该去重装/重配驱动。
   *
   * 这条以前不存在：spawn 失败的原文是**中文**「启动 claude 失败（是否已安装？）:
   * 系统找不到指定的文件。 (os error 2)」，一个英文关键词都不含（`os error 2` 不在
   * 旧词表的 `enoent` 里，中文 Windows 也不会打 `is not recognized`）→ 必落兜底，
   * 兜底又把人支去「去配驱动」。那一次恰好对，但理由是猜的。
   *
   * 判据只收「进程没起来」的原文，**不拿它当通用兜底** —— 真正的上游 5xx 被这句话支去
   * 重装，就是这个产品 2026-08-18 那次「老用户不能用了」的复刻。 */
  if (
    /启动\s*[a-zA-Z]+\s*失败/.test(raw) ||
    has("是否已安装", "os error 2", "os error 193", "os error 5", "系统找不到指定的文件", "不是有效的 win32 应用")
  )
    return [
      "这个 AI 起不来（装的时候没装完整，或者被系统拦了）",
      "点上方「去配驱动」一键修；修不好就去「装 AI」页重装一次，装完会自动验证。这条跟余额、网络都无关。",
    ];

  /* 🔴 「余额还有钱，却一条都发不出去」—— 必须排在 403 前面。
   *
   * 上游发请求前要**预扣**一笔（按模型价 × max_tokens 估的上限）。Claude Code 上下文大，
   * 单次预扣可能要 ¥0.36；余额剩 ¥0.34 就会被挡在门外，报的是 403：
   *
   *   403 token quota is not enough, token remain quota: ¥0.340274, need quota: ¥0.358240
   *
   * 它带着 403，所以会被下面那条 403 规则抢走，然后给出「换模型 / 渠道下架 / IP 被拦」——
   * 对这一种一条都不适用，客户换完模型照样发不出去。
   *
   * 这就是 2026-08-18「老用户不能用了」的真因：用久了余额烧到低位就撞这道门槛，
   * 而界面上明明还显示有钱。新用户余额高，永远碰不到 —— 所以看起来像「只有老用户坏了」。
   *
   * 把两个数字原样念给客户听，比任何解释都短。 */
  if (has("quota is not enough", "need quota")) {
    const remain = /remain quota[^0-9¥$]*[¥$]?\s*([0-9.]+)/i.exec(raw)?.[1];
    const need = /need quota[^0-9¥$]*[¥$]?\s*([0-9.]+)/i.exec(raw)?.[1];
    const what = "余额不够发起这一次请求（不是没钱，是不够垫这一次）";
    if (billing === "official" || billing === "other") {
      return [
        what,
        "这一轮走的是你自己的账号 / 第三方供应商，请前往对应服务商后台查看或补充额度；如果想改用内置虾盘云，可在「AI 设置」里一键切换。",
      ];
    }
    if (billing === "unknown") {
      return [
        what,
        "当前账户余额不够预扣本次请求，请先在「AI 设置」确认正在使用的供应商并补充额度，充完后重发这条消息即可。",
      ];
    }
    // 两句分开：取到数字就用带数字那句（最短的解释），取不到就退到通用句。
    // 不把数字拼进字符串 —— 拼出来的串在词典里匹配不到（见 Humanized 的注释）。
    return remain && need
      ? [
          what,
          "你的余额还剩 ¥{remain}，而这一次要预留 ¥{need}。发请求前上游要先按「最多可能用掉多少」冻结一笔，所以余额见底时会一条都发不出去。去「AI 设置 → 账号 · 充值」充值（支持 ¥1 起体验）；充完这条消息重发一次即可。",
          { remain: Number(remain).toFixed(2), need: Number(need).toFixed(2) },
        ]
      : [
          what,
          "发请求前上游要先按「最多可能用掉多少」冻结一笔，所以余额见底时会一条都发不出去。去「AI 设置 → 账号 · 充值」充值（支持 ¥1 起体验）；充完这条消息重发一次即可。",
        ];
  }

  if (has("credit balance", "insufficient_quota", "insufficient balance", "余额不足", "quota exceeded")) {
    if (billing === "official" || billing === "other") {
      return [
        "当前服务商账户余额用完了",
        "这一轮走的是你自己的账号 / 第三方供应商，请前往对应服务商后台补充额度；如果想改用内置虾盘云，可在「AI 设置」里一键切换。",
      ];
    }
    if (billing === "unknown") {
      return [
        "账户余额用完了",
        "请先在「AI 设置」确认正在使用的供应商并补充额度，充完后重发这条消息即可。",
      ];
    }
    return ["账户余额用完了", "去「AI 设置 → 账号 · 充值」充值（支持 ¥1 起体验），充完这条消息重发一次就行。"];
  }
  if (has("invalid api key", "invalid token", "authentication_error", "invalid_api_key", "unauthorized") || /\b401\b/.test(s)) {
    const title = "本次请求未通过身份验证";
    if (billing === "xiapan")
      return [title, "请在「AI 设置」刷新虾盘云余额。若能正常显示余额但对话仍失败，请将请求编号提供给技术支持，无需发送密钥。"];
    if (ownAccount)
      return [title, "请检查当前服务商的登录状态，或确认 API 地址和密钥属于同一家服务商。"];
    return [title, "请在「AI 设置」确认当前工具使用的服务商，再检查对应的登录状态或密钥。"];
  }
  /* 403 以前**无人认领** —— 掉进最后那句「多半是没装好/驱动没配对，点『去配驱动』」，
   * 而那正是上面注释明令禁止的写死猜测：客户会被支去重装一遍驱动，一无所获。
   * 2026-08-16 客户就是这么报上来的「u-chat 里几个 403」。
   *
   * 🔴 **403 和 401 不是一回事**：401 是「你是谁没对上」，
   * 403 是「你是谁没问题，但这次不许你用」—— 模型/渠道没权限、上游中转商欠费下架、
   * 地区或出口 IP 被拦、风控。重配驱动对这几种一样都治不了。
   *
   * 🔴 **而且必须先说清「这一轮记在谁账上」**：客户自己配过 Claude Code / Codex 时
   * 我们一个 env 都不注入（`providers.rs::delegation_env`，产品红线），那条 403 来自**他自己那家**，
   * 跟虾盘云无关。不讲这句，他只会认定是我们坏了 —— 我自己排查这条时也先怀疑了虾盘云，
   * 全量探完 17 个模型 + /v1/messages + /v1/responses 才发现那台机器压根没走我们这儿。 */
  if (has("403", "forbidden", "permission_error", "request not allowed", "无权"))
    return ownAccount
      ? [
          "上游回了 403：认得出你是谁，但这一次不让用",
          "**这一轮走的是你自己的账号**（你在「AI 设置」里给它配过官方登录 / 自己的 Key，我们不会覆盖），所以这条 403 来自那一家、不是虾盘云。先去那家看看账号状态：模型有没有权限、有没有欠费或被限地区（挂代理的话换个出口再试）。想改走虾盘云就去「AI 设置」切一下。",
        ]
      : [
          "上游回了 403：认得出你是谁，但这一次不让用",
          "常见三种：这个模型你的档位用不了、上游渠道临时下架、或者出口 IP 被拦。先在顶栏「换模型」换成 DeepSeek Flash 重发一次；换了还是 403 就用「技术支持」把下面这段原文发给我们（里面有 request id，我们能直接查到是哪条渠道）。",
        ];
  /* 🔴 5xx 以前**整类为空**（词表里只有 400/401/403/429）。上游 500/502/503/504/529 全都
   * 落到「我没认出」，兜底又把人支去重装驱动 —— 重装对上游故障一次都不管用。
   *
   * 客户 2026-11-02 报的「咋老跳出这个」就是这一类：一轮跑了 26 分钟、0 token、
   * 最后死在上游，界面却只给「我没认出」。
   *
   * 529 单列：它是 Anthropic 侧最常见的「过载」，重试基本就好，说得越具体越有用。 */
  if (has("529", "overloaded"))
    return [
      "上游服务器忙不过来（不是你操作的问题）",
      "等一两分钟重发一次就好。连着三次以上还这样，就在顶栏「换模型」换成 DeepSeek Flash，或者点「技术支持」把下面这段原文发给我们。",
    ];
  if (
    has("500", "502", "503", "504", "internal server error", "bad gateway", "service unavailable", "gateway timeout")
  )
    return [
      "上游服务器这次没接住（不是你操作的问题）",
      "隔一会儿重发一次就行，不用重装、也不用重配驱动。连着三四次都这样，就点「技术支持」把下面这段原文发给我们。",
    ];
  if (has("rate limit", "429", "too many requests"))
    return ["请求太频繁，被上游限流了", "等一两分钟再发。反复出现就换个模型试试。"];
  if (has("enotfound", "econnrefused", "etimedout", "connection error", "network", "getaddrinfo", "timed out"))
    return ["连不上服务器", "先看看这台电脑能不能上网；开了代理/VPN 的话先关掉再试。"];
  if (has("model not found", "does not exist", "unknown model", "no such model"))
    return ["这个模型现在用不了", "在顶栏「换模型」里换一个（推荐 DeepSeek Flash），或去「AI 设置」重配驱动。"];
  /* 外挂工具（MCP）连不上 —— 它的原文几乎必然含 `ENOENT` / `timed out` / `Connection closed`，
   * 会被下面「找不到这个程序」「连不上服务器」两条抢走，把客户支去重装 CLI 或关代理，
   * 而两件事都不是原因。实测（claude 2.1.237）三种原文：
   *   ENOENT: no such file or directory, posix_spawn '/…/mcp-server'
   *   MCP server "dbtool" connection timed out after 30000ms
   *   -32000: MCP error -32000: Connection closed
   * 判据必须排在它们**之前**。 */
  if (/\bmcp\b/i.test(raw))
    return [
      "有个外挂工具（MCP）没连上",
      "这不是网络问题、也不是没装好：是那个 MCP 服务自己没起来（找不到命令 / 启动超时 / 连上就断）。它配在你自己机器的 Claude 配置里，可以让技术支持帮你看；对话框里其它事照常能用。",
    ];
  if (has("command not found", "不是内部或外部命令", "enoent", "is not recognized"))
    return ["找不到这个程序", "多半是它没装好。去「装 AI」页重装一次，装完会自动验证。"];

  /* thinking-400（2026-09-07 定性，new-api#6939 / PR#6998 同类）：
   * 网关 Anthropic→DeepSeek 转换时剥掉 thinking signature / reasoning_content，续轮回放即 400；
   * 另一触发是中途换模型 + --resume 旧 sid（claude.rs 换模型自动断续接盖住后者）。
   * 共同点：错的是「上一轮的记录和当前通道没对上」，**不是没装好 —— 不许再把客户支去重装驱动**
   *（这就是之前几次"修完又回来"的原因：一直在修错的地方）。
   * 文案不写死「清空就好」（渠道漂移/历史改写类清了也可能再犯），留「技术支持」升级口。
   * 匹配口径收紧：裸 "thinking" 不认（MCP 名字里有它），必须带 400 或 passed back / reasoning_content。 */
  if (
    s.includes("passed back") ||
    s.includes("reasoning_content") ||
    (s.includes("thinking") && s.includes("400"))
  )
    return [
      "上一轮的思考记录和当前通道没对上",
      "不用重装，这个跟驱动没关系。先点输入框旁边的「清空对话」，再把刚才那句话重发一次；如果刚换过模型，换回去能接上文。还出现就用「技术支持」把下面这段原文发给我们。",
    ];
  /* 只剩「<agent> 退出码 N」这一句 —— 说明原始报错压根没采到（stdout 的 result 是空的，
   * stderr 也被吞了）。这条以前 100% 落兜底，而兜底把客户支去重装驱动。
   *
   * 现在明说「原因没拿到」，并给一条真有出路的动作 —— 退出码和日志就在「技术支持」包里，
   * 单靠客户在键盘前点来点去是查不出来的。 */
  if (/退出码\s*-?\d+\s*$/i.test(raw.trim()))
    return [
      "这一轮跑挂了，但报错原文没拿到",
      "先重发一次（常见是上游一时没接住，重发就好）；还挂就点「技术支持」把下面这段发给我们 —— 带着退出码，我们能直接查到是哪一段断的。",
    ];
  return null;
}

// 工具图标
function toolIcon(name: string) {
  if (name === "Edit" || name === "Write" || name === "NotebookEdit") return FileEdit;
  if (name === "Bash") return TermIcon;
  if (name === "Read" || name === "Glob" || name === "Grep") return Eye;
  if (name === "WebFetch" || name === "WebSearch") return Globe;
  return Wrench;
}

export function ChatPanel({
  taskId,
  cwd,
  active,
  onGoManage,
  onRecharge,
  agent = "claude",
  system,
  onRunInTerminal,
  onStatus,
  onFirstPrompt,
  brainSlot,
  composerFooter,
  modelPicker,
  onPreview,
  onSwitchToLight,
  onBusyChange,
  isClosing,
}: {
  taskId: string;
  cwd: string;
  active: boolean;
  onGoManage?: () => void;
  /** 余额不足报错气泡里的直达充值按钮回调 */
  onRecharge?: () => void;
  /** 没装 Claude Code 时允许小白一键切到内置轻助手，充完值马上就能聊 */
  onSwitchToLight?: () => void;
  /** 通知宿主当前面板是否处于流式回复或识图忙碌态，避免被 LRU 淘汰或在回复中被归档截断 */
  onBusyChange?: (busy: boolean) => void;
  /** 宿主会话是否已进入归档关闭栅栏（返回 true 时拦下新发送） */
  isClosing?: () => boolean;
  /** 对话大脑 CLI：claude（agent/claude.rs）或 codex（agent/codex.rs）。命令走 `${agent}_send` 等。 */
  agent?: "claude" | "codex";
  /** 系统提示：claude 走 --append-system-prompt，codex 首轮 prepend。（原给专家 persona 用，专家 2026-10-04 删除后暂无调用方传入。） */
  system?: string;
  /** 会话显示名（用户自定义/工具名）—— 空态标题用它，别再写死「和 Claude Code 对话」。 */
  title?: string;
  /** 「看命令」的「在终端跑」：把命令贴进宿主的终端面板（**不回车**，让用户自己确认再跑）。
   *  不传则只显示「复制」—— 组件仍自包含可用（宪法：模块只靠 props 通信）。 */
  onRunInTerminal?: (cmd: string) => void;
  /** 这一轮跑起来了 / 跑完了 / 跑挂了 —— 交给宿主去染左侧列表那个小圆点。
   *  组件自己不认识 store（宪法：模块只靠 props 通信），不传也照常能用。 */
  onStatus?: (s: "running" | "idle" | "error") => void;
  onFirstPrompt?: (text: string) => void;
  /** 宿主建好的「大脑 + 模型」合并选择器。不传则退回本地的模型下拉。 */
  brainSlot?: ReactNode;
  /** 输入框正下方那条轻行（工作文件夹）—— 由宿主建好传进来，两个分支一份实现。 */
  composerFooter?: ReactNode;
  /** 模型覆盖，收在 `+` 里（19 项，放不进工具条）。 */
  modelPicker?: { value: string; allowFollow: boolean; list: { id: string; label: string }[]; onChange: (m: string) => void };
  /* `onOpenWith` / `workspace` 已删（2026-08-18）：「在这个文件夹里打开」那组从 `+` 里去掉了
     —— 右侧文件预览面板本来就有这个功能，同一个动作两个入口，改一个漏一个。 */
  /* 专家下拉（`experts` / `onFindExpert` / `onSummonExpert`）已全部删除（2026-10-04 专家墙下线）。 */
  /** 把一个产出文件送进宿主的右侧预览（网页/图片/视频）。
   *  本组件不拥有预览面板（那是 Chat 的），所以只发路径不自己渲染。不传则不显示预览按钮 ——
   *  **宁可没这个按钮，也不给一个点了没反应的**。 */
  onPreview?: (path: string) => void;
}) {
  const { t, lang } = useI18n();
  /** 矮屏（1366×768 客户区 ~688px）：这一栏的固定占用（顶部留白 + 空态留白 + 起手词 + 输入框）
   *  加起来能吃掉一半高度，客户看到的就是「一边要滚一边大片空白」。见 lib/useViewport.ts。 */
  const { short } = useViewport();
  /** 这个面板驱动的是哪个大脑 —— 一切对客户说话的地方都用它，别再写死「Claude」
   *  （codex 引擎下显示「Claude 正在干活」是明确的错话，小白会照着它去排错 Claude）。 */
  const agentName = agent === "codex" ? "Codex" : "Claude";
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const { items, setItems, currentItems, state: historyState, dirty, retryLoad,
    persist, saveFailed, sendBlocked, setSendBlocked } = usePanelHistory(taskId, agent, busy);
  const ready = historyState === "ready";
  // 单条移除（报错/无用消息可单独关，不必清空整段——治「报错只能靠刷新/清空消除」）
  const removeItem = useCallback((i: number) => setItems((prev) => prev.filter((_, j) => j !== i)), []);
  const [input, setInput] = useState(() => getSessionUiState(taskId).panelDraft ?? "");
  useEffect(() => {
    patchSessionUiState(taskId, { panelDraft: input });
  }, [taskId, input]);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // 模型覆盖（空 = 跟着驱动配置走）。按大脑各记各的：claude 和 codex 认的模型名根本不是一套。
  /** 本会话累计 token 用量。客户原话「10 元很快就用完了」——他缺的不是省钱手段，
   *  是**看得见自己用到哪儿了**；以前拿写死的价表折算成 ¥，跟真实账单对不上，
   *  改成直接报 token（CLI usage 事件的原始数字，无需换算，不会漂）。 */
  const [spentTok, setSpentTok] = useState(0);
  // Claude 侧下拉的模型清单：内嵌目录 + 线上更新版（见 useXiapanModels）。
  const { groups: xiapanGroups } = useXiapanModels();
  const [model, setModel] = useState(() => {
    try {
      return localStorage.getItem(MODEL_KEY + agent) ?? "";
    } catch {
      return "";
    }
  });
  const pickModel = useCallback(
    (m: string) => {
      setModel(m);
      try {
        localStorage.setItem(MODEL_KEY + agent, m);
      } catch {
        /* 隐私模式/配额满：不持久化也照常能用 */
      }
    },
    [agent],
  );

  /* ── Codex 的模型清单必须跟着**当前供应商**走（2026-08-11，客户机 pc-*** 实锤）────────
   *
   * `CODEX_MODELS` 里那两个名字（`deepseek-v4-flash-codex` / `gpt-5.3-codex`）**只有虾盘云认**：
   * 前者是服务端专门建的 type=1 直连渠道。DeepSeek 官方只认裸名，给它 `-codex` 后缀直接 400：
   *   "The supported API model names are deepseek-v4-pro or deepseek-v4-flash,
   *    but you passed deepseek-v4-flash-codex."
   *
   * 🔴 而这个选择是**按大脑存 localStorage 的，跟供应商无关** —— 客户在虾盘云时选过一次
   * （标签还写着「（默认）」，很招手），之后把 Codex 切到 DeepSeek 官方，这条陈旧覆盖留了下来。
   * 它以 `-m` 传下去，**盖过 config.toml 里我们写对的那个模型**，于是每轮都 400。
   * 界面上更坑：下拉显示的是「DeepSeek V4 Flash · 最快最省」，看着完全正确。
   *
   * 所以：不是虾盘云就不提供这份清单（我们没有别家可用模型的实测背书，宁可不给也不瞎给），
   * 并把对不上的历史选择清掉，回落「跟随驱动设置」= 不传 `-m` = 用 U-King 写进配置的那个。 */
  const [codexProvider, setCodexProvider] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (agent !== "codex") return;
    let alive = true;
    invoke<{ codex_provider?: string | null }>("get_driver_status")
      .then((d) => alive && setCodexProvider(d?.codex_provider ?? null))
      .catch(() => alive && setCodexProvider(null));
    return () => {
      alive = false;
    };
  }, [agent]);
  const codexModels = useMemo(
    () => (codexProvider === "xiapan" ? CODEX_MODELS : []),
    [codexProvider],
  );
  useEffect(() => {
    // undefined = 还没问出来，别在这个空档里把用户的选择清掉
    if (agent !== "codex" || codexProvider === undefined) return;
    if (model && !codexModels.some((m) => m.id === model)) {
      setModel("");
      try {
        localStorage.removeItem(MODEL_KEY + agent);
      } catch {
        /* 同上，清不掉也不影响这一轮已经回落 */
      }
    }
  }, [agent, codexProvider, codexModels, model]);
  // 拖文件/文件夹进对话 = 把真实路径贴进输入框（含空格自动加引号），跟内嵌终端一个套路。
  // dragDropEnabled:true 下 HTML5 拖放整体失效，必须走 Tauri 原生事件（useDropZone）。
  // 图片不是只记路径：拖入当场复制成暂存副本（见 PendingImages.tsx），不然临时文件被系统清掉后这一轮就发不出去。
  const { images: pendingImages, addImages, remove: removeImage, take: takeImages, restore: restoreImages } = usePendingImages({
    setInput,
    onStageError: (name, e) =>
      setItems((prev) => [...prev, { kind: "text", role: "assistant", text: t("⚠️ 图片「{name}」没能附上：{e}", { name, e }) }]),
  });
  const insertPaths = useCallback((paths: string[]) => {
    const images = paths.filter(isImageFile);
    const ordinary = paths.filter((p) => !isImageFile(p));
    if (ordinary.length) setInput((v) => [v.trimEnd(), pathsToText(ordinary).trimEnd()].filter(Boolean).join(" ") + " ");
    if (images.length) void addImages(images);
    setTimeout(() => inputRef.current?.focus(), 0);
  }, [addImages]);
  const { ref: dropRef, over: dragOver } = useDropZone<HTMLDivElement>(insertPaths);
  // 粘贴图片：跟拖入同一条 attach 路（落盘副本 → pendingImages → 识图）。
  // 以前这里没挂，工作台里用 Claude Code / Codex 的会话粘图毫无反应；判据在两个对话面共用的 hook 里。
  const handleComposerPaste = usePasteImages({
    insertPaths,
    onError: (e) => setItems((prev) => [...prev, { kind: "text", role: "assistant", text: t("粘贴图片失败: {e}", { e }) }]),
  });

  const [describing, setDescribing] = useState(false);
  const describingCountRef = useRef(0);
  /**
   * 同步占槽。`busy` 是 state：同一帧里两次调用都读到 false，跨过 await 的那次更是铁定陈旧
   * —— 识图 `await describeImages(...)` 期间 `busy` 一直是 false，第二次发送会照常放行，
   * 等识图回来再各起一轮 `${agent}_send`，后端槽位拒掉其中一条，`catch` 里把还在流式回复的
   * 那一轮的 `busy` 抹成 false，LRU 就把它当空闲放去归档了。
   * 宿主那条路径（`Chat.tsx` 的 `submitTurn`）早就有 `inFlightRef`，这里当初漏了。
   */
  const inFlightRef = useRef(false);
  const onBusyChangeRef = useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  const isClosingRef = useRef(isClosing);
  isClosingRef.current = isClosing;
  useEffect(() => {
    onBusyChangeRef.current?.(busy || describing || preparing || dirty || pendingImages.length > 0);
  }, [busy, describing, preparing, dirty, pendingImages.length]);
  useEffect(() => () => {
    onBusyChangeRef.current?.(false);
  }, []);
  const [missing, setMissing] = useState(false);
  const stopping = useRef(false);
  const activeTurn = useRef<string | null>(null);
  // 「看命令」：只留最近一轮（不落 localStorage —— 重启后那条命令的 --resume 会话早失效，
  // 摆一条跑不通的命令比不摆更坏）。首轮发送前不显示，因为确实还没有命令可摆。
  const [cmd, setCmd] = useState<CmdInfo | null>(null);
  /** 瞬时状态提示（网络重连等）。一轮结束就清 —— 它不是对话内容，不进 items。 */
  const [notice, setNotice] = useState<string | null>(null);
  /* 「终端在哪」的一次性引导（2026-11-02 会审建议第 2 条）。
   *
   * 客户原话：「终端藏的很深，很多人不会用」。真问题不是**没有入口**（顶栏就有），而是
   * 新人不知道「什么时候需要它」—— 所以只在**空对话**露一次、点过就永久收起。
   * 记在 localStorage 而不是后端：这是一次 UI 提示，不该为它多一次 IPC 和后端状态；
   * 存储不可用（隐私模式）就当已经看过 —— 提示不显示不会坏，抛异常才会。 */
  const [showTermHint, setShowTermHint] = useState(false);
  useEffect(() => {
    try {
      if (!localStorage.getItem("uking.termHintSeen")) setShowTermHint(true);
    } catch {
      /* 存储不可用：不显示引导，不当故障 */
    }
  }, []);
  const markTermHintSeen = useCallback(() => {
    setShowTermHint(false);
    try {
      localStorage.setItem("uking.termHintSeen", "1");
    } catch {
      /* 同上 */
    }
  }, []);
  /* ---- 「它还活着没」------------------------------------------------------
   * 这一轮从什么时候开始跑、最后一次收到事件是什么时候。**以前这两个数字一个都没有**：
   * 界面上只有一个转圈，客户没有任何依据判断「还在跑」和「已经死了」——
   * pc-*** 的客户就这么盯着转圈等了 25 分钟。
   * 用 ref 不用 state：每收一个流式片段就 setState 会把整条消息流重渲一遍。
   * ------------------------------------------------------------------------ */
  const startedAt = useRef(0);
  const lastBeatAt = useRef(0);
  // 沿用回执记录的阶段，流式片段不单独触发渲染。
  const stage = useRef<Stage>("startup");
  const activeTools = useRef(new Map<string, string>());
  const [tick, setTick] = useState(0); // 每秒 +1，只为让下面那行时长重渲
  useEffect(() => {
    if (!busy) return;
    const id = window.setInterval(() => setTick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [busy]);
  const elapsed = busy && startedAt.current ? Math.floor((Date.now() - startedAt.current) / 1000) : 0;
  const idle = busy && lastBeatAt.current ? Math.floor((Date.now() - lastBeatAt.current) / 1000) : 0;
  void tick; // tick 只用来触发重渲，值本身不参与计算（时长一律现算，切后台回来也准）
  const scrollRef = useRef<HTMLDivElement>(null);
  /** 上一段流式 delta 属于正文还是思考块（null = 当前没有在流）。 */
  const streamMode = useRef<StreamMode>(null);
  /** 待合并的流式 delta：同帧内的多个 text/thinking 片段攒到一次 setItems 里刷。
   *  任何非 delta 事件（工具/用量/结束/提示…）到达前先 flush，保证顺序与事件计数。 */
  const pendingDeltas = useRef<{ events: number; stage: Stage; segments: { kind: "text" | "thinking"; append: boolean; text: string }[] } | null>(null);
  const flushTimer = useRef<number | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  // 本轮后端事件上报的实际计费归属（由后端在 spawn 前计算并随 command / done 事件下发，
  // 彻底与界面上的 driver 状态快照解耦，避免未写驱动配置漏掉充值或运行中刷新串轮）。
  const turnBillingRef = useRef<BillingSource>("unknown");

  // 只检查本引擎是否缺失。探测失败不是缺失，账号归属由本轮实际计费事件确定。
  const readyReqIdRef = useRef(0);
  const checkReady = useCallback(async () => {
    const reqId = ++readyReqIdRef.current;
    const detect = await invoke<Record<string, { found?: boolean }>>("detect_stack").catch(() => null);
    if (reqId === readyReqIdRef.current) setMissing(detect?.[agent]?.found === false);
  }, [agent]);
  useEffect(() => {
    if (!active) return;
    void checkReady();
    const onRefresh = () => { void checkReady(); };
    window.addEventListener("uking:stack-updated", onRefresh);
    window.addEventListener("focus", onRefresh);
    return () => {
      window.removeEventListener("uking:stack-updated", onRefresh);
      window.removeEventListener("focus", onRefresh);
    };
  }, [active, checkReady]);

  const scrollToEnd = useCallback(() => {
    requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
  }, []);

  /** 把攒着的流式片段合并成一次 setItems：先按原始事件数补 recordEvent（回执核对
   *  的 received 必须和收到的事件数一致），再按到达顺序拼接正文/思考段。 */
  const flushPendingDeltas = useCallback(() => {
    if (flushTimer.current !== null) {
      window.clearTimeout(flushTimer.current);
      flushTimer.current = null;
    }
    const p = pendingDeltas.current;
    if (!p || p.events === 0) return;
    pendingDeltas.current = null;
    setItems((prev) => {
      const next = recordEvent(prev, p.stage, p.events);
      return applyDeltaBatch({ items: next, stream: streamMode.current }, p.segments).items;
    });
    scrollToEnd();
  }, [scrollToEnd]);

  // 隐藏时（面板被宿主 display:none 保活）放慢合并节奏，可见时立刻补刷。
  useEffect(() => {
    if (active) flushPendingDeltas();
  }, [active, flushPendingDeltas]);
  // 切任务或卸载：丢掉旧任务的待刷片段，别把上一轮的尾巴贴进新会话。
  useEffect(() => {
    if (flushTimer.current !== null) {
      window.clearTimeout(flushTimer.current);
      flushTimer.current = null;
    }
    pendingDeltas.current = null;
    streamMode.current = null;
  }, [taskId]);
  useEffect(() => () => {
    if (flushTimer.current !== null) window.clearTimeout(flushTimer.current);
    flushTimer.current = null;
  }, []);

  const recovery = useMemo(() => busy ? undefined : latestGap(items), [busy, items]);
  const freshContext = agent === "claude" && recovery?.contextFull === true && !recovery.uncertain;
  function draftHandoff() {
    if (!freshContext || inFlightRef.current || describingCountRef.current || isClosingRef.current?.()) return;
    // Only a short, visible reply can be quoted. Never include tools, attachments or error details.
    const history = currentItems.current;
    let excerpt = "";
    for (let i = lastUser(history) - 1; i >= 0; i--) {
      const row = history[i];
      if (row.kind !== "text" || row.role !== "assistant" || row.detail || !row.text.trim() ||
          row.text.length > 1200 || /(```|data:|[A-Za-z0-9+/=]{80})/.test(row.text)) continue;
      excerpt = Array.from(row.text.trim()).slice(0, 320).join("");
      break;
    }
    const draft = [
      t("请先核对任务进度，只指出待确认事项，不执行操作。"),
      excerpt && t("上一轮回复节选（仅供核对）") + "\n" + JSON.stringify(excerpt),
      t("待补充的目标和文件范围"),
    ].filter(Boolean).join("\n\n");
    setInput(old => old || draft);
    inputRef.current?.focus();
  }
  const showSpent = useMemo(() => spentTok > 0 && items.filter((it) => it.kind === "usage").length >= 2, [items, spentTok]);
  const tail = useMemo(() => recovery ? items.slice(lastUser(items) + 1) : [], [items, recovery]);
  const reviewFiles = useMemo(() => recovery && <ReviewFiles onPreview={onPreview} cwd={cwd}
    tools={tail.flatMap(it => {
      if (it.kind !== "tool" || !it.done || it.isError || it.unconfirmed) return [];
      const input = it.input as { path?: unknown; file_path?: unknown } | undefined;
      return [{ name: it.name, path: input?.file_path ?? input?.path, output: it.output }];
    })} />, [tail, recovery, cwd, onPreview]);
  const restore = useCallback(async (gap: TurnGap, end: TurnEnd) => {
    if (inFlightRef.current || isClosingRef.current?.() || !gap.turnId) return;
    const replay = await readTurnJournal(agent, taskId, gap.turnId);
    const prev = currentItems.current;
    if (inFlightRef.current || isClosingRef.current?.() || latestGap(prev) !== gap) return;
    const expected = end.expected;
    const status = end.status === "unconfirmed" ? "ok" : end.status;
    let items = prev;
    let result = end;
    let restoredStage = gap.stage ?? "startup";
    // 回执与日志冲突时保留原文。轮转后的日志不能单独证明整轮完整。
    if (replay?.done && replay.done.status !== status) {
      result = { kind: "done", status: "unconfirmed", uncertain: true, expected };
    } else if (replay?.done && replay.events.length && validCount(expected) && replay.events.length === expected
      && expected >= (gap.received ?? 0)) {
      const projected = replayTurnItems(prev, replay.events);
      const tail = projected.slice(lastUser(projected) + 1);
      const openTools = tail.some(it => it.kind === "tool" && !it.done);
      const hasOut = tail.some(it => it.kind === "tool" || (it.kind === "text" && !!it.text.trim()));
      if (status !== "ok") {
        const tools = new Map<string, string>();
        for (const ev of replay.events) restoredStage = advanceStage(restoredStage, tools, ev);
        items = projected;
        result = { ...end, ...replay.done, received: expected, uncertain: false };
      } else if (!openTools && (hasOut || end.finalText)) {
        items = projected;
        result = { ...replay.done, finalText: end.finalText };
      }
    }
    setItems(current => current === prev
      ? completePanelTurn(items, turnGap(result, restoredStage), result.finalText) : current);
    return result.status === "ok";
  }, [agent, taskId, currentItems]);
  useEffect(() => {
    if (active && recovery) scrollToEnd();
  }, [active, recovery, scrollToEnd]);

  // 把一个后端事件并进消息流
  const applyEvent = useCallback(
    (ev: any) => {
      const kind = ev?.kind as string;
      lastBeatAt.current = Date.now(); // 收到任何事件都算「那头还活着」
      // 流式正文/思考 delta 先攒批；其余任何事件都是屏障，先把攒着的片段刷进消息流，
      // 保证「正文→工具」顺序与 received 事件计数不丢。
      const isDelta = (kind === "text" || kind === "thinking") && typeof ev?.text === "string" && ev.text.length > 0;
      if (!isDelta) flushPendingDeltas();
      stage.current = advanceStage(stage.current, activeTools.current, ev);
      const currentStage = stage.current;
      const streamBefore = streamMode.current;
      if (isDelta) {
        const append = streamBefore === kind;
        streamMode.current = kind as "text" | "thinking";
        const p = pendingDeltas.current ?? (pendingDeltas.current = { events: 0, stage: currentStage, segments: [] });
        p.events += 1;
        const lastSeg = p.segments[p.segments.length - 1];
        if (lastSeg && lastSeg.kind === kind) lastSeg.text += ev.text;
        else p.segments.push({ kind: kind as "text" | "thinking", append, text: ev.text });
      } else {
        streamMode.current = reduceStreamMode(streamBefore, ev);
      }
      const evBilling: BillingSource | null =
        ev?.billing === "xiapan" || ev?.billing === "official" || ev?.billing === "other" || ev?.billing === "unknown"
          ? ev.billing
          : null;
      if (evBilling) {
        turnBillingRef.current = evBilling;
      }
      // 「看命令」事件不进消息流（它描述的是这一轮怎么跑的，不是对话内容）
      if (kind === "command") {
        streamMode.current = null;
        setItems(prev => recordEvent(prev, currentStage));
        setCmd({ display: ev.display ?? "", teach: ev.teach ?? "", program: ev.program ?? agent, prompt_inlined: !!ev.prompt_inlined });
        return;
      }
      // 瞬时状态（网络重连）——同样不进消息流，只更新那一行提示
      if (kind === "notice") {
        setItems(prev => recordEvent(prev, currentStage));
        if (stopping.current) return;
        setNotice(ev.compact === "begin" ? t("正在压缩对话历史…")
          : ev.compact === "end" ? t("历史已压缩，正在等待回复…") : ev.text ?? "");
        return;
      }
      if (!stopping.current && (isDelta || kind === "text_done" || kind === "thinking_done" || kind === "tool_start" || kind === "tool_end")) setNotice(null);
      if (isDelta) {
        // 攒批：50ms 刷一次（隐藏面板 300ms）；心跳与阶段已在上面逐条记过。
        if (flushTimer.current === null) {
          flushTimer.current = window.setTimeout(() => {
            flushTimer.current = null;
            flushPendingDeltas();
          }, activeRef.current ? 50 : 300);
        }
        return;
      }
      if (kind === "text_done" || kind === "thinking_done" || kind === "tool_start" || kind === "tool_input" || kind === "tool_end") {
        setItems(prev => reducePanelEvent({ items: recordEvent(prev, currentStage), stream: streamBefore }, ev).items);
      } else if (kind === "usage") {
        const inTok = ev.input_tokens ?? 0, outTok = ev.output_tokens ?? 0;
        const cr = ev.cache_read_input_tokens ?? ev.cache_read_tokens ?? 0;
        const cw = ev.cache_creation_input_tokens ?? ev.cache_write_tokens ?? 0;
        setSpentTok((v) => v + inTok + outTok + cr + cw);
        setItems(prev => reducePanelEvent({ items: recordEvent(prev, currentStage), stream: streamBefore }, ev).items);
      } else if (kind === "done") {
        const gap = turnGap(ev, stage.current);
        setItems((prev) => completePanelTurn(prev, gap, ev.finalText));
        streamMode.current = null;
        inFlightRef.current = false;
        stopping.current = false;
        activeTurn.current = null;
        setBusy(false);
        setNotice(null);
        onStatus?.(gap && gap.status !== "interrupted" ? "error" : "idle");
        // 出错收尾：把失败原因显式贴出来（不再默默卡住），并触发一次体检刷新引导横幅。
        // **认得出就给准话，认不出就承认认不出** —— 以前不管什么错都硬贴「多半是没接驱动/没装」，
        // 那是一句写死的猜测：真因是余额用完时，这句话会把客户支去重装驱动，越搞越远。
        if (ev.status === "error") {
          const raw = (ev.message && String(ev.message).trim()) || t("{agent} 退出码 {code}", { agent, code: ev.code ?? "?" });
          // 优先使用本轮后端事件携带的真实计费归属，彻底避免界面 driver 快照过期或串轮。
          const billing: BillingSource = evBilling ?? turnBillingRef.current;
          const known = humanizeError(ev.context_full === true ? "context_length_exceeded" : raw, billing);
          // 🔴 后端确认「本机配置把上下文上限写死成很小的值」时，**别再说「聊太长了」**：
          // 那种情况开新会话照样撞墙（2026-11-23 客户实拍：一句「你好」必挂）。
          // 结构化诊断只读配置文件，改不改由人决定 —— 这里只把「在哪个文件的哪个键」说清楚。
          const ctxHint = ev.hint && ev.hint.kind === "context_limit" ? ev.hint : null;
          // 原始报错收进默认折叠的「查看技术详情」，主气泡只展示人话说明，避免英文堆栈吓到小白。
          // 截断留尾 —— 报错的关键信息通常在最后几行。
          const detailText = raw.length > 600 ? "…" + raw.slice(-600) : raw;
          // 只有明确走内置虾盘云钱包且报错明确为余额不足时，才放直达内置钱包的充值按钮。
          const needRecharge = billing === "xiapan" && isQuotaErrorText(raw);
          const text = ctxHint
            ? t(
                "⚠️ 检测到这台机器的 Claude 配置里有一个很小的上下文上限（`{file}` 的 `{key}` = {value}）—— 这很可能就是这次被拒的原因：这个值连一句「你好」都装不下，新会话也很可能在发出请求前就被拒。\n\n如果你没主动设过它：先备份这个文件，再把这一项删掉（或改回 200000），然后把这句重发一次 —— 不用重装。\n\n如果这段对话本来就确实很长，也可能是它自己超了：那种情况开新会话是安全的（界面上之前的聊天记录会清掉，需要的话先另存）。",
                { value: String(ctxHint.value), file: String(ctxHint.file), key: String(ctxHint.key) },
              )
            : known
              ? t("⚠️ {what}\n\n**怎么办**：{how}", { what: t(known[0]), how: t(known[1], known[2]) })
              : t("⚠️ {agent} 这一轮没跑成，但**不是没装好，也不用重装**。\n\n可以按顺序试：\n1. 隔一会儿重发一次 —— 多半是上游一时没接住；\n2. 还不行就在顶栏「换模型」换成 DeepSeek Flash 再发；\n3. 都不行就点上方「技术支持」，展开下方「查看技术详情」把原文发给我们。", { agent });
          setItems((prev) => [...prev, { kind: "text", role: "assistant", text, detail: detailText, needRecharge }]);
          void checkReady();
        }
      } else {
        setItems(prev => recordEvent(prev, currentStage));
      }
      scrollToEnd();
    },
    [scrollToEnd, flushPendingDeltas, checkReady, t, agent, onStatus],
  );

  /** Channel 丢了中间事件时由 invokeTurn 调用：丢掉未刷的流式缓冲，按权威日志
   *  整轮重放最后一条用户消息之后的投影（含命令条与计费归属），后续事件照常增量追加。 */
  const replaceTurnEvents = useCallback((events: any[]) => {
    if (flushTimer.current !== null) {
      window.clearTimeout(flushTimer.current);
      flushTimer.current = null;
    }
    pendingDeltas.current = null;
    let stream: StreamMode = null;
    let cmdEv: any = null;
    activeTools.current.clear();
    stage.current = "startup";
    for (const ev of events) {
      stage.current = advanceStage(stage.current, activeTools.current, ev);
      const kind = ev?.kind;
      if (ev?.billing === "xiapan" || ev?.billing === "official" || ev?.billing === "other" || ev?.billing === "unknown") {
        turnBillingRef.current = ev.billing;
      }
      if (kind === "command") { cmdEv = ev; stream = null; continue; }
      if (kind === "session") { stream = null; continue; }
      if (kind === "notice") continue;
      if ((kind === "text" || kind === "thinking") && typeof ev.text === "string" && ev.text.length > 0) {
        stream = kind;
        continue;
      }
      stream = reduceStreamMode(stream, ev);
    }
    streamMode.current = stream;
    if (cmdEv) setCmd({ display: cmdEv.display ?? "", teach: cmdEv.teach ?? "", program: cmdEv.program ?? agent, prompt_inlined: !!cmdEv.prompt_inlined });
    setItems(prev => replayTurnItems(prev, events));
    scrollToEnd();
  }, [agent, scrollToEnd]);

  /**
   * 真正发一轮。**从 `send` 里抽出来的**，为的是让「不是用户敲进输入框」的那一轮也能走同一条路——
   * 护照交接就是这种：会话是被一张任务护照点名建出来的，进来第一轮由机器发。
   * 抽出来而不是复制一份：复制的那份迟早跟这份漂开，而漂开的那次正好是出事那次。
   */
  const runTurn = useCallback(async (text: string, titleText?: string) => {
    if (!ready || !text || inFlightRef.current || describingCountRef.current > 0 || isClosingRef.current?.()) return false;
    const gap = pendingTurn();
    const turnId = gap.turnId;
    // 必须在 CLI 开始操作之前写入可核对的轮次。无法写入时保留旧存档和草稿。
    const prior = latestGap(currentItems.current);
    const detach = agent === "claude" && prior?.contextFull === true && !prior.uncertain;
    const history: Item[] = [...currentItems.current, { kind: "text", role: "user", text, gap }];
    inFlightRef.current = true;
    onBusyChangeRef.current?.(true);
    setPreparing(true);
    const saved = await persist(history);
    setPreparing(false);
    if (!saved) {
      inFlightRef.current = false;
      setSendBlocked(true);
      return false;
    }
    setSendBlocked(false);
    if (titleText && lastUser(history) === 0) onFirstPrompt?.(titleText);
    activeTurn.current = turnId;
    turnBillingRef.current = "unknown";
    onBusyChangeRef.current?.(true);
    currentItems.current = history;
    setItems(history);
    setBusy(true);
    onStatus?.("running");
    startedAt.current = Date.now();
    lastBeatAt.current = Date.now();
    // 阶段跟着这一轮重置：不重置的话，上一轮停在「工具执行」，新一轮刚卡住就会报上一轮的工具名
    stage.current = "startup";
    activeTools.current.clear();
    streamMode.current = null;
    if (flushTimer.current !== null) {
      window.clearTimeout(flushTimer.current);
      flushTimer.current = null;
    }
    pendingDeltas.current = null;
    setCmd(null);
    scrollToEnd();
    const sendModel = modelPicker ? modelPicker.value : model;
    await invokeTurn(`${agent}_send`, { taskId, turnId, prompt: text, cwd, model: sendModel || null, system: system ?? null,
      ...(detach ? { freshContext: true } : {}) }, applyEvent, replaceTurnEvents);
    return true;
  }, [taskId, cwd, applyEvent, replaceTurnEvents, scrollToEnd, agent, system, model, modelPicker, onStatus, persist, ready, onFirstPrompt]);

  const send = useCallback(async () => {
    if (!ready || isClosingRef.current?.()) return;
    const text = input.trim();
    // 识图那段是 await，`busy` 在这期间仍是 false —— 必须用同步计数挡，否则第二次发送
    // 会和识图回来后的 `runTurn` 各起一轮，后端拒掉一条并抹掉还在流式那一轮的 busy。
    if (!text || inFlightRef.current || describingCountRef.current > 0) return;
    const images = takeImages();
    setInput("");
    let prepared = text;
    if (images.length) {
      describingCountRef.current += 1;
      setDescribing(true);
      onBusyChangeRef.current?.(true);
      try {
        const described = await describeImages(images.map((i) => i.path), text);
        // 🔴 **原生多模态优先**（2026-11-02，老板口径：360 软件管家装的必须是全功能原版）。
        // 以前只把图片转成一段文字再喂模型 —— 那是把它自带的多模态降级成了"我们替它看图"。
        // 现在把**真实路径**一并交过去（Claude Code 的 Read 工具能直接读图片文件，
        // 自己裁切、自己看细节，比我们转述准得多）。
        // 文字描述仍然保留在后面：模型不收图时（deepseek 这类纯文本模型）那份描述就是兜底，
        // 两样都给，谁有用谁生效。
        const paths = images.map((i) => `- ${i.path}`).join("\n");
        prepared += `\n\n【附件图片的真实路径】\n${paths}\n（如果你是能读图的模型：请直接用 Read 工具打开这些文件看原图，比我下面转述的文字准。）\n\n${described}`;
      } catch (e) {
        const say = (msg: string) => setItems((prev) => [...prev, { kind: "text", role: "assistant", text: msg }]);
        if (e instanceof ImageDescribeError && e.code === "image_missing") {
          // 这张图已经没了：把它从附件和文字里摘掉再放回其余内容，不然用户只会对着同一张坏图一遍遍失败。
          restoreImages(text, images, e.image);
          say(t("⚠️ 图片「{name}」已经不在原来的位置了（被移走或删除），已从附件里去掉。重新拖入这张图再发送就行。", { name: fileLabel(e.image) }));
        } else {
          restoreImages(text, images);
          say(t("⚠️ 图片识别失败：{e}。图片没有交给当前对话模型。", { e: visionErrorText(e) }));
        }
        return;
      } finally {
        describingCountRef.current = Math.max(0, describingCountRef.current - 1);
        if (describingCountRef.current === 0) setDescribing(false);
      }
    }
    if (!await runTurn(prepared, text)) restoreImages(text, images);
  }, [input, ready, runTurn, takeImages, restoreImages, t]);

  const interrupt = useCallback(() => {
    if (!inFlightRef.current || stopping.current) return;
    stopping.current = true;
    setNotice(t("仍在等待上一轮收尾，请稍候…"));
    const turnId = activeTurn.current;
    void invoke(`${agent}_interrupt`, { taskId, turnId }).catch(() => {
      if (stopping.current && activeTurn.current === turnId) {
        stopping.current = false;
        setNotice(null);
      }
    });
  }, [taskId, agent, t]);

  const reset = useCallback(() => {
    if (!ready || inFlightRef.current || describingCountRef.current > 0 || isClosingRef.current?.()) return;
    inFlightRef.current = true;
    setPreparing(true);
    onBusyChangeRef.current?.(true);
    const empty: Item[] = [];
    void persist(empty).then(async ok => {
      if (!ok) return;
      setItems(empty);
      setSendBlocked(false);
      streamMode.current = null;
      if (flushTimer.current !== null) {
        window.clearTimeout(flushTimer.current);
        flushTimer.current = null;
      }
      pendingDeltas.current = null;
      await invoke(`${agent}_reset`, { taskId }).catch(() => {});
    }).finally(() => {
      inFlightRef.current = false;
      setPreparing(false);
    });
  }, [taskId, agent, ready, persist]);

  // 输入框的 `@`（引用 cwd 里的文件）和 `/`（指令 + 起手词全表）。跟轻助手共用同一个 hook。
  // 这一侧的真指令只有「清空对话」—— 终端/文件面板归宿主管，这里编不出来就不列。
  const composer = useComposerMenu({
    value: input,
    setValue: setInput,
    textareaRef: inputRef,
    workspace: cwd,
    commands: useMemo(() => busy ? [] : [{ label: "清空对话", hint: "这个会话从头开始", run: reset }], [busy, reset]),
  });

  // 草稿和输入法预编辑会频繁更新。历史、操作权限或回调变化时才重建消息和文件卡片。
  const { start, earlier } = useHistoryWindow(items.length, active);
  const historyRows = useMemo(() => <>{items.slice(start).map((it, offset) => {
    const i = start + offset;
    // 稳定回调（removeItem 按索引移除，不再每条内联新函数）——否则 React.memo(Bubble) 形同虚设。
    const dismiss = busy || preparing ? undefined : removeItem;
    /* A3：本轮文件汇总放在消耗尾注上方，只在 usage 节点前插一次（2026-09-06 Astra UI 规格） */
    return it.kind === "usage" ? (
      <div key={i}>
        <TurnFiles files={collectTurnFiles(items, i, cwd)} onPreview={onPreview} />
        <Bubble item={it} index={i} onDismiss={dismiss} onPreview={onPreview} onRunInTerminal={onRunInTerminal} onRecharge={onRecharge} />
      </div>
    ) : (
      <Bubble key={i} index={i} cwd={cwd} item={it} onDismiss={dismiss} onPreview={onPreview} onRunInTerminal={onRunInTerminal} onRecharge={onRecharge} />
    );
  })}</>, [start, items, cwd, busy, preparing, removeItem, onPreview, onRunInTerminal, onRecharge]);

  const notReadyMsg = t("未检测到 {agent}，可先检查安装情况。", { agent: agent === "codex" ? "Codex" : "Claude Code" });

  return (
    <div
      ref={dropRef}
      /* 🔴 **空态整块上下居中**（2026-08-18 客户指名照 MiniMax / WorkBuddy / Claude Cowork）。
         三家空屏的形状是同一个：品牌 + 输入框 + 起手词作为**一整块**浮在正中，
         上下留白对称。我们原来是「标题在中间、输入框钉在最底下」——
         中间那片空白把两者拉开，读起来是两个东西，不是一块。
         做法：空态时外层 `justify-center`、消息区不再 `flex-1` 抢高度、输入区去掉顶边框。
         有消息之后立刻恢复原样（输入框回到底部）——那时候钉底才是对的。 */
      className={cn(
        "relative flex flex-col h-full min-h-0 rounded-lg",
        items.length === 0 && !busy && "justify-center",
        dragOver && "ring-2 ring-inset ring-accent/60",
      )}
    >
      {/* 拖放高亮遮罩（测试报告 #028）：一圈 1px 的 ring 在深色底上看不见，
          客户拖着文件会以为不支持。与 Chat/作图/视频统一成明确的遮罩。 */}
      {dragOver && (
        <div className="absolute inset-0 z-20 rounded-lg border-2 border-dashed border-accent/60 bg-accent/[0.06] grid place-items-center pointer-events-none">
          <div className="text-accent text-[13px] font-semibold">{t("松手把文件路径插进输入框")}</div>
        </div>
      )}
      {missing && !busy && !describing && (
        <div className="shrink-0 mx-4 mt-3 flex flex-wrap items-center gap-2.5 rounded-xl border border-warning-500/35 bg-warning-500/[0.08] px-3.5 py-2.5 text-[12.5px]">
          <AlertTriangle size={15} className="text-warning-700 dark:text-warning-400 shrink-0" />
          <span className="flex-1 min-w-[200px] text-ink-1">{notReadyMsg}</span>
          <div className="flex items-center gap-2 shrink-0">
            {onSwitchToLight && (
              <button
                onClick={onSwitchToLight}
                className="px-3 h-7 rounded-lg border border-white/[0.12] bg-bg-2 text-ink-1 text-[12px] font-medium hover:border-accent/40 hover:text-ink-0 transition-colors"
              >
                {t("先用内置轻助手直接聊")}
              </button>
            )}
            {agent === "claude" && onGoManage && (
              <button
                onClick={onGoManage}
                className="px-3 h-7 rounded-lg bg-accent text-white text-[12px] font-medium hover:bg-accent-600 shadow-sm transition-colors"
              >
                {t("一键安装 Claude Code")}
              </button>
            )}
          </div>
        </div>
      )}
      {/* 消息流 —— Codex 式：居中单列文档流（不左右气泡）。select-text 覆盖全局 user-select:none，
          让对话内容能框选复制（WebView2 里默认禁选，客户反馈「U-Workspace 复制不了」的根因）。 */}
      <div ref={scrollRef} className={cn(
        "min-h-0 overflow-y-auto select-text",
        items.length === 0 && !busy ? "shrink-0" : "flex-1",
        short ? "px-3 py-2" : "px-4 py-5",
      )}>
        {/* 空态时把内层撑满可视高度并转 flex 列 —— 好让下面那块真的**垂直居中**。
            以前是 `pt-16` 把两行字钉在顶上，剩下大半屏是纯白（客户发来的截图里那片空白就是它）。
            **只在空态加这两个类**：有消息时保持原来的块级流，不动消息列的排版。 */}
        <div className="max-w-2xl mx-auto space-y-4">
          {items.length === 0 && (
            /* 借 Codex 桌面版那张空态：图标 + **点名工作文件夹**的一句问话 + 一行能力说明。
               「要在『X』里做点什么」比「和 Claude Code 对话」有用得多 —— 人在打字前真正
               需要确认的是**这句话会落在哪儿**，而那以前只是灰字里一条挤扁的长路径。
               **不摆 Codex 那四张引导卡**：起手词（QuickPrompts，21 条分 3 个场景）就是我们的
               等价物，已经摆在输入框正上方了；再加四张 = 同一件事两个入口，迟早漂移。 */
            /* 🔴 空态只剩「你在哪个文件夹」。
               它一路瘦过三版：①两段 51 字的说明 → ②一句 → ③现在只有文件夹名 + 路径。
               砍掉的都是**描述显而易见之事**的字：起手词就摆在正下方、输入框占位符里已经写着
               「@ 引用文件，/ 调指令」、diff 长什么样等它真出现时一眼就懂。连那个 56px 的大图标
               也去掉了 —— 它不承载任何信息，只是把真正有用的两行往下推了 80px。
               留下的这两行是唯一**看不出来**的事实：这句话会落到磁盘上的哪个地方。 */
            /* 空态主区 = **品牌两行**（2026-08-18 客户定的 slogan，形制照 WorkBuddy 那张
               「WorkBuddy / 你的职场超能力」）。
               🔴 原来这里是「会话名 + 一整条绝对路径」，客户原话「有点突兀」—— 说得对：
               那条路径是**上下文**不是**欢迎语**，它在 `+` 菜单的「在哪干活」和输入框
               下面那条轻行里都有，摆在这块最大的空白正中间等于让人先读一遍机器细节。
               这块地方该回答的是「这是什么、我能拿它干嘛」。 */
            <div className={cn("flex flex-col items-center justify-center text-center", short ? "py-1" : "py-3")}>
              <div className="inline-flex items-center justify-center w-11 h-11 rounded-2xl bg-accent/[0.12] border border-accent/20 text-accent shadow-sm mb-3">
                <Sparkles size={20} />
              </div>
              <div className="min-w-0 max-w-full px-4">
                <div className={cn("font-bold text-ink-0 tracking-tight", short ? "text-[21px]" : "text-[28px]")}>
                  {t("U-King")}
                </div>
                <div className={cn("font-medium text-ink-2 mt-1", short ? "text-[13.5px]" : "text-[15.5px]")}>
                  {t("更多 AI，你来指挥")}
                </div>
                <div className="mt-2.5 inline-flex items-center gap-2 flex-wrap justify-center">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-bg-2 border border-white/[0.08] text-[11px] text-ink-3 shadow-sm">
                    <Bot size={11} className="text-accent" />
                    <span>{agentName}</span>
                  </span>
                  {cwd && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-bg-2 border border-white/[0.08] text-[11px] text-ink-3 max-w-[260px] shadow-sm" title={cwd}>
                      <FolderOpen size={11} className="shrink-0 text-ink-4" />
                      <span className="truncate">{cwd.split(/[\\/]/).filter(Boolean).pop() || cwd}</span>
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}
          {earlier}
          {historyRows}
          <TurnRecovery gap={recovery} engine={agent} taskId={taskId} restore={restore} files={reviewFiles}
            hasOpenTools={tail.some(it => it.kind === "tool" && !!it.unconfirmed)}
            hasOutput={tail.some(it => it.kind === "tool" || (it.kind === "text" && !!it.text.trim() && !it.detail))}
            onHandoff={freshContext && !describing && !input && !pendingImages.length ? draftHandoff : undefined}
            draft={freshContext || describing || input || pendingImages.length ? undefined : (text) => {
              setInput(text);
              inputRef.current?.focus();
            }} />
        </div>
      </div>
      {saveFailed && (
        <div role="alert" className="px-4 text-[12px] text-warning-700 dark:text-warning-400">
          {historyState === "failed" ? t("无法读取或迁移对话，已保留原记录。请检查本地存储后重试。")
            : sendBlocked ? t("未能保存本轮请求，尚未发送。请先复制草稿并检查本地存储。") : t("未能保存这次对话，请在关闭前复制需要的内容。")}
          {historyState === "failed" && <button type="button" className="ml-2 text-accent hover:underline"
            onClick={retryLoad}>{t("重新读取对话")}</button>}
          {ready && (!sendBlocked || dirty) && !busy && !preparing && <button type="button" className="ml-2 text-accent hover:underline"
            onClick={() => persist(items)}>{t("重新保存对话")}</button>}
        </div>
      )}

      {/* 「看命令」：这一轮对话底下真实跑的就是这行 CLI —— 摆出来，别让人以为对话框是魔法 */}
      {cmd && <CommandStrip cmd={cmd} onRunInTerminal={onRunInTerminal} />}

      {/* 瞬时状态（目前只有网络重连）。**不进对话流**：它描述的是这一轮怎么跑的，不是内容。
          以前后端把 Codex 的 "Reconnecting... 2/5" 整个吞了，客户看到的就是「卡住不动」——
          那正是反馈里那个「5 次重连」的观感来源。现在摆出来：还在跑、跑到第几次了。 */}
      {notice && (
        <div className="shrink-0 px-4 py-1.5 border-t border-amber-400/15 bg-amber-400/[0.05] text-[11px] text-warning-700 dark:text-warning-400 flex items-center gap-1.5">
          <Loader2 size={11} className="animate-spin shrink-0" />
          {noticeText(notice, t)}
        </div>
      )}

      {/* 「它还活着没」—— 跑起来之后常驻的一行心跳。
          转圈本身不携带任何信息：跑了 5 秒和卡了 25 分钟长得一模一样。这行把两件事分开说 ——
          **已用多久**（还在动）和 **多久没动静**（可能挂了）。超过 IDLE_HINT_SECS 变琥珀色并
          给出下一步，别等后端那条 5 分钟死线到了才第一次开口。
          notice（网络重连）在的时候让位：那条已经说明「还在跑」了，两行挤一起只会更吵。 */}
      {busy && !notice && (
        /* 🔴 **跟消息列同一条基线**（2026-08-18 客户实拍：这条横条「超出了边界，和上下不一致」）。
           消息列和输入框都是 `max-w-2xl mx-auto` 居中，只有这条是满宽 —— 在宽屏上它比
           上下两块各宽出一大截，看起来像糊在外面的一条。底色/边框仍满宽（那是分隔线，
           该通到底），**只把内容收进同一个宽度**。 */
        <div
          className={
            "shrink-0 border-t " +
            (idle >= IDLE_HINT_SECS
              ? "border-amber-400/20 bg-amber-400/[0.06] text-warning-700 dark:text-warning-400"
              : "border-white/[0.06] bg-white/[0.02] text-ink-4")
          }
        >
        <div className="max-w-2xl mx-auto px-4 py-1.5 text-[11px] flex items-center gap-1.5">
          <Loader2 size={11} className="animate-spin shrink-0" />
          <span data-testid="turn-stage" className="truncate" role="status">{progressText(activeTools.current, stage.current, streamMode.current, t)}</span>
          <span className="shrink-0">· {t("已用 {d}", { d: fmtDur(elapsed, lang) })}</span>
          {idle >= IDLE_HINT_SECS && (
            <span className="truncate">{t("已有 {d} 没有新进展，可停止本轮", { d: fmtDur(idle, lang) })}</span>
          )}
        </div>
        </div>
      )}

      {/* 输入区 —— 居中、贴底清爽输入框（消除多余分割线和单轮重复 Token 展示） */}
      <div className={cn("shrink-0", short ? "px-2 pb-2 pt-1" : "px-3 pb-3 pt-1")}>
        {showSpent && (
          <div className="max-w-2xl mx-auto mb-1 text-right text-[11px] text-ink-4 font-mono tabular-nums">
            {t("本会话累计 {n} tokens", { n: fmtTok(spentTok) })}
          </div>
        )}
        {/* 输入框卡片（WorkBuddy / Codex 式）：左下角是能力，右下角是动作。
            工具条上的每一项都必须能真改变这一轮怎么跑 —— 摆好看的一律不要。 */}
        <div className="max-w-2xl mx-auto">
          <PendingImageChips images={pendingImages} onRemove={removeImage} />
          <Composer
            value={input}
            onChange={setInput}
            onSend={() => void send()}
            onStop={interrupt}
            busy={busy}
            disabled={!ready || preparing || describing}
            draftOnly={busy}
            textareaRef={inputRef}
            menu={composer.menu}
            onKeyDown={composer.onKeyDown}
            onPaste={handleComposerPaste}
            onBlur={composer.onBlur}
            /* 回车只换行，发送靠按钮或 ⌘/Ctrl+Enter（客户 2026-12-09：中文输入法选词时
               按 Enter 会把半截话直接发出去）。U-Chat 两个引擎面板共用这一条。 */
            enterToSend={false}
            /* 🔴 **一句话**（2026-08-18 按 DSH 收）。原来一个占位符同时教了四件事
               （@ 引用文件 / 调指令 / Enter 发送 / Shift+Enter 换行），而占位符是**打第一个字
               就消失**的东西 —— 真正需要这些提示的时刻它已经不在了。教学挪进 `+` 菜单，
               那个随时点得开；`@` `/` 拖放照常能用。 */
            placeholder={
              historyState === "loading" ? t("正在读取对话…") : busy
                ? t("可以先写下一条，等本轮结束后手动发送")
                : t("告诉 U-King，你想完成什么…")
            }
            left={
              <>
                <AttachButton
                  onInsert={insertPaths}
                  onMention={() => {
                    // 「引用工作区里的文件」= 往输入框补一个 @ 让 ComposerMenu 接手，
                    // 不是第二套文件选择器（宪法第 12 条：公共能力复用不复制）
                    setInput((v) => (v && !/\s$/.test(v) ? v + " @" : v + "@"));
                    setTimeout(() => inputRef.current?.focus(), 0);
                  }}
                  onSlash={() => {
                    setInput((v) => (v ? v : "/"));
                    setTimeout(() => inputRef.current?.focus(), 0);
                  }}
                  hasWorkspace={!!cwd}
                  model={modelPicker}
                />
                {/* 🔴 大脑/模型**不在左槽** —— 已挪到发送键旁的右槽（客户 2026-08-18：
                    「我们就把选择 agent 放到右侧如何」）。WorkBuddy / Claude Cowork / MiniMax
                    三家都是这个位置：左边 `+` 管「往这句话里加什么」，右边管「谁来跑」。
                    不传 `brainSlot` 时退回本地模型下拉 —— 别处直接用 ChatPanel 不受影响。 */}
                {brainSlot ? null : (
                  <ComposerSelect
                    value={model}
                    onChange={pickModel}
                    icon={Cpu}
                    title={t("这一轮用哪个模型（不选就跟着「虾盘云」里配的走）")}
                  >
                    <option value="">{t("模型：跟随驱动设置")}</option>
                    {agent === "codex"
                      ? codexModels.map((m) => (<option key={m.id} value={m.id}>{t(m.label)}</option>))
                      : (
                        <>
                          {/* 当前值可能是目录里已经没有的模型（以前选过，后来目录收敛/下线了它，localStorage 里还记着）：
                              受控 select 找不到对应 option 会显示成空白/第一项，实际发出去的却还是那个旧模型。
                              所以不在清单里时原样补一项（裸 id），界面如实说出正在用的是谁。 */}
                          {model && !xiapanGroups.some((g) => g.items.some((m) => m.id === model)) && (
                            <option value={model}>{model}</option>
                          )}
                          {xiapanGroups.map((g) => (
                            <optgroup key={g.group} label={t(g.group)}>
                              {g.items.map((m) => (<option key={m.id} value={m.id}>{t(m.label)}</option>))}
                            </optgroup>
                          ))}
                        </>
                      )}
                  </ComposerSelect>
                )}
                {/* 🔴 权限 chip **已折进 `+` 菜单**（客户：「权限……不要让客户选择，或者隐藏，
                    或者折叠进设置」）。它本来就是**只读事实**（agent/claude.rs 写死 bypassPermissions），
                    不是控件，摆在工具条上只是占地方还带个警告色。
                    **但没把这句话删掉** —— 改不动 ≠ 不用说，客户有权知道它不会逐条问他。 */}
              </>
            }
            right={
              <>
              {busy && (input || pendingImages.length > 0) && (
                <span data-testid="next-turn-draft" className="text-[11px] text-ink-3">{t("草稿 · 尚未发送")}</span>
              )}
              {brainSlot}
              {/* 🔴 这里**故意不放假按钮**（2026-11-02 会审定案，已删掉一版）。
               *
               * 曾经在这加过「一键开终端并贴好 claude」。四家会审全判它踩线，理由很硬：
               * 按钮一旦存在，客户就会问「为什么贴进去还要我按回车？」—— 为了回答这一句，
               * 下一步就是自动回车、自动执行、会话绑定……那就是 MCP 管理面板的老路
               * （那个已经因为「U-King 参与太多」被老板撤掉了）。
               *
               * 判据（会审原话，值得贴在评审墙上）：
               *   **让原版能正常用 → 留；替客户/替原版做决定 → 删；
               *     教客户怎么用原版 → 最多一条引导文案，不做交互。**
               *
               * 所以这里只留下面那条一行字的引导，终端本身归宿主的面板管。 */}
              {items.length > 0 && !busy && (
                <button
                  onClick={reset}
                  title={t("清空对话（开新会话）")}
                  className="inline-flex items-center gap-1 h-7 px-2 rounded-lg text-[11px] text-ink-4 hover:text-ink-1 hover:bg-bg-3/80 transition-colors"
                >
                  <RotateCcw size={12} />
                  <span>{t("清空")}</span>
                </button>
              )}
              </>
            }
            hint={
              // 「现金老虎」提醒优先（钱的事最急），其次才是「终端在哪」的一次性引导。
              priceyModelHint(model) ? (
                <div className="mt-1.5 rounded-lg border border-danger-500/40 bg-danger-500/[0.10] px-2.5 py-1.5 text-[11px] leading-snug font-medium text-danger-700 dark:text-danger-400">
                  {t(priceyModelHint(model)!)}
                </div>
              ) : showTermHint && items.length === 0 ? (
                /* 会审建议第 2 条：不新增一级导航，用一句话在空对话里教一次。
                   只露一次、点过就永久收起；文案**只指路、不代跑**（会审判据：
                   教客户怎么用原版最多一条引导文案，不做交互）。 */
                <div className="mt-1.5 rounded-lg border border-accent/30 bg-accent/[0.08] px-2.5 py-1.5 text-[11px] leading-snug text-ink-2 flex items-start gap-2">
                  <TermIcon size={12} className="shrink-0 mt-[2px] text-accent" />
                  <span className="flex-1">
                    {t("要更全的功能（斜杠指令 / MCP / 跑长任务）？点顶栏「终端」切过去，敲 claude 回车就是原版。")}
                  </span>
                  <button onClick={markTermHintSeen} title={t("知道了")} className="shrink-0 text-ink-4 hover:text-ink-1">
                    <X size={12} />
                  </button>
                </div>
              ) : null
            }
            footer={composerFooter}
          />
          {items.length === 0 && !busy && (
            <QuickPrompts
              onPick={(tpl) => {
                setInput((v) => (v.trim() ? v : tpl));
                setTimeout(() => inputRef.current?.focus(), 0);
              }}
              className="mt-2"
            />
          )}
        </div>
        {!active && <div className="text-[10px] text-ink-5 mt-1">{t("（后台任务，切回查看）")}</div>}
      </div>
    </div>
  );
}

/* ---- 「看命令」条 ---------------------------------------------------------
 * 目的：把「GUI 对话框 ↔ 终端」这层窗户纸捅破 —— 你点的发送，底下就是这行 claude/codex。
 *
 * 【绝不做的事】不伪造终端画面。`-p` 无头模式没有 TTY，没有终端输出可镜像；
 * 把 JSON 事件流渲染成"终端的样子"是演的，客户迟早发现，那比不做更亏。
 * 这里只摆两样都为真的东西：真实 argv，和一条他自己能敲、且我们说清了差异的等价命令。
 * -------------------------------------------------------------------------- */
/**
 * 把上游那句英文瞬时状态翻成客户能据此判断的人话。
 *
 * Codex 发的是 `Reconnecting... 2/5`（上游 `responses_retry.rs`）。5 是它的
 * `stream_max_retries` 默认值 —— 客户反馈里那个「5 次重连」说的就是这个数。
 * **匹配不上就原样显示**：上游哪天改了文案，最多是看到英文，不会显示成空白或崩掉。
 */
function noticeText(raw: string, t: (s: string, v?: Record<string, string | number>) => string): string {
  const m = raw.match(/(\d+)\s*\/\s*(\d+)/);
  if (/reconnect/i.test(raw)) {
    return m
      ? t("网络不稳，正在重连（第 {n}/{max} 次）—— 还在跑，先别关", { n: m[1], max: m[2] })
      : t("网络不稳，正在重连 —— 还在跑，先别关");
  }
  return raw;
}

function CopyBtn({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      onClick={() =>
        void copyToClipboard(text).then((ok) => {
          if (ok) {
            setDone(true);
            window.setTimeout(() => setDone(false), 1500);
          }
        })
      }
      title={label}
      className="inline-flex items-center gap-1 h-6 px-2 rounded-md border border-white/[0.08] bg-bg-1 text-[11px] text-ink-3 hover:text-ink-0 hover:border-accent/40"
    >
      {done ? <Check size={11} className="text-success-400" /> : <Copy size={11} />} {label}
    </button>
  );
}

function CommandStrip({ cmd, onRunInTerminal }: { cmd: CmdInfo; onRunInTerminal?: (c: string) => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <div className="shrink-0 px-3 pt-1">
      <div className="max-w-2xl mx-auto">
        <button
          onClick={() => setOpen((v) => !v)}
          className="inline-flex max-w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11px] text-ink-4 hover:bg-bg-3/70 hover:text-ink-2 transition-colors group"
          title={t("这一轮对话，底下真实跑的命令")}
        >
          {open ? <ChevronDown size={11} className="shrink-0" /> : <ChevronRight size={11} className="shrink-0" />}
          <TermIcon size={11} className="text-ink-4 group-hover:text-accent shrink-0" />
          <span className="shrink-0">{t("底层命令")}</span>
          {!open && (
            <span className="min-w-0 truncate font-mono text-[10.5px] text-ink-5 group-hover:text-ink-3 max-w-[320px]">{cmd.teach}</span>
          )}
        </button>

        {open && (
          <div className="mt-1.5 mb-1.5 rounded-xl border border-white/[0.08] bg-bg-1 p-3 space-y-2.5 shadow-sm">
            {/* 优先给终端可直接敲的交互式命令 */}
            <div>
              <div className="flex items-center gap-2 mb-1.5">
                <span className="text-[11px] font-medium text-ink-2">{t("终端等价命令（交互式）")}</span>
                <div className="flex-1" />
                <CopyBtn text={cmd.teach} label={t("复制")} />
                {onRunInTerminal && (
                  <button
                    onClick={() => onRunInTerminal(cmd.teach)}
                    title={t("贴进右侧终端（不自动回车，你按回车才真跑）")}
                    className="inline-flex items-center gap-1 h-6 px-2.5 rounded-md border border-accent/30 bg-accent/[0.10] text-[11px] font-medium text-accent hover:bg-accent/[0.18] transition-colors"
                  >
                    <Play size={10} /> {t("在终端跑")}
                  </button>
                )}
              </div>
              <pre className="font-mono text-[11px] leading-relaxed text-ink-0 bg-bg-0/80 border border-white/[0.06] rounded-lg px-2.5 py-1.5 whitespace-pre-wrap break-all select-text">
                {cmd.teach}
              </pre>
              {!cmd.prompt_inlined && (
                <div className="flex items-start gap-1.5 mt-1.5 text-[10.5px] text-ink-4 leading-relaxed">
                  <Info size={10} className="shrink-0 mt-[3px]" />
                  <span>{t("这次的提示词太长/换行了，没并进命令 —— 敲完回车再把它粘进去。")}</span>
                </div>
              )}
            </div>

            {/* 完整原始 argv 收进次级折叠，默认不干扰普通用户 */}
            <details className="border-t border-white/[0.06] pt-2">
              <summary className="cursor-pointer select-none text-[10.5px] text-ink-4 hover:text-ink-2">
                {t("查看完整底层调用参数")}
              </summary>
              <div className="mt-1.5">
                <div className="flex items-center justify-end mb-1">
                  <CopyBtn text={cmd.display} label={t("复制")} />
                </div>
                <pre className="font-mono text-[10.5px] leading-relaxed text-ink-3 bg-bg-0/70 rounded-lg px-2.5 py-1.5 whitespace-pre-wrap break-all max-h-24 overflow-y-auto select-text">
                  {cmd.display}
                </pre>
              </div>
            </details>
          </div>
        )}
      </div>
    </div>
  );
}

/* ---- 悬停操作条：复制这段 + 移除这条（健壮复制走 clipboard 兜底，避免 WebView2 静默失败） ---- */
function MsgActions({ text, onDismiss, inline = false }: { text: string; onDismiss?: () => void; inline?: boolean }) {
  const { t } = useI18n();
  const [done, setDone] = useState(false);
  return (
    <div className={inline ? "flex items-center gap-0.5" : "absolute top-0 right-0 opacity-0 group-hover:opacity-100 flex items-center gap-0.5 transition-opacity"}>
      <button
        onClick={() =>
          void copyToClipboard(text).then((ok) => {
            if (ok) {
              setDone(true);
              window.setTimeout(() => setDone(false), 1500);
            }
          })
        }
        title={t("复制这段")}
        className="inline-flex items-center justify-center w-6 h-6 rounded-md bg-bg-2/85 border border-white/[0.08] text-ink-4 hover:text-ink-1"
      >
        {done ? <Check size={12} className="text-success-400" /> : <Copy size={12} />}
      </button>
      {onDismiss && (
        <button
          onClick={onDismiss}
          title={t("移除这条（报错/无用消息可单独关，不影响其它对话）")}
          className="inline-flex items-center justify-center w-6 h-6 rounded-md bg-bg-2/85 border border-white/[0.08] text-ink-4 hover:text-danger-400"
        >
          <X size={12} />
        </button>
      )}
    </div>
  );
}

/** 思考块：默认折叠成一行「思考过程」，点开看模型的过程（只展示，不当正文）。 */
function ThinkingBubble({ item }: { item: ThinkingItem }) {
  const { t } = useI18n();
  return (
    <div className="flex items-start gap-3 pr-12">
      <span className="shrink-0 w-6" aria-hidden />
      <details data-testid="thinking-block" className="group/think min-w-0 flex-1 rounded-lg border border-white/[0.08] bg-bg-1/50">
        <summary className="flex items-center gap-1.5 px-3 py-1.5 cursor-pointer select-none list-none [&::-webkit-details-marker]:hidden text-[12px] text-ink-3 hover:text-ink-1">
          <Brain size={13} className="shrink-0" />
          <span>{t("思考过程")}</span>
          <ChevronRight size={12} className="transition-transform group-open/think:rotate-90" />
        </summary>
        <div className="px-3 pb-2 pt-1.5 border-t border-white/[0.05] text-[12px] leading-relaxed text-ink-3 whitespace-pre-wrap break-words max-h-72 overflow-y-auto">
          {item.text}
        </div>
      </details>
    </div>
  );
}

/* ---- 单条消息渲染（成熟桌面对话流：用户右柔和气泡 + AI 左精致标识文档流）----
 * memo：流式合并后只有正在变的那一条 item 引用变化；其余气泡（含工具卡）跳过重渲。 */
const Bubble = memo(function Bubble({ item, cwd, index, onDismiss, onPreview, onRunInTerminal, onRecharge }: { item: Item; cwd?: string; index: number; onDismiss?: (index: number) => void; onPreview?: (path: string) => void; onRunInTerminal?: (cmd: string) => void; onRecharge?: () => void }) {
  const { t } = useI18n();
  const dismiss = onDismiss ? () => onDismiss(index) : undefined;
  if (item.kind === "thinking") {
    return <ThinkingBubble item={item} />;
  }
  if (item.kind === "text") {
    const user = item.role === "user";
    if (user) {
      return (
        <div className="group flex justify-end">
          <div className="relative max-w-[82%] rounded-2xl rounded-tr-md bg-accent/[0.10] border border-accent/20 px-4 py-2.5 text-[13.5px] leading-relaxed text-ink-0 whitespace-pre-wrap break-words">
            {item.text}
            <div className="absolute -left-14 top-1.5 opacity-0 group-hover:opacity-100 transition-opacity">
              <MsgActions text={item.text} onDismiss={dismiss} inline />
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className="group relative flex items-start gap-3 pr-12 text-[13.5px] leading-[1.7] text-ink-1">
        <span className="shrink-0 mt-0.5 grid place-items-center w-6 h-6 rounded-lg bg-accent/[0.12] text-accent">
          <Sparkles size={13} />
        </span>
        <div className="min-w-0 flex-1">
          {/* resultTable：2026-09-06 Astra UI 规格 A4，只在聊天区域把表格排成结果表样式 */}
          <MiniMd text={item.text} onRunInTerminal={onRunInTerminal} resultTable />
          {item.needRecharge && onRecharge && (
            <div className="mt-2.5">
              <button
                type="button"
                onClick={onRecharge}
                className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-accent text-white text-[12px] font-semibold hover:bg-accent-600 shadow-sm transition-colors"
              >
                {t("立即充值（支持 ¥1 起体验）")}
              </button>
            </div>
          )}
          {item.detail && (
            <details className="mt-2 rounded-lg border border-white/[0.08] bg-bg-1/70 px-3 py-1.5 text-[11.5px] text-ink-3">
              <summary className="cursor-pointer select-none hover:text-ink-1">{t("查看技术详情")}</summary>
              <pre className="mt-1.5 whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed text-ink-2">{item.detail}</pre>
            </details>
          )}
        </div>
        <MsgActions text={item.detail ? `${item.text}\n\n${item.detail}` : item.text} onDismiss={dismiss} />
      </div>
    );
  }
  if (item.kind === "usage") {
    return <UsageFooter item={item} />;
  }
  // tool 卡片
  return <ToolBubble item={item} cwd={cwd} onPreview={onPreview} />;
});

/**
 * 轮次尾注（2026-09-06 Astra UI 规格 A1）：以前是一行 10.5px/ink-5 的裸 token 数字，
 * 客户很难扫读。默认只留一句「本轮 N tokens · N 秒 · 用量详情」，用量 ink-2、耗时和
 * 详情入口 ink-3；点「用量详情」才展开输入/输出/缓存读写的等宽明细。
 * 模型徽章那段规格标了「需拍板」，本轮不做 —— 这里只整理既有的消耗行。
 *
 * 2026-09-15：规格原文这里是「本轮估算 ≈¥x」，改成纯 token —— 那个 ¥ 是拿写死的价表
 * （usage_local.rs::price_per_million）折算出来的估算，不是上游真实扣费，客户实测发现
 * 跟账单对不上。token 数直接来自 CLI usage 事件，是可核对的原始事实，不需要换算。
 */
function UsageFooter({ item }: { item: Extract<Item, { kind: "usage" }> }) {
  const { t, lang } = useI18n();
  const [open, setOpen] = useState(false);
  const totalTok = item.inTok + item.outTok + item.cacheRead + item.cacheWrite;
  const secText = item.ms > 0 ? fmtDur(Math.round(item.ms / 1000), lang) : "";
  return (
    <div className="mt-2 mb-4 text-[12px] leading-[20px]">
      <div className="flex items-center gap-1 flex-wrap">
        {totalTok > 0 && <span className="text-ink-2">{t("本轮 {n} tokens", { n: fmtTok(totalTok) })}</span>}
        {secText && <span className="text-ink-3">· {secText}</span>}
        <button type="button" onClick={() => setOpen((v) => !v)} className="text-ink-3 hover:text-ink-1">
          · {t("用量详情")}
        </button>
      </div>
      {open && (
        <div className="mt-1 font-mono text-[12px] text-ink-3 space-y-0.5">
          <div>{t("输入 {n} tokens", { n: item.inTok })}</div>
          <div>{t("输出 {n} tokens", { n: item.outTok })}</div>
          {item.cacheRead > 0 && <div>{t("缓存读 {n} tokens", { n: item.cacheRead })}</div>}
          {item.cacheWrite > 0 && <div>{t("缓存写 {n} tokens", { n: item.cacheWrite })}</div>}
        </div>
      )}
    </div>
  );
}

// 同一份绝对路径用于检查、打开、复制和重载。相对路径属于会话项目，不能按应用启动目录查找。
function toolFiles(item: Extract<Item, { kind: "tool" }>, cwd?: string): string[] {
  const input = item.input as { file_path?: unknown; path?: unknown } | undefined;
  return outputPaths(input?.file_path || input?.path, item.output, cwd);
}

function outputPaths(raw: unknown, output?: string, cwd?: string): string[] {
  const paths = typeof raw === "string" && deliverableExt(raw) ? [raw] : producedFiles(output);
  return paths.filter(path => !/^[a-z][\w+.-]*:\/\//i.test(path)).map(path => resolvePath(path, cwd));
}

/**
 * A3｜本轮文件汇总（2026-09-06 Astra UI 规格）：只汇总**这一轮**（上一个 usage 节点之后、
 * 当前 usage 节点之前）工具节点已经识别到的路径，按完整路径去重 —— 判据跟 `ToolBubble`
 * 里挂「看得见的产出」用的是同一套（`deliverableExt` / `producedFiles`），不再造第二份识别逻辑。
 * 首批叫「本轮文件」不叫「所有产物」：路径识别本身有限，不能保证完整发现（规格原文）。
 */
function collectTurnFiles(items: Item[], usageIdx: number, cwd: string): string[] {
  let start = 0;
  for (let i = usageIdx - 1; i >= 0; i--) {
    if (items[i].kind === "usage") {
      start = i + 1;
      break;
    }
  }
  const hits: string[] = [];
  for (let i = start; i < usageIdx; i++) {
    const it = items[i];
    if (it.kind !== "tool" || !it.done || it.isError) continue;
    for (const p of toolFiles(it, cwd)) if (!hits.includes(p)) hits.push(p);
  }
  return hits;
}

/**
 * 折叠入口「本轮文件（N）›」+ 展开列表。**没有文件整行隐藏**（规格数据规则）。
 * 展开内容直接复用 `ProducedFile`（同一份检查 + 操作，不新开抽屉、不建第二份文件卡）。
 */
function TurnFiles({ files, onPreview }: { files: string[]; onPreview?: (p: string) => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  if (!files.length) return null;
  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="h-7 flex items-center gap-1.5 px-1 -mx-1 rounded-md text-[12px] text-ink-2 hover:text-accent hover:bg-bg-2"
      >
        <FileIcon size={14} className="shrink-0" />
        {t("本轮文件（{n}）", { n: files.length })}
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
      </button>
      {open && (
        <div className="mt-1 rounded-md border border-ink-5/30 bg-bg-1 p-3 space-y-2">
          {files.map((p) => (
            <ProducedFile key={p} path={p} onPreview={onPreview} trackImage />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * 工具卡片。**成功的默认折起来，出错的默认摊开。**
 *
 * 🔴 客户原话「太多字、复杂、一堆字」——对话里最大的一片字就是这儿：以前每个工具无条件
 * 把 output 摊出来（最多 2000 字、48 行高的滚动块），一轮下来七八块。而那些输出**绝大多数
 * 人不会看**：`Read` 读了什么、`Grep` 匹配到几行，人关心的是「干了什么、成没成」，
 * 只有出错时才想看细节。
 *
 * 所以判据是**成败**，不是长度：
 *  - 成功 → 折成一行「查看输出（N 行）」，想看点一下；
 *  - 出错 → 直接摊开，那正是他要读的东西，再让他多点一下就是折磨。
 * Edit/Write 的 diff 不动 —— 那是「改了什么」，是结论不是过程。
 */
export function ToolBubble({ item, cwd, onPreview }: { cwd?: string; item: Extract<Item, { kind: "tool" }>; onPreview?: (path: string) => void }) {
  const { t } = useI18n();
  const Icon = toolIcon(item.name);
  const isEdit = item.name === "Edit" || item.name === "Write";
  const input = item.input as any;
  const [open, setOpen] = useState(false);
  // 出错的默认摊开 —— 但 isError 是流式过程中才置上的，不能只在 useState 初值里判
  useEffect(() => {
    if (item.isError) setOpen(true);
  }, [item.isError]);
  const lines = item.output ? item.output.split(/\r?\n/).length : 0;
  const canToggle = !isEdit && !!item.output;
  const showOut = canToggle && open;
  const hint = toolHint(item.name, input);
  const [dir, base] = hintIsPath(item.name) ? splitPath(hint) : ["", ""];
  /* 状态：图标 + 文字，不能只靠圆点颜色（2026-09-06 Astra UI 规格 A2）。
   * 执行中 = accent、完成 = success-400、失败 = danger-400；仅失败节点保留边框 —— 其余
   * 轻行默认透明底、无独立外框，悬停才有 bg-2（见下方容器 className）。 */
  const StatusIcon = !item.done ? Loader2 : item.isError ? AlertTriangle : Check;
  const statusLabel = item.unconfirmed ? t("结果待核对") : !item.done ? t("执行中") : item.isError ? t("失败") : t("完成");
  const statusTone = !item.done ? "text-accent" : item.isError ? "text-danger-400" : "text-success-400";
  return (
    <div className={"overflow-hidden rounded-card " + (item.isError ? "border border-danger-500/25" : "")}>
      {/* 🔴 头部行**自己就是折叠开关**（抄 AI Elements 的 Tool 组件）。
          以前每张卡在头部之下另起一行「查看输出（N 行）」——一屏七八张卡就是七八行同样的灰字，
          而那行字承载的信息只有一个数字。并进头部后：少一半行数，点击热区反而变大了一整行。
          A2：普通节点改轻行 —— 最小高 32px、水平内边距 12px，默认透明底无外框，悬停 bg-2。 */}
      <button
        type="button"
        disabled={!canToggle}
        onClick={canToggle ? () => setOpen((v) => !v) : undefined}
        className={
          "w-full flex items-center gap-2 min-h-[32px] px-3 text-[12px] text-left rounded-card" +
          (canToggle ? " hover:bg-bg-2 cursor-pointer" : "")
        }
      >
        <Icon size={14} className={"shrink-0 " + (item.isError ? "text-danger-400" : toolTone(item.name))} />
        {/* 🔴 `shrink-0 whitespace-nowrap` 不是样式偏好，是防「运 行 命 令」竖排。
            flex 子项默认 `min-width:auto` —— 右边那条长命令**拒绝收缩到内容宽度以下**，
            于是压力全转嫁给左边这个没设 nowrap 的中文标签，被挤成一列一个字。
            中文没有词边界，任何两字之间都是合法断点，所以中文标签是这套布局里最先塌的一环，
            而英文 `Run command` 有空格、塌得没那么难看 —— 开发机切英文界面看不出来。
            右边的 `min-w-0` 是让 `truncate` 真的生效（没有它 truncate 是装饰）。 */}
        <span className="text-ink-2 shrink-0 whitespace-nowrap">
          {item.name ? (TOOL_LABELS[item.name] ? t(TOOL_LABELS[item.name]) : item.name) : t("工具")}
        </span>
        {/* 路径：目录那截随便砍，文件名那截 shrink-0 永不收缩（见 splitPath 头注） */}
        {hintIsPath(item.name) && base ? (
          <span className="flex items-baseline min-w-0 flex-1 font-mono text-[12px]">
            <span className="truncate text-ink-3">{dir}</span>
            <span className="shrink-0 text-ink-3">{base}</span>
          </span>
        ) : (
          <span className="text-ink-3 truncate font-mono text-[12px] min-w-0 flex-1">{hint}</span>
        )}
        {item.historyTrimmed && <span className="text-ink-3">{t("已精简工具记录")}</span>}
        {canToggle && (
          <span className="shrink-0 flex items-center gap-0.5 text-[10.5px] text-ink-5">
            {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
            {t("{n} 行", { n: lines })}
          </span>
        )}
        <span className={"shrink-0 flex items-center gap-1 text-[11px] " + statusTone}>
          <StatusIcon size={12} className={!item.done ? "animate-spin" : ""} />
          {statusLabel}
        </span>
      </button>
      {/* Edit/Write → 内联 diff。例外条款：diff 保留原有可见性，不藏进普通过程行。 */}
      {isEdit && input && !item.historyTrimmed && (
        <DiffView
          path={input.file_path || input.path || ""}
          oldStr={input.old_string ?? ""}
          newStr={input.new_string ?? input.content ?? ""}
        />
      )}
      {/* 「看得见的产出」：干完活产出的文件，给一条真能拿到手的路。
          文件类工具看路径，Bash 看输出里认得出的产出文件（认不出就不给按钮）。
          例外条款：产物卡保留原有可见性，不藏进普通过程行。 */}
      {item.done && !item.isError && (() => {
        return toolFiles(item, cwd).map((p) => <ProducedFile key={p} path={p} onPreview={onPreview} trackImage />);
      })()}
      {/* 输出本体。开关已并进头部行 —— 这里不再单独占一行（见头部那段注释）。
          A2：展开区 bg-1、12px 等宽、行高 18px、最大高 192px，保留原截断提示。 */}
      {showOut && item.output && (
        <pre className="px-3 pb-2 pt-2 text-[12px] leading-[18px] text-ink-3 font-mono whitespace-pre-wrap max-h-48 overflow-y-auto border-t border-white/[0.05] bg-bg-1">
          {item.output.length > 2000 ? item.output.slice(0, 2000) + t("\n…（已截断）") : item.output}
        </pre>
      )}
    </div>
  );
}

/* ---- 「看得见的产出」 ------------------------------------------------------
 * Claude/Codex 干完活以前只留一行 `Write: xxx.html ✓` —— 写出来的网页点不开、
 * 跑脚本出的图看不见，只有轻助手那侧有预览。这两个小函数就是把「产出」认出来。
 * ------------------------------------------------------------------------- */

/** 字节数 → 人话。顺带当「这文件是不是空的」的判据：0 字节的成品就是没做成。 */
function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// 路径只来自本轮已结束的写入和命令。文件可能早已存在，不能据此认定任务完成。
export function ReviewFiles({ tools, cwd, onPreview }: {
  tools: { name: string; path?: unknown; output?: string }[]; cwd?: string; onPreview?: (p: string) => void;
}) {
  const { t } = useI18n();
  const [limit, setLimit] = useState(3);
  const paths = useMemo(() => {
    const paths = new Set<string>();
    for (const tool of tools) {
      const written = /^(write|edit|multiedit|write_file|edit_file|create_document)$/i.test(tool.name);
      const command = /^(bash|run_command|shell|exec_command|command_execution)$/i.test(tool.name);
      if (!written && !command) continue;
      for (const path of outputPaths(written ? tool.path : undefined, command ? tool.output : undefined, cwd)) {
        if (path.length <= 2048 && /^(?:[a-z]:[\\/]|\/(?![\\/]))/i.test(path)) paths.add(path);
      }
    }
    return Array.from(paths).reverse();
  }, [tools]);
  if (!paths.length) return <p>{t("本轮未识别到输出文件路径，请核对工作文件夹。")}</p>;
  return <div data-testid="review-files">
    <p>{t("本轮涉及的文件，请核对内容和修改时间。")}</p>
    {paths.slice(0, limit).map(path => <ProducedFile key={path} path={path} onPreview={onPreview} review />)}
    {paths.length > limit && <button type="button" className="text-accent hover:underline"
      onClick={() => setLimit(n => n + 3)}>{t("查看更多文件")}</button>}
  </div>;
}

/**
 * 成品卡片 —— 「做完了 → 这是成品 → 拿得到手」的最后一步。
 *
 * 办公活（PPT/Word/Excel）以前到这儿就断了：右侧面板渲染不了这些格式，于是一个按钮都没有，
 * 文件躺在磁盘某处，客户既不知道在哪也打不开。所以这里按格式给**不同的路**：
 * 能渲染的给「预览」（走宿主右侧面板），不能渲染的给「打开」（交给 Word/PPT），
 * 以及永远都有的「在文件夹中显示」—— 那是遇到任何意外时都成立的退路。
 *
 * **先问后端文件在不在，再决定给不给按钮**：AI 报的路径可能压根不存在（说完就忘、或写错目录）。
 * 「点了必失败的按钮比没有按钮更伤」是这一块既有的原则，办公产物同样适用。
 * 0 字节也当没做成 —— 一个打开就是空白的 PPT，比没有更让人恼火。
 */
export function ProducedFile({ path, onPreview, trackImage, review }: { path: string; onPreview?: (p: string) => void; trackImage?: boolean; review?: boolean }) {
  const { t } = useI18n();
  type FileInfo = { exists: boolean; size: number; openable: boolean; modifiedMs?: number | null };
  const [info, setInfo] = useState<FileInfo | null>(null);
  const [err, setErr] = useState("");
  // 「⋯」菜单：**一个主按钮 + 其余收起来**。
  // 客户原话是「简化是要的，文件预览和打开是要的，复制也要」—— 这三件事互相打架：
  // 全平铺就是一排六个按钮（比现在还挤），全收起来又等于没有。所以主路径（预览）留在外面，
  // 其余（换个程序打开 / 复制路径 / 复制内容 / 在文件夹里找它）收进菜单，用的是
  // 文件面板右键菜单那套**同一批后端命令**，没有第二份实现。
  const [menu, setMenu] = useState(false);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const [copied, setCopied] = useState("");
  const isImage = previewableExt(path) === "image";
  const [attempt, setAttempt] = useState(0);
  const [imgSrc, setImgSrc] = useState("");
  const [previewFailed, setPreviewFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    setInfo(null);
    setPreviewFailed(false);
    setImgSrc("");
    setErr("");
    void (async () => {
      const request = invoke<FileInfo>("produced_file_info", { path });
      const file = await (review ? readForReview(request) : request.catch(() => null));
      if (!alive) return;
      setInfo(file ?? { exists: false, size: 0, openable: false });
      if (review || !isImage || !file?.exists || !file.size) return;
      try {
        await invoke("allow_fs_preview", { path, fileOnly: true });
        if (alive) setImgSrc(convertFileSrc(path));
      } catch {
        if (alive) setPreviewFailed(true);
      }
    })();
    return () => { alive = false; };
  }, [path, isImage, attempt, review]);

  const recheck = (
    <button type="button" className="ml-2 text-accent hover:underline" onClick={() => setAttempt((n) => n + 1)}>
      {t("重新检查文件")}
    </button>
  );
  if (!info) return review ? <p>{t("正在检查文件…")}</p> : null;
  if (!info.exists || !info.size) {
    if (review) return <p className="break-all text-ink-2">{t("文件无法访问或为空。")}{recheck}<br />{path}</p>;
    if (!isImage || !trackImage) return null;
    return (
      <div role="status" className="mx-3 mb-2 break-all text-[12px] text-ink-3">
        {t("未找到原图或文件为空，请检查原路径。")}{recheck}
        <div className="mt-1 select-text font-mono">{path}</div>
      </div>
    );
  }
  const kind = onPreview ? previewableExt(path) : "";
  const name = path.split(SEP_RE).pop() || path;
  const ext = (path.split(/[?#]/)[0].split(".").pop() ?? "").toLowerCase();
  const act = (cmd: string) => invoke(cmd, { path }).catch((e) => setErr(String(e)));
  const flash = (m: string) => {
    setCopied(m);
    setTimeout(() => setCopied(""), 1600);
  };
  /** 文本类才给「复制内容」—— 对 .docx/.png 复制出来的是一堆乱码，那不叫功能。 */
  const textLike = ["txt", "md", "csv", "json", "log", "html", "htm", "svg", "srt", "yaml", "yml", "xml", "js", "ts", "py", "sh", "bat", "ps1"].includes(ext);

  const menuItems: { label: string; run: () => void }[] = [
    ...(info.openable ? [{ label: "用默认程序打开", run: () => void act("open_produced_file") }] : []),
    { label: "在资源管理器中显示", run: () => void act("reveal_produced_file") },
    { label: "用 VS Code 打开", run: () => void invoke("open_dir_external", { path, app: "vscode" }).catch((e) => setErr(String(e))) },
    { label: "复制路径", run: () => void copyToClipboard(path).then((ok) => flash(ok ? t("路径已复制") : t("复制失败"))) },
    ...(textLike
      ? [{
          label: "复制内容",
          run: () =>
            void invoke<string>("read_text_file", { path })
              .then((s) => copyToClipboard(s))
              .then((ok) => flash(ok ? t("内容已复制") : t("复制失败")))
              .catch((e) => setErr(String(e))),
        }]
      : []),
  ];

  return (
    <div className="mx-3 mb-2 -mt-0.5 rounded-lg border border-accent/25 bg-accent/[0.06] px-2.5 py-2">
      <div className="flex items-center gap-1.5 min-w-0">
        <FileEdit size={12} className="text-accent shrink-0" />
        <span className="text-[11.5px] text-ink-1 font-medium truncate" title={path}>
          {name}
        </span>
        <span className="text-[10.5px] text-ink-4 shrink-0">{fmtSize(info.size)}</span>
      </div>
      {review && info.modifiedMs != null && <p className="text-[11px] text-ink-3">
        {t("修改于 {time}", { time: new Date(info.modifiedMs).toLocaleString() })}
      </p>}
      {previewFailed && (
        <div role="status" className="mt-1.5 text-[12px] text-ink-3">
          {t("无法显示缩略图，可检查原文件。")}{recheck}
        </div>
      )}
      {imgSrc && !previewFailed && (
        <img
          src={imgSrc}
          alt={name}
          onError={() => setPreviewFailed(true)}
          onClick={() => onPreview ? onPreview(path) : info.openable && void act("open_produced_file")}
          className="mt-1.5 max-h-[180px] max-w-full rounded-md border border-white/[0.08] cursor-zoom-in object-contain"
        />
      )}
      <div className="flex items-center gap-1.5 flex-wrap mt-1.5">
        {kind && onPreview && (
          <button
            onClick={() => onPreview(path)}
            className="inline-flex items-center gap-1 h-6 px-2 rounded-md bg-accent/15 border border-accent/30 text-accent text-[11px] hover:bg-accent/25"
          >
            <Eye size={11} />{" "}
            {kind === "web"
              ? t("预览网页")
              : kind === "video"
                ? t("预览视频")
                : kind === "doc"
                  ? t("预览")
                  : t("看这张图")}
          </button>
        )}
        {/* 没有预览路（办公三件套之外的、渲染不了的）时，「打开」升级成主按钮 ——
            那种情况下它就是唯一能把成品拿到手的动作，不该躲在菜单里。 */}
        {!kind && info.openable && (
          <button
            onClick={() => act("open_produced_file")}
            className="inline-flex items-center gap-1 h-6 px-2 rounded-md bg-accent/15 border border-accent/30 text-accent text-[11px] hover:bg-accent/25"
            title={t("用电脑上的默认程序打开")}
          >
            <Play size={11} /> {t("打开")}
          </button>
        )}
        <div>
          {/* 🔴 菜单必须走 AnchoredMenu（fixed），**不能用 absolute**：这张卡片本身是
              `rounded-card … overflow-hidden`，absolute 的菜单会被整块裁掉，客户看到的是
              「点了没反应」。调 z-index 没用 —— overflow 裁剪跟 z 无关。 */}
          <button
            ref={menuBtnRef}
            onClick={() => setMenu((v) => !v)}
            className="inline-flex items-center gap-1 h-6 px-2 rounded-md border border-white/[0.10] text-ink-3 text-[11px] hover:text-ink-0 hover:border-accent/40"
            title={path}
          >
            <FolderOpen size={11} /> {t("打开方式 / 复制")}
            <ChevronDown size={10} />
          </button>
          {menu && (
            <AnchoredMenu anchorRef={menuBtnRef} onClose={() => setMenu(false)} items={menuItems} t={t} />
          )}
        </div>
        {copied && <span className="text-[10.5px] text-accent">{copied}</span>}
      </div>
      {err && <div className="mt-1 text-[10.5px] text-warning-700 dark:text-warning-400">{err}</div>}
    </div>
  );
}

/** 这个扩展名算不算「成品」—— 值得在对话里给一条**拿到手**的路。
 *
 *  比 `previewableExt` 宽一截，因为办公三件套（docx/pptx/xlsx）右侧面板根本渲染不了，
 *  可客户要的本来就不是预览而是**打开**。以前只按「能不能预览」发按钮，
 *  结果办公活做完了对话里一个按钮都没有 —— 文件躺在磁盘某处，客户不知道在哪。
 *  真正能不能打开由后端白名单说了算（`fs.rs::OPENABLE_EXTS`），这里只负责「值不值得认出来」。 */
export function deliverableExt(p: string): boolean {
  const ext = (p.split(/[?#]/)[0].split(".").pop() ?? "").toLowerCase();
  return (
    !!previewableExt(p) ||
    ["docx", "doc", "pptx", "ppt", "xlsx", "xls", "csv", "pdf", "md", "txt", "zip", "srt", "mp3", "wav", "dwg", "dxf"].includes(ext)
  );
}

/** 这个扩展名值不值得给一个「预览」按钮。**只列右侧面板真渲染得了的** ——
 *  挂一个点了只出乱码的按钮，比没有按钮更伤。
 *
 *  🔴 「doc」那一档直接用 redline 自己导出的 `REDLINE_EXTS`（registry 的 `EXT_TO_FORMAT` 键）。
 *  这里原本抄了一份清单，加格式时只改一边就会漂 —— 抄的那份到 2026-08-17 已经漏了
 *  `md`/`ico`/`avif`，而 viewer 明明渲染得了（宪法第 8 条）。 */
export function previewableExt(p: string): "" | "web" | "image" | "video" | "doc" {
  const ext = (p.split(/[?#]/)[0].split(".").pop() ?? "").toLowerCase();
  if (["html", "htm", "svg"].includes(ext)) return "web";
  if (["png", "jpg", "jpeg", "webp", "gif", "bmp"].includes(ext)) return "image";
  if (["mp4", "webm", "mov"].includes(ext)) return "video";
  if (REDLINE_EXTS.includes(ext)) return "doc";
  return "";
}

/** 从 Bash 输出里认出「刚生成的那个文件」。
 *
 *  只认两种**明确的**形态，绝不拿正则去扫整段输出碰运气：
 *   ① uking-aigc 那类脚本的 `--json` 收尾：`{"ok":true,"file":"D:/x/a.png"}`
 *   ② 独占一行、且整行就是一个带盘符/斜杠的可预览文件路径
 *  宽松匹配会从日志里挖出一堆不存在的路径，做成一排点了必失败的按钮 ——
 *  那比没有按钮更伤。取最后一个：一条命令可能产出多个，最后那个才是最终成品。 */
/**
 * 从 Bash 输出里认出「刚生成的那个文件」。
 *
 * 只认两种**明确的**形态，绝不拿正则扫整段输出碰运气：
 *  ① uking-aigc 那类脚本的 `--json` 收尾：`{"ok":true,"file":"D:\\x\\a.png"}`
 *  ② 独占一行、整行就是一个带分隔符的可预览文件路径
 * 宽松匹配会从日志里挖出一堆不存在的路径，做成一排点了必失败的按钮 —— 那比没有按钮更伤。
 * 多个产出取最后一个：一条命令可能产出中间件，最后那个才是成品。
 *
 * 下面三个正则用 String.raw 定义，别在字面量里手写反斜杠 ——
 * `[\/]` 在字符类里只等于 `/`（反斜杠被当转义吃掉），Windows 路径会全漏。
 */
const NEWLINE_RE = new RegExp(String.raw`\r?\n`);
const WS_RE = new RegExp(String.raw`\s`);
const SEP_RE = new RegExp(String.raw`[\\/]`);

export function producedFiles(output?: string, max = 3): string[] {
  if (!output) return [];
  const hits: string[] = [];
  // JSON 里的反斜杠是转义过的（"D:\\x\\a.png"），还原成真路径。
  // `html` 也认：`gen-pptx.mjs` 出的是**一对**产物 —— .pptx 是交付物、.预览.html 是能秒开的那份。
  // 只认最后一个的话，客户永远只拿到其中一个，另一个躺在磁盘上没人知道。
  for (const m of output.matchAll(/"(?:file|path|output|html|preview)"\s*:\s*"([^"]+)"/g)) {
    const p = m[1].replace(/\\\\/g, "\\");
    if (deliverableExt(p)) hits.push(p);
  }
  if (!hits.length) {
    for (const line of output.split(NEWLINE_RE)) {
      const s = line.trim().replace(/^["']|["'],?$/g, "");
      if (!s || WS_RE.test(s)) continue; // 带空格的多半是句子，不是路径
      if (!SEP_RE.test(s)) continue; // 没有任何路径分隔符 = 光一个文件名，没法定位
      if (deliverableExt(s)) hits.push(s);
    }
  }
  // 去重保序；超过上限只留**最后 max 个** —— 一条命令常先产中间件（分镜图/临时片段）再产成品，
  // 越靠后越可能是客户真正要的那个。全列出来会把成品淹在一排中间件里。
  const uniq = Array.from(new Set(hits));
  return uniq.length > max ? uniq.slice(-max) : uniq;
}

function toolHint(name: string, input: any): string {
  if (!input) return "";
  if (name === "Bash") return input.command ?? "";
  if (name === "Read" || name === "Edit" || name === "Write") return input.file_path ?? input.path ?? "";
  if (name === "Grep") return input.pattern ?? "";
  if (name === "Glob") return input.pattern ?? "";
  if (name === "WebFetch") return input.url ?? "";
  return "";
}

/** 这个提示是不是一条路径 —— 是的话要保住文件名（见 splitPath）。 */
function hintIsPath(name: string): boolean {
  return name === "Read" || name === "Edit" || name === "Write" || name === "NotebookEdit";
}

/**
 * 拆成「目录 / 文件名」两截。
 *
 * 🔴 为什么不能直接 `truncate`：CSS 砍的是**尾巴**，而路径的信息量全在尾巴上。
 * 客户看到的是 `/Users/<客户名>/Documents/GitHub/<项目>/src/lib/auto-chart/<文件名>…`
 * —— 一屏七八张卡，每张都以同样的前缀开头、都在同一个位置被砍断，
 * 于是「AI 到底动了哪个文件」这件事在界面上**不存在**。
 * 拆开之后目录那截可以随便砍（丢中间层级无所谓），文件名那截 `shrink-0` 永不收缩。
 */
function splitPath(p: string): [string, string] {
  const s = p || "";
  const i = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
  return i < 0 ? ["", s] : [s.slice(0, i + 1), s.slice(i + 1)];
}

/**
 * 工具分三档配色 —— 判据是**它对你的机器做了什么**，不是它属于哪个 SDK 分类。
 *
 * 一屏十几张卡以前全是同一个 accent 蓝，人只能逐字读标签才知道哪张要紧。
 * 现在：只读的退到中性色（看看而已，不该抢注意力）、写文件的用主色（有产出）、
 * 在你机器上执行命令的用警示色（最该多看一眼的那类）。
 */
function toolTone(name: string): string {
  if (name === "Write" || name === "Edit" || name === "NotebookEdit") return "text-accent-400";
  if (name === "Bash" || name === "KillShell" || name === "SlashCommand" || name === "Task") return "text-warning-400";
  return "text-ink-4";
}
