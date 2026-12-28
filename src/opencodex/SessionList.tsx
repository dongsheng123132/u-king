/**
 * 左侧列表 —— 按项目（文件夹）分组，每个项目下列多个 AI 会话（claude/codex/openclaw…）。
 * status 小圆点：idle 灰 / running 绿 / error 红。
 *
 * ## 「护照」为什么在这里（借鉴 WorkBuddy 的左栏信息架构）
 * WorkBuddy 把功能入口和会话列表放在**同一根左栏**里，不用离开工作台。
 * （「AI 专家」入口 2026-10-04 随专家墙删除，这里只剩「护照」。）
 *
 * 切到护照面板**不卸载任何会话**（右侧 Chat 实例照旧 display 保活，PTY 不断），
 * 点任意会话就回到 chat 视图。
 *
 * 「新建工作树 / worktree」入口 2026-10-21 按用户口径删除（给 git 老手用的，小白用不到）。
 * 顺带发现：后端从没有 `git_create_worktree` / `git_is_repo` 这两个命令，那颗按钮本来就是死链。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Archive, ArchiveRestore, ChevronsLeft, ChevronsRight, ChevronDown, ChevronRight, ChevronUp, ClipboardList, Folder, FolderPlus, MessageSquarePlus, Plus, Search, Trash2, X } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import type { Task, WorkView } from "./types";
import { dirBasename, normDir } from "./types";
import { useWorkbench } from "./store";
import { SessionJump } from "./SessionJump";
import { recentSessions, relativeTimeLabel, sessionMatcher, sessionTime } from "./sessionRecency";
import { useI18n } from "../i18n";
import { AnchoredMenu } from "../components/AnchoredMenu";
import { askConfirm } from "../lib/confirm";
import { useWorkbenchOffer } from "./useWorkbenchOffer";
import { migratePanelSession } from "./panelHistory";
import { hasDraft, hasTerminal, clearSessionMemory, clearSessionUiState, flushSessionBeforeArchive, isSessionBusy, releaseSessionArchiveLock } from "./sessionSaveBus";

/**
 * 「这个会话此刻真的有 AI 在干活」。
 *
 * 🔴 不能只看 `status === "running"`：**终端型会话（`kind === "tool"`）建出来就硬写
 * `status: "running"` 且此后永不变**（见 store.tsx 的 `addSession`）—— 那个值的意思是
 * 「这个终端开着」，不是「里面有人在干活」。PTY 对面跑没跑我们根本探不到。
 * 拿它当活动指示 = 一个永远为真的东西在冒充活动信号，加上动效之后会**变本加厉**：
 * 一排永远呼吸的终端会话，把真正在跑的那个 AI 会话彻底淹掉。
 *
 * 所以活动指示只认 AI 会话 —— 它的 running 是 Chat / ChatPanel 的 `onStatus` 在每一轮
 * 开始/结束时真喂进来的。终端会话保持静态绿点（进程活着），语义不变。
 */
function isLive(t: Task): boolean {
  return t.status === "running" && t.kind !== "tool";
}

/**
 * 状态灯四态（0.9.83 依测试报告 #008 补 Standby；本次补「正在干活」的动效一档）。
 *
 * 老逻辑只有「跑着=绿 / 其余=灰」，于是**聊过一半、随时能接着聊**的会话跟一个空白新会话
 * 长得一模一样 —— 客户读到的是「离线」，实际它只是这一秒没在说话。这不是审美问题：
 * 灰色会让人以为得重开一个，于是同一个文件夹开出好几个会话。
 *
 *   干活中 dot-live    AI 正在跑这一轮 —— 呼吸（6px 的静态色差在余光里读不出来）
 *   在线   dot-on      终端型会话：进程开着
 *   Standby dot-standby 有对话历史、当前空闲 —— 点进去就接着聊（--resume 真的续得上）
 *   离线   dot-off     全新会话，一句话都没说过
 *   出错   dot-error   上一轮失败
 */
/** 仅在有明确实时状态（运行中/出错/终端在线）时展示状态点；普通空闲会话保持安静无噪点。 */
function activeStatusDot(t: Task): string | null {
  if (isLive(t)) return "dot-live";
  if (t.status === "running") return "dot-on";
  if (t.status === "error") return "dot-error";
  return null;
}

function activeStatusTitle(t: Task): string {
  if (isLive(t)) return "正在干活中";
  if (t.status === "running") return "在线 · 终端开着";
  if (t.status === "error") return "上一轮出错";
  return "";
}

/**
 * 「跑了多久」。光有个点只答得了「在不在跑」，答不了**「是不是卡住了」**——
 * 而后者才是客户真正想知道的（跑了 8 秒和跑了 8 分钟是两件事，pc-*** 那类「卡住」
 * 的第一手线索就是这个数）。
 */
function elapsedLabel(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}:${String(s % 60).padStart(2, "0")}`;
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}`;
}

/** 左栏功能入口（会话之外的三块）。一份数据驱动展开态和折叠 rail 两处渲染。 */
const NAV: { id: Exclude<WorkView, "chat">; label: string; hint: string; icon: typeof ClipboardList }[] = [
  // 「护照」答**事情做到哪**（跨 AI 接力的状态）。（会话看板 2026-10-04 删除，见收敛方案证据表。）
  { id: "passports", label: "护照", hint: "任务护照：一件事做到哪了，交给 Claude / DeepSeek / Codex 接着干", icon: ClipboardList },
];

/** 仅用于老会话默认名兜底显示（新开对话统一只用 Claude Code，不再弹出多余 CLI 选择）。 */
const LEGACY_TOOL_LABELS: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  openclaw: "OpenClaw",
  hermes: "Hermes",
};

/**
 * 会话行**显示成什么**。
 *
 * 🔴 客户 2026-08-20：「文件夹和下面的任务对话名重复」。这不是巧合 ——
 * `types.ts` 里写着 `name: string; // 显示名（默认文件夹名）`，而项目组头显示的也是文件夹名，
 * 于是「项目 uking-mini」底下挂着三条「uking-mini」，**三行字一模一样，只能靠位置分辨**。
 *
 * 修法是**只改显示，不动存储的 `name`**：
 *   · 动存储要迁移，而且会覆盖掉用户自己改过的名字 —— 那是真正不可逆的破坏；
 *   · 重命名对话框里仍然给出原值，双击改名的行为一个字没变。
 * 判据只有一条：**这条会话的名字跟它所在项目的名字一样吗**。一样就说明它还是默认名、
 * 没携带任何信息，此时显示工具名（Claude Code / Codex …）更有用 —— 同一个项目下
 * 挂着 Claude 和 Codex 两条，这才是用户真正要区分的东西。
 * 用户一旦改过名（跟项目名不同），**永远原样显示**，不猜、不加工。
 */
