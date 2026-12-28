/**
 * U-King 简化版 管理界面
 *
 * 一屏搞定 4 件事（对齐用户需求）：
 *  1. 一键安装到本地电脑（带进度）
 *  2. 注册/注销 右键目录菜单
 *  3. 说明右下角托盘（像 360 一样常驻）
 *  4. 工具市场 —— 可选安装 AI 工具
 *
 * 黑金御印视觉语言从复杂版 Dashboard 借用，但大幅精简：不依赖 UI 组件库，纯 Tailwind inline。
 */

import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { openOfficialPage } from "./officialPage";
import { openRecharge } from "./lib/recharge";
import type { DeviceKey, DriverStatus, EffectiveConfig } from "./lib/types";
import {
  Cpu,
  Download,
  FolderTree,
  LifeBuoy,
  PanelTopClose,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Terminal as TerminalIcon,
  Wand2,
} from "lucide-react";
import type { SubTab } from "./lib/creationGroups";
import { Wizard } from "./Wizard";
// 工作台：U-Chat（Claude Code / 内置轻助手自动兜底）+ 终端 + 会话列表。
// 维护助手（MaintenanceAssistant）已合并进工作台（装机/故障交接统一新开内置轻助手会话），不再保留双套聊天框。
import { CreatorLink, CreatorRoute } from "./opencodex/CreatorSkill";
import { UWorkspace } from "./opencodex/UWorkspace";
import { WorkbenchProvider } from "./opencodex/store";
import { ResumeSession, SessionJump, StartClaudeChat } from "./opencodex/SessionJump";
import { CloudStart } from "./opencodex/CloudStart";
import { Sidebar, type TabId } from "./components/Sidebar";
import { ToolIcon } from "./components/ToolIcon";
import { TUI_APPS, isTuiAppId } from "./opencodex/apps";
import type { Engine } from "./opencodex/types";
import { ProviderManager } from "./components/ProviderManager";
import { ApplyScopeDialog } from "./components/ApplyScopeDialog";
import { PanelBoundary } from "./components/PanelBoundary";
import type { LaunchPlan } from "./components/LaunchBlocked";
import { DoctorCard } from "./components/DoctorCard";
import { ACTION, createTauriActionClient } from "./generated/action-client";
import type { SettingsTab } from "./Manager";
import { getLaunchPref } from "./toolhub/launchPref";
import { CliLesson } from "./toolhub/CliLesson";
import { LaunchFolderDialog } from "./toolhub/LaunchFolderDialog";
import { ensureDefaultDriver } from "./lib/ensureDriver";

// 「能不能启动、该怎么启动」只在 Rust `tools::plan()` 判一次——GUI 只消费它的结果
// （Manager 挂载点 / launchTool / ToolAppView::handleStart 三条前端路径共用这一个 client）。
const callAction = createTauriActionClient(invoke, { surface: "gui" });
const GITHUB_REPO_URL = "https://github.com/dongsheng123132/u-king";

// 非首屏页面按需加载，装机和故障交接共用工作台。
const Manager = lazy(() => import("./Manager").then((m) => ({ default: m.Manager })));
const Create = lazy(() => import("./Create").then((m) => ({ default: m.Create })));
const CodexZone = lazy(() => import("./CodexZone").then((m) => ({ default: m.CodexZone })));
const Tutorial = lazy(() => import("./Tutorial").then((m) => ({ default: m.Tutorial })));
const SkillPack = lazy(() => import("./SkillPack").then((m) => ({ default: m.SkillPack })));
const AiRuntime = lazy(() => import("./AiRuntime").then((m) => ({ default: m.AiRuntime })));
const LocalLLM = lazy(() => import("./LocalLLM").then((m) => ({ default: m.LocalLLM })));
const DemoUninstaller = lazy(() => import("./DemoUninstaller").then((m) => ({ default: m.DemoUninstaller })));
const Feedback = lazy(() => import("./Feedback").then((m) => ({ default: m.Feedback })));
const Guide = lazy(() => import("./Guide").then((m) => ({ default: m.Guide })));
const TerminalPage = lazy(() => import("./TerminalPage").then((m) => ({ default: m.TerminalPage })));
const ToolAppView = lazy(() => import("./opencodex/ToolAppView").then((m) => ({ default: m.ToolAppView })));
// 2026-10-22 晚：新版「B 极简首页」已按用户口径撤掉（原话「之前的我的 AI 布局就不错」），
// 恢复 1.4.9 的 ToolHub 瓷砖墙；本页只多一行「每轮底座」提示，其余不动。
const ToolHub = lazy(() => import("./toolhub/ToolHub").then((m) => ({ default: m.ToolHub })));
import { APP_VERSION } from "./version";
import Changelog from "./Changelog";
import { cn } from "./lib/cn";
import { useViewport } from "./lib/useViewport";
import { askConfirm } from "./lib/confirm";
import { startFileDrop } from "./lib/fileDrop";
import { useI18n } from "./i18n";

type AppEnv = {
  running_from_local: boolean;
  install_dir: string;
  context_menu_registered: boolean;
  opened_dir: string | null;
  platform: string;
  home_dir: string;
  demo_uninstaller?: boolean;
};

type InstallResult = {
  install_dir: string;
  shortcut: string | null;
  files_copied: number;
  bytes: number;
  was_update: boolean;
};

type TermSnapshotSession = { cwd: string | null; cmd: string | null; tool: string | null; resumeHint?: string | null; restoreKey?: number };
// 导出给 `toolhub/ToolHub.tsx`：终端快照「一键重开」条 2026-10-03（收敛 2b）从 MyAI 搬到「我的 AI」首页。
export type TermSnapshotInfo = { sessions: TermSnapshotSession[] };

// 导出给 `toolhub/ToolHub.tsx` 用（AI 工具中心页复用同一份类型，不重开一份平行定义）。
export type ToolInfo = {
  id: string;
  name: string;
  summary: string;
  kind: "deep" | "standalone";
  installed: boolean;
  action: "install" | "url";
  target: string;
  launch_cmd: string;
  launch_app: string;
  version?: string | null;
  launch_mode?: "gui_app" | "external_term" | "embedded_pty" | "route_tab" | "url" | "none";
  // 后端标记的隐藏工具（Codex CLI / OpenClaw CLI）—— 前端统一过滤掉，不在市场/Dock 露出
  hidden?: boolean;
  /** 归属的驱动配置目标（`apply_provider` 的 target，如 claude/codex/clawx/hermes/dsh/pi/opencode）。
   *  真相源是后端 `tools.rs::TOOL_SPECS.config_target`，`list_tools` 按 id 原样带过来；
   *  `null` = 这个工具不接驱动切换；`undefined` = 后端太老没给这个字段（`toolTargets` 会退回兜底表）。 */
  config_target?: string | null;
};

// 🔴 DriverStatus 从 `lib/types.ts` 来 —— 这里原本自己又定义了一份，两边已经漂了：
// lib 那份有 `active` / `dsh_model` / `dsh_installed` / `extra_installed`，本地这份没有；
// 本地这份有 `claude_own_key` / `codex_own_key`，lib 那份没有。
// 结果是「首页想显示 DSH 当前模型」时 tsc 报 dsh_model 不存在，而同一个字段在
// ProviderSwitch.tsx 里用得好好的。同一事实存在几份就会漂几份（宪法第 8 条）。


type ThemeMode = "light" | "dark";

/** 懒加载页面切换时的短暂占位（通常 <100ms）。中性 spinner，不依赖 i18n/主题文案。 */
function PageFallback() {
  return (
    <div className="flex-1 grid place-items-center py-16 text-ink-4">
      <div className="h-6 w-6 animate-spin rounded-full border-2 border-white/10 border-t-accent" />
    </div>
  );
}

