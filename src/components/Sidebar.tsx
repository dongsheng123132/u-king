/**
 * 左侧边栏导航 —— 主流商务风（参考 Linear / cc-switch）。
 * 管家功能区（我的 AI / 装机向导 / Codex 专区 / AI 设置）+ 底部 OpenCodex 工作台入口
 * + 终端抽屉开关。「我的 AI」快捷启动 Dock 已删除（2026-09-06，见下方注释）。
 */
import { useState } from "react";
import { ArrowUpCircle, Globe, History, LayoutGrid, MessageSquare, Moon, Palette, PanelLeftClose, PanelLeftOpen, PanelTopClose, RefreshCw, Settings, SlidersHorizontal, Sun, Terminal as TerminalIcon, Wand2 } from "lucide-react";
import { Logo } from "./Logo";
import { cn } from "../lib/cn";
import { useViewport } from "../lib/useViewport";
import { useI18n } from "../i18n";

import type { TuiAppId } from "../opencodex/apps";

// TUI 应用（claude/codex-cli/openclaw/hermes）+ 维护助手 + 终端页 + 管家页面
// 2026-10-19 轻量维护助手批次：chat/termwb 由 maintenance 接替；create/draw/qrmerge/video/
// advanced/usbgenie 产品线入口已摘。这些旧 id **仍留在联合类型里**，好让残留深链/route_tab
// 能编译通过并在 App.tsx 的 LEGACY_TAB_FALLBACK 里安全回退 —— 不再挂载已删页面。
export type TabId =
  | TuiAppId
  | "workbench"
  | "toolhub"
  | "terminal"
  | "setup"
  | "maintenance"
  | "myai"
  | "xiapan"
  | "skills"
  | "codex"
  | "manage"
  | "skillpack"
  | "feedback"
  | "guide"
  | "airuntime"
  | "localllm"
  // ── 旧 id（只作安全回退，无导航项、无渲染分支）──
  | "chat"
  | "termwb"
  | "create"
  | "draw"
  | "music"
  | "qrmerge"
  | "video"
  | "advanced"
  | "usbgenie";

type NavItem = { id: TabId; label: string; sub: string; icon: typeof Wand2 };

/**
 * 侧栏高亮别名：这些 tab 已经**没有自己的侧栏项**（入口撤了或并进别的项），
 * 激活它们时高亮它们所属的那一项——否则深链跳进去后侧栏一个高亮都没有，像迷路。
 * 页面渲染分支一个没删，这里只管「谁亮」。
 *
 * 2026-10-03 收敛方案 §5 第 2 步按子步骤逐条加入，恢复某个入口时把对应行删掉即可。
 */
const NAV_ALIAS: Partial<Record<TabId, TabId>> = {
  // 2026-10-19：chat/termwb/create/draw/qrmerge/video 全部落「维护助手」高亮；
  // advanced/usbgenie 落「我的 AI」。App.tsx 的 LEGACY_TAB_FALLBACK 会先把旧 id 换成
  // 新 id，这里再兜一层（Sidebar 可能被传入未归一的 active）。
  termwb: "workbench",
  chat: "workbench",
  maintenance: "workbench",
  localllm: "manage",
  draw: "create",
  qrmerge: "create",
  video: "create",
  skillpack: "create",
  advanced: "toolhub",
  usbgenie: "toolhub",
  // 2b：「装机 · 体检」(myai) 降为「我的 AI」的子页「体检 · 升级」，装机向导 (setup) 本来就是
  // 「我的 AI」点安装后进的流程页——它们激活时都高亮「我的 AI」(toolhub)。
  myai: "toolhub",
  setup: "toolhub",
  // 2c：「虾盘云 · 充值」(xiapan) 并成「AI 设置 → 账号 · 充值」子 tab——旧页面渲染分支保留
  // （深链仍可达），激活时高亮「AI 设置」。（「Token 水电表」(meter) 那一条 2026-10-04 随水电表删除。）
  xiapan: "manage",
};

// 侧栏展开和折叠时使用相同的入口和顺序。
const CORE: NavItem[] = [
  { id: "workbench", label: "工作台", sub: "对话 · 终端 · 会话", icon: MessageSquare },
  { id: "create", label: "AI 创作", sub: "作图 · 漫剧 · 视频 · 配音", icon: Palette },
  { id: "toolhub", label: "我的 AI", sub: "装好的 · 点一下用 · 省额度", icon: LayoutGrid },
  { id: "airuntime", label: "AI 优化大师", sub: "体检防翻车 · 省 Token", icon: Wand2 },
  { id: "manage", label: "AI 设置", sub: "换模型 · 充值 · 用量", icon: SlidersHorizontal },
];

