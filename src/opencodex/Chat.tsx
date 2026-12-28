/**
 * **U-Chat** —— 工作台里的 GUI 对话框（直连虾盘云：后端 agent/chat.rs curl 流式 + 工具循环 + 审批模式 + Channel）。
 *
 * 命名：U-Workspace（工作台整体）/ **U-Chat（就是本文件这一块 + panels/ChatPanel.tsx）** / U-CLI（终端）。
 * 约定与理由见 `components/Sidebar.tsx` 的 CORE 注释 —— 一份真相源，这里只是指路。
 *
 * 【Codex 式工作台】中间对话 + 右侧可滑出「多终端 / 文件树 / 浏览器」。
 * 工具：读写文件、新建办公成品、检查与管理本机 AI 工具、运行命令。
 * 默认自动新建成品，其余写操作交给用户确认。
 *
 * 【U-Workspace 模块】本文件是 U-Workspace（AI 工作台）的对话引擎，随工作台一起收进 opencodex/ 独立演进。
 * 右侧面板只剩终端（TermPanel），display 切换保活（切面板不杀 PTY）。
 * 自包含，删掉只动 App.tsx + Sidebar.tsx。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Bot, Check, ChevronRight, Copy, FileText, Film, FolderOpen, Image as ImageIcon, Loader2, Maximize2, MessageSquare, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Paperclip, RotateCcw, ShieldCheck, Sparkles, Terminal, X, ZoomIn, ZoomOut } from "lucide-react";
import { cn } from "../lib/cn";
import { legacyChatKey, promptTitle, rememberChatEngine, savedChatEngine } from "./session";
import { trimHistoryForPayload } from "./historyTrim";
import { useViewport } from "../lib/useViewport";
import { priceyModelHint } from "../lib/models";
import { isFeatured } from "../lib/featuredModels";
import { useXiapanModels } from "../lib/useXiapanModels";
import { SkillIntro, SkillOutput, draftText, skillInstructions } from "./CreatorSkill";
import { creationSkills } from "../lib/creationGroups";
import { copyToClipboard } from "../lib/clipboard";
import { useDropZone, pathsToText } from "../lib/fileDrop";
import { describeImages, fileLabel, ImageDescribeError, isImageFile, visionErrorText } from "../lib/vision";
import { PendingImageChips, usePasteImages, usePendingImages } from "./PendingImages";
import { MiniMd } from "../lib/miniMd";
import { TermPanel, type TermPanelApi } from "./panels/TermPanel";
import { ChatPanel, ProducedFile, ReviewFiles, deliverableExt, humanizeError, isQuotaErrorText, producedFiles } from "./panels/ChatPanel";
// 相对路径 → 绝对路径只此一份实现（终端链接和这里用同一个，跨平台分隔符也在它里面判）
import { resolvePath } from "./term/fileLinks";
import { ENGINE_TUI_CMD, type Engine } from "./types";
import { DiffView } from "./panels/DiffView";
import { QuickPrompts } from "./QuickPrompts";
import { useComposerMenu } from "./ComposerMenu";
import { AttachButton, Composer } from "./Composer";
import { buildSystemPrompt } from "./experts";
import { deliver, takeHandoff, type Handoff } from "./handoff";
import { TurnRecovery, ackSavedTurns, finishTurn, invokeTurn, lastUser, latestGap, pendingTurn, recordEvent, turnGap, validStoredGap, type Stage, type TurnEnd, type TurnGap } from "./TurnRecovery";
import { releaseYield, reportTermWidth } from "../lib/yieldChain";
import type { ProviderPreset } from "../Wizard";
import type { DeviceKey } from "../lib/types";
import { useI18n } from "../i18n";
import { initOtel, wrapGenAICall } from "../lib/otel/tracer";
import { creationSkillFor, enqueueSessionSave, followsDriver, setFollowDriver, getSessionUiState, isSessionClosing, patchSessionUiState, registerSessionFlusher, setSessionBusy } from "./sessionSaveBus";

// 对话大脑：uking=自家虾盘云直连(轻快·作图·小白)；claude=驱动真身 Claude Code(结构化卡片,agent/claude.rs)；
// codex/hermes=在中间开真身 CLI 的 TUI 终端(组合调用最强工具;需先在装 AI/虾盘云一键配好该工具)
// 类型定义在 `types.ts`，这里 re-export 保持既有引用不变。
export type { Engine };
// 成本提示：claude / codex 底层都走 deepseek-v4-flash(delegation_env 注入,省·免配置)，
// 模型真相源是 providers.rs 的虾盘云 preset，别在这儿另写一个。Codex 走的是
// `deepseek-v4-flash-codex`（/v1/responses 只有这条 type=1 直连渠道认，裸名 500）。
// 主力推 Claude Code：同样的钱，它的结构化卡片/工具循环最成熟。
export const ENGINES: { id: Engine; label: string }[] = [
  { id: "claude", label: "Claude Code（推荐·最强·已免配）" },
  { id: "uking", label: "U-King 轻助手（文档、表格与装机）" },
  { id: "codex", label: "Codex（已免配·换个脑子试试）" },
  // ★ 2026-08-16 补的第二条 Claude 路：以前「对话框底下就是终端」只有 Hermes 有，
  // 而 Hermes 不是大多数人真正想在终端里用的那个 —— 他们想要的是**原味 Claude Code**
  // （`/` 指令、计划模式、自己的审批流）。上面那条 `claude` 是我们代驱动的卡片壳，
  // 这条是把它本人摆出来。同一个工具、同一个 Key，差的只是壳（见 types.ts::Engine 的注释）。
  { id: "claude-cli", label: "Claude Code 终端（原味 TUI·老手推荐）" },
  { id: "hermes", label: "Hermes 终端（自带记忆）" },
];
// 2026-10-04 用户拍板：U-Chat 只留 Claude Code、保持简单。其余引擎走「冻→藏→摘」先藏：
// ENGINES / Engine 类型 / 各面板代码都不动（还要拿 ENGINES 查 label），只是顶栏「大脑」下拉不再提供入口。
export const PICKABLE_ENGINES: Engine[] = ["claude"];

type TextItem = { type: "text"; gap?: TurnGap; queued?: string[]; role: "user" | "assistant"; content: string; detail?: string; needRecharge?: boolean; isError?: boolean };
type ToolItem = { type: "tool"; name: string; phase: "running" | "done" | "error" | "unconfirmed"; prompt?: string; path?: string; command?: string; output?: string; b64?: string; url?: string; message?: string; oldStr?: string; newStr?: string; isNew?: boolean };
type ApprovalItem = { type: "approval"; id: string; tool: string; action?: string; inputKeys?: string[]; path?: string; bytes?: number; command?: string; decided?: "pending" | "approved" | "rejected" | "expired"; oldStr?: string; newStr?: string };
type Item = TextItem | ToolItem | ApprovalItem;
type RightKind = "terminal";

// 模型清单来自 `lib/models.ts`（Manager「换模型」/ ProviderSwitch 用的是同一份）——
// 这儿原先自己抄了 5 条，其中 `gpt-5.6-luna` 正是把客户余额打穿的那一档，而抄的那份
// 既没有「贵/慎用」提示也没有看图模型。同一事实两份实现，迟早漂移（宪法第 8 条）。
const DEFAULT_MODEL = "deepseek-flash";
// 只跨会话记住低权限选择，自动编辑和全授权仅本会话有效。
function preferredLiteMode() {
  try { return localStorage.getItem("uking.lite.approval") === "ask" ? "ask" : "smart"; }
  catch { return "smart"; }
}
const MODES = [
  { id: "smart", label: "智能（新建成品免确认）" },
  { id: "ask", label: "每步确认（最安全）" },
  { id: "auto", label: "自动（写文件自动·命令仍问）" },
  { id: "full", label: "全授权（都不问）" },
];
// 按钮上写人话（客户认「终端」不认「U-CLI」），tooltip 里带代号 —— 代号是给报 bug /
// 看文档时**指认是哪一块**用的，不是拿来教育客户的。命名约定见 Sidebar.tsx 的 CORE 注释。
const RIGHT_META: { kind: RightKind; label: string; title: string; icon: typeof Terminal; needsWs: boolean; lab?: boolean }[] = [
  { kind: "terminal", label: "终端", title: "终端（U-CLI）", icon: Terminal, needsWs: true },
  // 「文件」文件树 2026-10-21 从右侧入口撤掉（用户口径：工作台要精简，不常用的去掉）。
  // 「创作」面板 2026-08-23 撤掉 —— **能力一点没动**，`Create.tsx` 回到侧栏「AI 创作」独立页。
  //
  // 它 08-21 从侧栏搬进这里，理由是「和 U-Chat 是同一件事的两个入口」。撤回的理由是用户反馈
  // 「客户希望留在侧栏」，而**两边都挂同一个 `Create.tsx` 不是个选项**：它内部带落盘历史和
  // 「进行中」保活状态，挂两处就是两份互不相通的状态 —— 客户在这边出的图在那边看不到，
  // 这种不一致比少一个入口更难解释。**一个能力一个入口。**
  //
  // 上一版这段注释记着「搬而不是删」的原因，那条依然成立、也依然被遵守：U-Chat 自带的
  // `generate_image` 是残废版（模型写死 gpt-image-2、尺寸写死 1024x1024、没有图生图），
  // Draw/Video/QrMerge 那一整排行为（参考图多图融合、画质、模型选择、历史落盘、境外 CDN
  // 取不回时的指路）**一行都没删**，只是回到侧栏那一页去了。
  //
  // 专家卡 route 指向作图/视频时切侧栏 tab，那条路在 `UWorkspace.summon()`（不在本组件里 ——
  // 会话是常驻挂载的，让它有导航权就是「每次进工作台被弹回作图页」那个 bug）。
];

// 起手词已挪到 `QuickPrompts.tsx`（两级：场景 tab + 该场景 7 条），轻助手和 Claude/Codex 共用一份。

// 跨轮历史裁剪在 `historyTrim.ts`：12 万字符掐头留尾 + 硬截断上界，纯函数可直跑边界测试。
function toApiMessages(items: Item[], systemText: string) {
    const msgs: { role: string; content: string }[] = [];
    for (const it of items) if (it.type === "text" && it.content && !it.isError) msgs.push({ role: it.role, content: it.content });
    return trimHistoryForPayload(msgs, systemText);
}
const fileToolLabel: Record<string, string> = { create_document: "已生成文件", uking_action: "管理 AI 工具", list_dir: "列目录", read_file: "读文件", write_file: "写文件", edit_file: "改文件", run_command: "跑命令" };

/** 行数（折叠摘要用）。 */
const lineCount = (s?: string | null) => (s ? s.split("\n").length : 0);

/** 操作详情默认折叠（测试报告 #002：bash/edit/write 详情全量平铺，几步下来对话全是墙）。
 *  摘要一行常驻（干了什么/多少行），点开才见全文 —— 审批卡和完成卡共用这一个。 */
function ToolDetail({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-1.5 min-w-0">
      <button onClick={() => setOpen((v) => !v)} className="inline-flex items-center gap-1 text-[11px] text-ink-4 hover:text-ink-1">
        <ChevronRight size={11} className={cn("transition-transform", open && "rotate-90")} /> {label}
      </button>
      {open && children}
    </div>
  );
}

// 对话历史持久化 —— **后端文件化为主，localStorage 只作旧数据迁移源**（2026-08-25）。
//
// 历史版本只写 localStorage，有三个结构性病（fable5 架构评审实锤）：
// ① 配额满静默丢历史（聊得越多越容易丢）；② 「新建对话」不落 tasks.json → 存档变孤儿
// 永不回收；③ 删除要反向扫全库找前缀。现在真相源是 `~/.uking/chats/<sid>.jsonl`
// （chatstore.rs：append 增量 / replace 全量 / load 读回 / delete 级联），localStorage
// 里的旧存档**首次读取时自动搬进后端并清掉**，一次迁移，之后 localStorage 不再增长。
//
// 裁剪规则不变：丢待批准项（重载后 approval id 失效）、去图片 b64（撑爆配额）、截超长输出。
function closePending(items: Item[]): Item[] {
  return items.map((it) => {
    if (it.type === "tool" && it.phase === "running") return { ...it, phase: "unconfirmed" };
    if (it.type === "approval" && !it.decided) return { ...it, decided: "expired" };
    if (it.type === "text" && it.queued) return { ...it, queued: undefined };
    return it;
  });
}

// 待发文字只附在存档的最后一条用户消息上。与本轮进度一起提交，绝不当成已发送的上下文。
function withQueue(items: Item[], queue: string[]): Item[] {
  if (!queue.length) return items;
  const i = lastUser(items);
  const row = items[i];
  if (row?.type !== "text") return items;
  const snapshot = [...items];
  snapshot[i] = { ...row, queued: queue };
  return snapshot;
}

function isChatArchive(rows: unknown): rows is Item[] {
  return Array.isArray(rows) && rows.every((it) => {
    if (it?.type === "text") return (it.role === "user" || it.role === "assistant") && typeof it.content === "string" && validStoredGap(it.gap)
      && (it.queued === undefined || (it.role === "user" && Array.isArray(it.queued) && it.queued.every((q: unknown) => typeof q === "string")));
    if (it?.type === "tool") return typeof it.name === "string" && typeof it.phase === "string"
      && (it.output == null || typeof it.output === "string");
    return it?.type === "approval" && typeof it.id === "string" && typeof it.tool === "string";
  });
}

function sanitizeForArchive(items: Item[]) {
  return items
    .filter((it) => it.type !== "approval")
    .map((it) =>
      it.type === "tool"
        ? { ...it, b64: undefined, oldStr: undefined, newStr: undefined, output: it.output && it.output.length > 4000 ? it.output.slice(0, 4000) + "\n…（历史已截断）" : it.output }
        : it,
    );
}
/** 旧 localStorage 存档读出（不删 key——删除只在水合合并确认后做，见组件内水合 effect）。 */
function readLegacyArchive(sessionId: string): Item[] | null {
  try {
    const raw = localStorage.getItem(legacyChatKey(sessionId));
    if (!raw) return null;
    const arr = JSON.parse(raw);
    return isChatArchive(arr) && arr.length > 0 ? arr : null;
  } catch {
    return null;
  }
}
/** 删旧 localStorage 存档（只在后端已确认有数据/已写入后调，绝不先删后写）。 */
function dropLegacyArchive(sessionId: string) {
  try { localStorage.removeItem(legacyChatKey(sessionId)); } catch { /* ignore */ }
}
/**
 * 同步初值：只有旧 localStorage 有数据时才先用它（水合 effect 会把 legacy 合进后端数据
 * 再统一 replace 落盘 + 删 key）；没有就给空数组等水合。**绝不在加载完成前触发保存。**
 */
