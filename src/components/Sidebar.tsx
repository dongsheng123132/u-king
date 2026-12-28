/**
 * 左侧边栏导航 —— 主流商务风（参考 Linear / cc-switch）。
 * 管家功能区（我的 AI / 装机向导 / Codex 专区 / AI 设置）+ 底部 OpenCodex 工作台入口
 * + 终端抽屉开关。「我的 AI」快捷启动 Dock 已删除（2026-09-06，见下方注释）。
 */
import { useState } from "react";
// 注：Clapperboard 曾是 T-King 影爆的图标，该项 0.9.85 从导航摘掉（见 LAB 注释），
// 图标随之从 import 里去掉（noUnusedLocals 会拦）。放回来时记得连它一起加回来。
// 2026-10-03 同理：Hammer（装机向导）/ Wrench（厨具工具箱，页面 2026-10-04 已删）/ SquareTerminal（终端工作台）/
// Sparkles（装机 · 体检）/ Wallet（虾盘云 · 充值）/ Gauge（Token 水电表）随入口撤下一并去掉，
// 恢复入口时连同对应图标加回 import（见 CORE / MORE / LAB 里被注释的行）。
import { ArrowUpCircle, ChevronDown, CodeXml, FlaskConical, Globe, History, LayoutGrid, MessageSquare, Moon, MoreHorizontal, Palette, PanelLeftClose, PanelLeftOpen, PanelTopClose, RefreshCw, Settings, SlidersHorizontal, Sun, Terminal as TerminalIcon, Wand2 } from "lucide-react";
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

/** 核心 4 项 —— 按「客户每天真正干什么」排，不是按「我们做了什么」排。
 *
 * 0.9.83 依测试报告 #010 重排：原来 U-Workspace 排第三、「AI 设置」占着核心位。
 * 那是**开发视角**的排法：配置在我们眼里重要，但客户装完只配一次，之后天天开的是工作台。
 * 把一个一次性动作放在天天用的动作前面，等于每天都收一次「你还没配好」的税。
 * 当时据此把「AI 设置」下沉进了「更多」。
 *
 * 🔴 **2026-08-31 用户拍板：AI 设置升回核心第 4 位**（原话：把 AI 设置放在左侧的前面
 * 4 个里边，默认露出在外面，放在我的 AI 下面，这个功能比较主要）。
 * 🔴 **2026-09-04 按动词分家：一键体检/一键升级已搬去「我的 AI」**（见下方 MORE 前那条），
 * AI 设置现在只剩换模型/余额，核心位置不因此撤回——它仍是「装好就用」之后最高频要回来的维护入口。
 *
 *   ① U-Workspace —— 主交互面（对话 + 终端 + 作图预览），干活入口，必须第一
 *   ② AI 创作     —— 作图/视频/海报，第二高频
 *   ③ 首页·我的AI  —— 装机→一键配好→充值→启动的漏斗 + 启动台 + 体检/升级
 *   ④ AI 设置     —— 换模型/余额（维护入口，常驻）
 *
 * **首页故意留在核心**：首页是小白唯一的装机漏斗，摘掉等于新客户开机即无路可走。
 *
 * 🔴 **2026-09-26 「AI 工具中心」插进最前面**（工具→模型→启动一屏走完）：放在 U-Workspace
 * 前面而不是后面，是因为它服务的场景更靠前——「先挑今天用哪个工具、配哪个模型」发生在
 * 「进 U-Workspace 开始干活」之前。
 *
 * 🔴 **2026-09-29 首页改版第 1 步：toolhub 更名「我的 AI」，myai 更名「装机 · 体检」**——
 * 两页职责没变（myai 仍是装机漏斗：引导装、体检、卸载；toolhub 仍是日常启动台：
 * 已装工具换模型、一键启动，数据源仍是同一份 tools/driver），只是把「我的 AI」这个
 * 更贴近日常心智的名字，从「装一次」的那页换到「天天用」的这页；同时默认落地页也
 * 从 `setup`/`chat` 改成了统一落 toolhub（见 App.tsx `refresh()` 里的落点逻辑）。
 */