export function Sidebar({
  active,
  onSelect,
  onOpenSettings,
  version,
  onShowChangelog,
  platform,
  onOpenSite,
  theme = "light",
  onToggleTheme,
  hasUpdate,
  checkedOk,
  latestVersion,
  onUpdate,
  updating,
  checking,
  onRecheck,
  updatePct,
  updateFailed = 0,
  updateFailReason,
  onReinstall,
  onHideToTray,
  showTerminal,
}: {
  active: TabId;
  onSelect: (t: TabId) => void;
  version: string;
  /** 点版本号 → 打开更新日志（不传就是纯文本，不可点）。 */
  onShowChangelog?: () => void;
  /** get_env 探测到的操作系统（"windows"/"macos"/…）。用于隐藏平台专属入口，避免点开就报错。 */
  platform?: string;
  theme?: "light" | "dark";
  onToggleTheme?: () => void;
  /** 点底部「官网」打开官网（方便联系/找下载/充值）。 */
  onOpenSite?: () => void;
  /** 打开公开源码仓库和 PR 创建页。 */
  onOpenGithub?: () => void;
  onOpenPullRequest?: () => void;
  /** 有新版可升级——侧栏常驻升级入口。因为升级横幅只在「管家页」的 StatusLine 露出，
   *  用户长期待在 U-Workspace / 终端 / TUI 页时永远看不到升级（客户实锤）。侧栏在所有页
   *  都在，把升级入口放这里保证「随时点得到」。 */
  hasUpdate?: boolean;
  /** false 是三源都没有可解析响应；undefined 是首轮检查尚未返回。 */
  checkedOk?: boolean;
  latestVersion?: string;
  onUpdate?: () => void;
  updating?: boolean;
  checking?: boolean;
  /** 手动重新检查版本源。 */
  onRecheck?: () => void;
  updatePct?: number | null;
  /** 这台机器自动升级到这一版**失败过几次**（后端本地账本）。≥1 就换条路走：
   *  不再劝「再点一次一键升级」（同一条路上的失败源基本都不是暂时性的），
   *  直接推「下载官网安装包覆盖安装」。 */
  updateFailed?: number;
  /** 上次失败原因（一句话，给用户一个交代，也方便客服）。 */
  updateFailReason?: string;
  /** 下载安装包并打开（覆盖安装）。 */
  onReinstall?: () => void;
  /** 缩到托盘。**只在矮屏由 App 传进来** —— 那时 App 撤掉了自定义标题栏（那条只为放这一个
   *  按钮却吃 36px，而 1366×768 客户区才 688px）。不矮的机器上标题栏还在，这里就不传，
   *  免得同一个动作在界面上有两个入口。 */
  onHideToTray?: () => void;
  /** 页脚「设置」入口（2026-10-21）：跳到 AI 设置并滚到外观/支持那一段。 */
  onOpenSettings?: () => void;
  /** 内嵌终端页入口平时隐藏（易与「打开终端」弹出的独立窗口混淆）；只在内嵌终端页
   *  已经挂了会话（termMounted）时才露出，让用户能切回去，不留「进得去出不来」的幽灵页。
   *  2026-09-06 修：工具启动改走独立窗口后，唯一还会落进内嵌终端页的是快照恢复。 */
  showTerminal?: boolean;
}) {
  const { t, lang, setLang } = useI18n();
  const progressLabel = updatePct == null ? t("检查中…") : t("升级中 {pct}%", { pct: updatePct });
  /** 高亮用的 tab：没有自己侧栏项的 tab 映射到所属项（见 NAV_ALIAS）。 */
  const navActive: TabId = NAV_ALIAS[active] ?? active;
  /** 矮屏（1366×768 笔记本客户区 ≈ 696px）：这一栏装不下自己。见下方 `short &&` 各处。 */
  const { short } = useViewport();
  // 「AI 优化大师」：Windows 走 ukrt.exe 薄壳，macOS 走原生 macopt（lib.rs 路由，同一份 UI）。
  // 两个平台都放出；其它平台（linux 等）暂无实现 → 仍隐藏，免得点开报错。
  const coreItems =
    platform && platform !== "windows" && platform !== "macos"
      ? CORE.filter((m) => m.id !== "airuntime")
      : CORE;

  // 侧栏折叠：收成窄图标条，把横向空间全让给右侧（终端编程时尤其需要）。本地持久化（纯视图偏好）。
  const [collapsed, setCollapsed] = useState<boolean>(
    () => localStorage.getItem("uking.sidebar.collapsed") === "1",
  );
  // 只响应用户手动折叠，切换工作台不改这个偏好。
  const toggleCollapsed = () => {
    setCollapsed((c) => {
      const n = !c;
      try { localStorage.setItem("uking.sidebar.collapsed", n ? "1" : "0"); } catch { /* ignore */ }
      return n;
    });
  };

  const navigation = coreItems.map(({ id, icon: Icon, label, sub }) => {
    const on = navActive === id;
    return (
      <button key={id} onClick={() => onSelect(id)} title={`${t(label)} · ${t(sub)}`}
        className={collapsed ? cn(
          "w-10 h-10 grid place-items-center rounded-card border-l-2 transition-all",
          on ? "bg-accent/[0.14] border-accent text-accent shadow-sm"
            : "border-transparent text-ink-4 hover:bg-white/[0.04] hover:text-ink-1",
        ) : cn(
          "w-full flex items-center gap-2.5 px-2.5 rounded-lg text-left transition-colors h-9",
          on ? "bg-accent/[0.10] text-ink-0" : "text-ink-2 hover:bg-bg-3/70 hover:text-ink-0",
        )}
      >
        <Icon size={collapsed ? 18 : 15} className={collapsed ? undefined : cn("shrink-0", on ? "text-accent" : "text-ink-3")} />
        {!collapsed && <span className={cn("min-w-0 flex-1 text-[13px] leading-snug truncate", on ? "font-semibold text-ink-0" : "font-medium")}>
          {t(label)}
        </span>}
      </button>
    );
  });

  if (collapsed) {
    return (
      <aside className="w-[52px] shrink-0 flex flex-col items-center border-r border-white/[0.06] bg-bg-1">
        <button
          onClick={toggleCollapsed}
          // 这里只可能是用户自己收的（主侧栏不再参与让步链），所以不需要再解释「为什么它自己合上了」。
          title={t("展开侧栏")}
          className="h-14 w-full grid place-items-center border-b border-white/[0.06] group"
        >
          <span className="group-hover:hidden"><Logo size={24} /></span>
          <PanelLeftOpen size={18} className="hidden group-hover:block text-ink-2" />
        </button>
        <nav className="flex-1 overflow-y-auto py-3 flex flex-col items-center gap-1 w-full">
          {navigation}
        </nav>
        <div className="pb-3 flex flex-col items-center gap-1 w-full">
          {(hasUpdate || checkedOk === false) && (
            <button
              data-testid="sidebar-update" onClick={hasUpdate ? (updateFailed > 0 ? onReinstall : onUpdate) : onRecheck}
              disabled={hasUpdate ? updating : checking}
              title={
                hasUpdate
                  ? updating
                    ? progressLabel
                    : updateFailed > 0
                      ? t("自动升级失败过 {n} 次 —— 点此下载官网安装包覆盖安装", { n: updateFailed })
                      : t("有新版 v{ver}，点此升级", { ver: latestVersion ?? "" })
                  : checking
                    ? t("检查中…")
                    : t("暂时检查不到更新，点此重试")
              }
              className={cn(
                "relative w-10 h-10 grid place-items-center rounded-card transition-colors disabled:opacity-60",
                // 2026-09-06 B3：键盘焦点统一 accent 描边（收起态底部图标按钮点击区已是 40×40px，
                // 早于本次就满足「至少 32×32」）。
                "focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-1 focus:outline-none",
                hasUpdate
                  ? updateFailed > 0
                    ? "text-amber-500 hover:bg-amber-500/[0.12]"
                    : "text-ink-4 hover:text-accent hover:bg-accent/[0.08]"
                  : "text-ink-3 hover:text-ink-3 hover:bg-white/[0.04]",
              )}
            >
              <ArrowUpCircle size={18} className={hasUpdate && updating ? "animate-pulse" : ""} />
              {hasUpdate && <span className={cn("absolute right-1 top-1 w-1.5 h-1.5 rounded-full", updateFailed > 0 ? "bg-amber-500" : "bg-accent")} />}
            </button>
          )}
          {/* 技术支持 2026-10-21 从页脚搬进「AI 设置」页脚 —— 页脚太挤（用户口径）。 */}
          <button
            onClick={onRecheck}
            disabled={checking}
            title={checking ? t("检查中…") : t("检查更新")}
            className="w-10 h-10 grid place-items-center rounded-card text-ink-3 hover:bg-white/[0.04] hover:text-ink-1 disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-1 focus:outline-none"
          >
            <RefreshCw size={16} className={checking ? "animate-spin" : ""} />
          </button>
          <button
            onClick={() => setLang(lang === "en" ? "zh" : "en")}
            title={`${t("语言")}: ${lang === "en" ? "English" : "中文"}`}
            className="w-10 h-10 grid place-items-center rounded-card text-ink-3 hover:bg-white/[0.04] hover:text-ink-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-1 focus:outline-none"
          >
            <span className="text-[10px] font-semibold">{lang === "en" ? "EN" : "中"}</span>
          </button>
          <button
            onClick={onToggleTheme}
            title={theme === "dark" ? t("浅色模式") : t("深色模式")}
            className="w-10 h-10 grid place-items-center rounded-card text-ink-3 hover:bg-white/[0.04] hover:text-ink-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-1 focus:outline-none"
          >
            {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          {/* 矮屏才有：自定义标题栏被撤，这是「缩到托盘」唯一的界面入口（见 onHideToTray 注释）。
              收起态也必须放 —— 否则客户一收侧栏，这个功能就在界面上消失了。 */}
          {onHideToTray && (
            <button
              onClick={onHideToTray}
              title={t("隐藏到右下角托盘")}
              className="w-10 h-10 grid place-items-center rounded-card text-ink-3 hover:bg-white/[0.04] hover:text-ink-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-1 focus:outline-none"
            >
              <PanelTopClose size={16} />
            </button>
          )}
        </div>
      </aside>
    );
  }

  return (
    <aside className="w-[196px] shrink-0 flex flex-col border-r border-white/[0.08] bg-bg-0">
      {/* 品牌头 */}
      <div className={cn("flex items-center gap-2.5 px-3.5 border-b border-white/[0.08]", short ? "h-11" : "h-12")}>
        <Logo size={short ? 22 : 24} />
        <div className="min-w-0 leading-tight flex-1">
          <div className="text-[13.5px] font-semibold tracking-tight text-ink-0">U-King</div>
        </div>
        <button
          onClick={toggleCollapsed}
          title={t("收起侧栏（腾出空间给右侧终端/工作区）")}
          className="shrink-0 inline-flex items-center justify-center w-7 h-7 rounded-md text-ink-4 hover:text-ink-1 hover:bg-bg-3/70 transition-colors"
        >
          <PanelLeftClose size={15} />
        </button>
      </div>

      <div className="relative flex-1 min-h-0 flex flex-col">
      <nav className={cn("flex-1 overflow-y-auto px-2.5", short ? "py-2 space-y-0.5" : "py-2.5 space-y-0.5")}>
        {navigation}
      </nav>
        {/* 装得下时它盖在 bg-1 上、从 bg-1 渐隐到透明 = 看不见；装不下时才显出「下面还有」。
            纯 CSS，不测滚动高度 —— 少一个会跟折叠/窗口尺寸不同步的 state。 */}
        {/* 渐到 `bg-1/0` 而不是 `transparent` —— 同一个颜色只改透明度，任何浏览器都不会
            在中间插出一条灰边（`transparent` 在老的插值实现里是「透明的黑」）。 */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-gradient-to-t from-bg-1 to-bg-1/0" />
      </div>

      {/* 终端页入口平时隐藏 —— 工具启动已改走独立系统终端窗口，内嵌终端整页只在
          「快照恢复」这一条路径还会用到（见 App.tsx onRestoreTermSnapshot）。
          只在内嵌终端页已经挂了会话（showTerminal / termMounted）时露出，
          否则用户点工具卡不会落进这页，也就没有「回不去」的问题；
          一旦落进去了，就需要一个能切回来的入口 —— 2026-09-06 修「能进不能回的幽灵页」。 */}
      {showTerminal && (
        <div className="px-2.5 pt-1 pb-2">
          <button
            onClick={() => onSelect("terminal")}
            className={cn(
              "w-full flex items-center gap-3 px-3 py-2 rounded-card text-left transition-colors border-l-2",
              active === "terminal"
                ? "bg-accent/[0.10] border-accent text-ink-0"
                : "border-transparent text-ink-2 hover:bg-white/[0.03]",
            )}
          >
            <TerminalIcon size={16} className={active === "terminal" ? "text-accent" : "text-ink-3"} />
            <div className="text-[13px] font-medium">{t("U-CLI 终端")}</div>
          </button>
        </div>
      )}

      {/* 有新版：常驻升级入口（2026-09-01 弱化：改成页脚版本号旁的迷你图标，
          不再占一整块横幅 —— 用户拍板「升级太强势了，放小小的隐藏」。
          入口仍在所有页可达（悬停有完整说明），但视觉权重降到与主题/语言同档。 */}
      {(hasUpdate || checkedOk === false) && (
        <div className="px-2.5 pb-1 flex items-center justify-center">
          {/* ★ 自动升级失败过就换条路：主按钮改成「下载安装包重装」。
              别再劝「再试一次」—— 自动替换失败的原因（杀软锁 exe、目录不可写、路径含中文、
              替换脚本被拦）几乎都不是暂时性的，同一条路重试只是重复同一次失败，
              而客户的体感就是「老是有新版本，就是升不上去」。 */}
          <button
            data-testid="sidebar-update" onClick={hasUpdate ? (updateFailed > 0 ? onReinstall : onUpdate) : onRecheck}
            disabled={hasUpdate ? updating : checking}
            title={
              hasUpdate
                ? updating
                  ? progressLabel
                  : updateFailed > 0
                    ? t("自动升级失败过 {n} 次，改用官网安装包覆盖安装（配置不会丢）", { n: updateFailed })
                    : t("升级到 v{ver}", { ver: latestVersion ?? "" })
                : checking
                  ? t("检查中…")
                  : t("暂时检查不到更新，点此重试")
            }
            className={cn(
              "relative w-9 h-9 grid place-items-center rounded-card transition-colors disabled:opacity-60 shrink-0",
              hasUpdate
                ? updateFailed > 0
                  ? "text-amber-500 hover:bg-amber-500/[0.12]"
                  : "text-ink-4 hover:text-accent hover:bg-accent/[0.08]"
                : "text-ink-3 hover:text-ink-3 hover:bg-white/[0.04]",
            )}
          >
            <ArrowUpCircle size={15} className={cn("shrink-0", hasUpdate && updating && "animate-pulse")} />
            {hasUpdate && <span className={cn("absolute right-0.5 top-0.5 w-1.5 h-1.5 rounded-full", updateFailed > 0 ? "bg-amber-500" : "bg-accent")} />}
          </button>
          {hasUpdate && updating && (
            <span role="status" className="text-[11px] text-accent tabular-nums">{progressLabel}</span>
          )}
          {hasUpdate && updateFailed > 0 && !updating && (
            <button
              onClick={onReinstall}
              disabled={updating}
              title={t("自动升级没换成功（{why}）。装新版不会丢配置和对话。", {
                why: updateFailReason || t("原因未知"),
              })}
              className="text-[11px] text-amber-500/90 hover:text-amber-500 truncate max-w-[120px]"
            >
              {t("下载安装包重装")}
            </button>
          )}
        </div>
      )}


      {/* 仅 Windows 矮屏显示，带明确文案，不再摆孤立无字框 */}
      {onHideToTray && (
        <div className="px-2.5 pb-1.5">
          <button
            onClick={onHideToTray}
            title={t("隐藏到右下角托盘")}
            className="flex items-center justify-center gap-1.5 w-full h-8 rounded-lg border border-white/[0.08] bg-bg-2/70 text-[11.5px] text-ink-3 hover:bg-bg-2 hover:text-ink-0 transition-colors"
          >
            <PanelTopClose size={13} />
            <span>{t("收到托盘")}</span>
          </button>
        </div>
      )}

      {/* 长版本号或译文过宽时，设置和官网整体换行。 */}
      <div className={cn("px-3.5 border-t border-white/[0.08]", short ? "py-2" : "py-2.5")}>
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 whitespace-nowrap">
          <button
            onClick={() => onShowChangelog?.()}
            className="flex items-center gap-1 text-[11px] text-ink-3 hover:text-accent transition-colors"
            title={t("查看更新日志")}
          >
            <History size={11} />
            <span className="font-mono">v{version}</span>
          </button>
          <div className="ml-auto flex items-center gap-2.5">
            <button
              onClick={() => (onOpenSettings ? onOpenSettings() : onSelect("manage"))}
              className="flex items-center gap-1 text-[11px] text-ink-3 hover:text-accent transition-colors"
              title={t("设置：语言 / 主题 / 检查更新 / 技术支持")}
            >
              <Settings size={11} /> {t("设置")}
            </button>
            <button
              onClick={() => onOpenSite?.()}
              className="flex items-center gap-1 text-[11px] text-ink-4 hover:text-accent transition-colors"
              title={t("打开官网")}
            >
              <Globe size={11} /> {t("官网")}
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