function sessionLabel(t: { name?: string; tool?: string | null; dir?: string }, projName: string): string {
  const raw = t.name || dirBasename(t.dir || "");
  if (raw && raw !== projName) return raw; // 用户改过名 / 本来就不同 → 原样
  return (t.tool && LEGACY_TOOL_LABELS[t.tool]) || raw;
}

/**
 * `view`/`onView` 可选：老的 OpenCodex 工作台（`workbench` tab）没有护照面板，
 * 不传就整块不渲染 —— 别为了共用组件，硬给一个点了没反应的入口。
 */
export function SessionList({ view = "chat", onView, onToast, visible = true }: {
  visible?: boolean;
  view?: WorkView;
  onView?: (v: WorkView) => void;
  onToast?: (m: string) => void;
} = {}) {
  const { t: tr } = useI18n();
  const { state, addTask, addSession, removeTask, removeProject, reorderTasks, renameTask, activate, restoreTask } =
    useWorkbench();
  // 「空文件夹要不要布置成工作台」那一问。一份实现多处用，别复制第二份弹窗。
  const { offer, node: workbenchOffer } = useWorkbenchOffer();
  // 正在重命名的会话 id + 输入框内容（测试报告 #016）。双击名字进入，回车/失焦保存，Esc 取消。
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);

  // 「更多」折叠（2026-08-25，学 OpenClaw 的渐进式披露）：护照这个低频
  // 入口默认收起，省出半栏给会话列表。正开着某个视图时收起态亮蓝点，防「状态丢了」的感觉。
  const [moreOpen, setMoreOpen] = useState(false);
  // 实时搜索过滤（会话多了以后必须一秒搜到，不翻几十屏）
  const [query, setQuery] = useState("");
  // 项目分组展开/折叠覆盖（key -> true 展开 / false 折叠）；未手动点过的，默认只展开**第一个**
  // （最近活跃）项目，当前正在看/正在跑的项目也会自动展开。项目多了不再一屏铺开。
  const [groupOpenOverride, setGroupOpenOverride] = useState<Record<string, boolean>>({});
  // 锁存因 active/live 自动展开过的旧项目：切去别的项目时不自动合回去，防止整列突然上下跳动。
  const [autoExpanded, setAutoExpanded] = useState<Record<string, boolean>>({});
  const toggleGroup = (projKey: string, currentlyOpen: boolean) => {
    setGroupOpenOverride((prev) => ({ ...prev, [projKey]: !currentlyOpen }));
  };

  /**
   * 正在干活的会话「从什么时候开始跑的」+ 每秒走一下表。
   *
   * 起点记在组件里而不是 store：它是**纯展示**（不落盘、别处不读、刷新即重置）。
   * 塞进 `Task` 会让所有读 tasks 的地方（护照、后端 tasks.json）都多背一个跟
   * 业务无关的字段，为一行小灰字不值当。
   *
   * 计时器**只在真有会话在跑时才起**，一个都没跑就一秒都不 tick —— 侧栏是首屏常驻组件，
   * 让它无条件每秒重渲染是白烧电（U 盘版跑在客户的老笔记本上）。
   */
  const liveIds = useMemo(() => state.tasks.filter(isLive).map((t) => t.id), [state.tasks]);
  const liveKey = liveIds.join(",");
  const startedAt = useRef<Record<string, number>>({});
  const [, forceTick] = useState(0);
  useEffect(() => {
    const now = Date.now();
    const ids = liveKey ? liveKey.split(",") : [];
    for (const id of ids) if (!startedAt.current[id]) startedAt.current[id] = now;
    // 跑完的清掉：留着的话同一个会话下一轮会接着上一轮的秒数算，越跑越离谱
    for (const id of Object.keys(startedAt.current)) {
      if (!ids.includes(id)) delete startedAt.current[id];
    }
    if (ids.length === 0) return;
    const h = setInterval(() => forceTick((n) => n + 1), 1000);
    return () => clearInterval(h);
  }, [liveKey]);
  const now = Date.now();

  /** 归档单个会话。返回 "ok" 表示卡片可移除；"busy" 表示会话仍在回复中已拒绝；"failed" 表示落盘/归档出错。 */
  const archiveOne = async (id: string, opts?: { silentBusy?: boolean }): Promise<"ok" | "busy" | "failed"> => {
    const task = state.tasks.find((x) => x.id === id);
    if (hasTerminal(id) || hasDraft(id)) {
      if (!opts?.silentBusy) {
        openSession(id);
        onToast?.(tr("请先处理未发草稿或关闭该会话的终端，再归档。"));
      }
      return "busy";
    }
    if ((task && isLive(task)) || isSessionBusy(id)) {
      if (!opts?.silentBusy) onToast?.(tr("该会话正在回复中，请先停止或等待本轮完成后再归档"));
      return "busy";
    }
    // 先挂起 closing 阻断新发送，把挂载组件里尚未落盘的去抖消息冲刷并等在途写盘完成，再挂 archiving 栅栏。
    const prep = await flushSessionBeforeArchive(id);
    if (prep === "busy") {
      if (!opts?.silentBusy) onToast?.(tr("该会话正在回复中，请先停止或等待本轮完成后再归档"));
      return "busy";
    }
    if (prep === "save_failed") {
      onToast?.(tr("保存最新消息失败，已保留该会话以免丢失记录"));
      console.error("[archive] 待保存消息落盘失败，保留会话卡片:", id);
      return "failed";
    }
    try {
      await migratePanelSession(id);
      await invoke("chat_session_archive", {
        sessionId: id,
        name: task?.name ?? "",
        dir: task?.dir || null,
      });
      return "ok";
    } catch (e) {
      if (String(e).includes("还没有聊天记录")) return "ok"; // 空会话：没档可归不算失败
      // 真失败（磁盘满/权限/占用）：解除保存栅栏并把卡片**留在列表里** —— 历史还在活跃区，
      // 从 UI 上抹掉等于让用户以为已经归档了，实际哪都找不着。
      releaseSessionArchiveLock(id);
      console.error("[archive] 归档失败，保留会话卡片:", e);
      return "failed";
    }
  };

  // 关闭会话 = **归档**（2026-08-25）。原来只有「留着 or 彻底删」两档，弹窗里那句
  // 「关掉就找不回来了」把不少客户吓得不敢点。现在关就是归档：
  //   · 消息档挪进 ~/.uking/chats/archived/，随时可从侧栏底部归档区恢复；
  //   · 非破坏动作，**不再弹确认** —— 弹窗只留给真正找不回来的事。
  const onDelClick = async (id: string) => {
    if ((await archiveOne(id)) !== "ok") return;
    await removeTask(id);
    clearSessionUiState(id);
    refreshArchived();
  };

  // 整组关闭：逐个归档，只移除归档成功的卡片；仍在回复中的会话保留在列表里并提醒。
  const onDelGroupClick = async (_projKey: string, ids: string[]) => {
    const removable: string[] = [];
    const skippedBusy: string[] = [];
    for (const id of ids) {
      const r = await archiveOne(id, { silentBusy: true });
      if (r === "ok") removable.push(id);
      else if (r === "busy") skippedBusy.push(state.tasks.find(x => x.id === id)?.name || id);
    }
    if (skippedBusy.length) {
      onToast?.(tr("已保留 {n} 个会话，请检查终端、草稿或进行中的任务。", { n: skippedBusy.length }) + " " + skippedBusy.join("、"));
    }
    if (removable.length > 0) {
      await removeProject(removable);
      for (const id of removable) clearSessionUiState(id);
    }
    refreshArchived();
  };

  // ── 归档区 ─────────────────────────────────────────────────────────────
  // 后端 manifest 是真相源；archived_list 自带「文件没了的条目剔除」的对账。
  type ArchivedItem = { session_id: string; name: string; dir: string | null; message_count: number };
  const [archived, setArchived] = useState<ArchivedItem[] | null>(null);
  const [archOpen, setArchOpen] = useState(false);
  const refreshArchived = () => {
    invoke<ArchivedItem[]>("chat_archived_list", {})
      .then((arr) => setArchived(Array.isArray(arr) ? arr : []))
      .catch(() => setArchived([]));
  };
  useEffect(refreshArchived, []);

  /** 从归档区恢复：挪回活跃区 → 用原 id 原样重建任务卡片（历史自动接上）→ 刷新清单。
   *  恢复失败绝不装成功：不建卡、不切页，归档条目原样留着。 */
  const onRestoreClick = async (a: ArchivedItem) => {
    try {
      await invoke("chat_session_restore", { sessionId: a.session_id });
    } catch (e) {
      console.error("[archive] 恢复失败:", e);
      refreshArchived();
      return;
    }
    releaseSessionArchiveLock(a.session_id);
    await restoreTask({ id: a.session_id, name: a.name, dir: a.dir });
    onView?.("chat");
    refreshArchived();
  };

  /** 彻底删除：唯一「找不回来」的入口，必须真问一次（fail-closed）。等后端落定再刷新 ——
   *  删成了条目消失，没删成条目还在原地，绝不提前把它从 UI 抹掉骗用户。 */
  const onPurgeClick = async (a: ArchivedItem) => {
    const okd = await askConfirm(
      tr("彻底删除「{name}」？它的 {n} 条对话记录将无法找回。", { name: a.name || a.session_id, n: a.message_count }),
    );
    if (!okd) return;
    try {
      await invoke("chat_session_purge", { sessionId: a.session_id });
      clearSessionMemory(a.session_id);
    } catch (e) {
      console.error("[archive] 彻底删除失败:", e);
    }
    refreshArchived();
  };

  // 拖拽排序：dragRef 存当前拖的是「项目组」还是「组内会话」；over* 仅作落点高亮。
  // 用原生 HTML5 拖拽，不引第三方库（守体积红线）。
  const dragRef = useRef<{ kind: "group" | "session"; key: string; group?: string } | null>(null);
  const [overGroup, setOverGroup] = useState<string | null>(null);
  const [overSession, setOverSession] = useState<string | null>(null);
  const clearDrag = () => {
    dragRef.current = null;
    setOverGroup(null);
    setOverSession(null);
  };

  const pickFolder = async () => {
    const dir = await openDialog({ directory: true, multiple: false, title: tr("选择项目文件夹") });
    if (typeof dir === "string" && dir) {
      onView?.("chat");
      // 空文件夹先问一句要不要布置成工作台 —— 选完空目录什么都没有，正是他最需要答案的一秒。
      // 非空目录是他自己的项目，`offer` 会一个字都不说。
      await offer(dir);
      await addTask(dir, "manual", false);
    }
  };

  // 在指定项目下直接新开一个 Claude Code 对话（U-Chat 不再弹出 OpenClaw/Codex/Hermes 等多余 CLI 选择）
  const newChatInProject = (dir: string) => {
    onView?.("chat");
    // 🔴 不再叫「新对话」：终端型会话不经过 Chat.onTitle，永远改不了名，
    // 一个项目里能堆出六个同名「新对话」（客户截图实锤）。用「工具 · 目录」起名，
    // 读得懂、能区分；聊天型会话发第一句话后仍会被内容标题覆盖（见 Chat.onTitle）。
    addSession(dir, "claude", `claude · ${dirBasename(dir)}`, "claude");
  };

  // 新建对话 = DSH 式选择：这个项目里有历史就先问「继续上次 / 新建」，没有就直接建。
  // 不做成两个永远露出的按钮（小白会做选择题），而是只在真有历史时弹一次。
  const [newChatPick, setNewChatPick] = useState<{ dir: string } | null>(null);
  const chooserAnchorRef = useRef<HTMLElement | null>(null);
  const newChatRecent = useMemo(() => {
    if (!newChatPick) return [];
    const key = normDir(newChatPick.dir);
    return recentSessions(state.tasks.filter((t) => normDir(t.dir || "") === key)).slice(0, 4);
  }, [newChatPick, state.tasks]);

  const openNewChat = async (ev: React.MouseEvent<HTMLElement>) => {
    onView?.("chat");
    const active = state.tasks.find((t) => t.id === state.activeId);
    const dir = active?.dir;
    if (!dir) {
      await pickFolder();
      return;
    }
    const key = normDir(dir);
    const hasHistory = state.tasks.some((t) => normDir(t.dir || "") === key);
    if (!hasHistory) {
      newChatInProject(dir);
      return;
    }
    chooserAnchorRef.current = ev.currentTarget;
    setNewChatPick({ dir });
  };

  /** 点会话 = 回到对话视图（否则点了半天没反应，因为护照面板盖在上面）。 */
  const openSession = (id: string) => {
    onView?.("chat");
    activate(id);
  };

  // 按项目（规范化 dir）分组；无 dir 的工具会话归到 "" 组（散会话）
  const { groups, projectTotalCounts } = useMemo(() => {
    const matches = sessionMatcher(query);
    const m = new Map<string, Task[]>();
    const totals = new Map<string, number>();
    for (const t of state.tasks) {
      const key = t.project ?? (t.dir ? normDir(t.dir) : "");
      totals.set(key, (totals.get(key) ?? 0) + 1);
      if (!matches(t)) continue;
      const arr = m.get(key) ?? [];
      arr.push(t);
      m.set(key, arr);
    }
    return { groups: Array.from(m.entries()), projectTotalCounts: totals };
  }, [state.tasks, query]);

  // 把 from 组整体挪到 to 组之前，重建扁平 id 顺序后落盘。筛选中禁用排序，避免未匹配项被挤到末尾。
  const moveGroup = (fromKey: string, toKey: string) => {
    if (query.trim() || fromKey === toKey) return;
    const keys = groups.map(([k]) => k).filter((k) => k !== fromKey);
    const at = keys.indexOf(toKey);
    if (at < 0) return;
    keys.splice(at, 0, fromKey);
    const byKey = new Map(groups);
    const ids: string[] = [];
    for (const k of keys) for (const t of byKey.get(k) ?? []) ids.push(t.id);
    reorderTasks(ids);
  };

  // 组内把 from 会话挪到 to 会话之前；其它组顺序原样保留。筛选中禁用排序。
  const moveSession = (fromId: string, toId: string, projKey: string) => {
    if (query.trim() || fromId === toId) return;
    const ids: string[] = [];
    for (const [k, tasks] of groups) {
      if (k !== projKey) {
        for (const t of tasks) ids.push(t.id);
        continue;
      }
      const moved = tasks.find((t) => t.id === fromId);
      const arr = tasks.filter((t) => t.id !== fromId);
      const at = arr.findIndex((t) => t.id === toId);
      if (moved) arr.splice(at < 0 ? arr.length : at, 0, moved);
      for (const t of arr) ids.push(t.id);
    }
    reorderTasks(ids);
  };

  // 一旦旧项目因为选中/运行自动展开，就锁存为展开态，切走时不突然合拢导致整列上下跳动。
  useEffect(() => {
    const toOpen: string[] = [];
    groups.forEach(([projKey, tasks], idx) => {
      if (idx < 1) return;
      if (groupOpenOverride[projKey] !== undefined || autoExpanded[projKey]) return;
      if (tasks.some((t) => t.id === state.activeId || isLive(t))) {
        toOpen.push(projKey);
      }
    });
    if (toOpen.length === 0) return;
    setAutoExpanded((prev) => {
      const next = { ...prev };
      for (const k of toOpen) next[k] = true;
      return next;
    });
  }, [groups, state.activeId, groupOpenOverride, autoExpanded]);

  // 刚完成拖拽排序时短暂屏蔽紧随其后的 click，防止拖完顺手触发折叠/切换。
  const suppressClickRef = useRef(false);
  // 统一托管当前活跃的指针监听清理函数，确保失焦、重入或组件卸载时不泄漏 window 监听。
  const pointerCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => {
    pointerCleanupRef.current?.();
  }, []);

  // 🔴 指针拖拽（不用 HTML5 draggable）：u-king 的 tauri.conf 设了 dragDropEnabled:true（为让拖 OS 文件
  // 进来拿真实路径给作图/视频/终端用），HTML5 拖拽被 Tauri OS 层拦截失效 → 排序改用 pointer 事件实现。
  // 仅主按键、按发起 pointerId 过滤、忽略按钮/输入框点击、阈值 10px（防普通点击微小手抖误拖导致列表乱跳），支持 pointercancel/blur/卸载清理。
  const beginDrag = (e: React.PointerEvent, kind: "group" | "session", key: string, group?: string) => {
    if (query.trim() || e.button !== 0 || pointerCleanupRef.current) return;
    if ((e.target as HTMLElement | null)?.closest("button, input, textarea, select, a")) return;
    const pid = e.pointerId;
    const sx = e.clientX, sy = e.clientY;
    let active = false;
    let done = false;
    const forceCleanup = () => finish();
    const detach = () => {
      if (done) return;
      done = true;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      if (pointerCleanupRef.current === forceCleanup) pointerCleanupRef.current = null;
    };
    const finish = (ev?: PointerEvent) => {
      if (done) return;
      detach();
      if (active && ev) {
        suppressClickRef.current = true;
        setTimeout(() => { suppressClickRef.current = false; }, 0);
        const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
        const d = dragRef.current;
        if (d?.kind === "group") {
          const to = el?.closest<HTMLElement>("[data-drop-group]")?.dataset.dropGroup;
          if (to) moveGroup(d.key, to);
        } else if (d?.kind === "session") {
          const se = el?.closest<HTMLElement>("[data-drop-session]");
          const to = se?.dataset.dropSession;
          if (to && se?.dataset.dropProjkey === d.group) moveSession(d.key, to, d.group!);
        }
      }
      clearDrag();
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      if (!active) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 10) return;
        active = true;
        dragRef.current = { kind, key, group };
      }
      const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      if (kind === "group") {
        setOverGroup(el?.closest<HTMLElement>("[data-drop-group]")?.dataset.dropGroup ?? null);
      } else {
        const se = el?.closest<HTMLElement>("[data-drop-session]");
        setOverSession(se?.dataset.dropProjkey === group ? (se?.dataset.dropSession ?? null) : null);
      }
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      finish(ev);
    };
    const cancel = (ev?: Event) => {
      if (ev && "pointerId" in ev && (ev as PointerEvent).pointerId !== pid) return;
      finish();
    };
    pointerCleanupRef.current = forceCleanup;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
  };

  // 会话栏宽度 + 折叠：本地持久化（不进 tasks.json，纯视图偏好）。拖右边缘调宽（180~460px），
  // 双击边缘或点收起按钮 = 折叠成窄条，把地方全让给右侧终端；再点展开恢复原宽。
  const MIN_W = 180, MAX_W = 460;
  const [width, setWidth] = useState<number>(() => {
    const v = parseInt(localStorage.getItem("uworkspace.sidebar.width") || "", 10);
    if (v >= MIN_W && v <= MAX_W) return v; // 用户手调过 —— 他的选择永远赢，别按窗口大小改他的偏好
    return window.innerWidth <= 1280 ? 190 : 230;
  });
  const [collapsed, setCollapsed] = useState<boolean>(
    () => localStorage.getItem("uworkspace.sidebar.collapsed") === "1",
  );
  // 2026-12-02：同主侧栏（Sidebar.tsx），会话栏只认用户手动点击的 collapsed，不再随终端宽度/切会话自动收放（解决左栏来回动来动去）。
  const railed = collapsed;
  // 从首页或跨项目跳转时，目标可能在几百行之外。手动折叠过的组只定位组头。
  const activeRow = useRef<HTMLDivElement>(null);
  const filtering = !!query.trim();
  useLayoutEffect(() => {
    if (!visible || railed) return;
    if (!activeRow.current && filtering) setQuery("");
    else activeRow.current?.scrollIntoView({ block: "nearest" });
    // 输入筛选词期间不能抢滚动或清空输入，只在导航时定位。
  }, [visible, railed, state.activeId]);
  useLayoutEffect(() => {
    if (visible && !railed && !filtering) activeRow.current?.scrollIntoView({ block: "nearest" });
  }, [filtering]);
  // 收起态和展开态是两套布局，菜单锚在各自的「新建对话」按钮上：
  // 切换布局必须关掉菜单，否则 anchorRef 指向已卸载的按钮，下次展开时菜单会飘到左上角。
  useEffect(() => {
    setNewChatPick(null);
  }, [railed]);
  const widthRef = useRef(width);
  widthRef.current = width;
  const toggleCollapsed = () => {
    setCollapsed((c) => {
      const n = !c;
      try { localStorage.setItem("uworkspace.sidebar.collapsed", n ? "1" : "0"); } catch { /* ignore */ }
      return n;
    });
  };
  // 右边缘拖拽调宽：pointer 事件（按 pointerId 过滤 + blur/卸载清理）
  const beginResize = (e: React.PointerEvent) => {
    if (e.button !== 0 || pointerCleanupRef.current) return;
    e.preventDefault();
    const pid = e.pointerId;
    const startX = e.clientX;
    const startW = widthRef.current;
    let done = false;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      setWidth(Math.min(MAX_W, Math.max(MIN_W, startW + (ev.clientX - startX))));
    };
    const cleanup = (ev?: Event) => {
      if (done) return;
      if (ev && "pointerId" in ev && (ev as PointerEvent).pointerId !== pid) return;
      done = true;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
      window.removeEventListener("blur", cleanup);
      if (pointerCleanupRef.current === forceCleanup) pointerCleanupRef.current = null;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      try { localStorage.setItem("uworkspace.sidebar.width", String(widthRef.current)); } catch { /* ignore */ }
    };
    const forceCleanup = () => cleanup();
    pointerCleanupRef.current = forceCleanup;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
    window.addEventListener("blur", cleanup);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  };

  // 「继续上次 / 新建」——DSH 式新会话入口。只在当前项目有历史时出现，
  // 不把两个按钮常驻在界面上（那是逼小白做选择题）。
  // 提前定义成变量：收起态（44px rail）和展开态各有一个「新建对话」按钮，
  // 菜单必须两处都能渲染，否则收起态点了按钮没反应。
  const newChatPicker = newChatPick ? (
    <AnchoredMenu
      anchorRef={chooserAnchorRef}
      onClose={() => setNewChatPick(null)}
      minWidth={248}
      header={<span className="text-[10.5px] text-ink-4">{tr("在这个项目里")}</span>}
      t={tr}
    >
      <div className="p-1 space-y-0.5">
        {/* 主操作放第一项：点「新建对话」的人默认就是想新建，别让他先读一列历史。 */}
        <button
          onClick={() => {
            const dir = newChatPick.dir;
            setNewChatPick(null);
            newChatInProject(dir);
          }}
          className="w-full flex items-center gap-2 px-2 py-1.5 rounded text-[12px] text-accent-400 hover:bg-accent/[0.12] text-left"
        >
          <MessageSquarePlus size={12} />
          {tr("新建对话")}
        </button>
        {newChatRecent.length > 0 && (
          <>
            <div className="h-px bg-white/[0.06] my-1" />
            <div className="px-2 pt-0.5 pb-0.5 text-[10.5px] text-ink-4">{tr("继续上次")}</div>
            {newChatRecent.map((t) => (
              <button
                key={t.id}
                onClick={() => {
                  setNewChatPick(null);
                  openSession(t.id);
                }}
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded text-[12px] text-ink-1 hover:bg-white/[0.06] text-left"
              >
                <span className={"w-1.5 h-1.5 rounded-full shrink-0 " + (activeStatusDot(t) || "bg-white/30")} />
                <span className="flex-1 truncate">{t.name || dirBasename(t.dir)}</span>
                <span className="text-[10px] text-ink-4 shrink-0">
                  {relativeTimeLabel(sessionTime(t), Date.now(), tr)}
                </span>
              </button>
            ))}
          </>
        )}
      </div>
    </AnchoredMenu>
  ) : null;

  const jump = (
    <SessionJump
      enabled={visible && !newChatPick && !renaming}
      compact
      onEnter={() => { setQuery(""); onView?.("chat"); }}
    />
  );

  if (railed) {
    return (
      <aside className="w-11 shrink-0 flex flex-col items-center gap-1 py-2 border-r border-white/[0.06] bg-bg-1 min-h-0">
        <button
          onClick={toggleCollapsed}
          title={
            liveIds.length
              ? tr("展开会话栏（{n} 个会话正在干活）", { n: liveIds.length })
              : tr("展开会话栏")
          }
          className="relative w-8 h-8 grid place-items-center rounded text-ink-3 hover:text-ink-0 hover:bg-white/[0.06]"
        >
          <ChevronsRight size={16} />
          {/* 🔴 收起态原本把会话状态**整个**藏掉：后台跑着的活、跑挂的活，在这条 44px 的窄栏上
              一个字都没有。而「把地方让给终端」正是长任务跑起来后最常按的一下 —— 恰恰是那时候
              最需要知道后面还有没有人在干活。这里只回答「有没有」，要看是谁点开就行了。 */}
          {/* 🔴 定位套在外层 span 上，不写成 `dot dot-live absolute`：`.dot-live` 自己要
              `position: relative`（脉冲环靠它当定位父），而它和 Tailwind 的 `absolute`
              同在 utilities 层、特异性相同 —— 谁赢取决于 Tailwind 把自定义 utilities 排在
              生成的 utilities 前面还是后面。**能不赌就不赌。** */}
          {liveIds.length > 0 && (
            <span className="absolute top-1 right-1">
              <span className="dot dot-live" />
            </span>
          )}
        </button>
        <button
          onClick={openNewChat}
          title={tr("新建对话")}
          className="w-8 h-8 grid place-items-center rounded text-accent-400 hover:bg-accent/[0.16]"
        >
          <MessageSquarePlus size={16} />
        </button>
        <button
          onClick={pickFolder}
          title={tr("新建项目（选文件夹）")}
          className="w-8 h-8 grid place-items-center rounded text-ink-3 hover:text-ink-0 hover:bg-white/[0.06]"
        >
          <FolderPlus size={15} />
        </button>
        {jump}
        {onView && <div className="w-6 h-px bg-white/[0.08] my-1" />}
        {onView && NAV.map((n) => (
          <button
            key={n.id}
            onClick={() => onView(n.id)}
            title={tr(n.label)}
            className={
              "relative w-8 h-8 grid place-items-center rounded " +
              (view === n.id ? "text-accent-400 bg-accent/[0.14]" : "text-ink-3 hover:text-ink-0 hover:bg-white/[0.06]")
            }
          >
            <n.icon size={15} />
          </button>
        ))}
        {/* 收起态照样能点「新建项目」，弹窗就得跟着渲染 —— 少挂一处 = 那条路上按钮点了没反应 */}
        {newChatPicker}
        {workbenchOffer}
      </aside>
    );
  }

  return (
    <aside
      style={{ width }}
      className="relative shrink-0 flex flex-col border-r border-white/[0.06] bg-bg-1 min-h-0"
    >
      {/* 顶部品牌条 + 收起按钮 */}
      <div className="px-3 h-12 shrink-0 flex items-center justify-between border-b border-white/[0.06]">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-[12.5px] font-semibold text-ink-0">{tr("会话")}</span>
          <span className="min-w-4 h-4 px-1.5 grid place-items-center rounded-full bg-bg-3 text-[10px] font-medium tabular-nums text-ink-3">
            {state.tasks.length}
          </span>
          {jump}
        </div>
        <button
          onClick={toggleCollapsed}
          title={tr("收起会话栏（把地方让给终端）")}
          className="inline-flex items-center justify-center w-6 h-6 rounded-md text-ink-4 hover:text-ink-1 hover:bg-bg-3/80 transition-colors"
        >
          <ChevronsLeft size={14} />
        </button>
      </div>

      {/* 新建对话 + 新建项目：克制质感，不与右侧主区抢焦 */}
      <div className="px-2.5 pt-2.5 pb-2 shrink-0 flex items-center gap-1.5">
        <button
          onClick={openNewChat}
          className="flex-1 inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-lg border border-white/[0.10] bg-bg-2 text-ink-0 shadow-sm hover:border-accent/45 hover:text-accent active:scale-[0.99] transition-all text-[12px] font-medium"
        >
          <MessageSquarePlus size={13} className="text-accent" />
          {tr("新建对话")}
        </button>
        <button
          onClick={pickFolder}
          className="inline-flex items-center justify-center w-8 h-8 rounded-lg border border-white/[0.10] bg-bg-2 text-ink-3 hover:text-ink-0 hover:border-accent/45 transition-colors shadow-sm"
          title={tr("选择文件夹新建项目")}
        >
          <FolderPlus size={14} />
        </button>
      </div>
      {newChatPicker}
      {state.tasks.length > 0 && (
        <div className="px-2.5 pb-2 shrink-0">
          <div className="relative flex items-center">
            <Search size={12} className="pointer-events-none absolute left-2.5 text-ink-4" />
            <input
              value={query}
              onKeyDown={(e) => { if (e.key === "Escape" && !e.nativeEvent.isComposing) setQuery(""); }}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tr("搜索会话或项目…")}
              className="w-full h-7 pl-7 pr-6 rounded-lg border border-white/[0.08] bg-bg-0/80 text-[11.5px] text-ink-1 placeholder:text-ink-4 outline-none focus:border-accent/45 focus:bg-bg-2 transition-colors"
            />
            {query && (
              <button
                onClick={() => setQuery("")}
                title={tr("清除搜索")}
                className="absolute right-1.5 inline-flex items-center justify-center w-4 h-4 rounded text-ink-4 hover:text-ink-1"
              >
                <X size={11} />
              </button>
            )}
          </div>
        </div>
      )}
      {/* 护照 —— 和会话同一根左栏（WorkBuddy 式） */}
      {onView && (
      <div className="px-2.5 pt-1 pb-2 shrink-0 space-y-0.5 border-t border-b border-white/[0.06] mt-1 mb-1">
        {/* 🔴 这一小行标题是分层用的，不是装饰。这一列里挤着**三种不同的东西**：
            上面是动作（新建对话 / 新建项目）、这里是别的视图（护照）、
            下面是状态（已打开的项目）。三种平铺成一串没有间隔的按钮时，
            人只能靠逐个点进去才知道哪个会**离开当前对话**——而「已打开的项目」那行早就有标题了，
            缺的只是中间这一层。上下各加一条分隔线，让三段各自成块。 */}
        {/* 「更多」渐进式披露（2026-08-25）：低频视图默认收起。开着非聊天视图时收起，
            用蓝点提示「你现在不在会话里」，别让切换状态悄悄丢在折叠里。 */}
        <button
          onClick={() => setMoreOpen((v) => !v)}
          className="w-full inline-flex items-center gap-2 h-7 px-2.5 rounded-card text-[12px] text-ink-3 hover:bg-white/[0.04] hover:text-ink-1"
          title={tr("护照")}
        >
          {moreOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          <span className="flex-1 text-left">{tr("更多")}</span>
          {!moreOpen && view !== "chat" && (
            <span className="w-1.5 h-1.5 rounded-full bg-accent-400" title={tr("当前不在这个视图上")} />
          )}
        </button>
        {moreOpen &&
          NAV.map((n) => (
          <button
            key={n.id}
            onClick={() => onView(view === n.id ? "chat" : n.id)}
            title={tr(n.hint)}
            className={
              "w-full inline-flex items-center gap-2 h-7 px-2.5 rounded-card text-[12px] " +
              (view === n.id
                ? "bg-accent/[0.14] text-accent-400 font-medium"
                : "text-ink-3 hover:bg-white/[0.04] hover:text-ink-1")
            }
          >
            <n.icon size={13} />
            {tr(n.label)}
          </button>
        ))}
      </div>
      )}

      <div className="px-3 pb-1.5 shrink-0 flex items-center gap-2 text-[10.5px] font-medium tracking-wide text-ink-5">
        <span>{tr("已打开的项目")}</span>
        <span className="h-px flex-1 bg-white/[0.06]" />
      </div>

      <div className="flex-1 overflow-y-auto py-1.5 min-h-0">
        {state.tasks.length === 0 ? (
          <div className="px-3 py-6 text-center text-ink-3 text-[12px] leading-relaxed">
            {tr("还没有项目。")}
            <br />
            {tr("点「新建」选一个文件夹，")}
            <br />
            {tr("在里面让多个 AI 一起干活。")}
          </div>
        ) : groups.length === 0 ? (
          <div className="px-3 py-6 text-center text-ink-3 text-[12px]">
            {tr("没有匹配的会话")}
          </div>
        ) : (
          groups.map(([projKey, tasks], groupIndex) => {
            const projDisplayDir = tasks[0].dir;
            const projName = projKey ? dirBasename(projDisplayDir) : tr("未绑定文件夹");
            const liveInGroup = tasks.filter(isLive).length;
            const errInGroup = tasks.filter((t) => t.status === "error").length;
            const hasActive = tasks.some((t) => t.id === state.activeId);

            // 单会话且同名时合并成一行，其余项目靠组头展开。
            const mergeSingle =
              !!projKey &&
              tasks.length === 1 &&
              sessionLabel(tasks[0], projName) === projName;
            const defaultOpen = groupIndex < 1 || !!autoExpanded[projKey] || hasActive || liveInGroup > 0;
            const isOpen = query.trim().length > 0 ? true : (groupOpenOverride[projKey] ?? defaultOpen);

            return (
              <div
                key={projKey || "_loose"}
                className="mb-1"
                data-drop-group={projKey}
              >
                {!mergeSingle && (
                <div
                  ref={hasActive && !isOpen ? activeRow : undefined}
                  aria-current={hasActive && !isOpen || undefined}
                  onClick={() => { if (!suppressClickRef.current) toggleGroup(projKey, isOpen); }}
                  onPointerDown={(e) => beginDrag(e, "group", projKey)}
                  className={
                    "group relative flex items-center gap-1.5 mx-2 px-2 py-1 rounded-md text-[11.5px] font-medium text-ink-3 hover:text-ink-0 select-none cursor-pointer border transition-colors " +
                    (overGroup === projKey ? "border-accent bg-accent/[0.08]" : hasActive && !isOpen ? "border-transparent bg-accent/[0.10]" : "border-transparent hover:bg-bg-3/70")
                  }
                >
                  {isOpen ? (
                    <ChevronDown size={12} className="shrink-0 text-ink-4" />
                  ) : (
                    <ChevronRight size={12} className="shrink-0 text-ink-4" />
                  )}
                  <Folder size={12} className="shrink-0 text-ink-4" />
                  <span className="flex-1 min-w-0 truncate" title={projDisplayDir}>
                    {projName}
                  </span>
                  {query.trim() && (projectTotalCounts.get(projKey) ?? tasks.length) > tasks.length ? (
                    <span className="shrink-0 text-[10px] text-ink-4 tabular-nums transition-opacity group-hover:opacity-0 group-focus-within:opacity-0">
                      {tasks.length}/{projectTotalCounts.get(projKey)}
                    </span>
                  ) : !isOpen ? (
                    <span className="shrink-0 text-[10px] text-ink-4 tabular-nums px-1 transition-opacity group-hover:opacity-0 group-focus-within:opacity-0">
                      {tasks.length}
                    </span>
                  ) : null}
                  {liveInGroup > 0 ? (
                    <span
                      className="inline-flex items-center gap-1 shrink-0 text-[10px] text-success-500 tabular-nums transition-opacity group-hover:opacity-0 group-focus-within:opacity-0"
                      title={tr("这个项目下有 {n} 个会话正在干活", { n: liveInGroup })}
                    >
                      <span className="dot dot-live" />
                      {liveInGroup > 1 && liveInGroup}
                    </span>
                  ) : errInGroup > 0 ? (
                    <span
                      className="inline-flex items-center gap-1 shrink-0 text-[10px] text-danger-500 tabular-nums transition-opacity group-hover:opacity-0 group-focus-within:opacity-0"
                      title={tr("这个项目下有 {n} 个会话上一轮出错", { n: errInGroup })}
                    >
                      <span className="dot dot-error" />
                      {errInGroup > 1 && errInGroup}
                    </span>
                  ) : null}
                  {projKey && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        newChatInProject(projDisplayDir);
                      }}
                      className="inline-flex items-center justify-center w-5 h-5 rounded shrink-0 opacity-60 group-hover:opacity-100 group-focus-within:opacity-100 text-ink-4 hover:text-accent hover:bg-bg-3 transition-all"
                      title={tr("在此项目新建对话")}
                    >
                      <Plus size={12} />
                    </button>
                  )}
                  <div className={"absolute top-1/2 -translate-y-1/2 flex items-center rounded-md bg-bg-3 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto transition-opacity duration-75 " + (projKey ? "right-7" : "right-1.5")}>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onDelGroupClick(
                          projKey,
                          tasks.map((t) => t.id),
                        );
                      }}
                      className="inline-flex items-center justify-center w-5 h-5 rounded text-ink-4 hover:text-ink-1 hover:bg-bg-2"
                      title={
                        query.trim() && (projectTotalCounts.get(projKey) ?? tasks.length) > tasks.length
                          ? tr("归档此项目下当前匹配的 {n} 个会话（记录保留，可从底部归档区恢复）", { n: tasks.length })
                          : tr("归档整个项目下的会话（记录保留，可从底部归档区恢复）")
                      }
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
                )}

                {(() => {
                  if (!mergeSingle) return null;
                  const only = tasks[0];
                  const on = state.activeId === only.id;
                  const live = isLive(only);
                  const dot = activeStatusDot(only);
                  const relTime = relativeTimeLabel(sessionTime(only), now, tr);
                  return (
                    <div
                      ref={on ? activeRow : undefined}
                      aria-current={on || undefined}
                      data-drop-session={only.id}
                      data-drop-projkey={projKey}
                      onClick={() => { if (!suppressClickRef.current) openSession(only.id); }}
                      onPointerDown={(e) => beginDrag(e, "group", projKey)}
                      className={
                        "group relative flex items-center gap-2 mx-2 my-0.5 px-2.5 py-1.5 rounded-lg cursor-pointer select-none border transition-colors " +
                        (overGroup === projKey ? "border-accent " : "border-transparent ") +
                        (on ? "bg-accent/[0.10] text-ink-0" : "text-ink-2 hover:bg-bg-3/70 hover:text-ink-0")
                      }
                      title={only.dir}
                    >
                      {dot ? (
                        <span className={"dot shrink-0 " + dot} title={tr(activeStatusTitle(only))} />
                      ) : (
                        <Folder size={12} className={"shrink-0 " + (on ? "text-accent" : "text-ink-4")} />
                      )}
                      {renaming && renaming.id === only.id ? (
                        <input
                          autoFocus
                          value={renaming.text}
                          onClick={(e) => e.stopPropagation()}
                          onPointerDown={(e) => e.stopPropagation()}
                          onChange={(e) => setRenaming({ id: only.id, text: e.target.value })}
                          onBlur={() => {
                            void renameTask(only.id, renaming.text);
                            setRenaming(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              void renameTask(only.id, renaming.text);
                              setRenaming(null);
                            } else if (e.key === "Escape") {
                              setRenaming(null);
                            }
                          }}
                          className="flex-1 min-w-0 h-5 px-1 rounded bg-bg-2 border border-accent/50 text-[12.5px] font-medium text-ink-0 outline-none"
                        />
                      ) : (
                        <span
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            setRenaming({ id: only.id, text: only.name || dirBasename(only.dir) });
                          }}
                          title={tr("双击可重命名")}
                          className={"flex-1 min-w-0 truncate text-[12.5px] " + (on ? "font-semibold text-ink-0" : "font-medium text-ink-1")}
                        >
                          {projName}
                        </span>
                      )}
                      {live ? (
                        <span className="shrink-0 text-[10px] text-success-500 tabular-nums transition-opacity group-hover:opacity-0 group-focus-within:opacity-0" title={tr("这一轮已经跑了多久")}>
                          {elapsedLabel(now - (startedAt.current[only.id] ?? now))}
                        </span>
                      ) : relTime ? (
                        <span className="shrink-0 text-[10px] text-ink-4 tabular-nums transition-opacity group-hover:opacity-0 group-focus-within:opacity-0">
                          {relTime}
                        </span>
                      ) : null}
                      <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5 rounded-md bg-bg-3 px-0.5 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto transition-opacity duration-75">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onDelClick(only.id);
                          }}
                          className="inline-flex items-center justify-center w-5 h-5 rounded text-ink-4 hover:text-ink-1 hover:bg-bg-3"
                          title={tr("归档这个会话（聊天记录保留，可从底部归档区恢复）")}
                        >
                          <Trash2 size={11} />
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            newChatInProject(projDisplayDir);
                          }}
                          className="inline-flex items-center justify-center w-5 h-5 rounded text-ink-4 hover:text-accent hover:bg-bg-3"
                          title={tr("在此项目新建对话")}
                        >
                          <Plus size={12} />
                        </button>
                      </div>
                    </div>
                  );
                })()}

                {/* 该项目的子会话：折叠时收起 */}
                {!mergeSingle && isOpen && tasks.map((t) => {
                  const on = state.activeId === t.id;
                  const live = isLive(t);
                  const dot = activeStatusDot(t);
                  const relTime = relativeTimeLabel(sessionTime(t), now, tr);
                  return (
                    <div
                      key={t.id}
                      ref={on ? activeRow : undefined}
                      aria-current={on || undefined}
                      data-drop-session={t.id}
                      data-drop-projkey={projKey}
                      onClick={() => { if (!suppressClickRef.current) openSession(t.id); }}
                      onPointerDown={(e) => beginDrag(e, "session", t.id, projKey)}
                      className={
                        "group relative flex items-center gap-2 mx-2 mb-0.5 pl-6 pr-2 py-1.5 rounded-lg cursor-pointer select-none border-t-2 transition-colors " +
                        (overSession === t.id ? "border-t-accent " : "border-t-transparent ") +
                        (on ? "bg-accent/[0.10] text-ink-0" : "text-ink-2 hover:bg-bg-3/70 hover:text-ink-0")
                      }
                      title={t.dir}
                    >
                      {dot && (
                        <span
                          className={"dot shrink-0 " + dot}
                          title={tr(activeStatusTitle(t))}
                        />
                      )}
                      {renaming && renaming.id === t.id ? (
                        <input
                          autoFocus
                          value={renaming.text}
                          onClick={(e) => e.stopPropagation()}
                          onPointerDown={(e) => e.stopPropagation()}
                          onChange={(e) => setRenaming({ id: t.id, text: e.target.value })}
                          onBlur={() => {
                            void renameTask(t.id, renaming.text);
                            setRenaming(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              void renameTask(t.id, renaming.text);
                              setRenaming(null);
                            } else if (e.key === "Escape") {
                              setRenaming(null);
                            }
                          }}
                          className="flex-1 min-w-0 h-5 px-1 rounded bg-bg-2 border border-accent/50 text-[12.5px] text-ink-0 outline-none"
                        />
                      ) : (
                        <span
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            setRenaming({ id: t.id, text: t.name || dirBasename(t.dir) });
                          }}
                          title={tr("双击可重命名")}
                          className={"flex-1 min-w-0 truncate text-[12.5px] " + (on ? "font-medium text-ink-0" : "text-ink-1")}
                        >
                          {sessionLabel(t, projName)}
                        </span>
                      )}
                      {live ? (
                        <span
                          className="shrink-0 text-[10px] text-success-500 tabular-nums transition-opacity group-hover:opacity-0 group-focus-within:opacity-0"
                          title={tr("这一轮已经跑了多久")}
                        >
                          {elapsedLabel(now - (startedAt.current[t.id] ?? now))}
                        </span>
                      ) : relTime ? (
                        <span className="shrink-0 text-[10px] text-ink-4 tabular-nums transition-opacity group-hover:opacity-0 group-focus-within:opacity-0">
                          {relTime}
                        </span>
                      ) : null}
                      <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center rounded-md bg-bg-3 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto transition-opacity duration-75">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onDelClick(t.id);
                          }}
                          className="inline-flex items-center justify-center w-5 h-5 rounded text-ink-4 hover:text-ink-1 hover:bg-bg-3"
                          title={tr("归档这个会话（聊天记录保留，可从底部归档区恢复）")}
                        >
                          <X size={12} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })
        )}
      </div>

      {/* 归档区：关掉的会话都在这，可恢复、可彻底删。有存货才显示，默认折叠。 */}
      {(archived?.length ?? 0) > 0 && (
        <div className="shrink-0 border-t border-white/[0.06]">
          <button
            onClick={() => setArchOpen((v) => !v)}
            className="w-full flex items-center gap-1.5 px-3 py-2 text-[11px] text-ink-4 hover:text-ink-2 transition-colors"
            title={tr("已归档的会话。归档只是收起来，随时能恢复")}
          >
            {archOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            <Archive size={12} />
            <span className="flex-1 text-left">{tr("已归档会话")}</span>
            <span className="tabular-nums">{archived!.length}</span>
          </button>
          {archOpen && (
            <div className="pb-1.5 max-h-44 overflow-y-auto">
              {archived!.map((a) => (
                <div
                  key={a.session_id}
                  className="mx-2 mb-0.5 rounded px-2 py-1.5 flex items-center gap-2 hover:bg-white/[0.05]"
                >
                  <Archive size={11} className="shrink-0 text-ink-5" />
                  <span
                    className="flex-1 min-w-0 truncate text-[12px] text-ink-3"
                    title={a.dir || a.session_id}
                  >
                    {a.name || a.session_id}
                  </span>
                  <span className="shrink-0 text-[10px] text-ink-5 tabular-nums">
                    {tr("{n} 条", { n: a.message_count })}
                  </span>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      void onRestoreClick(a);
                    }}
                    className="inline-flex items-center justify-center w-5 h-5 rounded shrink-0 transition-all text-ink-4 hover:text-accent-400 hover:bg-white/[0.08]"
                    title={
                      a.dir
                        ? tr("恢复到「{dir}」，聊天记录接上继续聊", { dir: dirBasename(a.dir) })
                        : tr("恢复这个会话（原项目文件夹已不记得了，恢复为未绑定会话）")
                    }
                  >
                    <ArchiveRestore size={12} />
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      void onPurgeClick(a);
                    }}
                    className="inline-flex items-center justify-center w-5 h-5 rounded shrink-0 transition-all text-ink-4 hover:text-danger-400 hover:bg-white/[0.08]"
                    title={tr("彻底删除（将无法找回）")}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 右边缘拖拽条：拖动调宽，双击收起。骑在右边框上（往右探出一半便于抓取） */}
      <div
        onPointerDown={beginResize}
        onDoubleClick={toggleCollapsed}
        title={tr("拖动调整会话栏宽度 · 双击收起")}
        className="absolute top-0 right-0 bottom-0 w-1.5 translate-x-1/2 z-20 cursor-col-resize hover:bg-accent/50 transition-colors"
      />
      {workbenchOffer}
    </aside>
  );
}