const CORE: NavItem[] = [
  { id: "workbench", label: "工作台", sub: "对话 · 终端 · 会话", icon: MessageSquare },
  { id: "create", label: "AI 创作", sub: "作图 · 漫剧 · 视频 · 配音", icon: Palette },
  { id: "toolhub", label: "我的 AI", sub: "装好的 · 点一下用 · 省额度", icon: LayoutGrid },
  { id: "airuntime", label: "AI 优化大师", sub: "体检防翻车 · 省 Token", icon: Wand2 },
  { id: "manage", label: "AI 设置", sub: "换模型 · 充值 · 用量", icon: SlidersHorizontal },
];

/** 「更多」—— 维护助手已合并进工作台，本地大模型已从侧栏撤下，AI 优化大师升为扁平一级入口。
 *  为空时整组不渲染（不再为 0/1 项强行多做一层折叠）。 */
const MORE: NavItem[] = [];

/**
 * 「U-King 实验室」（2026-07-27 做减法）—— 没毕业的功能收在这里，默认折叠。
 *
 * 收进来的标准**不是「不好用」**，而是「还不到能往小白脸上推的程度」，具体是下面任一条：
 *   · 没进影核动作表 / 没有 `ready`+`blockers`（回答不了「这台机器上它到底能不能用」）
 *   · 依赖外部环境（Node / Ollama / winget），客户机成功率不稳
 *   · 品类不在「一键装好你的全部 AI」这条主线上
 *
 * 毕业标准就是上面那三条的反面，组内提示里对用户如实写着。
 * 关键是**别再靠「排在最底下 + 挂个测试徽章」当隐藏** —— T-King 影爆之前就是这么"藏"的，
 * 而任何人点开「更多」都能看见它，等于没藏。
 *
 * 页面和路由全部保留，只是不再和成熟功能混在一起。
 */