export function App() {
  const { t: tr } = useI18n();
  const [env, setEnv] = useState<AppEnv | null>(null);
  const [tools, setTools] = useState<ToolInfo[]>([]);
  const [installing, setInstalling] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  // ClawX 首次启动「允许访问网络」引导浮层：ClawX 是 Electron，第一次开会弹 Windows
  // 防火墙警报，小白点了「取消」就联网失败 = 主力工具打不开。这里在启动前弹一次醒目说明。
  const [clawxNetHint, setClawxNetHint] = useState<null | (() => void)>(null);
  const [launchFolder, setLaunchFolder] = useState<{ tool: ToolInfo; resolve: (path: string | null) => void } | null>(null);
  const launchFolderPending = useRef<((path: string | null) => void) | null>(null);
  const launchingTools = useRef(new Set<string>());
  // ClawX 下载/安装进度（约 390MB 大包，常驻进度条让小白安心，不以为卡死）。
  const [dshProgress, setDshProgress] = useState("");
  const [dshError, setDshError] = useState("");
  const [clawxProgress, setClawxProgress] = useState<string | null>(null);
  // 「ClawX 装了但打不开」——只有**启动真的失败过**才露出「重装 / 修复」。
  // 常驻一条修复条，对所有 ClawX 正常工作的客户就是噪音（本仓做减法）；按需出现才对得上场景：
  // 客户点「打开」没反应的那一刻，才是他需要这条路的时候。
  const [clawxLaunchFailed, setClawxLaunchFailed] = useState(false);
  const [driver, setDriver] = useState<DriverStatus | null>(null);
  /** 「一键配好全部 AI」的勾选框开着没（动手前让用户看清改谁、能不改）。 */
  const [applyScope, setApplyScope] = useState(false);
  const [deviceKey, setDeviceKey] = useState<DeviceKey | null>(null);
  const rechargeRefreshTimers = useRef<number[]>([]);
  const lastRechargeOpenAt = useRef(0);
  const [theme, setTheme] = useState<ThemeMode>(() =>
    localStorage.getItem("uking.theme") === "dark" ? "dark" : "light",
  );
  // 对话式安装向导：runId 每次 +1 强制重开新会话
  const [lessonTool, setLessonTool] = useState("");
  const [lessonOpen, setLessonOpen] = useState(false);
  const [lessonAttempt, setLessonAttempt] = useState<string | null>(null);
  const [wizard, setWizard] = useState<{ lesson?: boolean; runId: number; preselect: string | string[] | null } | null>(null);
  // 左侧边栏：workbench=工作台（对话+终端）/ create=AI 创作 / toolhub=我的 AI / manage=AI 设置。
  // 首屏直接进入「我的 AI」。工具检测可以晚到，但不能覆盖用户或深链已经选好的页面。
  const [tab, setTab] = useState<TabId>("toolhub");
  const [detectingTools, setDetectingTools] = useState(true);
  // 「AI 创作」深链定位到对应工具。
  const [createInitialSub, setCreateInitialSub] = useState<SubTab>("draw");
  // 旧 tab id 安全回退：外部 route_tab、书签、残留深链喂旧 id 时统一落到仍存在的页。
  // 旧 chat/termwb/maintenance 统一落工作台；localllm 落 AI 设置；旧视频、歌曲链接由 CreatorLink 打开对应技能。
  useEffect(() => {
    const LEGACY_TAB_FALLBACK: Partial<Record<string, TabId>> = {
      chat: "workbench",
      termwb: "workbench",
      maintenance: "workbench",
      localllm: "manage",
      advanced: "toolhub",
      usbgenie: "toolhub",
      // 2026-10-22：软件库不再单开栏目（已并进「我的 AI」的「可安装」），旧深链落回首页。
      library: "toolhub",
    };
    const next = LEGACY_TAB_FALLBACK[tab];
    if (next) setTab(next);
    if (tab === "draw" || tab === "qrmerge" || tab === "skillpack") {
      setCreateInitialSub(tab);
      setTab("create");
    }
  }, [tab]);
  // 「我的 AI」首页免费模型导流卡 → 跳「AI 设置」时要落到哪个分区（2026-09-06）。
  // 默认 "tools"（原行为不变）；点导流卡时置成 "free" 再切 tab，Manager 只在挂载时读一次
  // （它外层有 key={tab} 边界，每次进页都是全新挂载）。
  // 2026-10-03 收敛 2c：类型换成 Manager 导出的 `SettingsTab`（多了 "account" = 账号 · 充值），
  // 「去充值」类深链用 `setManageInitialTab("account")` + `setTab("manage")`。
  const [manageInitialTab, setManageInitialTab] = useState<SettingsTab>("tools");
  // 深链是**一次性**的：离开「AI 设置」就复位成默认分区。以前置成 "free" 之后一直不复位，之后从侧栏
  // 点「AI 设置」仍会落在「免费算力」——「账号 · 充值」也走这条深链，不复位的话会变成每次进设置都落在充值页。
  // 切 tab 与置值在同一批里，进页那一帧 tab 已是 "manage"，不会被这条 effect 误清。
  useEffect(() => {
    if (tab !== "manage") setManageInitialTab("tools");
  }, [tab]);
  // 作图与工作台各自滚动，外层不再加第二条滚动条。
  const selfHeightTab = tab === "workbench" || tab === "create";
  // 「发一句话」handoff：页面里「让 AI 帮你…」→ 存这里 + 切到工作台 → UWorkspace 自动新开轻助手会话。
  const [pendingChatPrompt, setPendingChatPrompt] = useState<{ prompt: string; engine?: Engine; passportId?: string } | null>(null);
  // 访问过的 TUI 应用（懒挂载，挂载后常驻 display 切换保活，不卸载 → PTY 续跑）
  const [mountedTui, setMountedTui] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (isTuiAppId(tab)) setMountedTui((s) => (s.has(tab) ? s : new Set(s).add(tab)));
  }, [tab]);
  // 全站文件拖放：统一走 Tauri 原生拖放事件（拿真实文件路径），只装一次全局监听
  useEffect(() => {
    startFileDrop();
  }, []);
  // 终端页 + 待运行命令（点工具「打开终端」时塞进来）
  const [termMounted, setTermMounted] = useState(false);
  const [pendingCmd, setPendingCmd] = useState<string | null>(null);
  const [termSnapshot, setTermSnapshot] = useState<TermSnapshotInfo | null>(null);
  const [pendingTermRestores, setPendingTermRestores] = useState<TermSnapshotSession[] | null>(null);
  // 恢复失败项不再塞回 pending（那会触发 effect 立即自动重试）；只等用户点「重试」才重入队列。
  const [failedTermRestores, setFailedTermRestores] = useState<TermSnapshotSession[] | null>(null);
  const [recoveringTermSnapshot, setRecoveringTermSnapshot] = useState(false);
  // 进终端页就懒挂载，挂载后常驻保活（display 切换，PTY 续跑）
  useEffect(() => {
    if (tab === "terminal") setTermMounted(true);
  }, [tab]);
  // 自升级是硬退出，旧 PTY 无法存活；新版只在「我的 AI」放一次轻量重开入口。
  useEffect(() => {
    invoke<TermSnapshotInfo | null>("term_snapshot_pending").then(setTermSnapshot).catch(() => {});
  }, []);
  // 新版检测
  const [update, setUpdate] = useState<{
    current: string;
    latest: string;
    has_update: boolean;
    checked_ok: boolean;
    notes: string;
    download_url: string;
    history?: { version: string; date?: string; notes?: string }[];
    /** 这台机器自动升级到该版本失败过几次（后端本地账本）。≥1 → 界面改推「下载安装包重装」。 */
    failed_attempts?: number;
    fail_reason?: string;
    installer_url?: string;
  } | null>(null);
  const [clawxDismissed, setClawxDismissed] = useState(false);
  // 更新日志弹层（点侧栏版本号打开）。数据全来自已经拉好的 update，不额外请求。
  const [changelogOpen, setChangelogOpen] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [updatePct, setUpdatePct] = useState<number | null>(null);
  const [checking, setChecking] = useState(false);
  // provider 增删改弹层：null=关；{}=新建；{editId}=编辑该项
  // tool：从哪个工具页发起（per-tool key，如 "claude"/"clawx"），新建后自动挂进这个工具的列表
  // （2026-09-06 修「新建后不挂到当前工具」）；不传 = 无单一工具上下文（如「我的AI」页）。
  const [providerMgr, setProviderMgr] = useState<{ editId?: string; tool?: string } | null>(null);
  // 半成品状态引导（装了工具没配驱动 / 配了没充值 等）
  const [setupState, setSetupState] = useState<SetupState | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    localStorage.setItem("uking.theme", theme);
  }, [theme]);

  const flash = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 3200);
  }, []);

  const onSessionSaveError = useCallback(() => {
    flash(tr("会话信息未能保存，重启后可能看不到这次更改。"));
  }, [flash, tr]);

  const recheck = useCallback(async (manual = false) => {
    setChecking(true);
    try {
      const info = await invoke<typeof update>("check_update");
      setUpdate(info);
      if (manual) {
        if (!info?.checked_ok) flash(tr("暂时检查不到更新（网络？稍后再试）"));
        else if (info.has_update) flash(tr("发现新版本 v{ver}", { ver: info.latest }));
        else flash(tr("已是最新版"));
      }
      return info;
    } catch {
      if (manual) flash(tr("暂时检查不到更新（网络？稍后再试）"));
      return null;
    } finally {
      setChecking(false);
    }
  }, [flash, tr]);

  useEffect(() => {
    void recheck();
    // 定时复查：check_update 原来只在挂载查一次，长期不关 App 的用户在发版后永远收不到新版提示
    //（客户实锤「没有自动升级提示」）。每 2 小时复查一次，让老会话也能自动发现新版。
    const timer = setInterval(() => void recheck(), 2 * 60 * 60 * 1000);
    return () => clearInterval(timer);
  }, [recheck]);

  // 自升级替换后首次启动：后端会留一个「已升级」标记，弹条确认让用户确信升成功、无需重装。
  // 但一句「升级成功 ✓」只回答了**成没成**，没回答**升了什么** —— 后者才是客户真正想知道的
  // （「你让我升级，又不告诉我升了有什么用」）。所以顺手把更新日志直接摆到脸前。
  const [justUpdated, setJustUpdated] = useState(false);
  useEffect(() => {
    invoke<boolean>("take_update_flag")
      .then((ok) => {
        if (ok) {
          flash(tr("已升级到最新版 v{v} ✓", { v: APP_VERSION }));
          setJustUpdated(true);
        }
      })
      .catch(() => {});
  }, []);
  // history/notes 是 check_update 异步拉回来的，早开一步会开出一个「暂时拿不到更新日志」的空壳。
  // 等数据到了再弹；真拉不到（离线）就安静地算了，不摆空壳糊弄人。
  useEffect(() => {
    if (!justUpdated || !update) return;
    setChangelogOpen(true);
    setJustUpdated(false);
  }, [justUpdated, update]);

  // 内置 Key + 余额（带网络查询，单独懒加载，不阻塞 refresh）
  useEffect(() => {
    invoke<DeviceKey>("get_device_key")
      .then(setDeviceKey)
      .catch(() => setDeviceKey(null));
  }, [wizard?.runId]);

  // 半成品状态：装了没配 / 配了没充值，启动时与每次驱动变化后检测
  useEffect(() => {
    invoke<typeof setupState>("get_setup_state").then(setSetupState).catch(() => {});
  }, [wizard?.runId, driver]);

  // 工具探测可能耗时数秒，较早收到的结果不能盖过刚刚完成的对话或账户变更。
  const driverRequest = useRef(0);
  const readDriver = useCallback(async () => {
    const id = ++driverRequest.current;
    const result = await invoke<DriverStatus>("get_driver_status").catch(() => null);
    if (driverRequest.current === id) setDriver(result);
  }, []);
  const lastTab = useRef(tab);
  useEffect(() => {
    const cameBack = lastTab.current !== tab;
    lastTab.current = tab;
    if (tab !== "toolhub") return;
    const update = () => void readDriver();
    if (cameBack) update();
    window.addEventListener("uking:reply-finished", update);
    window.addEventListener("focus", update);
    return () => {
      window.removeEventListener("uking:reply-finished", update);
      window.removeEventListener("focus", update);
    };
  }, [tab, readDriver]);

  const refresh = useCallback(async () => {
    // 三个探测**并行**跑：彼此不依赖，串起来只是把等待时间相加。
    // `list_tools` 里每个工具的「装没装」是真起进程跑 `--version`（本机实测合计约 3.2s，
    // 光 hermes 就 2.3s），串行等于开机先白等三个探测之和 —— 首屏落点还卡在最后一个后面。
    const [e, raw] = await Promise.all([
      invoke<AppEnv>("get_env").catch(() => null),
      // 原始列表（含 hidden）—— 展示用的 tools 再过滤掉 hidden。
      invoke<ToolInfo[]>("list_tools").catch(() => [] as ToolInfo[]),
      readDriver(),
    ]);
    setEnv(e);
    // Only trim the install catalogue. Keep installed tools, account detection and repair paths.
    const t = raw.filter((x) => !x.hidden && (x.installed || !RETIRED_INSTALLS.has(x.id)));
    setTools(t);
    window.dispatchEvent(new Event("uking:stack-updated"));
    setDetectingTools(false);
    // 返回原始（含 hidden）列表，让点击处理器能据「确认后的状态」决策（避免读到旧 state）。
    return raw;
  }, [readDriver]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // 「这是不是并行调试实例」（后端 `--allow-multi-instance` 起的第二个 U-King）。
  //
  // **两条路都要，缺一不可**：`instance_role` 命令负责「进来先问一遍」（后端在 setup 里
  // emit 的时候前端还没挂载，那个事件正常情况下必然错过）；事件负责「刚好在场时立刻知道」。
  // 只留事件那半边的话，你打开窗口时看到的永远是一片正常 —— 而降权是静默的。
  const [isSidecar, setIsSidecar] = useState(false);
  useEffect(() => {
    let alive = true;
    invoke<{ role?: string }>("instance_role")
      .then((v) => {
        if (alive && v?.role === "sidecar") setIsSidecar(true);
      })
      .catch(() => {});
    const un = listen("uking:sidecar-mode", () => setIsSidecar(true));
    return () => {
      alive = false;
      un.then((f) => f());
    };
  }, []);

  // 又双击了一次 U-King（单实例把第二个进程挡回去了，只留这一个窗口）。
  // 必须重拉一次 env：那次点击如果是右键菜单「用 U-King 打开」，目录正暂存在后端等人来取，
  // 不取就悄悄丢了 —— 窗口被顶到前面、目录却没进工作台，比多开一个窗口更让人摸不着头脑。
  useEffect(() => {
    const un = listen("uking:reopen", () => void refresh());
    return () => {
      un.then((f) => f());
    };
  }, [refresh]);

  // 🔴 「下载的绿色版点了没反应」的解释（客户 2026-08-18 反馈）。
  // 关窗口默认缩托盘 → U-King 几乎一直在跑 → 双击另一份 exe 时单实例锁让它交棒后退出，
  // 只把这个窗口顶到前面。**不许两个实例是对的，静默才是 bug** —— 这条把「没反应」
  // 变成一句能看懂的话，顺便告诉他那份在哪。
  useEffect(() => {
    const un = listen<{ other?: string }>("uking:second-instance", (e) => {
      const other = e.payload?.other ?? "";
      const name = other.split(/[\\/]/).pop() || other;
      // 直接用 setToast 不用 flash：`flash` 是每次渲染新建的普通函数，声明还在下面，
      // 放进依赖会让这个订阅每渲染重来一次。
      setToast(
        name
          ? tr("U-King 本来就开着（在托盘里），已经帮你切回来了 —— 你双击的那份「{name}」不会再开一个窗口。", { name })
          : tr("U-King 本来就开着（在托盘里），已经帮你切回来了。"),
      );
      window.setTimeout(() => setToast(null), 5200);
    });
    return () => {
      un.then((f) => f());
    };
  }, []);

  // 安装进度事件（托盘菜单触发的「安装到本地」时用，仅打日志）
  useEffect(() => {
    const un = listen<{ rel: string; count: number }>("uking:install_progress", () => {});
    // 卸载进度：npm/pip/官方卸载程序可能跑十几秒，实时把进度 toast 出来，别让人以为卡死。
    const un2 = listen<string>("uking:uninstall_progress", (e) => setToast(e.payload));
    return () => {
      un.then((f) => f());
      un2.then((f) => f());
    };
  }, []);

  // 托盘菜单触发的动作
  useEffect(() => {
    const un = listen<string>("uking:tray_action", (e) => {
      if (e.payload === "install") doInstall();
      if (e.payload === "manage") setTab("manage");
      if (e.payload === "about") setToast(tr("U-King · AI 管家 · v{v}", { v: APP_VERSION }));
    });
    // 托盘驱动快捷切换的结果（后台线程切完 emit 过来；成功/失败都 toast 告知）
    const un2 = listen<string>("uking:tray_driver_result", (e) => setToast(e.payload));
    return () => {
      un.then((f) => f());
      un2.then((f) => f());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 「正在刷新」的转圈现在归 WalletCard 自己管（它 await 这个 Promise）——
  // App 这里不再另存一份 refreshing 状态：两处各存一份，迟早有一处忘了清。
  const refreshDeviceKey = useCallback(async (silent = false) => {
    try {
      const dk = await invoke<DeviceKey>("get_device_key");
      setDeviceKey(dk);
      invoke<typeof setupState>("get_setup_state").then(setSetupState).catch(() => {});
      if (!silent) {
        flash(dk.balance ? tr("已刷新余额：{text}", { text: dk.balance.text }) : tr("暂时无法查询设备钱包余额，请稍后重试。"));
      }
      return dk;
    } catch (e) {
      if (!silent) flash(tr("刷新余额失败：") + String(e));
      return null;
    }
  }, [tr]);

  const openRechargeAndWatch = useCallback(
    async (url?: string) => {
      if (!await openRecharge(url)) {
        flash(tr("充值页未能打开，请检查默认浏览器或联系技术支持。"));
        return false;
      }
      lastRechargeOpenAt.current = Date.now();
      rechargeRefreshTimers.current.forEach((id) => window.clearTimeout(id));
      rechargeRefreshTimers.current = [];
      flash(tr("已打开充值页；付款后回到 U-King 会自动刷新，也可以点「刷新余额」"));
      [6000, 18000, 45000].forEach((ms) => {
        const id = window.setTimeout(() => void refreshDeviceKey(true), ms);
        rechargeRefreshTimers.current.push(id);
      });
      return true;
    },
    [refreshDeviceKey, tr],
  );

  useEffect(() => {
    const onFocus = () => {
      if (Date.now() - lastRechargeOpenAt.current < 10 * 60 * 1000) {
        void refreshDeviceKey(true);
      }
    };
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      rechargeRefreshTimers.current.forEach((id) => window.clearTimeout(id));
    };
  }, [refreshDeviceKey]);

  // 托盘菜单「安装到本地」触发（界面上不再露出此卡）
  const doInstall = async () => {
    if (installing) return;
    setInstalling(true);
    try {
      const r = await invoke<InstallResult>("install_local");
      flash(r.was_update ? tr("已更新到本地最新版") : tr("安装完成！桌面已生成快捷方式"));
      refresh();
    } catch (e) {
      flash(tr("安装失败：") + String(e));
    } finally {
      setInstalling(false);
    }
  };

  const confirmTerminalShutdown = async (action: "upgrade" | "reinstall"): Promise<number | null> => {
    let count: number;
    try {
      count = await invoke<number>("term_active_count");
    } catch {
      flash(tr("无法确认终端运行状态，已暂停本次升级以保护运行中的终端，请稍后再试"));
      return null;
    }
    if (count <= 0) return count;
    const message = action === "upgrade"
      ? tr("有 {n} 个终端正在运行，升级会关闭它们。是否立即升级？取消则暂不执行。", { n: count })
      : tr("有 {n} 个终端正在运行，重装会关闭它们。是否立即重装？取消则暂不执行。", { n: count });
    const ok = await askConfirm(message);
    if (!ok) flash(action === "upgrade" ? tr("升级已延后，终端关闭后可再来升级") : tr("重装已延后，终端关闭后可再来重装"));
    return ok ? count : null;
  };

  // 侧栏、横幅和体检卡共用一个入口。终端检查也会异步，不能等它返回后才防重复点击。
  const updateInFlight = useRef(false);
  const runUpdate = async (action: "upgrade" | "reinstall") => {
    if (updateInFlight.current) return;
    if (!update) {
      flash(tr("还没拿到服务器版本信息（可能网络不通），请稍等几秒再试"));
      return;
    }
    if (env?.platform && env.platform !== "windows" && env.platform !== "macos") {
      openUrl(update.download_url).catch(() => {});
      return;
    }
    updateInFlight.current = true;
    setUpdating(true);
    let unlisten: (() => void) | undefined;
    let restarting = false;
    let installing = false;
    try {
      const ackTerminalCount = await confirmTerminalShutdown(action);
      if (ackTerminalCount == null) return;
      setUpdatePct(0);
      flash(action === "upgrade" ? tr("正在下载新版…") : tr("正在下载官网安装包…"));
      unlisten = await listen<{ phase: string; percent: number }>("uking:update_progress", (e) => {
        if (e.payload.phase === "download") setUpdatePct(e.payload.percent);
        else if (e.payload.phase === "swap") setUpdatePct(100);
      });
      if (action === "upgrade") {
        await invoke("self_update", { ackTerminalCount });
        flash(tr("新版已下载完成，正在自动替换并重启 —— 窗口会消失几秒，请稍候，会自动打开新版（无需重新安装）"));
      } else {
        installing = true;
        const path = await invoke<string>("reinstall_latest", { ackTerminalCount });
        flash(tr("安装包已下载到 {p}，正在打开安装程序 —— U-King 会先退出，一路「下一步」装完会自动打开新版（配置和对话不会丢）", { p: path }));
      }
      // 后台脚本已接手，在旧窗口真正退出之前也不能再次提交。
      restarting = true;
      setUpdatePct(100);
    } catch (e) {
      if (installing) {
        flash(tr("安装包下载失败：") + String(e) + tr(" —— 已为你打开官网下载页，手动下载安装即可"));
        openUrl(update.installer_url || update.download_url || "https://u-claw.org.cn/uking/").catch(() => {});
      } else {
        void recheck();
        // 检查中断、上个升级还在收尾等情况都不会触发重装，避免误报已切换按钮。
        flash(tr("自动升级未成功：") + String(e));
      }
    } finally {
      if (!restarting) {
        updateInFlight.current = false;
        setUpdating(false);
        setUpdatePct(null);
      }
      unlisten?.();
    }
  };
  const doSelfUpdate = () => runUpdate("upgrade");
  const doReinstall = () => runUpdate("reinstall");

  // 仅启动 ClawX，失败也**不**回退安装 —— 给「检测到已装 / 刚装完」的路径用，
  // 杜绝「检测说装了、但 find_clawx_exe 找不到」时 launch⇄install 来回弹的死循环。
  const launchClawxSoft = (t: ToolInfo) => {
    invoke("launch_app", { app: t.launch_app })
      .then(() => {
        setClawxLaunchFailed(false);
        flash(tr("正在打开 {name}…", { name: t.name }));
      })
      .catch(() => {
        // 打不开是这台机器上 ClawX 真坏了的唯一可靠信号 —— 此刻把「重装 / 修复」摆出来，
        // 而不是只丢一句「请从开始菜单打开」把客户晾在原地（客户实锤：升级后一直打不开）。
        setClawxLaunchFailed(true);
        flash(tr("ClawX 没能打开 —— 点「重装 / 修复」重装一次通常就能修好"));
      });
  };

  // 工具中心和工作台共用这条路径。安装完成后重新检查桌面程序，再配置和启动。
  const dshTool = tools.find((tool) => tool.id === "dsh");
  const openDshDesktop = async (): Promise<boolean> => {
    if (dshTool?.launch_app !== "dsh-desktop" || launchingTools.current.has("dsh")) return false;
    launchingTools.current.add("dsh");
    setDshError("");
    try {
      if (!dshTool.installed) {
        setDshProgress(tr("开始安装 DeepSeek Harness 桌面版（首次安装文件较多，请耐心等待）…"));
        const unlisten = await listen<string>("uking:dshdesk_progress", (e) => setDshProgress(e.payload));
        let message: string;
        try {
          message = await invoke<string>("install_dsh_desktop");
        } finally {
          unlisten();
        }
        const fresh = (await refresh()).find((tool) => tool.id === "dsh");
        if (!fresh?.installed || fresh.launch_app !== "dsh-desktop") {
          // Windows 可能只打开了可视安装器，不能当成成功，更不能自动切到网页。
          throw new Error(message || tr("还未检测到 DSH 桌面版，请完成安装后重试。"));
        }
      }
      setDshProgress(tr("正在打开 DeepSeek Harness 桌面版…"));
      await ensureDefaultDriver({ toolId: "dsh", name: dshTool.name, configTargets: toolTargets(dshTool),
        deviceKey, onRefreshDriver: () => void refresh(), onToast: flash, tr });
      const result = await callAction(ACTION.RUNTIME_TOOL_LAUNCH, { tool_id: "dsh" }, { confirmed: true });
      if (!result.ok) throw new Error(result.error.message);
      const launch = result.result as unknown as ToolLaunchResult;
      if (launch.next !== "done") {
        void refresh();
        throw new Error(launch.message || tr("还未检测到 DSH 桌面版，请完成安装后重试。"));
      }
      return true;
    } catch (e) {
      setDshError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setDshProgress("");
      launchingTools.current.delete("dsh");
    }
  };

  const openTool = async (t: ToolInfo, force = false) => {
    // Stale cards and the launch fallback must never restart a retired installer.
    if (RETIRED_INSTALLS.has(t.id) && !(t.id === "clawx" && t.installed && force)) {
      flash(tr("此工具已停止提供新安装。请刷新工具列表。"));
      return;
    }
    if (t.id === "clawx") {
      if (clawxProgress) return;
      if (force && !await askConfirm(tr("确定重装 / 修复 ClawX 吗？会关闭正在运行的 ClawX，并重新下载约 400MB 安装包，期间请勿关闭。"))) return;
      // Only explicit repairs of detected installations remain available.
      setClawxProgress("正在检测 ClawX…");
      const fresh = await refresh().catch(() => null);
      if (!fresh?.some(x => x.id === "clawx" && x.installed)) {
        setClawxProgress(null);
        flash(tr("此工具已停止提供新安装。请刷新工具列表。"));
        return;
      }
      // 监听后端进度事件，实时显示「正在下载 12 MB / 安装中…」，不让人以为卡死。
      setClawxProgress("开始下载 ClawX（约 400 MB）…");
      let un: (() => void) | undefined;
      try {
        un = await listen<string>("uking:clawx_progress", (e) => setClawxProgress(e.payload));
        const msg = await invoke<string>("install_clawx", { force });
        un?.();
        setClawxProgress(null);
        flash(msg + tr("（装好后可在顶部「接入虾盘云」一键配置）"));
        setClawxDismissed(false); // 重新装了 ClawX，允许提示条再次出现
        setClawxLaunchFailed(false); // 刚重装过：把「重装 / 修复」收回去，别留着吓人
        // ③ 装完再检测一次：确认已识别就直接打开 app（用户预期「装完就用」），
        //    没识别到（多半是后台还在装/非静默回退）就只刷新，不强行 launch 触发死循环。
        const after = await refresh().catch(() => null);
        if (after?.find((x) => x.id === "clawx")?.installed) {
          launchClawxSoft(t);
        }
      } catch (e) {
        un?.();
        setClawxProgress(null);
        // 静默装失败：回退打开图文教程（教程内含 Windows/Mac 直链和手动步骤）
        flash(tr("自动安装未成：") + String(e));
        await invoke("open_install_guide", { tool: "clawx" })
          .catch(async () => {
            const url = await invoke<string>("get_clawx_download_url").catch(() => t.target);
            await openUrl(url).catch(() => {});
          });
      }
      return;
    }
    if (t.launch_app === "dsh-desktop") {
      await openDshDesktop();
      return;
    }
    if (t.action === "url") {
      await openUrl(t.target).catch(() => flash(tr("打开链接失败")));
    } else {
      // 进对话式向导，预选该工具。Wizard 只在「装机向导(setup)」页渲染 —— 必须切过去，
      // 否则在「我的 AI」页点一键安装会 setState 但看不到向导（实测「点了没反应」的真因）。
      setTab("setup");
      setWizard((w) => ({ runId: (w?.runId ?? 0) + 1, preselect: t.id }));
    }
  };

  // 「能不能启动、该怎么启动」只在 `runtime.tool.launch` 判一次；这里只负责按它的回答分派：
  // GuiApp/ExternalTerm 那两种 Rust 已经直接执行完了（拿到 next:"done"）；EmbeddedPty/RouteTab
  // 那两种 Rust 只回了「该怎么做」，因为只有前端知道该用哪个标签/会话去跑。
  type ToolLaunchResult = {
    next: "done" | "blocked" | "embedded_pty" | "route_tab";
    message?: string;
    route?: string | null;
    launch_cmd?: string;
    cmd_allowed?: boolean;
    plan?: LaunchPlan;
  };

  const runLaunchAction = async (t: ToolInfo) => {
    if (launchingTools.current.has(t.id)) return;
    launchingTools.current.add(t.id);
    try {
      const env = await callAction(ACTION.RUNTIME_TOOL_LAUNCH, { tool_id: t.id }, { confirmed: true });
      if (!env.ok) {
        // ClawX 起不来（升级后打不开是客户实锤）：把「重装 / 修复」露出来，别只报一句失败。
        if (t.id === "clawx") setClawxLaunchFailed(true);
        flash(tr("{name} 启动失败：{msg}", { name: t.name, msg: env.error.message }));
        return;
      }
      const result = env.result as unknown as ToolLaunchResult;
      switch (result.next) {
        case "done":
          flash(result.message ?? tr("已启动 {name}", { name: t.name }));
          return;
        case "route_tab":
          if (result.route) setTab(result.route as TabId);
          return;
        case "embedded_pty": {
          const cwd = await new Promise<string | null>((resolve) => {
            launchFolderPending.current?.(null);
            launchFolderPending.current = resolve;
            setLaunchFolder({ tool: t, resolve });
          });
          if (!cwd) return;
          await ensureDefaultDriver({ toolId: t.id, name: t.name, configTargets: toolTargets(t), deviceKey,
            onRefreshDriver: () => void refresh(), onToast: flash, tr });
          // 「打开终端」拉哪种窗口——两条路都是独立弹窗，客户能自己选（`toolhub/launchPref.ts`）：
          //  · "ucli"   ＝ U-King 自带的 U-CLI 小窗（`open_terminal_window`，2026-09-06 起的默认行为）；
          //  · "system" ＝ 系统原生控制台（`term::term_open_external`，ExternalTerm 模式那批工具
          //    一直在用的同一个命令，这里只是把它也接进 EmbeddedPty 这条路径）。
          // 系统终端万一打不开（White-list 拒绝 / 平台差异），原样回退回 U-CLI，不留死胡同。
          const cmd = result.launch_cmd ?? t.launch_cmd ?? "";
          if (getLaunchPref() === "system") {
            await invoke("term_open_external", { cmd, cwd })
              .then(() => flash(tr("已为 {name} 打开系统终端", { name: t.name })))
              .catch((e) => {
                flash(tr("打开系统终端失败（{msg}），已改用 U-CLI 终端窗口", { msg: String(e) }));
                return invoke("open_terminal_window", { cwd, cmd })
                  .catch((e2) => flash(tr("拉出终端窗口失败：{msg}", { msg: String(e2) })));
              });
            return;
          }
          // 2026-09-06 起不再 setTab("terminal") 塞进内嵌终端整页 —— 那页侧栏入口平时隐藏，
          // 一旦从这里落进去就没有能切回来的入口（幽灵页）。内嵌终端页现在只留给快照恢复用，
          // pendingCmd / TerminalPage 的 prop 结构不动，只是这个分支不再是它的生产者。
          await invoke("open_terminal_window", { cwd, cmd })
            .catch((e) => flash(tr("拉出终端窗口失败：{msg}", { msg: String(e) })));
          return;
        }
        case "blocked":
        default:
          // 未安装 = 走原来那条"一键安装"向导，其余状态原样把 Rust 给的引导文案 flash 出来
          // （更细的分状态展示见 LaunchBlocked，目前 launchTool 这条路径只有 flash 一种呈现）。
          if (result.plan?.status === "not_installed") {
            openTool(t);
          } else {
            flash(result.message ?? tr("暂时无法启动"));
          }
          return;
      }
    } catch (e) {
      flash(tr("{name} 启动失败：{msg}", { name: t.name, msg: String(e) }));
    } finally {
      launchingTools.current.delete(t.id);
    }
  };

  // 启动工具：GUI 应用直接打开程序，CLI 工具进应用内终端自动运行
  const launchTool = (t: ToolInfo) => {
    if (t.launch_app === "dsh-desktop") return openDshDesktop().then(() => {});
    // ClawX 首次启动：先弹「允许访问网络」引导（只弹一次，记 localStorage）。这是纯 UI 提示，
    // 不是「能不能启动」的判断——判断已经交给 runtime.tool.launch，这里只决定要不要先弹个框。
    const firstClawx = t.launch_app === "clawx" && localStorage.getItem("uking.clawxNetHintShown") !== "1";
    if (firstClawx) {
      setClawxNetHint(() => () => {
        localStorage.setItem("uking.clawxNetHintShown", "1");
        setClawxNetHint(null);
        void runLaunchAction(t);
      });
      return;
    }
    return runLaunchAction(t);
  };

  // 卸载一个 AI 工具：删本体 + 一切会被探测成"已装"的残留（修「删了还检测到、重装又冒出来」）。
  // 铁律：这是"帮你装的工具本体"，二次确认（若你之前自己装过会真删掉）。进度走事件 toast。
  const uninstallTool = async (t: ToolInfo) => {
    const ok = await askConfirm(
      tr(
        "确定卸载「{name}」吗？\n\n会删掉它本体，以及 U-King 相关残留（让它不再被检测成「已装」）。\n若你之前是自己装的、其它软件也在用，请勿卸载。",
        { name: t.name },
      ),
    );
    if (!ok) return;
    flash(tr("正在卸载 {name}…", { name: t.name }));
    try {
      const msg = await invoke<string>("uninstall_ai_tool", { toolId: t.id });
      flash(String(msg));
    } catch (e) {
      flash(tr("卸载失败：") + String(e));
    } finally {
      await refresh();
    }
  };

  // 注：旧 OpenCodex 工作台外壳已于 2026-09-06 删除（评审③④）——U-Workspace 复用同一套
  // store/SessionList/ChatPanel/PTY，外壳本身自隐藏起从未有入口。历史实现看 git。
  // 注：侧栏 Dock（底部快捷启动图标）已于 2026-09-06 第一性原理审查裁定整条删除
  // （评审⑤：Sidebar 早已不解构/不消费 Dock props，App 这边构建列表 + 回调纯粹是死链）。
  // 真正的工具启动函数 `launchTool`/`openTool` 仍保留，供其它入口（我的 AI 页等）调用。
  // 历史实现（dockApps / onLaunchDock / DockApp 类型）看 git。

  const startWizard = () => setWizard((w) => ({ runId: (w?.runId ?? 0) + 1, preselect: null }));
  // "all" 保留旧入口参数。只装 Claude Code 和必要环境，已有账号保持原样。
  const startInstallAll = () => beginSetup(false);
  const beginSetup = (lesson: boolean) => {
    setTab("setup");
    setWizard((w) => ({ runId: (w?.runId ?? 0) + 1, preselect: "all", lesson }));
  };

  // 一键接虾盘云：用设备内置 Key 把已装的 AI 工具接到虾盘云（国内直连）。
  // **动手前先弹勾选框**（0.9.84）：以前这里是无差别覆盖全部已装工具，客户没机会说
  // 「别碰我的 Codex」。现在先摊开改谁、从什么改成什么，默认全勾但他自己配过的默认不勾。
  const applyXiapan = useCallback(() => setApplyScope(true), []);

  /** 用户在勾选框里点了确认 —— 只配他勾的那几个。 */
  const doApplyXiapan = useCallback(async (targets: string[]) => {
    setApplyScope(false);
    // 2026-10-22（用户口径「除非必要，不然不要安装」）：这里**不再顺手装作图技能包**。
    // 只写 provider 配置；AI 自己会不会作图由用户按需去「技能包」页手动装 ——
    // 自动往 AI 工具目录里塞文件 = 每轮加一份上下文，属于非必要安装。
    try {
      const r = await invoke<{ configured: string[]; skipped: string[]; clawx_needs_restart: boolean }>(
        "apply_xiapan_everywhere",
        { providerId: "xiapan", apiKey: null, model: null, targets },
      );
      // 🔴 **跳过的必须报出来**（后端 `skipped` 里本来就带着原因，之前被整条丢掉了）：
      // 用户勾了 6 个、实际配上 4 个，只报那 4 个，读起来就是「全配好了」——
      // 而没配上的那两个恰恰是他等会儿要撞墙的地方（如 Codex 挂着自己的 ChatGPT 登录）。
      // 这跟「投影必须披露自己丢了什么」是同一条：**过滤了却不说，就是谎报**。
      const who = r.configured.length ? r.configured.join(" / ") : tr("AI 工具");
      const skipped = r.skipped?.length ? tr("；没配：{list}", { list: r.skipped.join("、") }) : "";
      flash(
        (r.configured.length
          ? tr("已接入虾盘云：{who} 现在国内直连", { who })
          : tr("一个都没配上 —— 详情见下")) +
          (r.clawx_needs_restart ? tr("，ClawX 请重启生效") : "") +
          skipped,
      );
      refresh();
    } catch (e) {
      flash(tr("接入失败：") + String(e));
    }
  }, [refresh, tr]);

  // ⚠️ 已彻底移除「打开即自动接虾盘云」逻辑（2026-06-17）。
  // 旧行为侵入性太强：U-King 一启动就把虾盘云写进 Claude Code / Codex / ClawX 的底层配置，
  // 把用户正在用的【原版官方直连】静默替换掉（has_driver 把「没设 BASE_URL = 官方直连」
  // 误判成「没配过驱动」，于是自动覆盖）。现改为**纯手动**：用户必须主动点
  // 「一键接入虾盘云」按钮（applyXiapan）才会写配置，绝不在启动时动用户现有配置。

  const hideToTray = () => invoke("hide_to_tray").catch(() => {});

  /** 矮屏（1366×768 客户区仅 ~688px）：收掉纯装饰性的纵向占用，把高度还给内容。
   *  见 lib/useViewport.ts 的阈值推导 —— 1080p@100% 不会命中，正常机器排版不变。 */
  const { short } = useViewport();

  // 用户在用自己的 AI（官方登录 / 自备 Key，非虾盘云）→ 前端不推虾盘云、不弹接管条、
  // 接入改成显式可还原入口。铁律（CLAUDE.md 第 10 条）：绝不抢、不挤占用户自己的 Key。
  const usingOwnKey = !!(driver?.claude_own_key || driver?.codex_own_key);

  // 装机向导页（tab==="setup"）进入且一个 AI 工具都没装时自动拉起「一键全安装」
  // （默认给最好，不再让小白面对 4 选 1 技术清单；老手仍可点顶部「高级：逐个选装」）。
  useEffect(() => {
    if (tab !== "setup") return;
    if (wizard) return;
    if (setupState?.next_step !== "install_tool") return;
    startInstallAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const onStatusAction = () => {
    if (!setupState) return;
    if (setupState.next_step === "recharge") {
      void openRechargeAndWatch(deviceKey?.recharge_url);
      setTab("manage");
    } else if (setupState.next_step === "config_driver") {
      setTab("manage");
      applyXiapan();
    } else if (setupState.next_step === "install_tool") {
      setTab("setup");
      startInstallAll();
    }
  };

  // 独立的「演示卸载工具」绿色版：同一个后端、单独的收敛界面。放在所有 hooks 之后，
  // 不会改变主程序的 hook 顺序；普通 U-King 永远不会走到这里。
  if (env?.demo_uninstaller) {
    return (
      <div className="h-full">
        <Suspense fallback={<PageFallback />}>
          <DemoUninstaller onToast={flash} />
        </Suspense>
        {toast && (
          <div className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 animate-fade-in">
            <div className="flex items-center gap-2 rounded-full border border-white/[0.10] bg-bg-3/95 px-4 py-2 text-[13px] text-ink-1 shadow-card backdrop-blur">
              <Sparkles size={14} className="text-accent" />
              {toast}
            </div>
          </div>
        )}
      </div>
    );
  }

  // 只为已装的 Windows 版本保留手动修复，所有入口共用检测和确认。
  const clawx = env?.platform === "windows" && tools.find(t => t.id === "clawx" && t.installed);
  const clawxRepair = clawx && (
    <button data-testid="clawx-repair" disabled={!!clawxProgress} onClick={() => void openTool(clawx, true)}
      className="inline-flex shrink-0 items-center gap-1 h-8 rounded-lg border border-ink-5/30 px-2 text-xs text-ink-2 hover:text-accent disabled:opacity-50">
      <RefreshCw size={12} /> {tr("重装 / 修复")}
    </button>
  );

  return (
    <div className="h-full flex flex-col">
      {/* ★ 矮屏不渲染这条自定义标题栏。
          `tauri.conf.json` 没设 `decorations` → 默认 true，**原生标题栏一直开着**
          （「U-King AI 管家」那条）。所以这 36px 是第二条标题栏，里面只有一个
          「缩到托盘」按钮 —— 在 1366×768 客户区仅 688px 的机器上，这是 5% 的高度
          换一个按钮。拖动窗口也不靠它（原生标题栏本来就能拖）。
          **按钮不是被删掉，是搬走了**：矮屏时它出现在侧栏页脚（`Sidebar` 的
          `onHideToTray`），侧栏在所有页面常驻，比这条更好找。 */}
      {!short && (
        <PanelBoundary name="titlebar" variant="chrome">
          <TitleBar onHide={hideToTray} />
        </PanelBoundary>
      )}
      {/* 🔴 「并行调试实例」常驻条。**不能做成 toast** —— 降权是整个会话都成立的事实，
          而一条 5 秒就消失的提示只能解释「刚才」。没有它，这个实例里定时任务不跑、
          技能包不同步、codex 代理不自愈、新建的任务和 AI 续接不落盘，从界面上跟
          「这些东西坏了」长得一模一样，排障的人会去查调度器、查配置、查上游，
          而真相只是「你开了两个」。
          只读那半边（任务 / 续接不保存）必须一起说 —— **丢状态不可怕，丢了还装作没丢才可怕**。
          用 warning 令牌而不是裸 amber-100~300：浅色主题是默认，那几档对比度只有
          1.24:1 = 根本看不见（`check-theme-tokens` 会拦）。这条是「提示」不是「会花钱」，
          所以 warning 不是 danger。 */}
      {isSidecar && (
        <div
          data-action-id="runtime.instance.inspect"
          className="shrink-0 border-b border-warning-500/40 bg-warning-500/15 px-3 py-1.5 text-[12.5px] text-warning-700 dark:text-warning-400"
        >
          {tr(
            "这是并行调试实例（第二个 U-King）—— 界面、终端、工作目录跟第一个完全一样，但定时任务、技能包同步、Codex 代理自愈都由第一个负责，这里不重复跑；这里新建的任务和对话续接不会保存。",
          )}
        </div>
      )}
      {changelogOpen && (
        <Changelog
          current={APP_VERSION}
          latest={update?.latest}
          notes={update?.notes}
          history={update?.history}
          onClose={() => setChangelogOpen(false)}
        />
      )}

      <WorkbenchProvider onSaveError={onSessionSaveError}>
      <CreatorRoute.Provider value={{
        home: env?.home_dir,
        chat: () => setTab("workbench"),
        toast: flash,
      }}>
      {(tab === "music" || tab === "video") && <CreatorLink key={tab} id={tab} />}
      <div className="flex-1 flex min-h-0">
        {/* 🔴 侧栏必须单独包边界：它在每一页都常驻，而且渲染的是**动态数据**
            （已装小程序、dock、升级状态）—— 一个坏掉的小程序清单就能把整个界面白掉。
            边界在这里而不在 Sidebar 内部：卸载期抛的错只会冒给仍挂载着的上层。 */}
        <PanelBoundary name="sidebar" variant="chrome">
        <Sidebar
          active={tab}
          onSelect={(next) => { if (next === "create") setCreateInitialSub("draw"); setTab(next); }}
          // 「设置」入口：切到 AI 设置并滚到页底的外观/检查更新/技术支持那一段（否则用户以为没反应）。
          onOpenSettings={() => {
            setTab("manage");
            window.setTimeout(() => {
              document.getElementById("uking-appearance")?.scrollIntoView({ behavior: "smooth", block: "end" });
            }, 80);
          }}
          version={APP_VERSION}
          onShowChangelog={() => setChangelogOpen(true)}
          platform={env?.platform}
          theme={theme}
          onToggleTheme={() => setTheme((m) => (m === "dark" ? "light" : "dark"))}
          // 官网 = 品牌域 u-king.org（2026-07 已从 Vercel 迁到自有服务器，与 u-claw.org.cn 同机，
                    // 根路径 serve 落地页）。⚠️ 境内裸网 SNI reset（2026-08 实测）→ 不直开品牌域，
                    // 先调 resolve_site_url 后端探测：u-claw.org.cn/uking/ 首选（境内 200），www.u-king.org 备选，
                    // 全挂 fallback 国内地址——点击必须能出来（多 AI 会审 2026-08-27 裁决 P0）。
                    onOpenSite={() => {
                      void (async () => {
                        let u = "https://u-claw.org.cn/uking/";
                        try { u = await invoke<string>("resolve_site_url"); } catch { /* 保持 fallback */ }
                        void openOfficialPage(u, flash);
                      })();
                    }}
          onOpenGithub={() => void openUrl(GITHUB_REPO_URL).catch(() => flash(tr("打开链接失败")))}
          onOpenPullRequest={() => void openUrl(`${GITHUB_REPO_URL}/compare`).catch(() => flash(tr("打开链接失败")))}
          // 侧栏常驻升级入口：升级横幅只在管家页 StatusLine 露出，长期待在 U-Workspace 的用户
          // 看不到升级（客户实锤）。侧栏在所有页都在，保证随时点得到。不受 updateDismissed 影响
          //（那只收起大横幅；这个小入口有新版就一直在）。
          hasUpdate={!!update?.has_update}
          checkedOk={update?.checked_ok}
          latestVersion={update?.latest}
          onUpdate={doSelfUpdate}
          updating={updating}
          updatePct={updatePct}
          checking={checking}
          onRecheck={() => void recheck(true)}
          // 自动升级在这台机器上失败过 → 侧栏按钮改推「下载安装包重装」（见 Sidebar 注释）
          updateFailed={update?.failed_attempts ?? 0}
          updateFailReason={update?.fail_reason}
          onReinstall={doReinstall}
          // 矮屏且非 macOS 时自定义标题栏被撤，「缩到托盘」搬到侧栏页脚；macOS 原生窗口按钮已够用，不摆孤立图标。
          onHideToTray={short && env?.platform !== "macos" ? hideToTray : undefined}
          // 内嵌终端页入口平时隐藏，只在该页已经挂了会话（快照恢复）时才露出——见 Sidebar 注释。
          showTerminal={termMounted}
        />
        </PanelBoundary>

        {/* 工作台：U-Chat（Claude Code / 内置轻助手自动兜底）+ 终端；会话/PTY 切页保活。
            全贴边铺满右侧工作区（参考 Linear / Cursor / Claude Desktop），去掉外层多余套框。
            这是**唯一**的 UWorkspace 挂载点（scripts/check-panel-boundary.mjs 会查）。 */}
        <main
          className="flex-1 min-w-0 min-h-0"
          style={{ display: tab === "workbench" ? undefined : "none" }}
        >
          <PanelBoundary name="U-Workspace">
            <div className="flex h-full min-h-0 flex-col">
              {/* 2026-10-22 用户口径：余额 0 时在对话里直接给「一键充值」按钮，不只闪一句提示。
                  只在用内置钱包且没充值时出现；用自己的 Key 的用户不打扰。 */}
              {deviceKey?.balance && !deviceKey.charged && !usingOwnKey && (
                <div className="flex shrink-0 flex-wrap items-center gap-2.5 border-b border-warning-500/30 bg-warning-500/[0.08] px-4 py-2 text-[12px] text-warning-700 dark:text-warning-400">
                  <span className="min-w-0 flex-1 font-medium">
                    {tr("设备钱包额度不足。可以充值，或在「AI 设置」中使用自己的账号。")}
                  </span>
                  <button
                    onClick={() => openRechargeAndWatch(deviceKey.recharge_url)}
                    className="inline-flex h-7 shrink-0 items-center rounded-lg bg-accent px-3 text-[12px] font-semibold text-white hover:bg-accent-600 shadow-sm transition-colors"
                  >
                    {tr("一键充值")}
                  </button>
                </div>
              )}
              <div className="min-h-0 flex-1">
                <UWorkspace
                  visible={tab === "workbench"}
                  onToast={flash}
                  pendingChatPrompt={pendingChatPrompt}
                  onConsumedChat={() => setPendingChatPrompt(null)}
                  onInstallClaude={startInstallAll}
                  onRecharge={() => openRechargeAndWatch(deviceKey?.recharge_url)}
                  paneMode="chat"
                />
              </div>
            </div>
          </PanelBoundary>
        </main>

        {/* 所有 TUI 应用：访问过的常驻渲染，display 由 tab 控制（PTY 保活） */}
        {TUI_APPS.filter((a) => mountedTui.has(a.id)).map((a) => (
          <main
            key={a.id}
            className={cn("flex-1 min-w-0 min-h-0", short ? "p-1.5" : "p-3")}
            style={{ display: tab === a.id ? undefined : "none" }}
          >
            {/* 每个 TUI 应用一个边界：Hermes 的终端炸了不该带走 Claude 的那个 */}
            <PanelBoundary name={`tui:${a.id}`}>
              <Suspense fallback={<PageFallback />}>
                <ToolAppView
                  app={a}
                  active={tab === a.id}
                  deviceKey={deviceKey}
                  dshTool={dshTool}
                  onOpenDshDesktop={openDshDesktop}
                  onToast={flash}
                  onGoManage={() => setTab("manage")}
                  onFeedback={() => setTab("feedback")}
                  onManageProviders={(editId, tool) => setProviderMgr({ editId, tool })}
                  onRefreshDriver={refresh}
                />
              </Suspense>
            </PanelBoundary>
          </main>
        ))}

        {/* 终端页：访问过即常驻渲染，display 由 tab 控制（PTY 保活，切走不杀终端） */}
        {termMounted && (
          <main
            className={cn("flex-1 min-w-0 min-h-0", short ? "p-1.5" : "p-3")}
            style={{ display: tab === "terminal" ? undefined : "none" }}
          >
            <PanelBoundary name="terminal">
              <Suspense fallback={<PageFallback />}>
                <TerminalPage
                  active={tab === "terminal"}
                  pendingCmd={pendingCmd}
                  onConsumedCmd={() => setPendingCmd(null)}
                  pendingRestores={pendingTermRestores}
                  onRestoreFailed={(failed) => {
                    setRecoveringTermSnapshot(false);
                    setPendingTermRestores(null);
                    setFailedTermRestores(failed);
                    flash(tr("有 {n} 个终端重开失败，快照已保留，可重试", { n: failed.length }));
                  }}
                  onConsumedRestores={() => {
                    setPendingTermRestores(null);
                    setFailedTermRestores(null);
                    setRecoveringTermSnapshot(false);
                    setTermSnapshot(null);
                    void invoke("term_snapshot_consume").catch(() => {});
                  }}
                />
              </Suspense>
            </PanelBoundary>
          </main>
        )}

        {/* 非 TUI 页面（manage/codex/myai/setup）：条件渲染，无 PTY 不需保活 */}
        {tab !== "terminal" && tab !== "workbench" && !isTuiAppId(tab) && (() => {
          const setupWizardFullHeight = tab === "setup" && !!wizard;
          return (
        <main className={cn(
          "flex-1 min-w-0",
          selfHeightTab || setupWizardFullHeight ? "min-h-0 flex flex-col overflow-hidden" : "overflow-y-auto",
          selfHeightTab ? (short ? "p-1.5" : "p-3") : setupWizardFullHeight ? (short ? "px-4 py-3" : "px-6 py-4") : (short ? "px-4 py-3" : "px-6 py-6"),
        )}>
          {/* 主体宽度 max-w-4xl(896px) → max-w-5xl(1024px)（测试报告 #012：「大块留白」）。
              1920 宽屏上 896px 的正文两侧各空 400 多像素，而侧栏才 208px ——
              客户看到的就是「导航占一条、内容挤中间、其余全是空」。
              不敢一步放到 6xl：这些页面的卡片是按窄栏排的，太宽会让每行字长到读不下去。
              例外：AI 设置页（manage）供应商卡改按 minmax(280px) 自适应列数，需要更宽的外壳
              才能在宽屏下排够三列，所以单独放宽到 max-w-6xl（见方案文档第⑦步）。 */}
          <div className={
            selfHeightTab
              ? "flex-1 min-h-0 min-w-0 w-full flex flex-col"
              : setupWizardFullHeight
                ? "max-w-5xl w-full mx-auto flex-1 min-h-0 flex flex-col gap-3"
                : tab === "manage"
                  ? "max-w-6xl mx-auto space-y-6"
                  : "max-w-5xl mx-auto space-y-6"
          }>
            <PanelBoundary name="statusline" variant="chrome">
            <StatusLine
              setupState={
                tab === "localllm" || tab === "feedback" || tab === "xiapan" || tab === "skills" ||
                (setupState?.next_step === "recharge" && (tab === "toolhub" || !deviceKey?.balance || deviceKey.charged || usingOwnKey))
                  ? null
                  : tab === "myai" || tab === "toolhub"
                    ? setupState?.next_step === "recharge" || setupState?.clawx_needs_xiapan
                      ? setupState
                      : null
                    : setupState
              }
              usingOwnKey={usingOwnKey}
              openedDir={env?.opened_dir ?? null}
              onAction={onStatusAction}
              onConnectClawx={() => {
                setClawxDismissed(true); // 点了就收起横幅；applyXiapan 会自探把 ClawX 一起接上
                void applyXiapan();
              }}
              onDismissClawx={() => setClawxDismissed(true)}
              clawxDismissed={clawxDismissed}
            />
            </PanelBoundary>

            {/* 普通页共用这一条 else-chain。边界带 key={tab}：每个页各拿一个干净边界，
                某页崩了切走再回来自动重置，不用重启整个 U-King。 */}
            <PanelBoundary key={tab} name={tab}>
            <Suspense fallback={<PageFallback />}>
            {tab === "create" ? (
              <Create
                deviceKey={deviceKey}
                onToast={flash}
                onRecharge={() => openRechargeAndWatch(deviceKey?.recharge_url)}
                initialSub={createInitialSub}
                onSelect={setCreateInitialSub}
                skills={
                  <div className="space-y-6">
                    <SkillPack deviceKey={deviceKey} onToast={flash} onRecharge={() => openRechargeAndWatch(deviceKey?.recharge_url)} />
                    <div className="border-t border-white/[0.06]" />
                    <Tutorial onGoMyAI={() => setTab("toolhub")} />
                  </div>
                }
              />
            ) : tab === "manage" ? (
              <Manager
                onGoCodex={tools.some(tool => tool.id === "codex-app" && tool.installed) ? () => setTab("codex") : undefined}
                onGoPage={(tb) => setTab(tb as TabId)}
                onDeviceKeyChange={setDeviceKey}
                onRecharge={(url) => openRechargeAndWatch(url)}
                onAskAI={(prompt) => { setPendingChatPrompt({ prompt, engine: "uking", passportId: "ai-settings-repair" }); setTab("workbench"); }}
                theme={theme}
                onToggleTheme={() => setTheme((m) => (m === "dark" ? "light" : "dark"))}
                onRecheckUpdate={recheck}
                checkingUpdate={checking}
                tools={tools}
                // 「我的 AI」首页免费模型导流卡跳过来时指定打开「免费算力」分区，其余入口
                // 仍走默认 "tools"（manageInitialTab 初值不变）。
                initialSettingsTab={manageInitialTab}
                // 2026-10-03 收敛 2c：钱包只认全局这一份（App 的 deviceKey）——在「账号 · 充值」里充值、
                // 刷新后页顶余额跟着动；Manager 自己取到的值仍经上面的 onDeviceKeyChange 推回来，不变。
                deviceKey={deviceKey}
                // 「账号 · 充值」子 tab 的内容 = 原侧栏「虾盘云 · 充值」页（Guide，下面 tab === "xiapan" 那支
                // 原样保留）。用 render prop 注入，免得把 Guide 依赖的一串回调穿进 Manager。
                renderAccount={(goSubtab) => (
                  <Suspense fallback={<PageFallback />}>
                    <Guide
                      deviceKey={deviceKey}
                      onToast={flash}
                      onRecharge={() => openRechargeAndWatch(deviceKey?.recharge_url)}
                      onRefreshBalance={() => refreshDeviceKey(false)}
                      onDeviceKeyChange={setDeviceKey}
                      onApplyXiapan={applyXiapan}
                      // 「我有自己的 API Key」本来是 setTab("manage")（跳去设置页）；现在本来就在设置页里，
                      // 直接切到「供应商库」子 tab（粘 Key 的地方）。
                      onUseOwnKey={() => goSubtab("providers")}
                    />
                  </Suspense>
                )}
              />
            ) : tab === "airuntime" ? (
              <AiRuntime
                onToast={flash}
                onGoSetup={() => setTab("setup")}
                onGoSkillPack={() => setTab("skillpack")}
                onAskAI={(prompt) => { setPendingChatPrompt({ prompt, engine: "uking", passportId: "airuntime-doctor" }); setTab("workbench"); }}
              />
            ) : tab === "localllm" ? (
              <LocalLLM onToast={flash} />
            ) : tab === "feedback" ? (
              <Feedback version={APP_VERSION} onToast={flash} />
            ) : tab === "xiapan" ? (
              <Guide
                deviceKey={deviceKey}
                onToast={flash}
                onRecharge={() => openRechargeAndWatch(deviceKey?.recharge_url)}
                onRefreshBalance={() => refreshDeviceKey(false)}
                onDeviceKeyChange={setDeviceKey}
                onApplyXiapan={applyXiapan}
                onUseOwnKey={() => setTab("manage")}
              />
            ) : tab === "codex" ? (
              <CodexZone
                tools={tools}
                driver={driver}
                onOpen={openTool}
                onLaunch={launchTool}
                onGoManage={() => setTab("manage")}
                onToast={flash}
              />
            ) : tab === "toolhub" ? (
              <>
                {clawxLaunchFailed && clawxRepair && (
                  <section className="mb-4 flex items-center justify-between gap-3 rounded-card border border-warning-500/40 bg-warning-500/[0.10] px-4 py-3">
                    <div className="flex items-center gap-2 text-[13px] text-warning-700 dark:text-warning-400">
                      <ToolIcon tool="clawx" size={22} active />
                      <span>{tr("ClawX 没能打开。重装一次通常就能修好（会话和模型配置都还在）")}</span>
                    </div>
                    {clawxRepair}
                  </section>
                )}
                <ToolHub
                  dshBusy={!!dshProgress}
                  detecting={detectingTools}
                  historyButton={<SessionJump onEnter={() => setTab("workbench")} />}
                  cloudStart={<CloudStart home={env?.home_dir} wallet={deviceKey}
                    lesson={<CliLesson tools={tools} detecting={detectingTools} open={lessonOpen}
                      choice={lessonTool} setChoice={setLessonTool}
                      describe={tool => {
                        const label = configurationLabelFor(tool, driver);
                        const source = label ? tr(label) : tool.config_target && driver?.active?.[tool.config_target] === "xiapan" ? tr("虾盘云") : null;
                        return [source, currentModelFor(tool, driver)].filter(Boolean).join(" · ");
                      }}
                      setOpen={setLessonOpen} attempt={lessonAttempt} setAttempt={setLessonAttempt}
                      install={() => beginSetup(true)} manage={() => setTab("manage")} onUseFolder={launchTool} />}
                    onEnter={() => setTab("workbench")}
                    onCodex={() => {
                      setWizard(w => ({ runId: (w?.runId ?? 0) + 1, preselect: "codex-astra" }));
                      setTab("setup");
                    }}
                    onCreate={page => { setCreateInitialSub(page); setTab("create"); }}
                    onSupport={() => setTab("feedback")}
                    onWallet={() => { setManageInitialTab("account"); setTab("manage"); }}
                    onRecharge={() => void openRechargeAndWatch(deviceKey?.recharge_url)}
                    onRefresh={() => void refreshDeviceKey()}
                  />}
                  resume={<ResumeSession onEnter={() => setTab("workbench")} />}
                  tools={tools}
                  driver={driver}
                  deviceKey={deviceKey}
                  onLaunch={launchTool}
                  onOpen={openTool}
                  onInstallSelection={(ids) => {
                    setWizard((w) => ({ runId: (w?.runId ?? 0) + 1, preselect: ids }));
                    setTab("setup");
                  }}
                  onUninstall={uninstallTool}
                  onGoManage={() => setTab("manage")}
                  onManageProviders={(editId, tool) => setProviderMgr({ editId, tool })}
                  onRefreshTools={refresh}
                  onToast={flash}
                  onRecharge={() => openRechargeAndWatch(deviceKey?.recharge_url)}
                  onAskAiToFix={(prompt) => {
                    setPendingChatPrompt({ prompt, engine: "uking", passportId: "toolhub-repair" });
                    setTab("workbench");
                  }}
                  onGoSetup={startInstallAll}
                  onGoDoctor={() => setTab("myai")}
                  onGoChat={() => setTab("workbench")}
                  termSnapshot={termSnapshot}
                  recoveringTermSnapshot={recoveringTermSnapshot}
                  failedTermRestoreCount={failedTermRestores?.length ?? 0}
                  onRestoreTermSnapshot={() => {
                    if (!termSnapshot) return;
                    setRecoveringTermSnapshot(true);
                    setPendingTermRestores(() => failedTermRestores?.length
                      ? failedTermRestores.map((session) => ({ ...session }))
                      : termSnapshot.sessions.map((session, restoreKey) => ({ ...session, restoreKey })));
                    setTab("terminal");
                  }}
                  onDismissTermSnapshot={() => {
                    void invoke("term_snapshot_consume").catch(() => {});
                    setPendingTermRestores(null);
                    setFailedTermRestores(null);
                    setTermSnapshot(null);
                  }}
                />
              </>
            ) : tab === "myai" ? (
              <div className="space-y-4">
                <button data-testid="myai-back-to-hub" onClick={() => setTab("toolhub")}
                  className="text-[12.5px] text-accent hover:text-accent-600">
                  {tr("← 返回我的 AI")}
                </button>
                <DoctorCard collapsedByDefault onRecharge={() => openRechargeAndWatch(deviceKey?.recharge_url)} onSelfUpdate={doSelfUpdate} />
                {clawxRepair && <div className="flex items-center gap-2 text-sm text-ink-2">
                  <ToolIcon tool="clawx" size={18} active /> ClawX {clawxRepair}
                </div>}
                <button onClick={() => setTab("manage")} className="flex items-center gap-2 text-[13px] text-accent hover:text-accent-600">
                  <Cpu size={15} />{tr("AI 设置")} · {tr("换模型 · 余额 · 用自己的 Key")}
                </button>
              </div>
            ) : (
              <>
                <DriverBar driver={driver} deviceKey={deviceKey} onStart={startWizard} onInstallAll={startInstallAll} onRecharge={() => openRechargeAndWatch(deviceKey?.recharge_url)} />
                {wizard && (
                  <Wizard
                    key={wizard.runId}
                    preselect={wizard.preselect}
                    lesson={wizard.lesson}
                    targetsForTool={(id) => toolTargets(tools.find((tool) => tool.id === id) ?? { id })}
                    onFinished={refresh}
                    onHandoffToAssistant={(prompt) => {
                      setPendingChatPrompt({ prompt, engine: "uking", passportId: "wizard-handoff" });
                      setTab("workbench");
                    }}
                    onGoToolhub={() => setTab("toolhub")}
                    startClaudeChat={<StartClaudeChat fromSetup onEnter={() => setTab("workbench")} />}
                    onRecharge={(url) => openRechargeAndWatch(url ?? deviceKey?.recharge_url)}
                  />
                )}
                {!wizard && (
                  <ToolMarket tools={tools} onOpen={openTool} onLaunch={launchTool} clawxRepair={clawxRepair} />
                )}
              </>
            )}
            </Suspense>
            </PanelBoundary>
          </div>
        </main>
          );
        })()}
      </div>
      </CreatorRoute.Provider>
      </WorkbenchProvider>

      {providerMgr && (
        <ProviderManager
          editId={providerMgr.editId}
          addingTo={providerMgr.tool}
          onToast={flash}
          onClose={() => setProviderMgr(null)}
          onChanged={refresh}
        />
      )}

      {/* ClawX 首次启动：允许访问网络 引导浮层 */}
      {launchFolder && <LaunchFolderDialog tool={launchFolder.tool}
        onPick={(path) => { launchFolder.resolve(path); setLaunchFolder(null); }}
        onCancel={() => { launchFolder.resolve(null); setLaunchFolder(null); }} />}
      {clawxNetHint && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-sm animate-fade-in">
          <div className="w-[440px] max-w-[92vw] rounded-card border border-accent/30 bg-bg-2 shadow-card overflow-hidden">
            <div className="flex items-center gap-2.5 px-5 pt-5">
              <div className="flex h-9 w-9 items-center justify-center rounded-full bg-accent/15">
                <ShieldCheck size={18} className="text-accent" />
              </div>
              <h3 className="text-[15px] font-semibold text-ink-0">{tr("马上打开 ClawX · 请放行网络")}</h3>
            </div>
            <div className="px-5 py-4 space-y-3">
              <p className="text-[13px] leading-relaxed text-ink-2">
                {tr("ClawX 第一次打开时，Windows 可能弹出一个")}
                <span className="text-ink-0 font-medium">{tr("「Windows 安全中心警报 / 是否允许访问」")}</span>
                {tr("的窗口。")}
              </p>
              <div className="rounded-lg border border-accent/25 bg-accent/[0.07] px-4 py-3">
                <p className="text-[13px] leading-relaxed text-ink-1">
                  {tr("请一定点")}
                  <span className="mx-1 inline-flex items-center rounded bg-accent px-2 py-0.5 text-[12px] font-semibold text-white">
                    {tr("允许访问")}
                  </span>
                  {tr("，并把「专用网络 / 公用网络」都勾上。")}
                </p>
                <p className="mt-1.5 text-[12px] text-ink-3">
                  {tr("如果点了「取消」，ClawX 连不上 AI，会一直转圈或报错。")}
                </p>
              </div>
              <p className="text-[11.5px] text-ink-4">
                {tr("（U-King 已尽量帮你提前放行，这条提示只出现一次。）")}
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 px-5 pb-5">
              <button
                onClick={() => setClawxNetHint(null)}
                className="px-3.5 h-9 rounded-lg border border-white/[0.10] text-[13px] text-ink-3 hover:text-ink-1"
              >
                {tr("取消")}
              </button>
              <button
                onClick={() => clawxNetHint()}
                className="inline-flex items-center gap-1.5 px-4 h-9 rounded-lg bg-accent text-white text-[13px] font-semibold hover:bg-accent-600"
              >
                {tr("知道了，打开 ClawX")}
              </button>
            </div>
          </div>
        </div>
      )}

      {(dshProgress || dshError) && (
        <div role={dshError ? "alert" : "status"} data-testid="dsh-desktop-status"
          className="fixed bottom-5 right-5 z-[56] w-[390px] max-w-[92vw] rounded-xl border border-white/[0.12] bg-bg-3 px-4 py-3 shadow-card">
          <div className="flex items-center gap-2 text-[13px] font-medium text-ink-1">
            <Download size={15} className={dshError ? "text-warn-400" : "text-accent animate-pulse"} />
            {tr("DSH 官方桌面版")}
          </div>
          <div className="mt-1.5 text-[12px] break-words text-ink-2">{dshProgress || dshError}</div>
          {dshError && (
            <div className="mt-3 flex gap-4 text-[12px]">
              {dshTool?.launch_app === "dsh-desktop" && <button className="text-accent-400" onClick={openDshDesktop}>{tr("重试")}</button>}
              <button onClick={() => openUrl("https://www.deepseek.com/zh/download/").catch(() => setDshError(tr("打开链接失败")))}>{tr("去 DeepSeek 官网下载")}</button>
              <button className="ml-auto text-ink-3" onClick={() => setDshError("")}>{tr("关闭")}</button>
            </div>
          )}
        </div>
      )}

      {/* ClawX 下载/安装进度条（常驻，比 toast 显眼，390MB 大包不让人以为卡死） */}
      {clawxProgress && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[55] w-[360px] max-w-[92vw] animate-fade-in">
          <div className="rounded-xl border border-accent/30 bg-bg-3/95 backdrop-blur px-4 py-3 shadow-card">
            <div className="flex items-center gap-2 text-[12.5px] text-ink-1">
              <Download size={14} className="text-accent shrink-0 animate-pulse" />
              <span className="truncate">{tr(clawxProgress)}</span>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
              <div
                className="h-full rounded-full bg-accent transition-all duration-500"
                style={{ width: `${clawxPct(clawxProgress)}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 animate-fade-in">
          <div className="flex items-center gap-2 rounded-full border border-white/[0.10] bg-bg-3/95 backdrop-blur px-4 py-2 text-[13px] text-ink-1 shadow-card">
            <Sparkles size={14} className="text-accent" />
            {toast}
          </div>
        </div>
      )}

      {/* 「一键配好全部 AI」动手前的知情与否决 —— 改谁、从什么改成什么、能不改。 */}
      {applyScope && (
        <ApplyScopeDialog
          driver={driver}
          onCancel={() => setApplyScope(false)}
          onConfirm={(targets) => void doApplyXiapan(targets)}
        />
      )}
    </div>
  );
}

/** 从 ClawX 进度文案里估算进度条百分比（解析「约 N%」，否则按阶段给估值）。 */
function clawxPct(msg: string): number {
  const m = msg.match(/约\s*(\d+)\s*%/);
  if (m) return Math.min(99, Math.max(3, parseInt(m[1], 10)));
  if (msg.includes("放行") || msg.includes("接入")) return 98;
  if (msg.includes("安装")) return 95;
  if (msg.includes("下载完成")) return 90;
  return 5; // 开始下载
}

/* ---------------- 状态行（合并三横幅，最多显示一条）---------------- */

type SetupState = { clawx_needs_xiapan: boolean; next_step: string; hint: string };

function StatusLine({
  setupState,
  usingOwnKey,
  openedDir,
  onAction,
  onConnectClawx,
  onDismissClawx,
  clawxDismissed,
}: {
  setupState: SetupState | null;
  /** 用户在用自己的 Key → 不弹「去配驱动 / 接入虾盘云」这类推虾盘云的引导条（铁律：不抢用户 Key）。 */
  usingOwnKey?: boolean;
  openedDir: string | null;
  onAction: () => void;
  onConnectClawx: () => void;
  onDismissClawx: () => void;
  clawxDismissed: boolean;
}) {
  const { t } = useI18n();
  // 用户在用自己的 Key 时，不弹「去配驱动」引导 —— 那步会把他们推去接虾盘云（覆盖自备 Key）。
  // 充值提醒仍保留：只有真配了虾盘云却没充值才会到 recharge 态，不误伤自备 Key 用户。
  const guiding =
    setupState &&
    setupState.next_step !== "done" &&
    setupState.next_step !== "none" &&
    !(usingOwnKey && setupState.next_step === "config_driver");
  if (guiding) {
    const urgent = setupState!.next_step === "config_driver";
    // 充值是「开始使用前最后一步」—— 用红色预警，不再像普通装机提示那样低调。
    const recharge = setupState!.next_step === "recharge";
    const actionLabel =
      setupState!.next_step === "install_tool" ? t("一键安装") : setupState!.next_step === "config_driver" ? t("一键接通") : t("立即充值");
    return (
      <div
        className={cn(
          "flex items-center gap-3 rounded-card border px-4 py-2.5 text-[13px] animate-fade-in",
          recharge ? "border-red-400/30 bg-red-500/[0.10]" : "border-white/[0.06] bg-bg-2",
        )}
      >
        <span className={cn("dot", recharge || urgent ? "dot-warn" : "dot-on")} />
        <span className={cn("flex-1", recharge ? "text-ink-0" : "text-ink-1")}>{setupState!.hint}</span>
        <button
          onClick={onAction}
          className={cn(
            "px-3 h-7 rounded-md text-white text-[12px] font-medium shrink-0",
            recharge ? "bg-red-500 hover:bg-red-600" : "bg-accent hover:bg-accent-600",
          )}
        >
          {actionLabel}
        </button>
      </div>
    );
  }

  // ClawX 已装但没接虾盘云 —— 非侵入提示，引导用户「自己点」接入，绝不后台静默写。
  // 排在装机引导之后（那个更紧急：没配驱动 claude 直接连不上）；用户点「不用了」即本次隐藏。
  if (setupState?.clawx_needs_xiapan && !clawxDismissed && !usingOwnKey) {
    return (
      <div className="flex items-center gap-3 rounded-card border border-white/[0.06] bg-bg-2 px-4 py-2.5 text-[13px] animate-fade-in">
        <span className="dot dot-on" />
        <span className="flex-1 text-ink-1">
          {t("检测到已装")} <b className="text-ink-0">ClawX</b>{t("，还没接入虾盘云驱动 —— 接入后国内直连、用内置 Key，无需自己填")}
        </span>
        <button
          onClick={onConnectClawx}
          className="px-3 h-7 rounded-md bg-accent text-white text-[12px] font-medium hover:bg-accent-600 shrink-0"
        >
          {t("接入虾盘云")}
        </button>
        <button onClick={onDismissClawx} className="text-ink-4 hover:text-ink-2 text-[11px] shrink-0">
          {t("不用了")}
        </button>
      </div>
    );
  }

  if (openedDir) {
    return (
      <div className="flex items-center gap-3 rounded-card border border-white/[0.06] bg-bg-2 px-4 py-2.5 text-[13px] animate-fade-in">
        <FolderTree size={15} className="shrink-0 text-ink-3" />
        <span className="flex-1 text-ink-2">
          {t("从右键菜单打开：")}<span className="font-mono text-ink-1">{openedDir}</span>
        </span>
      </div>
    );
  }

  return null;
}

/* ---------------- 自定义标题栏 ---------------- */

function TitleBar({ onHide }: { onHide: () => void }) {
  const { t } = useI18n();
  return (
    <header
      data-tauri-drag-region
      className="h-9 shrink-0 flex items-center justify-end px-3 border-b border-white/[0.06] bg-bg-0"
    >
      <button
        onClick={onHide}
        title={t("隐藏到右下角托盘")}
        className="pointer-events-auto inline-flex items-center gap-1.5 px-2.5 h-6 rounded text-ink-3 text-[11px] hover:bg-white/[0.04] hover:text-ink-1 transition-colors"
      >
        <PanelTopClose size={13} />
        {t("缩到托盘")}
      </button>
    </header>
  );
}

/* ---------------- AI 装机 + 驱动状态条 ---------------- */

function DriverBar({
  driver,
  deviceKey,
  onStart,
  onInstallAll,
  onRecharge,
}: {
  driver: DriverStatus | null;
  deviceKey: DeviceKey | null;
  onStart: () => void;
  onInstallAll: () => void;
  onRecharge: () => void;
}) {
  const { t } = useI18n();
  const driverLabel = (() => {
    const b = driver?.claude_base ?? "";
    if (b.includes("u-claw.org")) return t("虾盘云（内置）");
    if (b.includes("deepseek")) return "DeepSeek";
    if (b.includes("bigmodel")) return t("智谱 GLM");
    if (b.includes("moonshot")) return "Kimi";
    if (b) return b.replace(/^https?:\/\//, "");
    return null;
  })();
  // 判据在后端（device.rs，带实测依据：客户实际被挡那次预扣要 ¥0.358）。
  // 这里原来是一个裸的 `cny < 0.5`，Manager.tsx 里还有一份一模一样的 —— 改门槛会漂两份。
  const lowBalance = !!deviceKey?.low_balance;

  return (
    <section className="shrink-0 flex flex-wrap items-center gap-4 rounded-card border border-white/[0.10] bg-bg-2 px-5 py-4 shadow-card animate-fade-in">
      <span className="grid place-items-center w-10 h-10 rounded-lg bg-accent text-white shrink-0">
        <Wand2 size={18} />
      </span>
      <div className="flex-1 min-w-[220px]">
        <h2 className="text-[15px] font-semibold text-ink-0">{t("安装与配置")}</h2>
        <p className="text-[12px] text-ink-3 mt-1">
          {t("推荐安装只检查 Claude Code 和必要环境。可以使用已有账号，或选择模型服务。")}
        </p>
        {/* 装不上的兜底入口：放在装机向导顶部（客户反复装、装失败都在这页），点开通用手动安装
            与排错教程（清代理 / 装 Node / 换源 / 放开脚本策略 + 各工具逐条命令）。 */}
        <button
          onClick={() => invoke("open_install_help").catch(() => {})}
          className="inline-flex items-center gap-1 mt-2 text-[12px] text-accent hover:text-accent-400 transition-colors"
        >
          <LifeBuoy size={12} />
          {t("某个工具装不上？看教程")}
        </button>
      </div>
      <div className="flex items-center gap-3">
        <div className="text-right text-[11px] leading-tight">
          <div className="flex items-center gap-1.5 justify-end text-ink-2">
            <Cpu size={11} className="text-accent" />
            {t("当前驱动")}
          </div>
          <div className="font-mono text-[11px] mt-0.5">
            {driverLabel ? (
              <span className="text-success-400">{driverLabel}{driver?.claude_model ? ` · ${driver.claude_model}` : ""}</span>
            ) : (
              <span className="text-ink-4">{t("官方默认 / 未配置")}</span>
            )}
          </div>
          <div className="font-mono text-[10px] mt-0.5">
            {deviceKey ? (
              !deviceKey.balance ? (
                <span className="text-ink-3">{t("余额暂不可用")}</span>
              ) : lowBalance ? (
                <span className="text-red-300">{t("可能不足一次请求")}</span>
              ) : deviceKey.charged ? (
                <span className="text-accent">{t("虾盘云已开通")}</span>
              ) : (
                <span className="text-ink-3">{t("设备钱包额度不足")}</span>
              )
            ) : (
              <span className="text-ink-4">{t("内置 Key 检测中…")}</span>
            )}
          </div>
        </div>
        {/* 充值按钮恒显示，不绑 deviceKey —— 它一旦慢/失败也不能挡住充值（虾盘云核心便捷点）。
            有 deviceKey 用带 key 的 URL；没有就退通用充值页（openRecharge 内部兜底）。 */}
        <button
          onClick={onRecharge}
          className="inline-flex items-center gap-1.5 px-3.5 h-10 rounded-lg border border-white/[0.10] text-accent text-[12px] font-medium hover:bg-white/[0.04] transition-colors"
          title={t("充值开通虾盘云")}
        >
          {t("充值")}
        </button>
        <button
          onClick={onInstallAll}
          className="inline-flex items-center gap-2 px-5 h-10 rounded-lg bg-accent text-white text-[13px] font-semibold hover:bg-accent-600 transition-shadow"
        >
          <Download size={14} />
          {t("安装 Claude Code 和必要环境")}
        </button>
        <button
          onClick={onStart}
          className="inline-flex items-center gap-1.5 px-3.5 h-10 rounded-lg border border-white/[0.08] text-ink-3 text-[12px] font-medium hover:text-ink-1 hover:bg-white/[0.04] transition-colors"
        >
          <Sparkles size={13} />
          {t("高级：逐个选装")}
        </button>
      </div>
    </section>
  );
}

/* ---------------- 我的 AI（日常态：打开已装工具）---------------- */

/** 工具 → apply_provider target（决定切驱动写哪个工具的底层配置）。
 *
 *  🔴 **真相源是后端 `tools.rs::TOOL_SPECS.config_target`**，经 `list_tools` →
 *  `ToolInfo.config_target` 原样下发：有值就是 `[它]`，`null` 就是「不接驱动切换」→ `[]`。
 *  前端不再自己维护一张 id→target 的对照表——原来这里手写了 4 个工具，后端其实有 9 个 target
 *  能写（claude/codex/clawx/hermes/dsh/pi/opencode/qwen/crush），dsh/pi/opencode 的换模型入口
 *  因此一直缺（宪法第 8 条：同一事实只认一处）。
 *
 *  下面的 switch 只是**兜底**：后端太老、`list_tools` 没给 `config_target` 字段（`undefined`）时
 *  才走，内容是旧版手写表原样保留。新增工具**不要**往这里加，改 `TOOL_SPECS` 即可。
 *
 *  入参是 `ToolInfo`（不是 id）——光有 id 拿不到后端下发的 `config_target`。
 *  导出给 `toolhub/ToolHub.tsx`：「换模型」下拉要用同一份映射去查
 *  `list_providers`/`apply_provider` 的 target，不能各写一份漂移。 */
export function toolTargets(t: Pick<ToolInfo, "id" | "config_target">): string[] {
  if (t.config_target !== undefined) return t.config_target ? [t.config_target] : [];
  switch (t.id) {
    case "claude-code":
      return ["claude"];
    case "codex":
    case "codex-app": // Codex 桌面版与 CLI 共用 ~/.codex/config.toml
      return ["codex"];
    case "openclaw":
    case "clawx": // OpenClaw 的 target 字符串是 "clawx"
      return ["clawx"];
    case "hermes":
    case "pi":
    case "dsh":
      return [t.id];
    default:
      return [];
  }
}

// Keep the first row focused. Pi, Hermes and DSH remain under more tools.
export const RECOMMENDED_TOOLS: readonly string[] = ["claude-code", "codex", "antigravity-cli"];
const RETIRED_INSTALLS = new Set(["workbuddy", "codex-app", "clawx", "openclaw"]);

export const DAILY_APPS = new Set(["uu-remote"]);

/**
 * 工具 id → 后端 `discover_tools` 用的探测名（`ToolDiscovery.name`）。
 *
 * 前端 `t.id` 跟后端探测名有两处不一样（claude-code→claude，codex-cli→codex），
 * 其余 id 同名。 */
export function discoveryNameFor(id: string): string {
  return id === "claude-code" ? "claude" : id === "codex-cli" ? "codex" : id;
}

/** `DriverStatus` 里自带 *_model 字段的工具 → 读哪个字段。
 *  `covered: false` = `DriverStatus` 里压根没有这个工具的模型字段（pi / opencode…），
 *  是「读不到」，**不是**「没配」——调用方必须分得开这两件事，见 `modelReadbackState`。 */
function driverModelOf(
  t: Pick<ToolInfo, "id">,
  driver: DriverStatus | null,
): { covered: boolean; model: string | null } {
  switch (t.id) {
    case "claude-code":
    case "claude":
      return { covered: true, model: driver?.claude_model ?? null };
    case "codex":
    case "codex-cli":
    case "codex-app": // Codex 桌面版与 CLI 共用 ~/.codex/config.toml
      return { covered: true, model: driver?.codex_model ?? null };
    case "hermes":
      return { covered: true, model: driver?.hermes_model ?? null };
    case "dsh":
      return { covered: true, model: driver?.dsh_model ?? null };
    case "clawx":
      return { covered: true, model: driver?.clawx_model ?? null };
    default:
      return { covered: false, model: null };
  }
}

/** 这个工具的当前模型要不要靠 `runtime.provider.effective` 回读——有配置目标、但
 *  `DriverStatus` 又没有它的 *_model 字段（目前是 pi / opencode；qwen / crush 的目录条目 2026-10-04 已下架）。
 *  `ToolHub` 只为这批工具去拉回读，其余工具一次都不多调。 */
export function needsEffectiveReadback(t: ToolInfo): boolean {
  return !!t.config_target && !driverModelOf(t, null).covered;
}

/** 工具当前配的模型。来源按可信度排：① `DriverStatus` 自带的 *_model（按工具 id 挑）；
 *  ② `effective`——`runtime.provider.effective` 回读该工具**自己的**配置文件得到的结论
 *  （按 `ToolInfo.config_target` 索引，只有 `readable` 为真才采信）。
 *  **不猜**：两处都拿不到就返回 null，显示一个错的模型名比不显示更坏
 *  （客户会照着它去排查一个不存在的配置）。
 *  `effective` 不传 = 只看 `DriverStatus`。 */
export function configurationLabelFor(t: Pick<ToolInfo, "config_target">, driver: DriverStatus | null): string | null {
  const target = t.config_target;
  if (!target) return null;
  if (driver?.active?.[target] === "official") return "官方登录";
  if (target === "claude" && driver?.claude_own_key) return "自备 Key / 官方登录";
  if (target === "codex" && driver?.codex_own_key) return "自备 Key / 官方登录";
  return null;
}

export function currentModelFor(
  t: ToolInfo,
  driver: DriverStatus | null,
  effective?: Record<string, EffectiveConfig>,
): string | null {
  const fromDriver = driverModelOf(t, driver).model;
  if (fromDriver) return fromDriver;
  const e = t.config_target ? effective?.[t.config_target] : undefined;
  return e?.readable && e.model ? e.model : null;
}

/** 「当前模型为空」到底是**没配**还是**读不到**：
 *  · `readable` —— 读得到（`DriverStatus` 自带字段，或回读已返回且 `readable`），模型为空 = 真没配；
 *  · `pending`  —— 该回读、但结果还没回来（别先喊「还没配模型」，会闪一下假警告）；
 *  · `unreadable` —— 读不了（没有 target / 回读说 `readable:false` / 回读没覆盖这个 target）。
 *  🔴 `unreadable` 绝不能渲染成「还没配模型」——那是把「没查」说成「没配」。 */
export type ModelReadback = "readable" | "pending" | "unreadable";
export function modelReadbackState(
  t: ToolInfo,
  effective?: Record<string, EffectiveConfig>,
): ModelReadback {
  if (driverModelOf(t, null).covered) return "readable";
  if (!t.config_target) return "unreadable";
  const e = effective?.[t.config_target];
  if (!e) return "pending";
  return e.readable ? "readable" : "unreadable";
}

/** 支持「一键卸载」的工具 id —— 镜像后端 cleanup::uninstall_ai_tool 的 match（改一处同步另一处）。
 *  url 型第三方工具（UU远程）不由我们装，不给卸载入口。
 *  后端 `uninstall_ai_tool` 里 harness-doctor / hermes-app / open365 三个分支只供「装机·体检」
 *  清理老客户机残留，这三个工具已下架，前端不再有入口，所以不在这份名单里。 */
// 「AI 设置」里那四个配置目标 → 「我的 AI」工具 id 的对照表（原 MANAGER_TARGET_TOOL_ID）
// 2026-09-04 随「左装右选 → 合并启动」一起删除：Manager 页不再自己触发装/启动，
// 这张表的唯一消费者（onInstallTool/onLaunchTool 回调）已不存在。
// Manager.tsx::TARGET_TOOL_ID 是同名但独立用途的表（只读安装态判断「未安装」徽章），未受影响。

const UNINSTALLABLE = new Set([
  "claude-code",
  "codex",
  "codex-app",
  "clawx",
  "hermes",
  "dsh",
  "openclaw",
  // "cline" 已下架：不再展示，但保留卸载入口，存量已装用户仍可清掉。
  "cline",
  "ollama",
]);

/** 是否支持「一键卸载」—— 镜像 `UNINSTALLABLE` 名单，导出函数而不是导出整个 Set，
 *  调用方（`toolhub/ToolHub.tsx` 详情条的卸载按钮）只需要问「这个工具能卸载吗」，
 *  不用知道判断细节；名单只在这一处维护，不在第二个文件里复制一份会漂的名单
 *  （宪法第 8 条）。 */
export function canUninstallTool(tool: Pick<ToolInfo, "id" | "launch_app">): boolean {
  // DSH 卸载动作只会清理 npm 版，不能拿它卸载桌面程序。
  return tool.launch_app !== "dsh-desktop" && UNINSTALLABLE.has(tool.id);
}

/* ---------------- 工具市场 ---------------- */

function ToolMarket({
  tools,
  onOpen,
  clawxRepair,
  onLaunch,
}: {
  tools: ToolInfo[];
  onOpen: (t: ToolInfo) => void;
  clawxRepair: React.ReactNode;
  onLaunch: (t: ToolInfo) => void;
}) {
  const { t: tr } = useI18n();
  return (
    <section className="rounded-card border border-white/[0.06] bg-bg-2/80 backdrop-blur-sm px-5 py-5 shadow-card">
      <header className="flex items-center justify-between mb-4">
        <div>
          <h2 className="text-[15px] font-semibold text-ink-0 flex items-center gap-2">
            <Sparkles size={16} className="text-accent" />
            {tr("AI 工具市场")}
          </h2>
          <p className="text-[12px] text-ink-3 mt-0.5">
            {tr("按需安装，装好点「打开」即可用。")}
          </p>
        </div>
      </header>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {tools.map((t) => (
          <div
            key={t.id}
            className="group flex flex-col rounded-lg border border-white/[0.06] bg-white/[0.02] hover:border-white/[0.10] px-4 py-3.5 transition-colors"
          >
            <div className="flex items-start justify-between gap-2">
              <span className="grid place-items-center w-9 h-9 rounded-md bg-bg-3">
                <ToolIcon tool={t.id} size={22} active={t.installed} />
              </span>
              <StatePill
                tone={t.installed ? "success" : t.action === "install" ? "warning" : "neutral"}
                label={t.installed ? tr("已安装") : t.action === "install" ? tr("可一键安装") : tr("官网指引")}
              />
            </div>
            <div className="mt-2.5 text-[13px] font-medium text-ink-1">{t.name}</div>
            <p className="mt-1 text-[11px] text-ink-3 leading-snug line-clamp-2 min-h-[30px]">{t.summary}</p>
            <div className="mt-3 flex gap-2">
              {t.installed && t.launch_app ? (
                // 已装的 GUI 应用（ClawX / Codex 桌面版）→ 打开应用。
                <>
                  <button
                    onClick={() => onLaunch(t)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 h-8 rounded-md bg-accent text-white text-[12px] font-semibold hover:bg-accent-600"
                  >
                    <Sparkles size={13} /> {tr("打开应用")}
                  </button>
                </>
              ) : t.installed && t.launch_cmd ? (
                <>
                  <button
                    onClick={() => onLaunch(t)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 h-8 rounded-md bg-accent text-white text-[12px] font-semibold hover:bg-accent-600"
                  >
                    <TerminalIcon size={13} /> {tr("打开终端")}
                  </button>
                  <button
                    onClick={() => onOpen(t)}
                    className="inline-flex items-center justify-center px-3 h-8 rounded-md border border-white/[0.10] text-ink-3 text-[11px] hover:bg-white/[0.04]"
                    title={tr("重新安装 / 更新")}
                  >
                    <RefreshCw size={12} />
                  </button>
                </>
              ) : (
                <button
                  onClick={() => onOpen(t)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 h-8 rounded-md border border-white/[0.10] text-ink-1 text-[12px] font-medium hover:bg-white/[0.04]"
                >
                  {t.installed ? tr("已安装（从应用列表打开）") : t.action === "install" ? tr("一键安装") : tr("了解 / 安装")}
                </button>
              )}
              {t.id === "clawx" && clawxRepair}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ---------------- 复用小件 ---------------- */


function StatePill({
  tone,
  label,
}: {
  tone: "success" | "warning" | "neutral";
  label: string;
}) {
  const cls: Record<string, string> = {
    success: "bg-success-500/10 text-success-400 border-success-500/25",
    warning: "bg-accent/15 text-accent border-white/[0.10]",
    neutral: "bg-white/[0.04] text-ink-2 border-white/[0.06]",
  };
  return (
    <span
      className={cn(
        "inline-flex items-center px-2 h-5 rounded text-[10px] font-mono uppercase tracking-wider border whitespace-nowrap",
        cls[tone],
      )}
    >
      {label}
    </span>
  );
}
