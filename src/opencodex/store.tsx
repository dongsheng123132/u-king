/**
 * 工作台状态 —— useReducer + Context（不引 zustand，守体积红线）。
 *
 * 持久化：任务列表落 ~/.uking/tasks.json（后端 tasks.rs）。面板布局只在内存，不落盘。
 * 任务来源（应用内选文件夹 / --open-dir 透传）统一经 addTask 写进同一份 tasks.json。
 */
import { createContext, useContext, useEffect, useReducer, useCallback, useRef, useLayoutEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { PanelLayout, RightKind, Task, TaskSource, TaskStatus } from "./types";
import { dirBasename, normDir, taskIdFromDir } from "./types";
import { diskTask, isDurableSession, newSessionId } from "./session";
import { recentSessions } from "./sessionRecency";

type State = {
  tasks: Task[];
  activeId: string | null;
  panels: Record<string, PanelLayout>; // sessionId -> 三区布局
  loaded: boolean;
  loadFailed: boolean;
};

type Action =
  | { type: "load"; tasks: Task[] }
  | { type: "loadFailed" }
  | { type: "retry" }
  | { type: "rename"; id: string; name: string }
  | { type: "upsert"; task: Task }
  | { type: "status"; id: string; status: TaskStatus }
  | { type: "remove"; id: string }
  | { type: "removeMany"; ids: string[] }
  | { type: "reorder"; ids: string[] }
  | { type: "activate"; id: string; at: number }
  | { type: "setRight"; id: string; kind: RightKind }
  | { type: "toggleRight"; id: string; open?: boolean }
  | { type: "setRatio"; id: string; ratio: number }
  | { type: "toggleDrawer"; id: string; open?: boolean }
  | { type: "setDrawerHeight"; id: string; h: number };

const DEFAULT_LAYOUT: PanelLayout = {
  rightKind: "files", // 主区永远是终端；滑出层默认指向文件（点顶栏才滑出）
  rightOpen: false, // 默认全宽终端，文件/浏览器点顶栏才从右滑出
  rightRatio: 0.5,
  drawerOpen: false,
  drawerHeight: 280,
};

/** 终端已是主区，所有会话默认全宽终端，不自动滑出任何东西。 */
function layoutFor(_task: Task): PanelLayout {
  return { ...DEFAULT_LAYOUT };
}

/** 改某会话布局的某个字段（统一模式）。 */
function patchLayout(state: State, id: string, patch: Partial<PanelLayout>): State {
  const cur = state.panels[id] ?? DEFAULT_LAYOUT;
  return { ...state, panels: { ...state.panels, [id]: { ...cur, ...patch } } };
}

function reducer(state: State, a: Action): State {
  switch (a.type) {
    case "load": {
      const panels = { ...state.panels };
      for (const t of a.tasks) if (!panels[t.id]) panels[t.id] = layoutFor(t);
      // 第一行可能是手动置顶的项目，恢复会话按实际访问时间，列表仍按用户排好的顺序。
      const activeId = recentSessions(a.tasks)[0]?.id ?? null;
      return { ...state, tasks: a.tasks, panels, loaded: true, loadFailed: false, activeId };
    }
    case "retry":
      return { ...state, loadFailed: false };
    case "loadFailed":
      return { ...state, loadFailed: true };
    case "rename":
      return { ...state, tasks: state.tasks.map((t) => t.id === a.id ? { ...t, name: a.name } : t) };
    case "upsert": {
      // 已存在 → 原位替换（不打乱用户拖好的手动顺序）；新会话 → 置顶。
      const exists = state.tasks.some((t) => t.id === a.task.id);
      const tasks = exists
        ? state.tasks.map((t) => (t.id === a.task.id ? a.task : t))
        : [a.task, ...state.tasks];
      const panels = { ...state.panels };
      if (!panels[a.task.id]) panels[a.task.id] = layoutFor(a.task);
      return { ...state, tasks, activeId: a.task.id, panels };
    }
    // 改名和状态回调都不能抢走正在看的会话。
    case "status": {
      if (!state.tasks.some((t) => t.id === a.id && t.status !== a.status)) return state;
      return { ...state, tasks: state.tasks.map((t) => (t.id === a.id ? { ...t, status: a.status } : t)) };
    }
    case "remove": {
      const tasks = state.tasks.filter((t) => t.id !== a.id);
      const panels = { ...state.panels };
      delete panels[a.id];
      const activeId = state.activeId === a.id ? (recentSessions(tasks)[0]?.id ?? null) : state.activeId;
      return { ...state, tasks, panels, activeId };
    }
    case "removeMany": {
      const kill = new Set(a.ids);
      const tasks = state.tasks.filter((t) => !kill.has(t.id));
      const panels = { ...state.panels };
      for (const id of a.ids) delete panels[id];
      const activeId =
        state.activeId && kill.has(state.activeId) ? (recentSessions(tasks)[0]?.id ?? null) : state.activeId;
      return { ...state, tasks, panels, activeId };
    }
    case "reorder": {
      // 按传入 id 顺序重排；漏掉的（防御）补到末尾，保证不丢会话。
      const byId = new Map(state.tasks.map((t) => [t.id, t]));
      const tasks: Task[] = [];
      for (const id of a.ids) {
        const t = byId.get(id);
        if (t) {
          tasks.push(t);
          byId.delete(id);
        }
      }
      for (const t of byId.values()) tasks.push(t);
      return { ...state, tasks };
    }
    case "activate":
      if (!state.tasks.some((t) => t.id === a.id)) return state;
      return {
        ...state,
        activeId: a.id,
        tasks: state.tasks.map((t) => t.id === a.id ? { ...t, last_opened_at: a.at } : t),
      };
    case "setRight":
      return patchLayout(state, a.id, { rightKind: a.kind, rightOpen: true });
    case "toggleRight": {
      const cur = state.panels[a.id] ?? DEFAULT_LAYOUT;
      return patchLayout(state, a.id, { rightOpen: a.open ?? !cur.rightOpen });
    }
    case "setRatio":
      return patchLayout(state, a.id, { rightRatio: Math.min(0.85, Math.max(0.35, a.ratio)) });
    case "toggleDrawer": {
      const cur = state.panels[a.id] ?? DEFAULT_LAYOUT;
      return patchLayout(state, a.id, { drawerOpen: a.open ?? !cur.drawerOpen });
    }
    case "setDrawerHeight":
      return patchLayout(state, a.id, { drawerHeight: Math.min(900, Math.max(120, a.h)) });
    default:
      return state;
  }
}

type Ctx = {
  state: State;
  retryLoad: () => void;
  /** 新建/激活一个任务（按文件夹）。reuse=true（右键/最近）同文件夹已有会话则激活不新建；
   *  reuse=false（手动新建）每次都新开一个会话。
   *
   *  **返回落到的那个会话 id**（新建的或复用的）。护照交接靠它回答「任务去了哪儿」——
   *  调用方不需要这个值时忽略即可，行为一个字节没变。 */
  addTask: (dir: string, source?: TaskSource, reuse?: boolean) => Promise<string>;
  /** 在某项目（dir）下新开一个绑工具的会话（claude/codex/openclaw…；「新建对话」也走这里）。
   *  dir 非空会落盘、重启后还在；是否落盘的判据只有 `isDurableSession`（session.ts）。 */
  addSession: (dir: string, tool: string, name: string, startupCmd: string) => string;
  /** 启动一个工具型会话（无项目文件夹，从「我的 AI」运行面板点启动）。dir 为空 = 临时实例，不落盘。 */
  addToolSession: (tool: string, name: string, startupCmd: string, dir?: string) => void;
  removeTask: (id: string) => Promise<void>;
  /** 删除整个项目下的所有会话（一次性，二次确认在 UI 层）。仍不动磁盘文件夹。 */
  removeProject: (ids: string[]) => Promise<void>;
  /** 从归档区恢复一个会话：用**原 id** 原样重建任务卡片。历史档 <id>.jsonl 已被后端
   *  挪回活跃区，同 id 挂载的 Chat 一水合就接上全部对话 —— 是「恢复」，不是「新建」。 */
  restoreTask: (a: { id: string; name: string; dir: string | null }) => Promise<void>;
  /** 按给定 id 顺序重排左侧列表，并把任务型会话的顺序落盘。 */
  reorderTasks: (ids: string[]) => void;
  /** 改会话显示名（测试报告 #016：召唤同一个专家多次会得到一串同名会话，没法分辨谁是谁）。
   *  只改 `name`，不动 dir / expert / 布局 —— 重命名是纯标签操作。 */
  renameTask: (id: string, name: string, expectedName?: string) => Promise<void>;
  /** 会话跑没跑、跑挂没跑挂（左侧那个小圆点的真相源）。运行时内存，不落盘、不改 activeId。 */
  setTaskStatus: (id: string, status: TaskStatus) => void;
  activate: (id: string) => void;
  setRight: (id: string, kind: RightKind) => void;
  toggleRight: (id: string, open?: boolean) => void;
  setRatio: (id: string, ratio: number) => void;
  toggleDrawer: (id: string, open?: boolean) => void;
  setDrawerHeight: (id: string, h: number) => void;
};

const WorkbenchCtx = createContext<Ctx | null>(null);

type Activity = [string, { opened: number } | { status: TaskStatus }];

export function WorkbenchProvider({ children, onSaveError }: {
  children: React.ReactNode;
  onSaveError: () => void;
}) {
  const [state, dispatch] = useReducer(reducer, {
    tasks: [],
    activeId: null,
    panels: {},
    loaded: false,
    loadFailed: false,
  });

  const [attempt, reload] = useReducer((n: number) => n + 1, 0);
  const retryLoad = () => {
    dispatch({ type: "retry" });
    reload();
  };

  // 启动：拉取持久化任务（旧 tasks.json 补 project/kind 默认，向后兼容）
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      cancelled = true;
      dispatch({ type: "loadFailed" });
    }, 10_000);
    invoke<Task[]>("list_tasks")
      .then((tasks) => {
        if (cancelled) return;
        const loaded = tasks.map((t) => ({
          ...t,
          kind: t.kind ?? "task",
          project: t.project ?? normDir(t.dir),
        }));
        // 一次性迁移：历史上建的终端会话全叫「新对话」，一列里六个同名，分不出谁是谁。
        // 只改纯标签、不碰内容；改完落盘，下次启动不会再跑。用户手动改过的名字不动。
        for (const t of loaded) {
          // 只动工具型会话的默认名：聊天会话可能被用户手动改成「新对话」，不能误覆盖。
          const defaultToolName = t.kind === "tool" && (t.name === "新对话" || t.name === "New chat");
          if (defaultToolName && t.dir) {
            t.name = `${t.tool || "claude"} · ${dirBasename(t.dir)}`;
            // 用 rename_task 而不是 upsert_task：后者会刷新 last_opened_at，
            // 一次性迁移会把多年前的老会话全顶到「最近」列表最前面。
            void invoke("rename_task", { id: t.id, name: t.name }).catch(() => {});
          }
        }
        dispatch({ type: "load", tasks: loaded });
      })
      .catch(() => { if (!cancelled) dispatch({ type: "loadFailed" }); })
      .finally(() => window.clearTimeout(timer));
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [attempt]);

  // 异步回复会捕获旧 render 的回调。按最新会话判断是否需要写入，且只提交变化的字段。
  const tasksRef = useRef(state.tasks);
  useLayoutEffect(() => { tasksRef.current = state.tasks; }, [state.tasks]);

  // 第一笔立即写，磁盘忙时只积累每个会话每个字段的最新值。一个批次只替换一次文件。
  const pending = useRef(new Map<string, Activity>());
  const writing = useRef(false);
  const warned = useRef(false);
  const recordActivity = useCallback(async (id: string, activity: Activity[1]) => {
    pending.current.set(("opened" in activity ? "open:" : "status:") + id, [id, activity]);
    if (writing.current) return;
    writing.current = true;
    try {
      while (pending.current.size) {
        const batch = new Map(pending.current);
        pending.current.clear();
        // 慢盘超时先告知用户，仍等在途写入结束再交下一批，防止乱序覆盖。
        const warn = () => {
          if (!warned.current) onSaveError();
          warned.current = true;
        };
        const timeout = window.setTimeout(warn, 10_000);
        try {
          const save = () => invoke("record_task_activity", { updates: Array.from(batch.values()) });
          try {
            await save();
          } catch {
            // 文件被短暂占用时重试一次。期间的新操作优先，旧状态不能在新状态后落盘。
            await new Promise((resolve) => window.setTimeout(resolve, 200));
            for (const [key, value] of pending.current) batch.set(key, value);
            pending.current.clear();
            await save();
          }
          warned.current = false;
        } catch {
          warn();
        } finally {
          window.clearTimeout(timeout);
        }
      }
    } finally {
      writing.current = false;
    }
  }, [onSaveError]);

  const activate = useCallback((id: string) => {
    const task = tasksRef.current.find((t) => t.id === id);
    if (!task) return;
    const at = Date.now();
    dispatch({ type: "activate", id, at });
    if (isDurableSession(task)) void recordActivity(id, { opened: at });
  }, [recordActivity]);

  const addTask = useCallback(
    async (dir: string, source: TaskSource = "manual", reuse = false) => {
      const proj = normDir(dir);
      const now = Date.now();
      // reuse（右键/最近）：同文件夹已有任务型会话则激活不新建
      if (reuse) {
        const existing = recentSessions(state.tasks.filter((t) => t.kind !== "tool" && normDir(t.dir) === proj))[0];
        if (existing) {
          activate(existing.id);
          return existing.id;
        }
      }
      // 后缀跨重启唯一（见 session.ts）：原来的内存计数器每次启动从 0 起，重启后新会话会拿到旧会话的 id。
      const id = newSessionId(`sess-${taskIdFromDir(dir)}`);
      const task: Task = {
        id,
        name: dirBasename(dir),
        dir,
        status: "idle",
        source,
        assignee: null,
        external_ref: null,
        last_opened_at: now,
        created_at: now,
        kind: "task",
        project: proj,
      };
      try {
        const saved = await invoke<Task>("upsert_task", { task });
        dispatch({ type: "upsert", task: { ...saved, project: proj, kind: "task" } });
      } catch {
        dispatch({ type: "upsert", task }); // 落盘失败也先进内存
        onSaveError();
      }
      return id;
    },
    [state.tasks, activate, onSaveError],
  );

  // 在某项目（dir）下新开一个绑工具的会话（「新建对话」/ 项目 + 菜单都走这里）。
  //
  // 🔴 有文件夹的要落盘（`isDurableSession` 是「对话会话 vs 临时工具会话」的唯一判据）。
  // 以前这里只 dispatch、从不 upsert_task，注释还写「不落盘，运行时实例」——于是客户机实测：
  // U-King 自动更新重启后，刚新建、还没聊过的对话整个消失（聊过的只是顺着改名/状态那两条
  // 顺手落盘的路才留下来，纯属运气）。没文件夹的（「我的 AI」运行面板起的 gateway 之类）
  // 仍是跑完即弃，`upsert_task` 对空 dir 本来就拒收。
  //
  // 有启动命令的终端保持 running。仅创建空白对话时还没有任何任务在执行。
  // 运行状态只活在内存。落盘失败不回滚内存，同 addTask 的兜底：本轮先能用，下次重启才会丢。
  const addSession = useCallback((dir: string, tool: string, name: string, startupCmd: string) => {
    const now = Date.now();
    const task: Task = {
      id: newSessionId(`sess-tool-${tool}`),
      name,
      dir,
      status: startupCmd ? "running" : "idle",
      source: "manual",
      assignee: null,
      external_ref: null,
      last_opened_at: now,
      created_at: now,
      tool,
      startup_cmd: startupCmd,
      kind: "tool",
      project: dir ? normDir(dir) : null,
    };
    dispatch({ type: "upsert", task });
    if (isDurableSession(task)) {
      void invoke("upsert_task", { task: diskTask(task) }).catch(onSaveError);
    }
    return task.id;
  }, [onSaveError]);

  // 无项目文件夹的工具会话（运行面板点启动）
  const addToolSession = useCallback(
    (tool: string, name: string, startupCmd: string, dir?: string) => {
      addSession(dir ?? "", tool, name, startupCmd);
    },
    [addSession],
  );

  const removeTask = useCallback(async (id: string) => {
    dispatch({ type: "remove", id });
    await invoke("remove_task", { id }).catch(() => {});
  }, []);

  // 归档恢复（2026-08-25）：按归档清单里记下的原目录/原名重建任务。dir 为空（旧清单
  // 或未绑定文件夹的会话）只挪文件不建卡——前端归档区此时不显示恢复按钮。
  const restoreTask = useCallback(async (a: { id: string; name: string; dir: string | null }) => {
    // 沿用历史 id。新会话的 id 带时间戳+随机后缀（session.ts），不会跟它撞，无需再推进什么计数器。
    const dir = a.dir ?? "";
    const now = Date.now();
    const task: Task = {
      id: a.id,
      name: a.name || dirBasename(dir),
      dir,
      status: "idle",
      source: "manual",
      assignee: null,
      external_ref: null,
      last_opened_at: now,
      created_at: now,
      // Home was only a grouping key for repair/cloud chats. A restore
      // must not turn it into an authorised workspace.
      tool: a.id.startsWith("sess-tool-uking-") ? "uking" : undefined,
      kind: "task",
      project: dir ? normDir(dir) : null,
    };
    try {
      const saved = await invoke<Task>("upsert_task", { task });
      dispatch({ type: "upsert", task: { ...saved, project: task.project, kind: "task" } });
    } catch {
      dispatch({ type: "upsert", task }); // 落盘失败也先进内存
    }
  }, []);

  // 整组删除：先一次性更新内存（避免逐条重渲染），再逐条落盘删除。
  const removeProject = useCallback(async (ids: string[]) => {
    if (ids.length === 0) return;
    dispatch({ type: "removeMany", ids });
    for (const id of ids) await invoke("remove_task", { id }).catch(() => {});
  }, []);

  // 重排：先动内存让 UI 立刻跟手，再把 id 顺序丢给后端落盘（没落过盘的临时工具会话 id 后端会自动忽略）。
  const reorderTasks = useCallback((ids: string[]) => {
    dispatch({ type: "reorder", ids });
    void invoke("reorder_tasks", { ids }).catch(() => {});
  }, []);

  /**
   * 会话状态。**`running` 只活在内存，其余落盘。**
   *
   * 🔴 原来这里只 `dispatch` 不落盘，而 `tasks.json` 里明明有 `status` 字段 ——
   * 于是本机磁盘上 47 条任务 **47 条全是 `idle`**，看板「待办」那一列成了「你加过的
   * 文件夹清单」，「出错」列每次重启清零：昨天挂掉的那个活，今天一点痕迹都没有。
   * （同一个文件里 `renameTask` 是落盘的 —— 漏的只有这一个。）
   *
   * 🔴 **`running` 故意不落盘**：它是「此刻这个 Chat 正在跑」的进程内真值，
   * 重启后必然不成立。写进去，下次开机会看到一屋子「进行中」而一个都没在跑 ——
   * 那正是我们刚在 board 那边修掉的病（已随任务看板删除的 `aitasks.rs` 里修过同一种病），
   * 不能在自己家里再造一遍。`running` 结束时会喂 `idle`/`error`，那一下才落盘。
   */
  const setTaskStatus = useCallback((id: string, status: TaskStatus) => {
    dispatch({ type: "status", id, status });
    if (status === "running") return;
    const cur = tasksRef.current.find((t) => t.id === id);
    if (cur && isDurableSession(cur)) void recordActivity(id, { status });
  }, [recordActivity]);

  const renameTask = useCallback(
    async (id: string, name: string, expectedName?: string) => {
      const next = name.trim();
      if (!next) return;
      const cur = tasksRef.current.find((x) => x.id === id);
      // 首次发送可能在等图片处理，期间手动改过名就不再自动命名。
      if (!cur || cur.name === next || (expectedName !== undefined && expectedName !== cur.name)) return;
      dispatch({ type: "rename", id, name: next });
      if (!isDurableSession(cur)) return; // 临时工具会话（无文件夹）只改内存名
      // 对话会话（含「新建对话」）的改名要落盘，否则重启后客户改的名字又回到「新对话」。
      // 走 rename_task 而不是 upsert_task：改名只是换标签，不该刷新 last_opened_at、
      // 把会话顶到「最近」最前面（那会让改名像「刚打开过」一样插队）。
      await invoke("rename_task", { id, name: next }).catch(onSaveError);
    },
    [onSaveError],
  );

  const setRight = useCallback((id: string, kind: RightKind) => dispatch({ type: "setRight", id, kind }), []);
  const toggleRight = useCallback((id: string, open?: boolean) => dispatch({ type: "toggleRight", id, open }), []);
  const setRatio = useCallback((id: string, ratio: number) => dispatch({ type: "setRatio", id, ratio }), []);
  const toggleDrawer = useCallback((id: string, open?: boolean) => dispatch({ type: "toggleDrawer", id, open }), []);
  const setDrawerHeight = useCallback((id: string, h: number) => dispatch({ type: "setDrawerHeight", id, h }), []);

  return (
    <WorkbenchCtx.Provider
      value={{
        state,
        retryLoad,
        addTask,
        addSession,
        addToolSession,
        removeTask,
        removeProject,
        reorderTasks,
        renameTask,
        setTaskStatus,
        restoreTask,
        activate,
        setRight,
        toggleRight,
        setRatio,
        toggleDrawer,
        setDrawerHeight,
      }}
    >
      {children}
    </WorkbenchCtx.Provider>
  );
}

export function useWorkbench(): Ctx {
  const ctx = useContext(WorkbenchCtx);
  if (!ctx) throw new Error("useWorkbench 必须在 WorkbenchProvider 内使用");
  return ctx;
}