const LAB: NavItem[] = [
  // 团队空间/运行中心已移交「本源AI计算机」项目（2026-09-06 裁决），原型代码已删；
  // 任务可视化的正主曾是 U-Chat 任务看板，已于 2026-10-04 删除，见收敛方案证据表。
  // 夜班助手（0.9.89 新增，2026-10-04 零用量删除）：页面、定时任务、防休眠一并删了，
  // 本组现在是空的 —— 空时整个「实验室」折叠组不渲染（见下面 `LAB.length > 0`）。
  // 后端 journal.rs（行为时间轴）与 `runtime.journal.inspect` 保留，只是没有界面入口了。
  // 「AI 专家」已毕业到「更多」（0.9.83，见上）—— 别再在这里留第二份入口。
  // 🔴 2026-10-03 收敛方案 §5 第 1 步冻结、2026-10-04 第 4 步删除：「厨具工具箱」页面
  // （Toolbox.tsx 与 `tab === "toolbox"` 渲染分支）已删，后端 toolbox.rs 保留——
  // installer 用它的 `python_exe`，装机向导用 `install_capability_tool` 装环境地基。
  // 🔴 2026-08-22 摘掉四条（F1，docs/需求榜.md 当日批次）：rtk「Token 压缩机」·
  // codex「Codex 桌面版工作站」· dshplugins「DSH 插件」（页面 2026-10-04 已删）· localllm「本地大模型」。
  // **页面/路由/动作全部原样**，入口收进「AI 设置 → 高级」的配置页卡片
  // （Manager 的 onGoPage 那组；Codex 专区在那儿本来就有自己的入口卡）。
  // 理由：它们全是「配一次就不再进」的配置页，却各占一格侧栏 —— 对照智序 AI 的结论是
  // 「侧栏该展示你有什么，不是我们有什么」，配置归配置中心，侧栏的格子留给用户的东西。
  // 各条目原先的下沉理由（rtk 伤过客户 / codex 品类不在主线 / localllm 未到毕业标准）
  // 依然成立，只是「没毕业」的表达方式从「实验室垫底」换成「住在 AI 设置里」。
  // ⚠️ 2026-08-25 更新：localllm 已从「AI 设置 → 高级」升回侧栏「更多」（用户拍板），
  // 见 MORE 里那条；本组注释里关于它的部分只剩历史意义。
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
  // 2026-10-21 收起：页脚不再占两行放 GitHub / 提交 PR（用户口径「东西太多」）。
  // 恢复：把这两条放回数组，并还原 import 的 CodeXml / GitPullRequest。
  const contributionLinks: { id: string; label: string; title: string; icon: typeof CodeXml; onOpen?: () => void }[] = [];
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
  const moreItems =
    platform && platform !== "windows" && platform !== "macos"
      ? MORE.filter((m) => m.id !== "airuntime")
      : MORE;

  // 「更多」默认折叠；若当前页在「更多」组里则自动展开，保证高亮可见。
  const activeInMore = moreItems.some((m) => m.id === navActive);
  const [moreOpen, setMoreOpen] = useState(activeInMore);
  const showMore = moreOpen || activeInMore;

  // 实验室同理：默认折叠，但当前页就在里面时必须自动展开 ——
  // 否则用户从别处（首页卡片、深链）跳进某个实验功能，侧栏会一个高亮都没有，像迷路。
  const activeInLab = LAB.some((m) => m.id === navActive);
  const [labOpen, setLabOpen] = useState(activeInLab);
  const showLab = labOpen || activeInLab;

  // 侧栏折叠：收成窄图标条，把横向空间全让给右侧（终端编程时尤其需要）。本地持久化（纯视图偏好）。
  const [collapsed, setCollapsed] = useState<boolean>(
    () => localStorage.getItem("uking.sidebar.collapsed") === "1",
  );
  /**
   * 🔴 **「进 U-Workspace 自动收成图标条」已删**（客户 2026-08-19：
   * 「点击 U-Workspace 默认收起侧栏这个动作去掉，需要用户自己点击才收缩，
   * 点击还是比较突兀，默认就这个界面，让用户自己点击收缩，好统一一点」）。
   *
   * 当初的理由（左边两栏在 1440 宽上吃掉 31%）没有错，但它替用户做了主：
   * 同一个「点侧栏条目」的动作，点别处什么都不动、点这一条侧栏当场缩掉一半 ——
   * 于是切页面这件小事有了两种表现，而用户并不知道界线在哪。省下的宽度是真的，
   * 突兀也是真的，客户选了后者。**要窄自己点，那一下点完还会记住（`collapsed` 偏好）。**
   *
   * 让步链（窗口太窄自动让位给终端）**保留** —— 那是窗口尺寸逼出来的、拉宽会自己还原，
   * 跟「你点了个导航它就变形」不是一回事。
   */
  // 🔴 **主侧栏只认用户自己点的偏好，不参与让步链**（2026-08-19，客户第二次提）。
  //    上一轮删掉的是「进 U-Workspace 自动收起」这个**明确实现**，但让步链的 level 2
  //    换了条路做出了一模一样的事：终端只活在 U-Workspace 里、一进去就窄 → 触发让步 → 侧栏收。
  //    ★ 删实现不等于删行为。客户裁决：「一概不碰主侧栏，人手工点好点。」
  //    让步链现在封顶在 1 级（只收会话栏），见 `yieldChain.ts::YIELD_MAX`。
  const railed = collapsed;
  const toggleCollapsed = () => {
    setCollapsed((c) => {
      const n = !c;
      try { localStorage.setItem("uking.sidebar.collapsed", n ? "1" : "0"); } catch { /* ignore */ }
      return n;
    });
  };

  // compact=true：只显标题不显小字说明（用于「更多」进阶项，去掉两行密度、更清爽）。
  // 核心 ①②③ funnel 仍带说明（小白引导刚需）……**但矮屏例外**：1366×768 上带说明的
  // 四个核心项 + 展开的「更多」根本装不下，侧栏自己长出滚动条（客户截图实证）。
  // 说明文字不是丢掉而是挪进 tooltip —— 空间不够时宁可少显示，不能少了那句话。
  // 2026-09-06 Astra UI 规格 B3：只调现有导航行/分组标签/底部控件的样式，不搬入口——
  // 主导航 13px/ink-2，副标题统一 12px/ink-3，双行项目最小高 48px、紧凑单行最小高 36px，
  // 图标统一 16px；选中态本来就是 bg-accent/12 + 左侧 2px accent 线 + ink-0 半粗名称 +
  // accent 图标，这次没改；普通悬停统一 bg-2。
  const NavButton = (n: NavItem, compact = false) => {
    const on = navActive === n.id;
    const Icon = n.icon;
    return (
      <button
        key={n.id}
        onClick={() => onSelect(n.id)}
        title={compact ? `${t(n.label)} · ${t(n.sub)}` : undefined}
        className={cn(
          "w-full flex items-center gap-2.5 px-2.5 rounded-lg text-left transition-colors",
          compact ? "h-9" : "py-2",
          on
            ? "bg-accent/[0.10] text-ink-0"
            : "text-ink-2 hover:bg-bg-3/70 hover:text-ink-0",
        )}
      >
        <Icon size={15} className={cn("shrink-0", on ? "text-accent" : "text-ink-3")} />
        <div className="min-w-0 flex-1">
          <div className={cn("text-[13px] leading-snug truncate", on ? "font-semibold text-ink-0" : "font-medium")}>{t(n.label)}</div>
          {!compact && <div className="text-[11px] text-ink-4 truncate mt-0.5">{t(n.sub)}</div>}
        </div>
      </button>
    );
  };

  // 折叠态：窄图标条 —— 只留 Logo + 核心 ①②③ 等图标 + 「更多」（点它展开侧栏）+ 主题/展开。
  // 把整条侧栏从 208px 压到 52px，右侧终端/工作区拿到最大空间。
  if (railed) {
    const RailButton = (n: NavItem) => {
      const on = navActive === n.id;
      const Icon = n.icon;
      return (
        <button
          key={n.id}
          onClick={() => onSelect(n.id)}
          title={`${t(n.label)} · ${t(n.sub)}`}
          className={cn(
            "w-10 h-10 grid place-items-center rounded-card border-l-2 transition-all",
            on
              ? "bg-accent/[0.14] border-accent text-accent shadow-sm"
              : "border-transparent text-ink-4 hover:bg-white/[0.04] hover:text-ink-1",
          )}
        >
          <Icon size={18} />
        </button>
      );
    };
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
          {coreItems.map(RailButton)}
          {moreItems.length > 0 && (
            <button
              onClick={toggleCollapsed}
              title={t("展开侧栏，查看「更多」")}
              className="w-10 h-10 grid place-items-center rounded-card text-ink-4 hover:bg-white/[0.04] hover:text-ink-1"
            >
              <MoreHorizontal size={18} />
            </button>
          )}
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
          {contributionLinks.map(({ id, label, title, icon: Icon, onOpen }) => (
            <button
              key={id}
              data-ui-id={`sidebar-${id}`}
              onClick={onOpen}
              title={title}
              aria-label={label}
              className="w-10 h-10 grid place-items-center rounded-card text-ink-3 hover:bg-white/[0.04] hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-1 focus:outline-none"
            >
              <Icon size={18} />
            </button>
          ))}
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
        {/* 简洁单行导航（副标题放 tooltip），对齐 Linear / Claude Desktop 留白节奏 */}
        {coreItems.map((n) => NavButton(n, true))}

        {/* 「更多」折叠组：为空时不渲染，不再为 0 项摆空抽屉 */}
        {moreItems.length > 0 && (
          <>
            <div className={cn("border-t border-white/[0.06]", short ? "pt-1 mt-0.5" : "pt-2 mt-1")} />
            <button
              onClick={() => setMoreOpen((v) => !v)}
              className={cn(
                "w-full flex items-center gap-2.5 px-2.5 rounded-lg text-left transition-colors",
                short ? "py-1.5" : "py-2",
                showMore ? "bg-bg-2 text-ink-1" : "text-ink-3 hover:bg-bg-3/70 hover:text-ink-1",
              )}
            >
              <MoreHorizontal size={15} className={showMore ? "text-accent" : "text-ink-4"} />
              <span className="text-[12px] font-medium flex-1">{t("更多")}</span>
              <ChevronDown
                size={14}
                className={cn("text-ink-4 transition-transform", showMore && "rotate-180")}
              />
            </button>
            {showMore && moreItems.map((m) => NavButton(m, true))}
          </>
        )}

        {/* 实验室折叠组：没毕业的功能。和「更多」分开，是因为「更多」里的是**成熟但低频**，
            这里的是**还不稳**——两者混在一起，用户就没法判断该不该信任一个功能。
            组空了（LAB 里没有条目）就整组不渲染：一个展开后什么都没有的「实验室」比没有更糟。 */}
        {LAB.length > 0 && (<>
        <div className={cn("border-t border-white/[0.06]", short ? "pt-1 mt-0.5" : "pt-2 mt-1")} />
        <button
          onClick={() => setLabOpen((v) => !v)}
          className={cn(
            "w-full flex items-center gap-3 px-3 rounded-card text-left transition-colors",
            short ? "py-1.5" : "py-2",
            showLab ? "bg-bg-2 text-ink-1" : "text-ink-3 hover:bg-bg-2 hover:text-ink-1",
          )}
        >
          <FlaskConical size={16} className={showLab ? "text-amber-400" : "text-ink-4"} />
          <span className="text-[12px] font-medium flex-1">{t("实验室")}</span>
          <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-400">
            {t("测试中")}
          </span>
          <ChevronDown
            size={14}
            className={cn("text-ink-4 transition-transform", showLab && "rotate-180")}
          />
        </button>
        {showLab && (
          <>
            {/* 矮屏只收紧行距，**不删这句** —— 它是「别拿这些当主力」的风险告知，
                空间紧不是少说风险的理由（组头那个「测试中」徽章说不到「别当主力」这层）。
                🔴 2026-08-18 从 ink-5 改成 ink-3：实测浅色主题下 ink-5 只有 **1.48:1**，
                那一档是「几乎看不见」。上面这段注释一直在论证「必须保留这句」，而样式
                让它没人读得到 —— **留着但看不见 ≡ 删了，只是自己不知道**。留一句风险告知
                和让人真的读到，是两件事，前者不蕴含后者。 */}
            <p className={cn("px-3 text-[10.5px] text-ink-3", short ? "py-0.5 leading-snug" : "py-1.5 leading-relaxed")}>
              {t("这些还没做完，可能不稳定、可能随时改。能用，但别当主力。")}
            </p>
            {LAB.map((m) => NavButton(m, true))}
          </>
        )}
        </>)}

      </nav>
        {/* 装得下时它盖在 bg-1 上、从 bg-1 渐隐到透明 = 看不见；装不下时才显出「下面还有」。
            纯 CSS，不测滚动高度 —— 少一个会跟折叠/窗口尺寸不同步的 state。 */}
        {/* 渐到 `bg-1/0` 而不是 `transparent` —— 同一个颜色只改透明度，任何浏览器都不会
            在中间插出一条灰边（`transparent` 在老的插值实现里是「透明的黑」）。 */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-gradient-to-t from-bg-1 to-bg-1/0" />
      </div>

      {/* 「我的 AI」侧栏 Dock 已删除（2026-09-06 第一性原理审查评审⑤）—— 这些工具
          （Codex桌面版/OpenClaw桌面版/Claude CLI/OpenClaw龙虾/Hermes）右侧主区
          「我装好的 AI 工具」卡片里已经有了，侧栏再列一遍是重复。历史实现看 git。 */}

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
        {contributionLinks.length > 0 && (
          <div className="mt-1.5 flex items-center gap-2">
            {contributionLinks.map(({ id, label, title, icon: Icon, onOpen }) => (
              <button
                key={id}
                data-ui-id={`sidebar-${id}`}
                onClick={onOpen}
                title={title}
                aria-label={label}
                className="min-h-[28px] min-w-0 flex-1 flex items-center justify-center gap-1 rounded-card text-[11px] text-ink-3 hover:bg-white/[0.04] hover:text-accent transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-1 focus:outline-none"
              >
                <Icon size={12} className="shrink-0" />
                <span className="whitespace-nowrap">{label}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