function loadChatItemsSync(sessionId: string): Item[] {
  return readLegacyArchive(sessionId) ?? [];
}
async function fetchChatItems(sessionId: string): Promise<{ ok: true; items: Item[] } | { ok: false }> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const r = await invoke<unknown[]>("chat_archive_load", { sessionId });
      if (!isChatArchive(r)) throw new Error("Invalid chat archive");
      return { ok: true, items: r };
    } catch {
      if (attempt === 0) {
        await new Promise((resolve) => window.setTimeout(resolve, 200));
      }
    }
  }
  return { ok: false };
}
function saveChatItems(sessionId: string, items: Item[]): Promise<boolean> {
  const trimmed = sanitizeForArchive(items);
  return enqueueSessionSave(sessionId, trimmed).then(ok => {
    if (ok) ackSavedTurns(trimmed, sessionId, "chat");
    return ok;
  });
}

export function Chat({ onToast, sessionId = "native-chat", initialWorkspace = "", isActive = true, onKeepAliveChange, onTitle, onInstallClaude, onRecharge, taskName, onStatus, paneMode = "chat" }: { onToast?: (m: string) => void; sessionId?: string; initialWorkspace?: string; isActive?: boolean; /** 当会话存在存活终端、正在运行或有待落盘消息时通知宿主免于 LRU 淘汰 */ onKeepAliveChange?: (pin: boolean) => void; onTitle?: (t: string) => void; onInstallClaude?: () => void; onRecharge?: () => void; taskName?: string;
  /** 这一轮跑起来了 / 跑完了 / 跑挂了 —— 宿主拿去染左侧列表那个小圆点。不传也照常能用。 */
  onStatus?: (s: "running" | "idle" | "error") => void;
  /** 「对话工作台」vs「终端工作台」两个侧栏入口共用同一批会话：cli = 默认停在终端态
   *  （相当于自动收起 U-Chat 对话列，只见 U-CLI 终端），chat = 默认对话态。 */
  paneMode?: "chat" | "cli" }) {
  const { t } = useI18n();
  // 矮屏（见 lib/useViewport.ts）：顶栏和「按发送前该知道的两件事」那条在
  // 1366×768 上各自都还占着宽松间距，而对话正文只剩三四行。
  const { short } = useViewport();
  // 对话大脑：默认 Claude Code（世界级 agent，底层走虾盘云 deepseek·同计费·免配置）。
  // 2026-10-04 起大脑下拉只提供 Claude Code（其余引擎先藏不删）。没装 Claude 时下方会引导一键装。
  // 从内存态恢复：空闲会话被 LRU 淘汰再切回时保留用户选过的轻助手/引擎，不重置回默认 Claude。
  const [engine, setEngine] = useState<Engine>(() => getSessionUiState(sessionId).engine ?? savedChatEngine(sessionId));
  useEffect(() => {
    patchSessionUiState(sessionId, { engine });
  }, [sessionId, engine]);
  const [items, setItems] = useState<Item[]>(() => loadChatItemsSync(sessionId));
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const preparingRef = useRef(false);
  const [queue, setQueue] = useState<string[]>([]);
  const latestQueueRef = useRef(queue);
  latestQueueRef.current = queue;
  const [queuePaused, setQueuePaused] = useState(false);
  const savedQueueRef = useRef(queue);
  const latestSaveRef = useRef<Promise<boolean>>(Promise.resolve(true));
  // 后端水合 + 串行落盘策略：
  // - 水合只在确有 legacy 迁移或本地已有新消息时回写，且等写入成功后才删 legacy key；
  // - 流式期间 500ms 防抖并定期保留进度，收尾立即经 sessionSaveBus 串行提交快照；
  // - `savePending` 直到最新快照真正落盘成功才清零，确保宿主的 LRU 保活不会在写盘前解除；
  // - 向 sessionSaveBus 注册冲刷器，关闭归档前先等最终快照落盘完成再归档，杜绝卸载竞态。
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const loadedRef = useRef(false);
  const [hydrated, setHydrated] = useState(false);
  /** 水合重试计数：失败后靠它重跑上面的 effect（详见下面那段注释）。 */
  const [hydrateNonce, setHydrateNonce] = useState(0);
  const hydratedRef = useRef(false);
  const hydrateFailedRef = useRef(false);
  // 从磁盘读回或在派发前已提交的快照，同一份内容不再经流式保存重复写入。
  const storedItemsRef = useRef<Item[] | null>(null);
  const saveTimer = useRef<number | null>(null);
  const lastSaveAt = useRef(0);
  const [saveFailed, setSaveFailed] = useState(false);
  const saveEpochRef = useRef(0);
  const inFlightSaveRef = useRef(0);
  const [savePending, setSavePending] = useState(false);
  const savePendingRef = useRef(false);
  savePendingRef.current = savePending;
  const latestItemsRef = useRef(items);
  latestItemsRef.current = items;
  const pendingSaveInfoRef = useRef<{ sid: string; items: Item[]; epoch: number } | null>(null);

  const commitSave = useCallback((sid: string, snapshot: Item[], epoch: number): Promise<boolean> => {
    if (pendingSaveInfoRef.current && pendingSaveInfoRef.current.epoch <= epoch) {
      pendingSaveInfoRef.current = null;
    }
    lastSaveAt.current = Date.now();
    inFlightSaveRef.current += 1;
    const saved = saveChatItems(sid, snapshot);
    latestSaveRef.current = saved;
    return saved.then((ok) => {
      inFlightSaveRef.current = Math.max(0, inFlightSaveRef.current - 1);
      if (mountedRef.current && saveEpochRef.current === epoch) setSaveFailed(!ok);
      if (
        ok &&
        mountedRef.current &&
        saveEpochRef.current === epoch &&
        pendingSaveInfoRef.current === null &&
        inFlightSaveRef.current === 0
      ) {
        setSavePending(false);
      }
      return ok;
    });
  }, []);

  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;
  const tRef = useRef(t);
  tRef.current = t;

  useEffect(() => {
    loadedRef.current = false;
    hydratedRef.current = false;
    hydrateFailedRef.current = false;
    setHydrated(false);
    storedItemsRef.current = null;
    let alive = true;
    const hadLegacy = readLegacyArchive(sessionId) !== null;
    fetchChatItems(sessionId).then((res) => {
      if (!alive) return;
      if (!res.ok) {
        hydrateFailedRef.current = true;
        setQueuePaused(true);
        onToastRef.current?.(tRef.current("读取会话历史失败，请切换会话或稍后重试"));
        return;
      }
      const arr = res.items;
      const prev = latestItemsRef.current;
      let next: Item[];
      if (arr.length > 0 && prev.length > 0) {
        // 两边都有：以「更长的一方」为准（粗略但安全的启发——正常流程二者应相等）
        next = arr.length >= prev.length ? arr : prev;
      } else if (arr.length > 0) {
        next = arr;
      } else {
        next = prev; // 后端空：保留本地（可能是 legacy 初值或全新会话）
      }
      const needsWrite = next.length > 0 && (hadLegacy || next !== arr);
      const last = next[lastUser(next)];
      const restored = last?.type === "text" ? last.queued : undefined;
      if ((last?.type === "text" && last.gap) || restored?.length) setQueuePaused(true);
      if (restored?.length) {
        savedQueueRef.current = restored;
        setQueue((waiting) => waiting.length ? [...restored, ...waiting] : restored);
      }
      next = closePending(next);
      storedItemsRef.current = next;
      latestItemsRef.current = next;
      loadedRef.current = true;
      hydratedRef.current = true;
      setItems(next);
      setHydrated(true);
      if (needsWrite) {
        const epoch = ++saveEpochRef.current;
        setSavePending(true);
        void commitSave(sessionId, withQueue(next, savedQueueRef.current), epoch).then((ok) => {
          if (ok && hadLegacy) dropLegacyArchive(sessionId);
        });
      } else if (hadLegacy) {
        dropLegacyArchive(sessionId);
      }
    });
    return () => { alive = false; };
  }, [sessionId, commitSave, hydrateNonce]);

  // 水合失败后「切走再切回」并不会重挂载（LRU 保活最近 6 个），effect 也就不会重跑 ——
  // 那句「请切换会话或稍后重试」其实是条死路。这里在重新激活时补一次重试：
  // 成功会自己把 hydrateFailedRef 置回 false，失败态才会再进来，不会自激。
  useEffect(() => {
    if (isActive && hydrateFailedRef.current) setHydrateNonce((n) => n + 1);
  }, [isActive]);

  useEffect(() => {
    if (!loadedRef.current || !hydrated || preparingRef.current) return;
    const queueChanged = savedQueueRef.current !== queue;
    if (items === storedItemsRef.current && !queueChanged) return;
    savedQueueRef.current = queue;
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    if (items.length === 0) {
      pendingSaveInfoRef.current = null;
      if (inFlightSaveRef.current === 0) setSavePending(false);
      return; // 空列表不触发任何写
    }
    const epoch = ++saveEpochRef.current;
    const snapshot = withQueue(items, queue);
    pendingSaveInfoRef.current = { sid: sessionId, items: snapshot, epoch };
    setSavePending(true);
    // 持续输出不能无限推迟落盘。第一条和收尾立即存，流式期间每两秒至少留一次快照。
    const delay = busy && !queueChanged ? Math.min(500, lastSaveAt.current + 2000 - Date.now()) : 0;
    if (delay <= 0) {
      void commitSave(sessionId, snapshot, epoch);
      return;
    }
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null;
      void commitSave(sessionId, snapshot, epoch);
    }, delay);
    return () => {
      if (saveTimer.current !== null) {
        window.clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
    };
  }, [sessionId, hydrated, items, queue, busy, commitSave]);

  // 归档前主动冲刷：立即取消去抖、送入串行保存队列并等待落盘结果。
  useEffect(() => {
    return registerSessionFlusher(sessionId, () => {
      if (saveTimer.current !== null) {
        window.clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
      const pending = pendingSaveInfoRef.current;
      if (pending && pending.items.length > 0) {
        return commitSave(pending.sid, pending.items, pending.epoch);
      }
      if (savePendingRef.current && loadedRef.current && latestItemsRef.current.length > 0 && inFlightSaveRef.current === 0) {
        const epoch = ++saveEpochRef.current;
        return commitSave(sessionId, withQueue(latestItemsRef.current, savedQueueRef.current), epoch);
      }
      return Promise.resolve(true);
    });
  }, [sessionId, commitSave]);

  useEffect(() => () => {
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const pending = pendingSaveInfoRef.current;
    if (pending && pending.items.length > 0) {
      pendingSaveInfoRef.current = null;
      void saveChatItems(pending.sid, pending.items);
    }
  }, []);

  const [input, setInput] = useState(() => getSessionUiState(sessionId).draft ?? "");
  useEffect(() => {
    patchSessionUiState(sessionId, { draft: input });
  }, [sessionId, input]);
  const [describing, setDescribing] = useState(false);
  const [panelBusy, setPanelBusy] = useState(false);
  const describingCountRef = useRef(0);
  // 停止中保护 + 同步发送槽 + 轮次代次 + 轮次 ID：所有发送入口共走同步互斥槽，发送和停止携带同一个 turnId。
  const [stopping, setStopping] = useState(false);
  const inFlightRef = useRef(false);
  const stoppingRef = useRef(false);
  const turnGenRef = useRef(0);
  const activeTurnIdRef = useRef<string | null>(null);
  const stopHintTimer = useRef<number | null>(null);
  const recovery = useMemo(() => !busy && !preparing && hydrated ? latestGap(items) : undefined, [busy, preparing, hydrated, items]);
  const recoveryTail = useMemo(() => recovery ? items.slice(lastUser(items) + 1) : [], [items, recovery]);
  const reviewTools = useMemo(() => recoveryTail.filter((it): it is ToolItem =>
    it.type === "tool" && it.phase === "done"), [recoveryTail]);
  const restore = useCallback((gap: TurnGap, end: TurnEnd) => {
    if (inFlightRef.current || isSessionClosing(sessionId)) return;
    setItems(prev => latestGap(prev) === gap ? finishTurn(prev, turnGap(end, gap.stage ?? "await")) : prev);
  }, [sessionId]);
  const [model, setModel] = useState(() => getSessionUiState(sessionId).cloudModel ?? DEFAULT_MODEL);
  /**
   * Claude / Codex 那侧的模型覆盖。**从 `ChatPanel` 提上来的**（2026-08-18）——
   * 客户要「Claude Code 和 DeepSeek 模型选择合并在一起」，而大脑(engine) 的状态在这一层、
   * 模型的状态原来在 ChatPanel 里，**合并的前提是它们归同一个人管**。
   * 键沿用 ChatPanel 原来那个（`uking.chatpanel.model.<agent>`），老用户选过的不丢。
   */
  const [panelModel, setPanelModelRaw] = useState<Record<string, string>>(() => {
    const r: Record<string, string> = {};
    for (const a of ["claude", "codex"]) {
      try { r[a] = localStorage.getItem("uking.chatpanel.model." + a) ?? ""; } catch { r[a] = ""; }
    }
    if (followsDriver(sessionId)) r.claude = "";
    return r;
  });
  const setPanelModel = useCallback((agent: string, m: string) => {
    if (agent === "claude") setFollowDriver(sessionId, false);
    setPanelModelRaw((cur) => ({ ...cur, [agent]: m }));
    try { localStorage.setItem("uking.chatpanel.model." + agent, m); } catch { /* 配额满：不落盘也能用 */ }
  }, [sessionId]);
  // 「AI 设置 → 对话工作台」换模型时，工作台面板的常驻实例不会重挂载。
  // 监听同一个窗口的同步事件，避免磁盘已切换、对话框仍拿旧覆盖发请求。
  useEffect(() => {
    const sync = (ev: Event) => {
      const m = (ev as CustomEvent<{ model?: string }>).detail?.model ?? "";
      setFollowDriver(sessionId, false);
      setPanelModelRaw((cur) => ({ ...cur, claude: m }));
    };
    window.addEventListener("uking:workbench-model", sync);
    return () => window.removeEventListener("uking:workbench-model", sync);
  }, [sessionId]);

  /**
   * 「大脑 + 模型」合成**一个**选择器（2026-08-18，客户：「claudecode 和 deepseek 模型选择，
   * 合并在一起，放在目前的 deepseek 的位置」）。
   *
   * 🔴 为什么该合：拆成两个下拉是**把我们的实现细节漏给了用户** —— 在他脑子里
   * 「用 Claude Code 跑 DeepSeek Flash」是一件事，不是两件。分开还会造出一个
   * 他答不上来的问题：先选哪个？（选错顺序时模型列表还会变）。
   *
   * value 编码 `engine:model`。**冒号后面允许为空** = 「跟随驱动设置」，
   * 那是 Claude/Codex 的默认，不能丢（丢了等于强行替用户覆盖他在 AI 设置里配好的）。
   */

  /**
   * 框内只留**大脑**（5 项）。**模型进 `+`**（客户 2026-08-18：「太多了……把模型切换
   * 放到 + 里边去吧」）。
   *
   * 🔴 上一轮把大脑×模型做成笛卡尔积是错的：19 个模型 × 3 个大脑 = 61 项，
   * 一屏根本放不下（客户直接拍了张下拉盖住半个界面的图）。
   * **合并没错，错在合的维度** —— 「哪个脑子」是 5 选 1、是我们区别于 MiniMax/ClawX/
   * WorkBuddy 的东西（它们只有自己一个脑子，所以框内那个下拉就是模型）；
   * 「哪个模型」是 19 选 1、而且绝大多数人一辈子就用「跟随驱动设置」。
   * 常驻位给前者，抽屉给后者。
   */
  // 2026-10-21 用户口径：工作台顶部「大脑」下拉删掉 —— 现在只有 Claude Code 一个底座，没有可选项。

  /** 当前大脑吃不吃模型覆盖。TUI 那两个跑真身，传什么都不生效 —— 不给假开关。 */
  const brainTakesModel = engine !== "claude-cli" && engine !== "hermes";
  /**
   * 工作台跟着**「AI 设置」那份供应商库**走，不再写死虾盘云（2026-08-21）。
   *
   * 🔴 以前这里三层全绑死：模型下拉只列 `XIAPAN_MODELS`、Key 固定取设备钱包、
   * 后端端点是个 const。客户自己有小米 TokenPlan / DeepSeek 官方套餐，在「AI 设置」
   * 里配好、四个 CLI 都切过去了，**唯独工作台这个对话框还在拿我们的 Key 打我们的端点**。
   * 那不是「默认值」，那是把自己写进了别人的必经之路 —— 要开源、要让人放心用，
   * 这条得先拆掉：虾盘云仍是开箱默认（不配也能立刻用），但它只是选项之一。
   *
   * 不带 `tool` = 取全局那份（`save_provider` 本来就存全局的 ~/.uking/providers.json）。
   */
  /** 设备钱包那把 Key（虾盘云专用）。别家供应商用它自己的 `api_key`，见下面 `effectiveKey`。
   *  用 state 不用 ref：写 ref 不触发渲染，`effectiveKey` 会一直读到空串 ——
   *  「草稿恢复后不敲字、直接点发送」这条路就会一直报「还没拿到设备 Key」。 */
  const [deviceKey, setDeviceKey] = useState("");
  // 原来这里还存了一份完整的 DeviceKey 对象（`drawDeviceKey`）给右侧创作面板看余额/充值链接。
  // 面板 2026-08-23 撤回侧栏后没人要它了，一并删掉 —— 留着就是一个「谁在用？」的死状态。
  const [chatProviders, setChatProviders] = useState<ProviderPreset[]>([]);
  const [providerId, setProviderId] = useState("xiapan");
  const initFetchedRef = useRef(false);
  useEffect(() => {
    if (!isActive || initFetchedRef.current) return;
    initFetchedRef.current = true;
    let failed = false;
    const fail = () => { failed = true; };
    const providers = invoke<ProviderPreset[]>("list_providers", {}).then((ps) => setChatProviders(ps ?? [])).catch(fail);
    const deviceKeyCall = invoke<DeviceKey>("get_device_key").then((dk) => setDeviceKey(dk?.key ?? "")).catch(fail);
    // 失败一次就永久放弃的话，这个会话到卸载为止都没有供应商/Key —— 放行下次激活重试。
    void Promise.allSettled([providers, deviceKeyCall]).then(() => { if (failed) initFetchedRef.current = false; });
  }, [isActive]);
  const activeProvider = chatProviders.find((p) => p.id === providerId) ?? null;
  /** 虾盘云用设备钱包的 Key，别家用它自己填的那把。**绝不拿我们的 Key 去打别人的端点。** */
  const effectiveKey = activeProvider && !activeProvider.builtin_recharge
    ? (activeProvider.api_key ?? "")
    : deviceKey;
  /** 虾盘云传空 = 后端走缺省端点（保持历史行为，也少一处能填错的地方）。 */
  const effectiveBase = activeProvider && !activeProvider.builtin_recharge
    ? (activeProvider.openai_base || null)
    : null;

  /**
   * 选项 id 编码 `供应商::模型`。
   *
   * 为什么还是**一个**下拉而不是加一个「选供应商」：上一轮把「大脑 × 模型」做成两个下拉，
   * 结论是「合并没错，错在合的维度」。同理，「用小米的 mimo-v2.5」在客户脑子里是一件事，
   * 不是「先选小米、再选 mimo」两件 —— 拆开还会造出「先选哪个」这种他答不上来的问题。
   */
  const encodeModel = (pid: string, m: string) => `${pid}::${m}`;
  const uk = engine === "uking";
  /** 虾盘云的模型清单来自共享的模型目录（`useXiapanModels`：内嵌版 + 线上更新版）；别家就用它在「AI 设置」里填的那个默认模型。 */
  const { groups: xiapanGroups } = useXiapanModels();
  const xiapanId = chatProviders.find((p) => p.builtin_recharge)?.id ?? "xiapan";
  useEffect(() => {
    patchSessionUiState(sessionId, { cloudModel: providerId === xiapanId ? model : undefined });
  }, [sessionId, providerId, xiapanId, model]);
  const regular = xiapanGroups.flatMap(g => g.items.filter(m => !g.pricey || (uk && isFeatured(m.id))));
  const commonModels = [
    ...regular.map((m) => ({ id: encodeModel(xiapanId, m.id), label: t(m.label) })),
    // 客户自己配的那些家。没填 model 的不列 —— 列一个空模型只会打出一个看不懂的 400。
    ...chatProviders
      .filter((p) => !p.builtin_recharge && p.id !== "official" && p.model)
      .map((p) => ({ id: encodeModel(p.id, p.model), label: `${t(p.name)} · ${p.model}` })),
  ];
  const pickerList = uk
    ? commonModels
    : regular.map((m) => ({ id: m.id, label: t(m.label) }));
  // 首页两款直接列出，其余旗舰保留在「更多」。选择后仍展示费用提醒。
  const pickerPricey = xiapanGroups.filter((g) => g.pricey)
    .flatMap((g) => g.items)
    .filter(m => !uk || !isFeatured(m.id))
    .map((m) => ({ id: uk ? encodeModel(xiapanId, m.id) : m.id, label: t(m.label) }));
  const pickerValue = uk ? encodeModel(providerId, model) : (panelModel[engine] ?? "");
  // 🔴 当前值可能是目录里已经没有的模型（客户以前选过，后来目录收敛/下线了它；localStorage 里还记着）。
  // 菜单只按列表找当前项的名字，找不到会显示成「跟随驱动设置」—— 实际发出去的却还是那个旧模型。
  // 所以当前值不在列表里时，把它原样（裸 id）补成第一项，让界面如实说出正在用的是谁。
  const pickerListWithCurrent = pickerValue && ![...pickerList, ...pickerPricey].some((m) => m.id === pickerValue)
    ? [{ id: pickerValue, label: uk ? model : pickerValue }, ...pickerList]
    : pickerList;
  const modelPicker = brainTakesModel
    ? {
        value: pickerValue,
        allowFollow: !uk,
        list: pickerListWithCurrent,
        pricey: pickerPricey,
        onChange: (v: string) => {
          if (!uk) { setPanelModel(engine, v); return; }
          // 空 = 「跟随驱动设置」，uking 档不给这个选项，兜底回默认模型。
          const [pid, ...rest] = v.split("::");
          const m = rest.join("::");
          if (!v || !m) { setProviderId(xiapanId); setModel(DEFAULT_MODEL); return; }
          setProviderId(pid);
          setModel(m);
        },
      }
    : undefined;
  const [mode, setMode] = useState<string>(preferredLiteMode);
  const chooseMode = (next: string) => {
    setMode(next);
    if (next === "smart" || next === "ask") {
      try { localStorage.setItem("uking.lite.approval", next); } catch { /* 本次仍然生效 */ }
    }
  };
  const interruptions = useRef(0);
  useEffect(() => {
    if (!queue.length && !describing && !busy) setQueuePaused(false);
  }, [queuePaused, queue.length, describing, busy]);
  const [workspace, setWorkspace] = useState(initialWorkspace);
  const creation = useMemo(() => creationSkillFor(sessionId), [sessionId]);
  const systemText = useMemo(() => creation ? skillInstructions(creation) : buildSystemPrompt(!!workspace), [creation, workspace]);
  // 右侧面板：rightOpen 显隐；opened 记录挂载过的（保活）；ratio=对话列占比
  const [rightKind, setRightKind] = useState<RightKind>("terminal");
  const [rightOpen, setRightOpen] = useState(false);
  const [opened, setOpened] = useState<Set<RightKind>>(new Set());
  // 只要会话开过终端（含原味 TUI）、正在跑对话/停止收尾、或存在待落盘消息，通知宿主免于 LRU 淘汰。
  const keepAliveRef = useRef(onKeepAliveChange);
  keepAliveRef.current = onKeepAliveChange;
  const shouldPin = opened.has("terminal") || engine === "claude-cli" || engine === "hermes" || preparing || busy || stopping || describing || panelBusy || queue.length > 0 || savePending;
  useEffect(() => {
    keepAliveRef.current?.(shouldPin);
  }, [shouldPin]);
  useEffect(() => {
    setSessionBusy(sessionId, preparing || busy || stopping || describing || panelBusy || queue.length > 0);
  }, [sessionId, preparing, busy, stopping, describing, panelBusy, queue.length]);
  useEffect(() => () => {
    keepAliveRef.current?.(false);
    setSessionBusy(sessionId, false);
  }, [sessionId]);
  const [ratio, setRatio] = useState(0.55);
  // 收起对话列：终端编程时把中间对话整列藏起，让右侧终端/预览全屏。只在右侧面板已打开时有意义。
  const [chatCollapsed, setChatCollapsed] = useState(false);
  // 对话正文字号（测试报告 #007：「字体大小固定」）。记住选择 —— 会调字号的人多半是眼睛累了，
  // 每次开页面再调一遍等于没给。范围卡在 12~22：再小读不清，再大一屏放不下几句话。
  const [chatFont, setChatFont] = useState<number>(() => {
    const v = Number(localStorage.getItem("uking.chat.font"));
    return v >= 12 && v <= 22 ? v : 13;
  });
  const bumpFont = (d: number) =>
    setChatFont((f) => {
      const n = Math.min(22, Math.max(12, f + d));
      // 🔴 必须吞掉配额错误（issue #238，1.4.9 客户机实证）：localStorage 被会话缓存塞满后，
      // 连写一个两位数字符串都会抛 QuotaExceededError。原来这行裸写 → 抛进 React 事件处理 →
      // 整个「U-Workspace」面板崩溃（客户看到的是面板不见了）。字号这次照样生效，只是不落盘。
      try {
        localStorage.setItem("uking.chat.font", String(n));
      } catch { /* 配额满：本次字号照用，下次开页面回落默认值 */ }
      return n;
    });
  const bottomRef = useRef<HTMLDivElement>(null);
  // 右侧终端面板的命令式接口 + 待冲刷的标注（终端刚挂载还没 onReady 时先暂存）—— redline「发给终端」用
  const termApiRef = useRef<TermPanelApi | null>(null);
  const pendingPasteRef = useRef<string | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  /** 终端 tab 的整块区域（终端列 + 文件栏），拖条按它的右边缘量宽度。 */
  const termAreaRef = useRef<HTMLDivElement>(null);
  /** **只是终端那一列**。让步链量的是它，不是整个右面板 —— 理由见下面那个 useEffect。 */
  const termColRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // 🔴 专家 `route`（作图 / 视频）的跳转**不在这里**了 —— 2026-08-25 第二次客户反馈
  // 「强制自动跳回作图页」。08-25 早上那版只稳定了回调身份，病根没动：
  // UWorkspace 把**每个会话都常驻挂载**（display 切换保活），所以只要历史上召唤过一次
  // 作图专家，那个会话就永远挂着；每次进「AI 工作台」它一挂载就 `onGoCreate` 一次 →
  // 用户被当场弹回作图页，等于工作台再也进不去。
  // **导航是「用户刚点了什么」的结果，不是「屏幕上挂着什么」的结果** —— 已挪到
  // `UWorkspace.summon()`（用户真点专家卡的那一刻，只跑一次）。
  // 把内容送进右侧预览并自动展开（生成图/点图放大/预览 HTML 都走这）

  // 起手词落到输入框（不覆盖已输入内容），聚焦让用户接着写。**不自动发送**。
  //
  // `best` = 这活哪个大脑拿手 **+ 为什么**（作图/出片→轻助手；PPT/文档/表格→Claude 的技能包）。
  // 客户选的是「我要干什么」，不该是「我要用哪个 AI」—— 所以这里替他切。但三条底线：
  // 1. **说清楚为什么切**（不是偷偷换掉他选的东西）。理由**跟着条目走**，不写死在这句 toast 里——
  //    以前这里硬编码「自带出图/出片工具」，等办公类也标上 best，同一句话就成了错话。
  // 2. **可一键切回**（顶栏的大脑下拉一直在）
  // 3. 只在真有能力差时切；没标 best 的条目一律不动当前大脑
  const applyQuick = useCallback((tpl: string) => {
    setInput((v) => (v.trim() ? v : tpl));
    setTimeout(() => inputRef.current?.focus(), 0);
  }, []);

  // 拖文件/文件夹进对话 = 把真实路径贴进输入框（含空格自动加引号），跟内嵌终端一个套路。
  // dragDropEnabled:true 下 HTML5 拖放整体失效，必须走 Tauri 原生事件（useDropZone）。
  // 图片不是只记路径：拖入/粘贴当场复制成暂存副本（见 PendingImages.tsx），不然临时文件被系统清掉后这一轮就发不出去。
  const { images: pendingImages, addImages, remove: removeImage, take: takeImages, restore: restoreImages } = usePendingImages({
    setInput,
    onStageError: (name, e) => onToast?.(t("⚠️ 图片「{name}」没能附上：{e}", { name, e })),
  });
  const insertPaths = useCallback((paths: string[]) => {
    const images = paths.filter(isImageFile);
    const ordinary = paths.filter((p) => !isImageFile(p));
    if (ordinary.length) setInput((v) => [v.trimEnd(), pathsToText(ordinary).trimEnd()].filter(Boolean).join(" ") + " ");
    if (images.length) void addImages(images);
    setTimeout(() => inputRef.current?.focus(), 0);
  }, [addImages]);
  const { ref: dropRef, over: dragOver } = useDropZone<HTMLDivElement>(insertPaths);

  // 粘贴图片（Ctrl+V 截图）= 落盘转路径、走跟拖图片一样的 insertPaths（同一套 pendingImages/识图流程）。
  // 具体判据（有文本时不拦）在两个对话面共用的 usePasteImages 里，别再各写一份。
  const handleComposerPaste = usePasteImages({
    insertPaths,
    onError: (e) => onToast?.(t("粘贴图片失败: {e}", { e })),
  });

  /**
   * 产出文件一律交给系统默认程序打开。
   *
   * 2026-10-21 用户口径：右侧「预览」面板删掉（不在应用内看图片/网页/文档）。
   * 所以这里不再做 allow_fs_preview + asset 协议转换，直接 `open_produced_file`；
   * 网址仍走系统浏览器（原来的 URL 分流保留，终端里点网址不会拿去当文件路径）。
   */
  const openProducedFile = useCallback((p: string) => {
    if (!p) return;
    if (/^(https?|file):\/\//i.test(p)) {
      void openUrl(p).catch(() => onToast?.(t("打不开这个网址：{e}", { e: p })));
      return;
    }
    const abs = resolvePath(p, workspace);
    void invoke("open_produced_file", { path: abs }).catch((e) => onToast?.(t("打开失败：{e}", { e: String(e) })));
  }, [workspace, onToast, t]);

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [items, busy]);
  // 右侧面板收起后自动恢复对话列（避免下次开面板时对话仍是藏着的、让人以为丢了）
  useEffect(() => { if (!rightOpen) setChatCollapsed(false); }, [rightOpen]);


  /**
   * 会话的工作目录**建会话时定死**（见上面 `--resume` 那段注释）：带旧会话 id 换 cwd 续聊，
   * Claude Code 会报「会话不存在」，而且新目录只存在本地 state，LRU 淘汰重挂后会静默退回原目录。
   * 所以这里跟注释对齐：一旦有了历史/在跑的轮次，目录只读。
   */
  const wsLocked = !hydrated || preparing || busy || (!!workspace && items.length > 0) || queue.length > 0;
  const pickWorkspace = useCallback(async () => {
    if (wsLocked) {
      onToast?.(t("会话已经开始，工作文件夹不能再改（换了 AI 会接不上上一轮的上下文）"));
      return;
    }
    const dir = await open({ directory: true, title: t("选择工作文件夹（AI 和终端都在这里面读写文件、跑命令）") }).catch(() => null);
    if (typeof dir === "string") setWorkspace(dir);
  }, [t, wsLocked, onToast]);

  /**
   * 输入框**正下方**那条极轻的上下文行：现在在哪个文件夹干活。
   * MiniMax Code / ClawX / WorkBuddy 三家都摆在这个位置 —— 它是**上下文**不是**能力**：
   * 要一眼看得见（不然「AI 会把文件写到哪」全靠猜），但不该跟 `+`、模型、发送抢工具条。
   * 🔴 上一轮我把它整个收进了 `+`，那是收过头了：`+` 是抽屉，抽屉里的东西默认不可见，
   * 而「在哪干活」是**每一句话都成立的前提**，不该要点开才知道。
   */
  /* 🔴 输入框下面那条工作目录**已删**（2026-08-18 客户：「下面的工作目录，不显示了吧，
     上面右侧有文件预览功能」）。理由成立：右侧文件面板就开在这个目录上，路径在那儿一直看得见，
     这条是第三处（还有一处在 `+` 菜单）。
     **会话的工作目录仍然锁死**（建会话时定，会话内不许改）—— 那是修 `--resume` 必炸的关键，
     跟显不显示是两件事，别一起回退。 */

  /* 「打开方式」已删（2026-08-18）：右侧文件预览面板里本来就有，
     同一个动作两个入口，改一个漏一个（客户点名要去掉 `+` 里那组）。 */
  const togglePanel = useCallback((kind: RightKind) => {
    const meta = RIGHT_META.find((m) => m.kind === kind)!;
    if (meta.needsWs && !workspace) { onToast?.(t("先选一个工作文件夹，AI 和终端都在里面干活")); return; }
    setRightOpen((wasOpen) => {
      if (wasOpen && rightKind === kind) return false; // 再点当前面板 = 收起
      setOpened((s) => (s.has(kind) ? s : new Set(s).add(kind)));
      setRightKind(kind);
      return true;
    });
  }, [workspace, rightKind, onToast, t]);

  // 输入框 `/` 指令面板列的是**这些**（宿主真有的动作），不是编出来的「技能」。
  // 每一条都直接调上面那几个已经存在的 handler —— 没有第二份实现，也就没有「菜单里有、点了没反应」的可能。
  const canClear = hydrated && !preparing && !busy && !describing && !queue.length;
  const slashCommands = useMemo(
    () => [
      { label: "开终端", hint: "右侧开一个终端", run: () => togglePanel("terminal") },
      { label: "换工作文件夹", hint: "AI 在哪儿干活", run: () => void pickWorkspace() },
      ...(canClear ? [{ label: "清空对话", hint: "这个会话从头开始", run: () => { if (!inFlightRef.current) setItems([]); } }] : []),
    ],
    [togglePanel, pickWorkspace, canClear],
  );
  const composer = useComposerMenu({ value: input, setValue: setInput, textareaRef: inputRef, workspace, commands: slashCommands, lite: true });

  // 终端面板挂载回调：存接口，并冲刷等待中的文本（writeToActive 会自建 PTY，无需重试）
  const handleTermReady = useCallback((api: TermPanelApi) => {
    termApiRef.current = api;
    if (pendingPasteRef.current != null) {
      api.paste(pendingPasteRef.current);
      pendingPasteRef.current = null;
    }
  }, []);
  /**
   * 把一段文本贴进当前终端（**不回车**，用户自己决定要不要执行）并切到终端面板。
   * 用它的有：AI 回答里代码块的「贴进终端」（MiniMd）、
   * ChatPanel 的 onRunInTerminal、以及「装 Claude」那类引导按钮。
   */
  const pasteToTerminal = useCallback((text: string) => {
    setOpened((s) => (s.has("terminal") ? s : new Set(s).add("terminal")));
    setRightKind("terminal");
    setRightOpen(true);
    const api = termApiRef.current;
    if (api) api.paste(text);
    else pendingPasteRef.current = text; // 终端面板刚挂载，等 onReady 冲刷
  }, []);

  /**
   * 终端里点了一条文件路径。**跟别处的「预览」不是同一件事**：那些可以切走面板，
   * 这里不行 —— 终端一消失，客户正在跑的东西就看不见了。所以开右边那条文件栏就地看。
   *
   * 视频例外：redline 没有视频 viewer（会落到 TextViewer 报「二进制文件」），
   * 交回给通用 openProducedFile 走预览 tab 的 <video>。网址同理，它会 openUrl。
   */
  const openFromTerminal = useCallback(
    (p: string) => {
      const ext = (p.split(/[?#]/)[0].split(".").pop() ?? "").toLowerCase();
      if (/^(https?|file):\/\//i.test(p) || ["mp4", "webm", "mov"].includes(ext)) {
        void openProducedFile(p);
        return;
      }
      const isAbs = /^([a-zA-Z]:[\\/]|\\\\|\/)/.test(p);
      if (!isAbs && !workspace) { onToast?.(t("先选一个工作文件夹才能定位这个文件")); return; }
    },
    [workspace, openProducedFile, onToast, t],
  );


  /**
   * 顶栏「对话 ↔ 终端」主切换。
   *
   * 只是两个既有状态的组合，不新增第三种模式：
   *  - 终端态 = 右面板开着且停在 terminal
   *  - 对话态 = 右面板收起（对话列拿回整宽）
   * 两边都先 `setChatCollapsed(false)` —— 上次把对话列藏起来的人，点「对话」时要的就是它回来。
   */
  const cliMode = rightOpen && rightKind === "terminal";
  const showCliMode = useCallback(() => {
    setChatCollapsed(false);
    setOpened((s) => (s.has("terminal") ? s : new Set(s).add("terminal")));
    setRightKind("terminal");
    setRightOpen(true);
  }, []);
  const showChatMode = useCallback(() => {
    setChatCollapsed(false);
    setRightOpen(false);
  }, []);

  /**
   * 侧栏「终端工作台」入口：把 `paneMode="cli"` 接到既有的对话↔终端主切换上，
   * 不新建第三种模式（同上面 showCliMode/showChatMode 那条注释的原则）。
   *
   * 🔴 只在 `paneMode` 与当前 `cliMode` 不一致时才切换一次 —— 否则用户手动点回「对话」
   * 后，这个 effect 会在下一次渲染把他推回终端态（paneMode 没变，他的选择就没了）。
   * 🔴 `!workspace` 时跳过：同一行的「终端」toggle 按钮本身就是 `disabled={!workspace}`
   *  （见上面顶栏那颗），效果要跟手动点保持同一条准入线，不能替用户做一件按钮都不让做的事。
   * 🔴 claude-cli / hermes 全屏 TUI 那个分支（判定同 :1091/:1101 的渲染分支：
   *  `engine !== "uking" && engine !== "claude" && engine !== "codex"`）本身已经是
   *  全屏终端 —— 「终端工作台」对它无事可做，效果最前面直接 return，cli/chat 两个
   *  方向都跳过：不跳 chat 方向的话，从终端工作台切回对话工作台时 showChatMode 会去
   *  动它其实根本没打开过的右侧面板状态（rightOpen/rightKind），无意义地改一遍。
   *
   * 🔴 默认态要求「终端工作台」进来时对话列整个收起（chatCollapsed=true），全屏只见终端；
   *  用户手动点开对话列后不能被这个 effect 推回去 —— 复用上面同一条守则：只在
   *  `paneMode` 与 `cliMode` 不一致的那一刻切一次，chatCollapsed 不单独进依赖数组，
   *  用户之后再点开对话列，`paneMode` 没变，这个分支不会重新触发。
   *  同一个 `!workspace` 守卫覆盖 chatCollapsed：无 workspace 时整个分支跳过，
   *  不会有「对话列被收起但终端也没开」的中间态。
   */
  useEffect(() => {
    if (engine !== "uking" && engine !== "claude" && engine !== "codex") return;
    if (paneMode === "cli" && !cliMode && workspace) { showCliMode(); setChatCollapsed(true); }
    else if (paneMode === "chat" && cliMode) showChatMode();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneMode, workspace]);

  const startDrag = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const el = rowRef.current;
    if (!el) return;
    const move = (ev: MouseEvent) => {
      const rect = el.getBoundingClientRect();
      const r = (ev.clientX - rect.left) / rect.width;
      setRatio(Math.min(0.78, Math.max(0.3, r)));
    };
    const up = () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }, []);

  /**
   * 让步链：终端宽度不够就请两级导航栏让位（推导与规矩见 `lib/yieldChain.ts`）。
   *
   * **只有终端这一档报数。** 文件 / 浏览器 / 预览窄一点还能看，TUI 不行 —— 它按列排版，
   * 少几列就是错位。让步的理由必须是「终端饿了」，不能是「右侧面板窄」，
   * 否则看张图也要把客户的会话列表收掉。
   *
   * 🔴 用 ResizeObserver 而不是 window.resize：面板宽度还受**用户拖 ratio**、
   * **用户拖会话栏宽度**影响，这两下都不触发 window.resize，漏了就等于没做。
   * 🔴 rAF 合并同帧多次回调：让步会改布局、改完 observer 又回调一次，
   * 不合并就是一串同步 setState（同 `useTermGroup` 那个防抖 fit 的理由）。
   *
   * 🔴 量的是 `termColRef`（**终端那一列**）不是 `panelRef`（整个右面板）。
   * 自从终端右边能开文件栏，这两个宽度就不是一回事了：开栏时面板总宽一点没变、
   * 终端却被挤掉几百像素。量面板 = 终端已经饿到错位了，让步链还以为一切正常。
   */
  useEffect(() => {
    const el = termColRef.current;
    if (!el || !rightOpen || rightKind !== "terminal") {
      releaseYield(sessionId);
      return;
    }
    let raf = 0;
    const measure = () => {
      raf = 0;
      reportTermWidth(sessionId, el.getBoundingClientRect().width);
    };
    const ro = new ResizeObserver(() => { if (!raf) raf = requestAnimationFrame(measure); });
    ro.observe(el);
    measure();
    return () => {
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
      releaseYield(sessionId);
    };
  }, [sessionId, rightOpen, rightKind]);

  const copyText = useCallback((s: string) => {
    void copyToClipboard(s).then((ok) => onToast?.(ok ? t("已复制") : t("复制失败，请手动选中复制")));
  }, [onToast, t]);

  const approve = useCallback(async (id: string, approved: boolean) => {
    const mark = (decided: ApprovalItem["decided"]) => setItems((prev) =>
      prev.map((it) => it.type === "approval" && it.id === id ? { ...it, decided } : it));
    mark("pending");
    try {
      await invoke("chat_approve", { approvalId: id, approved });
      mark(approved ? "approved" : "rejected");
    } catch {
      mark("expired");
    }
  }, []);

  // 实际发一轮（text 已就绪；仅在历史水合完成后由同步发送槽 submitTurn / 队列出队调用）
  const runChat = useCallback(async (text: string, dequeue = false, sent?: () => void) => {
    inFlightRef.current = true;
    setSessionBusy(sessionId, true);
    // 先在同一份存档里把队首转为 pending，并保留队尾。自动出队、手动取回后发送
    // 和普通发送都必须等到这次提交成功，避免强退后把已执行的任务当成待发消息。
    const waiting = latestQueueRef.current;
    const remaining = dequeue ? waiting.slice(1) : waiting;
    const gap = pendingTurn();
    const history: Item[] = [...latestItemsRef.current, { type: "text", role: "user", content: text, gap }];
    preparingRef.current = true;
    setPreparing(true);
    const saved = await commitSave(sessionId, withQueue(history, remaining), ++saveEpochRef.current);
    if (!mountedRef.current) return;
    preparingRef.current = false;
    setPreparing(false);
    if (!saved) {
      inFlightRef.current = false;
      setSessionBusy(sessionId, latestQueueRef.current.length > 0 || describingCountRef.current > 0);
      setQueuePaused(true);
      if (!dequeue) setInput((draft) => draft ? text + "\n" + draft : text);
      return;
    }
    storedItemsRef.current = history;
    savedQueueRef.current = remaining;
    if (dequeue) setQueue((q) => q === waiting ? remaining : q.slice(1));
    // 幂等初始化；collector 未启动时 span 导出只会 warn，绝不能影响客户这轮对话。
    void initOtel().catch((error) => console.warn("[otel] initialization failed", error));
    const gen = ++turnGenRef.current;
    const turnId = gap.turnId;
    activeTurnIdRef.current = turnId;
    if (creation) patchSessionUiState(sessionId, { creatorEmpty: false });
    rememberChatEngine(sessionId, "uking");
    latestItemsRef.current = history;
    setItems(history);
    setBusy(true);
    onStatus?.("running");
    const payload = toApiMessages(history, systemText);
    // 锁定本轮实际使用的计费供应商（避免本轮跑一半用户切换模型导致报错归错钱包）
    const turnIsXiapan = !activeProvider || activeProvider.builtin_recharge;
    const appendErrorBubble = (rawMsg: string) => {
      const raw = (rawMsg || "").trim() || t("对话失败");
      const known = humanizeError(raw, turnIsXiapan ? "xiapan" : "other");
      const detail = raw.length > 600 ? "…" + raw.slice(-600) : raw;
      const needRecharge = turnIsXiapan && isQuotaErrorText(raw);
      const content = known
        ? t("⚠️ {what}\n\n**怎么办**：{how}", { what: t(known[0]), how: t(known[1], known[2]) })
        : t("⚠️ 这一轮对话没跑成，请稍后重试，或展开下方「查看技术详情」查看原始报错。");
      setItems((prev) => [...prev, { type: "text", role: "assistant", content, detail, needRecharge, isError: true }]);
    };
    let stage: Stage = "await";
    await wrapGenAICall({
      model,
      operation: "chat",
      input: text,
      attributes: { "gen_ai.system_prompt.length": systemText.length, "uking.agent": "chat_send" },
    }, async (otel) => {
    const turn = invokeTurn("chat_send", {
      taskId: sessionId, messages: payload, model, apiKey: effectiveKey, baseUrl: effectiveBase,
      workspace: workspace || null, approvalMode: mode, turnId,
    }, (ev) => {
      // 忽略已过期轮次的迟到事件，防止串轮
      if (turnGenRef.current !== gen) return;
      if (ev.kind !== "done") {
        const currentStage: Stage = ev.kind === "delta" ? "stream" : ev.kind === "approval" ? "tool"
          : ev.kind === "tool" ? (ev.phase === "result" || ev.phase === "error" ? "await" : "tool") : stage;
        stage = currentStage;
        setItems(prev => recordEvent(prev, currentStage));
      }
      if (ev.kind === "delta" && ev.text) {
        otel.firstToken();
        setItems((prev) => { const n = [...prev]; const l = n[n.length - 1]; if (l?.type === "text" && l.role === "assistant") n[n.length - 1] = { ...l, content: l.content + ev.text }; else n.push({ type: "text", role: "assistant", content: ev.text }); return n; });
      } else if (ev.kind === "tool") {
        if (ev.phase === "result" || ev.phase === "error") otel.tool(ev.name || "unknown", ev.prompt ?? ev.command, ev.output ?? ev.message);
        setItems((prev) => {
          const n = [...prev];
          if (ev.phase === "start") { n.push({ type: "tool", name: ev.name, phase: "running", prompt: ev.prompt, path: ev.path ?? ev.action, command: ev.command }); return n; }
          for (let i = n.length - 1; i >= 0; i--) {
            const it = n[i];
            if (it.type === "tool" && it.name === ev.name && it.phase === "running") {
              // 视频出片进度只显示最新百分比（替换，不累加成「10%20%30%」）；命令输出仍追加
              if (ev.phase === "output") { n[i] = { ...it, output: it.name === "generate_video" ? (ev.chunk ?? "") : (it.output ?? "") + (ev.chunk ?? "") }; return n; }
              if (ev.phase === "result") { n[i] = { ...it, phase: "done", b64: ev.b64, url: ev.url, path: ev.path ?? it.path, output: ev.output ?? it.output, oldStr: ev.old ?? it.oldStr, newStr: ev.new ?? it.newStr, isNew: ev.is_new ?? it.isNew }; return n; }
              n[i] = { ...it, phase: "error", message: ev.message }; return n;
            }
          }
          // 把成品绑定到创建时的工作目录，重开会话时卡片仍能找到正确文件。
          const filePath = ev.path && ["create_document", "write_file", "edit_file"].includes(ev.name)
            ? resolvePath(ev.path, workspace) : ev.path;
          if (ev.phase !== "output") n.push({ type: "tool", name: ev.name, phase: ev.phase === "result" ? "done" : "error", path: filePath, command: ev.command, output: ev.output, b64: ev.b64, url: ev.url, message: ev.message, oldStr: ev.old, newStr: ev.new, isNew: ev.is_new });
          return n;
        });
      } else if (ev.kind === "approval") {
        setItems((prev) => [...prev, { type: "approval", id: ev.id, tool: ev.tool, action: ev.action, inputKeys: ev.input_keys, path: ev.path, bytes: ev.bytes, command: ev.command, oldStr: ev.old, newStr: ev.new }]);
      } else if (ev.kind === "usage") {
        const promptTokens = Number(ev.input_tokens);
        const completionTokens = Number(ev.output_tokens);
        otel.response({
          id: ev.request_id ?? ev.response_id ?? null,
          promptTokens: Number.isFinite(promptTokens) ? promptTokens : null,
          completionTokens: Number.isFinite(completionTokens) ? completionTokens : null,
          totalTokens: Number.isFinite(promptTokens) && Number.isFinite(completionTokens) ? promptTokens + completionTokens : null,
        });
      } else if (ev.kind === "done") {
        otel.response({ id: ev.request_id ?? ev.response_id ?? null });
        const gap = turnGap(ev, stage);
        if (gap || stoppingRef.current) {
          interruptions.current++;
          setQueuePaused(true);
        }
        onStatus?.(gap && gap.status !== "interrupted" ? "error" : "idle");
        setItems((prev) => finishTurn(closePending(prev), gap));
        if (ev.status === "error" || ev.status === "incomplete") appendErrorBubble(ev.message || t("对话失败"));
      }
    });
    sent?.();
    await turn;
    }).catch((error) => {
      if (turnGenRef.current !== gen) return;
      interruptions.current++;
      setQueuePaused(true);
      onStatus?.("error");
      setItems((prev) => finishTurn(closePending(prev), { status: "incomplete" }));
      appendErrorBubble(String(error));
    }).finally(() => {
      if (stopHintTimer.current !== null) {
        window.clearTimeout(stopHintTimer.current);
        stopHintTimer.current = null;
      }
      if (turnGenRef.current === gen) {
        activeTurnIdRef.current = null;
        inFlightRef.current = false;
        stoppingRef.current = false;
        setBusy(false);
        setStopping(false);
      }
    });
  }, [model, workspace, mode, sessionId, creation, systemText, t, onStatus, effectiveKey, effectiveBase, activeProvider, commitSave]);

  // 统一同步发送槽：send（含识图异步回来后）、护照交接、自动出队全走这里。
  // - 历史未读完（LRU 重挂水合中）先入队等待水合完成，确保首轮一定带上完整历史且不被迟到快照覆盖；
  // - 用同步 ref 占槽，杜绝并发入口推进 generation 夺走正在运行的前一轮；
  // - 会话进入归档栅栏时直接拦下新发送。
  const submitTurn = useCallback((text: string) => {
    if (isSessionClosing(sessionId)) return;
    if (hydrateFailedRef.current) {
      setHydrateNonce((n) => n + 1); // 失败态下点发送 = 重试一次，而不是永远堵在这儿
      onToast?.(t("读取会话历史失败，正在重试…"));
      return;
    }
    if (!hydratedRef.current || inFlightRef.current || stoppingRef.current || (!queuePaused && queue.length > 0)) {
      setSessionBusy(sessionId, true);
      setQueue((q) => [...q, text]);
      return;
    }
    inFlightRef.current = true;
    setSessionBusy(sessionId, true);
    void runChat(text);
  }, [runChat, sessionId, onToast, t, queuePaused, queue.length]);

  // 提示词队列：忙时发送先排队，成功收尾后才派发下一条。
  const send = useCallback(async () => {
    if (preparingRef.current || isSessionClosing(sessionId)) return;
    const text = input.trim();
    if (!text) return;
    if (hydrateFailedRef.current) {
      setHydrateNonce((n) => n + 1);
      return onToast?.(t("读取会话历史失败，正在重试…"));
    }
    // 没 Key 的两种情况要分开说 —— 「等一下」和「你得去填」是完全不同的两件事，
    // 混成一句话，用自定义供应商的客户会一直等一个永远不会到的东西。
    if (!effectiveKey) {
      return onToast?.(
        activeProvider && !activeProvider.builtin_recharge
          ? t("{name} 还没填 API Key —— 去「AI 设置 → 供应商库」补上", { name: t(activeProvider.name) })
          : t("还没拿到设备 Key，稍等一下再试"),
      );
    }
    const before = interruptions.current;
    const images = takeImages();
    setInput("");
    let prepared = text;
    if (images.length) {
      describingCountRef.current += 1;
      setDescribing(true);
      setSessionBusy(sessionId, true);
      try {
        prepared += `\n\n${await describeImages(images.map((i) => i.path), text)}`;
      } catch (e) {
        if (e instanceof ImageDescribeError && e.code === "image_missing") {
          // 这张图已经没了：把它从附件和文字里摘掉再放回其余内容，不然用户只会对着同一张坏图一遍遍失败。
          restoreImages(text, images, e.image);
          onToast?.(t("⚠️ 图片「{name}」已经不在原来的位置了（被移走或删除），已从附件里去掉。重新拖入这张图再发送就行。", { name: fileLabel(e.image) }));
        } else {
          restoreImages(text, images);
          onToast?.(t("图片识别失败: {e}", { e: visionErrorText(e) }));
        }
        return;
      } finally {
        describingCountRef.current = Math.max(0, describingCountRef.current - 1);
        if (describingCountRef.current === 0) setDescribing(false);
      }
    }
    if (isSessionClosing(sessionId)) return;
    // 识图异步返回期间上一轮被中断，同样交回用户，不绕过暂停队列。
    if (interruptions.current !== before) {
      setQueuePaused(true);
      setQueue((q) => [...q, prepared]);
      return;
    }
    if (hydratedRef.current && latestItemsRef.current.length === 0) onTitle?.(promptTitle(text));
    submitTurn(prepared);
  }, [input, submitTurn, onTitle, onToast, t, takeImages, restoreImages, effectiveKey, activeProvider, sessionId]);
  useEffect(() => {
    // 本轮收尾存档成功才能自动派发。等待期间允许用户移除队列，重开后始终交给用户核对。
    if (queuePaused || !hydrated || preparing || busy || stopping || describing || !queue.length || recovery) return;
    let active = true;
    void latestSaveRef.current.then((ok) => {
      if (!active || latestQueueRef.current !== queue || !hydratedRef.current || isSessionClosing(sessionId) || inFlightRef.current || stoppingRef.current) return;
      if (!ok) {
        setQueuePaused(true);
        return;
      }
      void runChat(queue[0], true);
    });
    return () => { active = false; };
  }, [hydrated, preparing, busy, stopping, describing, queue, queuePaused, recovery, runChat, sessionId]);

  /**
   * 护照交接的收件：**这个会话是被一张任务护照点名建出来的**，进来先把状态读进去。
   *
   * 为什么不是「把提示词填进输入框让用户自己按回车」：那正是旧实现（写剪贴板）的病
   * ——它把「交接」降级成「用户自己再操作一次」，中间任何一步断了都没人知道。
   * 交接是用户已经点过的那一下，这里要做的是**兑现**它，不是再问一遍。
   *
   * 🔴 **发的路要跟着大脑走**：只有 `uking` 走本组件的 `submitTurn`(chat_send)；
   * claude / codex 的对话真身在 `ChatPanel`（`${agent}_send`）。一开始我把两条路
   * 当成一条，交接给 Claude 会静默发进一个当时根本没在用的通道 —— 界面上还会画成
   * 「已送达」。**送达回执必须由真正发出去的那条路签字**，所以 claude/codex 的回执
   * 走 `ChatPanel.onSeedSent`，不在这里提前签。
   */
  const [seed, setSeed] = useState<Handoff | null>(null);
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const handoffDone = useRef(false);
  useEffect(() => {
    if (handoffDone.current) return;
    const h = takeHandoff(sessionId);
    if (!h) return;
    handoffDone.current = true;
    setEngine(h.engine);
    // 维护交接仅沿用低权限选择，不把本会话的全授权给新任务。
    if (h.engine === "uking" && /(repair|doctor|handoff)/i.test(h.passportId ?? "")) {
      setMode(preferredLiteMode());
    }
    setSeed(h);
  }, [sessionId]);

  // 键盘字号缩放快捷键（Cmd/Ctrl + +/-/0），释放顶栏视觉空间
  useEffect(() => {
    if (!isActive || cliMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        bumpFont(1);
      } else if (e.key === "-") {
        e.preventDefault();
        bumpFont(-1);
      } else if (e.key === "0") {
        e.preventDefault();
        setChatFont(14);
        try { localStorage.setItem("uking.chat.font", "14"); } catch { /* ignore */ }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isActive, cliMode, bumpFont]);

  // uking 大脑：本组件自己发。Key 是异步取的，没到手就发会撞「还没拿到 Key」——
  // 等它到位再发，而不是丢一句 toast 让用户自己重来（那又回到「交接得靠人补一刀」）。
  //
  // 🔴 但**必须有上限**：自定义供应商没填 Key 时，那把 Key 是永远不会到的，
  // 原来这个无限重试是靠「设备 Key 迟早会到」这个前提成立的，供应商可选之后这个前提没了。
  // 等到超时就说人话，别让人对着一个永远转不完的圈猜。
  useEffect(() => {
    if (!seed || seed.engine !== "uking" || !hydrated) return;
    let alive = true;
    let tries = 0;
    const fire = () => {
      if (!alive) return;
      if (!effectiveKey) {
        if (++tries > 20) { // ≈6 秒：够等一次网络往返，不够等一个不存在的东西
          onToast?.(t("还没拿到可用的 API Key，先去「AI 设置」确认这家供应商配好了"));
          setSeed(null);
          return;
        }
        window.setTimeout(fire, 300);
        return;
      }
      setSeed(null);
      if (isSessionClosing(sessionId) || inFlightRef.current || latestItemsRef.current.length || latestQueueRef.current.length) return;
      void runChat(seed.prompt, false, () => deliver(sessionId, seed.passportId));
    };
    fire();
    return () => { alive = false; };
  }, [seed, runChat, hydrated, sessionId, effectiveKey, onToast, t]);

  const stop = useCallback(() => {
    if (!inFlightRef.current || stoppingRef.current) return;
    stoppingRef.current = true;
    setStopping(true);
    invoke("chat_interrupt", { taskId: sessionId, turnId: activeTurnIdRef.current }).catch(() => {});
    // 计时器只提醒不提前解锁，队列严格等当前轮 chat_send Promise 结束（后端槽位真正释放）再放行。
    if (stopHintTimer.current !== null) window.clearTimeout(stopHintTimer.current);
    stopHintTimer.current = window.setTimeout(() => {
      stopHintTimer.current = null;
      onToast?.(t("仍在等待上一轮收尾，请稍候…"));
    }, 4000);
  }, [sessionId, onToast, t]);
  useEffect(() => () => {
    if (stopHintTimer.current !== null) window.clearTimeout(stopHintTimer.current);
  }, []);

  /** 按对话列自身实测宽度自适应顶栏紧凑度：宽会话栏 + 分栏终端把对话列压到 ~150px 时也不挤出边界。 */
  const headerRef = useRef<HTMLElement | null>(null);
  const [headerW, setHeaderW] = useState(0);
  useEffect(() => {
    const el = headerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const sync = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 0) setHeaderW((prev) => (prev === w ? prev : w));
    };
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    sync();
    return () => ro.disconnect();
  }, []);
  const tightHeader = headerW > 0 && headerW < 420;
  const compactHeader = headerW > 0 && headerW < 340;
  const ultraTightHeader = headerW > 0 && headerW < 220;

  /** TUI 档（claude-cli / hermes）进终端要敲的命令。非 TUI 档取不到，下面的分支也走不到它。 */
  const tuiCmd = ENGINE_TUI_CMD[engine] ?? engine;

  // 轻助手的输入框和历史共用这个组件，打字时复用已渲染的工具输出、审批和 Markdown。
  const lightHistory = useMemo(() => engine !== "uking" ? null : <>{items.map((it, i) => {
    if (it.type === "approval") {
      const isCmd = it.tool === "run_command";
      const isUking = it.tool === "uking_action";
      return (
        <div key={i} className="flex gap-2.5 justify-start">
          <span className="shrink-0 grid place-items-center w-7 h-7 rounded-full bg-amber-500/80 text-white mt-0.5">{isCmd ? <Terminal size={14} /> : isUking ? <ShieldCheck size={14} /> : <FileText size={14} />}</span>
          <div className="max-w-[80%] min-w-0 rounded-2xl rounded-tl-md bg-amber-500/[0.08] border border-amber-500/30 px-3 py-2.5 text-[12px]">
            <div className="text-ink-1">{isCmd ? t("AI 想跑命令：") : isUking ? t("AI 想操作 U-King：") : it.tool === "edit_file" ? t("AI 想改文件：") : t("AI 想写文件：")}<span className="font-mono text-ink-0 break-all">{isCmd ? it.command : isUking ? it.action : it.path}</span>{t("，是否允许？")}</div>
            {isUking && it.inputKeys && it.inputKeys.length > 0 && <div className="mt-1 text-[11px] text-ink-3">{t("入参字段：{keys}", { keys: it.inputKeys.join(", ") })}</div>}
            {/* 改动内容默认折叠成「±N 行」——批不批的关键信息（哪个文件/哪条命令）在上一行，
                想细看再点开（#002）。命令审批不折叠：命令本身就是要审的全部内容。 */}
            {(it.oldStr != null || it.newStr != null) && (
              <ToolDetail label={t("查看改动（-{o} +{n} 行）", { o: lineCount(it.oldStr), n: lineCount(it.newStr) })}>
                <div className="mt-1.5 rounded-lg overflow-hidden border border-white/[0.06] bg-bg-0/50"><DiffView path="" oldStr={it.oldStr ?? ""} newStr={it.newStr ?? ""} /></div>
              </ToolDetail>
            )}
            {!it.decided ? (
              <div className="flex gap-2 mt-2">
                <button onClick={() => approve(it.id, true)} className="inline-flex items-center gap-1 h-7 px-3 rounded-lg bg-accent text-white text-[12px]"><Check size={12} /> {t("批准")}</button>
                <button onClick={() => approve(it.id, false)} className="inline-flex items-center gap-1 h-7 px-3 rounded-lg bg-white/[0.06] text-ink-2 text-[12px]"><X size={12} /> {t("拒绝")}</button>
              </div>
            ) : (<div className={cn("mt-1.5 text-[11px]", it.decided === "approved" ? "text-success-400" : "text-ink-4")}>
              {it.decided === "pending" ? t("处理中…") : it.decided === "approved" ? t("✅ 已批准")
                : it.decided === "expired" ? t("确认已失效，请检查任务状态") : t("已拒绝")}
            </div>)}
          </div>
        </div>
      );
    }
    if (it.type === "tool") {
      const dataUrl = it.b64 ? `data:image/png;base64,${it.b64}` : it.url;
      const isImg = it.name === "generate_image";
      const isVideo = it.name === "generate_video";
      const isCmd = it.name === "run_command";
      const Icon = isImg ? ImageIcon : isVideo ? Film : isCmd ? Terminal : FileText;
      return (
        <div key={i} className="flex gap-2.5 justify-start">
          <span className="shrink-0 grid place-items-center w-7 h-7 rounded-full bg-accent text-white mt-0.5"><Icon size={14} /></span>
          <div className="max-w-[80%] rounded-2xl rounded-tl-md bg-bg-1/90 border border-white/[0.06] px-3 py-2.5 text-[12px] min-w-0">
            {it.phase === "running" && (isCmd ? (
              <div>
                <div className="flex items-center gap-2 text-ink-2"><Loader2 size={13} className="animate-spin text-accent" /> {t("运行：")}<span className="font-mono break-all">{it.command}</span></div>
                {it.output && <pre className="mt-1 text-[11px] text-ink-2 bg-bg-0/60 rounded-lg px-2 py-1.5 overflow-x-auto max-h-40 whitespace-pre-wrap">{it.output}</pre>}
              </div>
            ) : (<div className="flex items-center gap-2 text-ink-2"><Loader2 size={13} className="animate-spin text-accent" /> {isImg ? t("正在作图：{prompt}", { prompt: it.prompt ?? "" }) : isVideo ? t("正在出片，约 1-3 分钟…") + (it.output ? ` ${it.output}` : "") : t("处理中…")}</div>))}
            {it.phase === "unconfirmed" && (
              <div className="text-ink-2 break-all">
                {t("结果待核对")} · {it.command || it.path || it.name}
                {it.output && <pre className="mt-1 overflow-auto max-h-40 whitespace-pre-wrap">{it.output}</pre>}
              </div>
            )}
            {it.phase === "error" && <div className="text-danger-400 break-all">{it.name === "create_document" ? t("生成文件失败") : t(fileToolLabel[it.name] || it.name)}：{it.name === "uking_action" && it.message?.startsWith("invalid_input")
              ? <details><summary>{t("助手传入的参数不符合要求，本次操作未执行")}</summary>{it.message}</details>
              : it.message}</div>}
            {it.phase === "done" && (
              isImg && dataUrl ? (
                <div>
                  <div className="text-ink-3 mb-1.5">{t("已生成：")}{it.prompt}</div>
                                            <img src={dataUrl} alt={it.prompt} className="rounded-lg max-w-[240px] max-h-56 border border-white/[0.06]" />
                </div>
              )
              : isVideo && it.path ? (
                <div>
                  <div className="text-ink-3 mb-1.5">{t("已生成视频：")}{it.prompt}</div>
                  <button onClick={() => openProducedFile(it.path!)} className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-accent/15 border border-accent/30 text-accent text-[12px] hover:bg-accent/25" title={t("用系统播放器打开")}>
                    <Film size={13} /> {t("在右侧播放")}
                  </button>
                </div>
              )
              : isCmd ? (
                <div>
                  <div className="text-ink-3 mb-1 font-mono break-all">$ {it.command}</div>
                  {/* 短输出直接看；长输出折叠成「N 行」摘要（#002：跑几步命令对话就成墙） */}
                  {it.output && (lineCount(it.output) <= 6 && it.output.length <= 400 ? (
                    <pre className="text-[11px] text-ink-2 bg-bg-0/60 rounded-lg px-2 py-1.5 overflow-x-auto max-h-40 whitespace-pre-wrap">{it.output}</pre>
                  ) : (
                    <ToolDetail label={t("查看输出（{n} 行）", { n: lineCount(it.output) })}>
                      <pre className="mt-1 text-[11px] text-ink-2 bg-bg-0/60 rounded-lg px-2 py-1.5 overflow-x-auto max-h-64 whitespace-pre-wrap">{it.output}</pre>
                    </ToolDetail>
                  ))}
                  {/* 跑脚本产出的成品（PPT/Excel/Word…）：认出来就给一条拿到手的路。
                      轻助手做办公活全靠 run_command 调技能包脚本，以前这里只有一段命令输出，
                      客户得自己从日志里把路径抠出来再去文件夹找 —— 而 Claude/Codex 那侧早就有这张卡了。 */}
                  {it.phase === "done" && producedFiles(it.output).length > 0 && (
                    <div className="-mx-3 mt-1.5">
                      {producedFiles(it.output).map((p) => (
                        <ProducedFile key={p} path={resolvePath(p, workspace)} onPreview={openProducedFile} trackImage />
                      ))}
                    </div>
                  )}
                </div>
              )
              : (
                <div className="text-ink-2 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span>{t(fileToolLabel[it.name] || it.name)}{it.path && <> · <span className="font-mono text-ink-1 break-all">{it.name === "create_document" ? it.path.split(/[\\/]/).slice(-2).join("/") : it.path}</span></>} ✓</span>
                  </div>
                  {/* 成品卡片（预览 / 打开 / 在文件夹中显示 + 体积）。以前这儿只有 `.html` 一个
                      「预览网页」按钮：AI 写出 .md/.csv/.svg/.pptx 全都点不开。同一个组件，
                      跟 Claude/Codex 那侧共用，不是第二份实现。 */}
                  {(it.name === "write_file" || it.name === "edit_file" || it.name === "create_document") && deliverableExt(it.path ?? "") && (
                    <div className="-mx-3 mt-1.5">
                      <ProducedFile path={resolvePath(it.path!, workspace)} trackImage />
                    </div>
                  )}
                  {(it.name === "write_file" || it.name === "edit_file") && (it.oldStr != null || it.newStr != null) && (
                    <ToolDetail label={t("查看改动（-{o} +{n} 行）", { o: lineCount(it.oldStr), n: lineCount(it.newStr) })}>
                      <div className="mt-1.5 rounded-lg overflow-hidden border border-white/[0.06] bg-bg-0/50"><DiffView path="" oldStr={it.oldStr ?? ""} newStr={it.newStr ?? ""} /></div>
                    </ToolDetail>
                  )}
                </div>
              )
            )}
          </div>
        </div>
      );
    }
    if (it.role === "user") {
      return (
        <div key={i} className="group flex justify-end">
          <div className="relative max-w-[82%] rounded-2xl rounded-tr-md bg-accent/[0.10] border border-accent/20 px-4 py-2.5 text-ink-0 leading-relaxed whitespace-pre-wrap break-words select-text">
            {it.content}
            {it.content && (
              <button onClick={() => copyText(it.content)} title={t("复制这段")} className="absolute -left-8 top-1.5 opacity-0 group-hover:opacity-100 inline-flex items-center justify-center w-6 h-6 rounded-md bg-bg-2/90 border border-white/[0.08] text-ink-4 hover:text-ink-1 transition-opacity"><Copy size={12} /></button>
            )}
          </div>
        </div>
      );
    }
    const draft = creation && !it.isError && !it.needRecharge && !it.detail ? draftText(it.content) : undefined;
    return (
      <div key={i} className="group relative flex items-start gap-3 pr-10">
        <span className="shrink-0 mt-0.5 grid place-items-center w-6 h-6 rounded-lg bg-accent/[0.12] text-accent">
          <Sparkles size={13} />
        </span>
        <div className="min-w-0 flex-1 select-text leading-[1.7] break-words text-ink-1">
          {it.content
            ? <MiniMd text={creation ? it.content.replace(/<\/?draft>/g, "") : it.content} onRunInTerminal={pasteToTerminal} />
            : (busy && i === items.length - 1 ? <Loader2 size={14} className="animate-spin text-accent mt-1" /> : "")}
          {creation && draft && !busy && i === items.length - 1 &&
            <SkillOutput id={creation} sessionId={sessionId} text={draft} />}
          {it.needRecharge && onRecharge && (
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
          {it.detail && (
            <details className="mt-2 rounded-lg border border-white/[0.08] bg-bg-1/70 px-3 py-1.5 text-[11.5px] text-ink-3">
              <summary className="cursor-pointer select-none hover:text-ink-1">{t("查看技术详情")}</summary>
              <pre className="mt-1.5 whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed text-ink-2">{it.detail}</pre>
            </details>
          )}
        </div>
        {it.content && (
          <button onClick={() => copyText(it.detail ? `${it.content}\n\n${it.detail}` : draft ?? it.content)} title={t("复制这段")} className="absolute bottom-0 right-0 opacity-0 group-hover:opacity-100 inline-flex items-center justify-center w-6 h-6 rounded-md bg-bg-2/90 border border-white/[0.08] text-ink-4 hover:text-ink-1 transition-opacity"><Copy size={12} /></button>
        )}
      </div>
    );
  })}</>, [engine, items, busy, t, approve, workspace, openProducedFile, copyText, pasteToTerminal, onRecharge, sessionId, creation]);

  return (
    <section ref={rowRef} className="flex gap-0 h-full min-h-0">
      {/* 左：对话列（面板收起时居中窄栏，展开时按比例分宽；分栏展开时 shrink-0 + 保底 132px 防止 900px 极限窗口下顶栏按钮越界） */}
      <div
        className={cn("flex flex-col min-w-0 h-full", rightOpen && !chatCollapsed && "shrink-0")}
        style={{
          width: rightOpen ? (chatCollapsed ? 0 : `max(132px, ${ratio * 100}%)`) : "100%",
          display: rightOpen && chatCollapsed ? "none" : "flex",
        }}
      >
        <div className="flex flex-col h-full min-h-0 w-full">
          {/* 顶栏与左侧导航/会话栏等高（h-12），贯穿统一发丝线 */}
          <header
            ref={headerRef}
            className={cn(
              "h-12 shrink-0 flex items-center border-b border-white/[0.06] bg-bg-2",
              ultraTightHeader ? "gap-1 px-1.5" : "gap-2 px-4",
            )}
          >
            {!ultraTightHeader && (
              <span className="inline-flex items-center justify-center w-6 h-6 rounded-md bg-accent/[0.10] text-accent shrink-0">
                {engine === "uking" ? <Sparkles size={13} /> : <Bot size={14} />}
              </span>
            )}
            {(() => {
              const wsName = workspace ? workspace.split(/[\\/]/).filter(Boolean).pop() || workspace : "";
              const displayTitle = taskName || "U-Chat";
              const showWsPill = !!workspace && wsName !== displayTitle && !tightHeader;
              return (
                <div className="flex-1 min-w-0 flex items-center gap-2">
                  <span className="text-[13px] font-semibold text-ink-0 truncate min-w-0" title={workspace || displayTitle}>
                    {displayTitle}
                  </span>
                  {showWsPill && (
                    <button
                      onClick={pickWorkspace}
                      title={wsLocked ? t("工作文件夹：{dir}（会话已开始，已锁定）", { dir: workspace }) : t("点击切换工作文件夹：{dir}", { dir: workspace })}
                      className="hidden md:inline-flex items-center gap-1 h-6 px-2 rounded-md bg-bg-1 border border-white/[0.08] text-[11px] text-ink-3 hover:text-ink-0 hover:border-accent/40 max-w-[160px] shrink min-w-0 transition-colors"
                    >
                      <FolderOpen size={11} className="shrink-0 text-ink-4" />
                      <span className="truncate">{wsName}</span>
                    </button>
                  )}
                  {engine === "uking" && !tightHeader && (
                    <span className="shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 h-6 px-2 rounded-full bg-accent/[0.08] border border-accent/20 text-[11px] font-medium text-accent">
                      {creation ? t(creationSkills[creation].title) : t("内置轻助手")}
                    </span>
                  )}
                </div>
              );
            })()}
            <div className={cn("ml-auto flex items-center shrink-0", ultraTightHeader ? "gap-1" : "gap-1.5")}>
              <div className="inline-flex items-center shrink-0 rounded-lg border border-white/[0.08] bg-bg-3/70 p-0.5">
                <button
                  onClick={showChatMode}
                  title={t("U-Chat（对话）")}
                  className={cn(
                    "inline-flex items-center gap-1 h-6 rounded-md text-[11.5px] whitespace-nowrap shrink-0 transition-all",
                    compactHeader ? "px-1.5" : "px-2.5",
                    cliMode ? "text-ink-3 hover:text-ink-0" : "bg-bg-2 text-ink-0 font-medium shadow-sm",
                  )}
                >
                  <MessageSquare size={12} className="shrink-0" />
                  {!compactHeader && t("对话")}
                </button>
                <button
                  onClick={showCliMode}
                  disabled={!workspace}
                  title={t("U-CLI（终端）")}
                  className={cn(
                    "inline-flex items-center gap-1 h-6 rounded-md text-[11.5px] whitespace-nowrap shrink-0 transition-all disabled:opacity-40",
                    compactHeader ? "px-1.5" : "px-2.5",
                    cliMode ? "bg-bg-2 text-ink-0 font-medium shadow-sm" : "text-ink-3 hover:text-ink-0",
                  )}
                >
                  <Terminal size={12} className="shrink-0" />
                  {!compactHeader && t("终端")}
                </button>
              </div>
              {RIGHT_META.filter((m) => m.kind !== "terminal" && !(cliMode && m.kind === "files")).map(({ kind, label, title, icon: Icon, lab }) => (
                <button key={kind} onClick={() => togglePanel(kind)} title={lab ? t("{label}（测试中：依赖 agent-browser，国内网络下常起不来）", { label: t(title) }) : t(title)}
                  className={cn("inline-flex items-center gap-1 h-7 px-2 rounded-lg border text-[11px]",
                    rightOpen && rightKind === kind ? "bg-accent/15 border-accent/40 text-ink-0" : "bg-bg-1 border-white/[0.08] text-ink-2 hover:border-accent/30")}>
                  <Icon size={12} /><span className="hidden sm:inline">{t(label)}</span>
                  {lab && <span className="hidden lg:inline text-[9px] leading-none px-1 py-0.5 rounded bg-amber-400/15 text-amber-400/90">{t("测试中")}</span>}
                </button>
              ))}
              {!cliMode && (
                <div className="relative">
                  <button
                    onClick={() => setHeaderMenuOpen((v) => !v)}
                    title={t("更多选项（字号 / 切换引擎）")}
                    className={cn(
                      "inline-flex items-center justify-center rounded-lg border transition-colors",
                      ultraTightHeader ? "h-6 w-6" : "h-7 w-7",
                      headerMenuOpen
                        ? "bg-bg-3 border-accent/40 text-ink-0"
                        : "border-transparent text-ink-3 hover:bg-bg-3/70 hover:text-ink-0",
                    )}
                  >
                    <MoreHorizontal size={14} />
                  </button>
                  {headerMenuOpen && (
                    <>
                      <div className="fixed inset-0 z-20" onClick={() => setHeaderMenuOpen(false)} />
                      <div className="absolute right-0 top-8 z-30 w-52 rounded-xl border border-white/[0.10] bg-bg-2 shadow-pop p-1.5 space-y-1">
                        <div className="flex items-center justify-between px-2 py-1 text-[11.5px] text-ink-2">
                          <span>{t("正文字号")}</span>
                          <div className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-bg-1">
                            <button
                              onClick={() => bumpFont(-1)}
                              disabled={chatFont <= 12}
                              title={t("字小一点")}
                              className="w-6 h-6 grid place-items-center text-ink-3 hover:text-ink-0 disabled:opacity-40"
                            >
                              <ZoomOut size={11} />
                            </button>
                            <span className="text-[11px] text-ink-2 w-6 text-center tabular-nums">{chatFont}</span>
                            <button
                              onClick={() => bumpFont(1)}
                              disabled={chatFont >= 22}
                              title={t("字大一点")}
                              className="w-6 h-6 grid place-items-center text-ink-3 hover:text-ink-0 disabled:opacity-40"
                            >
                              <ZoomIn size={11} />
                            </button>
                          </div>
                        </div>
                        <div className="border-t border-white/[0.06] my-1" />
                        <button
                          disabled={preparing || busy || stopping || describing || panelBusy || (uk && queue.length > 0)}
                          onClick={() => {
                            setHeaderMenuOpen(false);
                            setEngine(engine === "uking" ? "claude" : "uking");
                          }}
                          className="disabled:opacity-50 w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left text-[12px] text-ink-2 hover:bg-bg-3 hover:text-ink-0 transition-colors"
                        >
                          {engine === "uking" ? <Bot size={13} className="text-accent" /> : <Sparkles size={13} className="text-accent" />}
                          <span className="truncate">{engine === "uking" ? t("切到 Claude Code") : t("切到内置轻助手")}</span>
                        </button>
                        {!wsLocked && (
                          <button
                            onClick={() => {
                              setHeaderMenuOpen(false);
                              void pickWorkspace();
                            }}
                            className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left text-[12px] text-ink-2 hover:bg-bg-3 hover:text-ink-0 transition-colors"
                          >
                            <FolderOpen size={13} className="text-ink-4" />
                            <span className="truncate">{t("切换工作文件夹")}</span>
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}
              {rightOpen && (
                <button
                  onClick={() => setChatCollapsed(true)}
                  title={t("收起对话列，终端/预览全屏")}
                  className={cn(
                    "inline-flex items-center justify-center rounded-lg bg-bg-1 border border-white/[0.08] text-ink-2 hover:border-accent/40 hover:text-ink-0",
                    ultraTightHeader ? "h-6 w-6" : "h-7 w-7",
                  )}
                >
                  <PanelLeftClose size={13} />
                </button>
              )}
            </div>
          </header>

          <div className={cn("flex-1 min-h-0 flex flex-col px-3 sm:px-6 pt-2 pb-2", !rightOpen && "max-w-[860px] mx-auto w-full")}>

          {engine !== "uking" ? (
            /* 最强工具当大脑：claude 走结构化卡片(agent/claude.rs)，codex/hermes 走真身 TUI 终端。都需工作文件夹 */
            !workspace ? (
              <div className="flex-1 grid place-items-center text-center px-6">
                <div>
                  <Bot size={28} className="text-accent/60 mx-auto mb-2" />
                  <div className="text-[13px] text-ink-2">{t("{name} 大脑要在一个工作文件夹里干活", { name: t(ENGINES.find((e) => e.id === engine)?.label ?? "") })}</div>
                  <button onClick={pickWorkspace} className="mt-2 inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-accent text-white text-[12px]"><FolderOpen size={13} /> {t("选工作文件夹")}</button>
                </div>
              </div>
            ) : engine === "claude" || engine === "codex" ? (
              /* claude / codex：都走结构化卡片（ChatPanel + agent/claude.rs / agent/codex.rs 的 JSONL） */
              <ChatPanel key={engine} taskId={`${sessionId}-${engine}`} cwd={workspace} active={isActive} agent={engine} title={taskName} onRunInTerminal={pasteToTerminal}
                onFirstPrompt={(text) => onTitle?.(promptTitle(text))}
                onStatus={(status) => {
                  if (status === "running") rememberChatEngine(sessionId, engine);
                  onStatus?.(status);
                }}
                onPreview={openProducedFile}
                onRecharge={onRecharge}
                modelPicker={modelPicker}
                onBusyChange={(b) => { setPanelBusy(b); if (b) setSessionBusy(sessionId, true); }}
                isClosing={() => isSessionClosing(sessionId)}
                seedPrompt={seed && seed.engine === engine ? seed.prompt : null}
                onSeedSent={() => { if (seed) { deliver(sessionId, seed.passportId); setSeed(null); } }}
                onSwitchToLight={() => setEngine("uking")}
                onGoManage={() => (engine === "claude" && onInstallClaude ? onInstallClaude() : onToast?.(t("请先在「① 装 AI」装好该工具并在「② 虾盘云」一键配好驱动")))} />
            ) : (
              /* claude-cli / hermes：不代驱动，直接在中间开 U-CLI 跑它本人的 TUI（需先一键配好）。
                 🔴 命令来自 ENGINE_TUI_CMD，**不是 engine id** —— `claude-cli` 不是命令名，
                 直接拿 id 当命令会开出一个「找不到 claude-cli」的空终端。 */
              <div className="flex-1 min-h-0 flex flex-col">
                {/* 🔴 这一档以前**有进无出**（2026-11-02 排查发现）：全仓库只有
                    `setEngine("claude-cli")` 一处切换、没有任何一处切回来 —— 客户在对话底部
                    点那行 10px 小字切进 TUI 之后，只能重启应用才能回到对话。入口藏得深 + 单向门，
                    等于这个能力对客户并不存在。
                    顶栏这条既是身份说明（这就是原版 Claude Code，能力一个不少），也是那扇门。 */}
                <div className="flex items-center gap-2 pb-1.5 shrink-0">
                  <Terminal size={12} className="text-ink-4" />
                  <span className="text-[11px] text-ink-3 truncate">
                    {t("Claude Code 原味终端 · 全功能（斜杠指令 / 计划模式 / MCP / 逐条审批）")}
                  </span>
                  <button
                    onClick={() => setEngine("claude")}
                    title={t("回到对话面板（终端留在原处，不会丢你已经跑出来的东西）")}
                    className="ml-auto shrink-0 inline-flex items-center gap-1 h-6 px-2 rounded text-[12px] text-ink-3 hover:text-ink-1 hover:bg-white/[0.06]"
                  >
                    <MessageSquare size={12} /> {t("回到对话")}
                  </button>
                </div>
                <div className="flex-1 min-h-0 rounded-lg overflow-hidden border border-white/[0.06]">
                  <TermPanel key={engine} cwd={workspace} active={true} initialCmd={tuiCmd} prompts={[{ label: tuiCmd, cmd: tuiCmd }]} onOpenFile={openProducedFile} onToast={onToast} />
                </div>
              </div>
            )
          ) : (
          <div ref={dropRef} className={cn("relative flex-1 min-h-0 flex flex-col rounded-lg", dragOver && "ring-2 ring-inset ring-accent/60")}>
          {/* 拖放高亮遮罩（测试报告 #028：「拖拽文件时没有视觉反馈，不知道是否生效」）。
              原来只有一圈 1px 的 ring —— 在深色底上拖着文件根本注意不到，
              客户会以为拖放不支持。跟 AI 作图/视频那两页用同一种明确的遮罩说法。 */}
          {dragOver && (
            <div className="absolute inset-0 z-20 rounded-lg border-2 border-dashed border-accent/60 bg-accent/[0.06] grid place-items-center pointer-events-none">
              <div className="flex items-center gap-2 text-accent text-[13px] font-semibold">
                <Paperclip size={16} /> {t("松手把文件路径插进输入框")}
              </div>
            </div>
          )}
          {/* 正文字号跟着 chatFont 走（测试报告 #007：「字体大小固定」）。
              长文档/长回复在 13px 下读起来很吃力，而这是「阅览」场景的主要用途。
              只放大**正文**，工具卡片那些次要信息保持原尺寸 —— 全放大等于什么都没突出。 */}
          {/* 2026-09-06 Astra UI 规格 C 节：两条聊天链路切引擎不该像换了个软件 ——
              消息容器对齐 ChatPanel 的文档流形制（max-w-2xl 居中单列），气泡样式同步对齐
              （见下方文本消息渲染处）。空态只留品牌两行，交给下方 composer 区域连同起手词组成「整块居中」，
              不在消息区再摆第二套空态说明（原来的图标/问句/按钮跟下方品牌两行是两套并存的空态区，
              和 ChatPanel 只有一套的形制不一致）。（专家名片空态 2026-10-04 随专家墙删除。） */}
          <div className="flex-1 overflow-y-auto py-2 select-text" style={{ fontSize: chatFont }}>
            <div className="max-w-2xl mx-auto space-y-4">
            {lightHistory}
            {!busy && !preparing && hydrated && <TurnRecovery gap={recovery} taskId={sessionId} restore={restore}
              files={<ReviewFiles tools={reviewTools} cwd={workspace} onPreview={openProducedFile} />}
              hasOpenTools={recoveryTail.some(it => it.type === "tool" && it.phase === "unconfirmed")}
              hasOutput={recoveryTail.some(it => it.type === "tool" || (it.type === "text" && !!it.content.trim() && !it.isError))}
              draft={describing || input || pendingImages.length ? undefined : (text) => {
                setInput(text);
                inputRef.current?.focus();
              }} />}
            <div ref={bottomRef} />
            </div>
          </div>

          <div className="pt-2 mt-1">
            {saveFailed && <div role="alert" className="mb-2 text-[12px] text-warning-700 dark:text-warning-400">
              {t("未能保存这次对话，请在关闭前复制需要的内容。")}
            </div>}
            {/* 只有上一轮成功时自动出队。中断后允许逐条取回草稿，不自动重试。 */}
            {queue.length > 0 && (
              <div className="flex items-center gap-1.5 mb-2 flex-wrap">
                <span className="text-[10px] text-ink-5">{queuePaused ? t("排队消息已暂停，点击放入输入框") : t("排队中（本轮完成自动发）:")}</span>
                {queue.map((q, i) => (
                  <span key={i} className="inline-flex items-center gap-1 h-6 px-2 rounded-full bg-amber-500/[0.12] border border-amber-500/30 text-[11px] text-ink-1 max-w-[170px]">
                    {queuePaused ? (
                      <button type="button" className="truncate hover:underline disabled:opacity-50"
                        disabled={!!input || preparing || busy || describing || pendingImages.length > 0}
                        onClick={() => {
                          setInput(q);
                          setQueue((qq) => qq.filter((_, j) => j !== i));
                          inputRef.current?.focus();
                        }}>
                        {q}
                      </button>
                    ) : <span className="truncate">{q}</span>}
                    <button disabled={preparing} onClick={() => setQueue((qq) => qq.filter((_, j) => j !== i))} className="text-ink-4 hover:text-ink-1 shrink-0"><X size={10} /></button>
                  </span>
                ))}
              </div>
            )}
            {/* Slogan —— 只在对话为空时（照 MiniMax Code / DSH 那张空屏）。
                🔴 **只放一句，不放副标题**：那块地方的作用是让人知道「这是什么、能干什么」，
                多一行就变成又一处要读的字，而这一屏的问题从头到尾都是字太多。
                聊起来了就撤 —— 它是开场白不是常驻标题。 */}
            {creation && items.length === 0 && !busy && !input && (
              <SkillIntro id={creation} fill={example => { setInput(example); inputRef.current?.focus(); }} />
            )}
            {!creation && items.length === 0 && !busy && (
              <div className={cn("flex flex-col items-center text-center", short ? "mb-3" : "mb-6")}>
                <div className="inline-flex items-center justify-center w-11 h-11 rounded-2xl bg-accent/[0.12] border border-accent/20 text-accent shadow-sm mb-3">
                  <Sparkles size={20} />
                </div>
                <div className={cn("font-bold text-ink-0 tracking-tight", short ? "text-[21px]" : "text-[28px]")}>
                  {t("U-King")}
                </div>
                <div className={cn("font-medium text-ink-2 mt-1", short ? "text-[13.5px]" : "text-[15.5px]")}>
                  {t("写文档、做表格、检查 AI 工具")}
                </div>
                <div className="mt-2.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-bg-1 border border-white/[0.08] text-[11px] text-ink-3">
                  <span className="w-1.5 h-1.5 rounded-full bg-success-500" />
                  <span>{mode === "smart" ? t("成品另存，改原件和执行命令前会问你") : t(MODES.find((m) => m.id === mode)?.label ?? "每步确认（最安全）")}</span>
                </div>
              </div>
            )}
            {!creation && !workspace && !busy && (
              <button type="button" onClick={pickWorkspace} disabled={wsLocked}
                className="mb-2 inline-flex items-center gap-2 rounded-lg px-2 py-1 text-[12px] text-accent-400 hover:bg-accent/[0.08]">
                <FolderOpen size={14} /> {t("选择工作文件夹，保存 Word 和 Excel")}
              </button>
            )}
            {/* 输入框卡片（WorkBuddy / Codex 式）：左下角能力（+ 附件 · 模型 · 审批档），
                右下角动作（清空 · 发送）。跟 Claude/Codex 那侧是**同一个外壳组件**。
                忙的时候不禁用输入：这边有提示词队列，边跑边写下一条是它的用法。 */}
            <PendingImageChips images={pendingImages} onRemove={removeImage} />
            <Composer
              value={input}
              onChange={setInput}
              onSend={() => void send()}
              onStop={stop}
              busy={busy}
              disabled={preparing}
              textareaRef={inputRef}
              menu={composer.menu}
              onKeyDown={composer.onKeyDown}
              onPaste={handleComposerPaste}
              onBlur={composer.onBlur}
              /* U-Chat 的回车只换行，发送靠按钮或 ⌘/Ctrl+Enter（客户 2026-12-09：
                 中文输入法选词时按 Enter 会把半截话直接发出去）。跟 Claude/Codex 面板不同，
                 那边回车发送是刻意保留的。 */
              enterToSend={false}
              /* 🔴 **一句话，别再往里塞快捷键**（2026-08-18 按 DSH 收）。原来是
                 「让它读写文件、跑命令、画图… @ 引用文件，/ 调指令，Enter 发送」——
                 一个占位符同时教了四件事，而占位符是**打第一个字就消失**的东西：
                 真正需要这些提示的时刻（写到一半想引用文件），它已经不在了。
                 `@` / `/` 照常能用（打出来就弹菜单），拖文件进来也照常；
                 教学交给 `+` 菜单，那个是**随时点得开**的。 */
              placeholder={creation ? t("说说你的想法，或粘贴已有内容") : workspace ? t("告诉 U-King，你想完成什么…") : t("告诉 U-King 你想完成什么，或先选个工作文件夹")}
              left={
                <>
                  <AttachButton
                    onInsert={insertPaths}
                    onMention={() => { setInput((v) => (v && !/\s$/.test(v) ? v + " @" : v + "@")); setTimeout(() => inputRef.current?.focus(), 0); }}
                    onSlash={() => { setInput((v) => (v ? v : "/")); setTimeout(() => inputRef.current?.focus(), 0); }}
                    hasWorkspace={!!workspace}
                    approval={{ value: mode, onChange: chooseMode, options: MODES }}
                    model={modelPicker}
                  />
                  {modelPicker && (
                    <select data-testid="cloud-chat-model" aria-label={t("选择模型")}
                      className="h-7 min-w-0 max-w-[150px] rounded-lg border border-accent/25 bg-bg-2 px-1 text-xs font-medium text-accent"
                      value={modelPicker.value} onChange={e => modelPicker.onChange(e.target.value)}>
                      {modelPicker.list.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
                      {modelPicker.pricey.length > 0 && <optgroup label={t("更多（海外旗舰 · 更费额度）")}>
                        {modelPicker.pricey.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
                      </optgroup>}
                    </select>
                  )}
                </>
              }
              right={
                items.length > 0 && canClear ? (
                  <button
                    onClick={() => setItems([])}
                    title={t("清空对话（这个会话从头开始）")}
                    className="inline-flex items-center gap-1 h-7 px-2 rounded-lg text-[11px] text-ink-4 hover:text-ink-1 hover:bg-bg-3/80 transition-colors"
                  >
                    <RotateCcw size={12} />
                    <span>{t("清空")}</span>
                  </button>
                ) : null
              }
              hint={priceyModelHint(model) ? (
                <div className="mt-1.5 rounded-lg border border-danger-500/40 bg-danger-500/[0.10] px-2.5 py-1.5 text-[11px] leading-snug font-medium text-danger-700 dark:text-danger-400">{t(priceyModelHint(model)!)}</div>
              ) : null}
            />
            {/* 起手词在**输入框下面**（2026-08-18 按 MiniMax Code 的排法）。
                🔴 放上面时它挤在 slogan 和输入框中间，把「这是什么」和「在这儿打字」隔开了；
                放下面则是「先看到能打字，再看到可以打什么」—— 顺序对得上人的动作。
                只在对话为空时出现：它是教学，不是常驻工具条。 */}
            {creation && <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-xs text-ink-3">
              <span>{t("对话按模型计费，制作前另行确认。")}</span>
              <SkillOutput id={creation} sessionId={sessionId} />
            </div>}
            {!creation && items.length === 0 && (
              <QuickPrompts lite onPick={applyQuick} className="mt-2" />
            )}
          </div>
          </div>
          )}

          {/* 🔴 输入框**外面那一行已整行删除**（2026-08-18，客户：「下面的文件夹功能删除…
              通用助手删除，放到 + 里边…Claude Code 和 DeepSeek 模型选择合并在一起」）。
              它曾是「文件夹 / 打开方式 / 专家 / 大脑」四个胶囊，上一轮收成三格等宽 ——
              但**对齐只解决了「难看」，没解决「为什么要有」**：
                · 文件夹   —— 左栏「新建项目（选文件夹）」是入口、标题下面又印着当前路径，这是第三处
                · 专家     —— 低频，选一次管很久，不值得常驻
                · 大脑+模型 —— 本来就是一件事（「用哪个脑子的哪个模型」），
                              拆成两个下拉是把我们的实现细节漏给了用户
              现在：换文件夹 / 换专家进 `+`，大脑和模型合成**一个**选择器留在框内。
              照 MiniMax Code 的形状：框内只剩「+ · 脑子 · 发送」，**框外零控件**。 */}
          </div>
        </div>
      </div>

      {/* 拖条（仅面板展开且对话列未收起时） */}
      {rightOpen && !chatCollapsed && <div onMouseDown={startDrag} className="w-1.5 shrink-0 cursor-col-resize bg-white/[0.06] hover:bg-accent/40 rounded-full mx-0.5" />}

      {/* 右：面板区（挂载过就一直在，靠 display 切换保 PTY / 浏览历史；flex-1 吃掉剩余宽度，不反向挤压左列 124px 下限） */}
      {opened.size > 0 && (
        <div ref={panelRef} className="flex flex-col flex-1 min-w-0 min-h-0 h-full bg-bg-1/40 rounded-xl border border-white/[0.06] overflow-hidden" style={{ display: rightOpen ? "flex" : "none" }}>
          <div className="flex items-center gap-1 h-9 px-2 border-b border-white/[0.06] bg-bg-1 shrink-0">
            {/* 对话列收起时：面板头最左给一个「展开对话」按钮，随时回到聊天 */}
            {chatCollapsed && (
              <button onClick={() => setChatCollapsed(false)} title={t("展开对话列")}
                className="inline-flex items-center justify-center w-6 h-6 rounded text-ink-3 hover:text-ink-0 hover:bg-white/[0.06] mr-0.5 shrink-0">
                <PanelLeftOpen size={14} />
              </button>
            )}
            {/* 🔴 终端态下不显示「文件」tab —— 它旁边就是文件栏开关，两颗同名按钮点了行为还不一样
                （一个开旁栏、一个把整个面板切走、终端消失）。同一时刻只该有一个「文件」。 */}
            {RIGHT_META.filter((m) => opened.has(m.kind) || m.kind === rightKind).map(({ kind, label, icon: Icon, needsWs }) => (
              <button key={kind} onClick={() => togglePanel(kind)} disabled={needsWs && !workspace}
                className={cn("inline-flex items-center gap-1 h-6 px-2 rounded text-[12px]", rightKind === kind ? "bg-accent/[0.14] text-ink-0" : "text-ink-3 hover:bg-white/[0.05]")}>
                <Icon size={13} /> {t(label)}
              </button>
            ))}
            {/* 文件栏开关 —— **必须在这条**：它控制的是终端旁边那栏，而终端就在这个面板里。
                原来它在对话列顶栏，收起对话列（看终端全屏）时开关跟着消失，文件栏却还开着
                = 打开了没地方关（2026-08-18 客户实拍）。**开关跟着它控制的东西走，
                不跟着某个恰好也在的容器走。** */}
            {/* 拉出成独立窗口（客户 2026-08-18：「终端能拉出来不？做对比之类的」）。
                同进程第二个 webview，只挂终端不挂整个 App（见 `main.tsx` 的入口分流）。
                同一目录再点 = 把已开那个顶到前面，不会开出一堆一模一样、各带 PTY 的窗口。 */}
            {rightKind === "terminal" && (
              <button
                onClick={() => void invoke<string>("open_terminal_window", { cwd: workspace || null, cmd: null })
                  .then((state) => onToast?.(state === "focused" ? t("已切回已打开的终端窗口") : t("已在新窗口打开终端")))
                  .catch((e) => onToast?.(t("拉出终端失败：{e}", { e: String(e) })))}
                title={t("在新窗口打开同一项目的终端（当前终端内容不会搬过去）")}
                className="inline-flex items-center gap-1 h-6 px-2 rounded text-[12px] ml-1 text-ink-3 hover:bg-white/[0.05]">
                <Maximize2 size={13} /> {t("新窗口")}
              </button>
            )}
            <button onClick={() => setRightOpen(false)} title={t("收起面板")} className="ml-auto inline-flex items-center justify-center w-6 h-6 rounded text-ink-4 hover:text-ink-1 hover:bg-white/[0.08]"><X size={14} /></button>
          </div>
          <div className="flex-1 min-h-0 relative">
            {opened.has("terminal") && workspace && (
              /* 终端 tab = 终端列 + 可开关的文件栏（树 + 就地预览）。文件栏用的是**同一个
                 FilesPanel**，只是树窄一点。终端始终在场：点开文件不会把它顶掉。 */
              <div ref={termAreaRef} className="absolute inset-0 flex" style={{ display: rightKind === "terminal" ? "flex" : "none" }}>
                <div ref={termColRef} className="flex-1 min-w-0">
                  <TermPanel cwd={workspace} active={rightOpen && rightKind === "terminal"} onReady={handleTermReady}
                    onOpenFile={openFromTerminal} onToast={onToast} />
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
