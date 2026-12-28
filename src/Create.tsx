// 创作工具只在本页显示。访问过的作图、视频等页面保活。
import { lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import { ArrowUpRight, ChevronDown, PanelsTopLeft } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { creationTools, type SubTab } from "./lib/creationGroups";
import { cn } from "./lib/cn";
import { useI18n } from "./i18n";
import type { DeviceKey } from "./lib/types";

const Draw = lazy(() => import("./Draw").then((m) => ({ default: m.Draw })));
const Video = lazy(() => import("./Video").then((m) => ({ default: m.Video })));
const Studio = lazy(() => import("./components/Studio"));
const Music = lazy(() => import("./components/Music").then((m) => ({ default: m.Music })));
const QrMerge = lazy(() => import("./QrMerge").then((m) => ({ default: m.QrMerge })));

function CreationTabs({ sub, select, onToast }: {
  sub: SubTab; select: (id: SubTab) => void; onToast: (s: string) => void;
}) {
  const { t } = useI18n();
  const extra = creationTools.filter(tool => "more" in tool);
  const activeExtra = extra.find(tool => tool.id === sub);
  const item = ({ id, label, icon: Icon }: typeof creationTools[number]) => (
    <button key={id} data-testid={`create-${id}`} aria-pressed={sub === id} onClick={() => select(id)}
      className={cn("inline-flex min-h-9 w-full items-center gap-2 rounded-lg border px-3 py-1.5 text-left text-[13px] font-medium transition-colors",
        sub === id ? "border-accent/40 bg-accent/[0.10] text-accent" : "border-ink-5/30 text-ink-2 hover:bg-bg-3")}>
      <Icon className="shrink-0" size={15} />{t(label)}
    </button>
  );

  return (
    <nav aria-label={t("AI 创作")} data-testid="create-tools"
      className="flex min-h-0 shrink-0 items-center gap-2 lg:w-36 lg:flex-col lg:items-stretch lg:overflow-y-auto">
      <button type="button" data-testid="create-canvas"
        title={t("在浏览器中打开 OpenTu 无限画布")}
        onClick={() => void openUrl("https://tu.u-claw.org.cn/").catch(() => onToast(t("无法打开在线画布，请检查默认浏览器。")))}
        className="flex min-h-9 shrink-0 items-center gap-2 rounded-lg bg-accent px-3 py-2 text-left text-white hover:bg-accent-600">
        <PanelsTopLeft size={16} className="shrink-0" />
        <span className="text-[13px] font-semibold">{t("在线画布")}<span className="hidden text-[11px] font-normal lg:block">OpenTu</span></span>
        <ArrowUpRight size={15} className="ml-auto shrink-0" />
      </button>
      <select data-testid="create-select" aria-label={t("创作工具")} value={sub} onChange={e => select(e.target.value as SubTab)}
        className="h-9 min-w-0 flex-1 rounded-lg border border-ink-5/30 bg-bg-2 px-2 text-[13px] text-ink-1 lg:hidden">
        {creationTools.map(tool => <option key={tool.id} value={tool.id}>{t(tool.label)}</option>)}
      </select>
      <div className="hidden flex-col gap-1.5 lg:flex">
        {creationTools.filter(tool => !("more" in tool)).map(item)}
        <details key={activeExtra ? "extra" : "main"} open={!!activeExtra} className="group/more">
          <summary data-testid="create-more" className="flex min-h-9 cursor-pointer list-none items-center justify-between gap-1 px-3 text-[13px] text-ink-2 hover:text-accent">
            {t("更多")}
            <ChevronDown size={14} className="shrink-0 group-open/more:rotate-180"/>
          </summary>
          <div className="flex flex-col gap-1.5">{extra.map(item)}</div>
        </details>
      </div>
    </nav>
  );
}

function Fallback() {
  return (
    <div className="flex-1 grid place-items-center py-16 text-ink-4">
      <div className="h-6 w-6 animate-spin rounded-full border-2 border-white/10 border-t-accent" />
    </div>
  );
}

export function Create({
  deviceKey,
  onToast,
  onRecharge,
  skills,
  initialSub = "draw",
  onSelect,
}: {
  deviceKey: DeviceKey | null;
  onToast: (s: string) => void;
  onRecharge: () => void;
  skills: ReactNode;
  /** 一进来落在哪个子页。给 U-Workspace 的创作面板用：召唤「AI 视频专家」该直接看到视频页，
   *  不该让人先看见作图再自己点一下 —— 那一步是我们的信息架构漏给用户的。 */
  initialSub?: SubTab;
  onSelect: (id: SubTab) => void;
}) {
  const sub = initialSub;
  // 访问过的子页常驻渲染（display 切换保活）—— 与 App.tsx 的 TUI 保活同一手法
  const [mounted, setMounted] = useState<Set<SubTab>>(new Set([initialSub]));
  const go = (id: SubTab) => {
    setMounted(prev => prev.has(id) ? prev : new Set(prev).add(id));
    onSelect(id);
  };
  useEffect(() => {
    // Remember only the type, never a script, output path or wallet. Do not
    // restore panels that initiate network polling on the next launch.
    try {
      if (initialSub === "reel" || initialSub === "tts") localStorage.setItem("uking.studio.last", initialSub);
      else localStorage.removeItem("uking.studio.last");
    } catch { /* In-memory navigation still works. */ }
    setMounted((current) => current.has(initialSub) ? current : new Set(current).add(initialSub));
  }, [initialSub]);

  return (
    // 高度链的一环（测试报告 #005）：外层 main 已改成不滚的 flex 容器，
    // 这里必须把高度与 min-w-0 一起往下传，否则子页出现超长改写提示词时会把整栏横向撑爆、
    // 把居中显示的图片和右侧按钮全部顶出视口（客户实拍「只剩大片空白、看不到图」的根因）。
    <div className="flex flex-col flex-1 min-h-0 min-w-0 w-full gap-4 lg:flex-row">
      <CreationTabs sub={sub} select={go} onToast={onToast} />

      {/* 子页内容：可用页面访问过即挂载，display 切换保活。min-w-0 防止超长文本把 md:flex-row 撑出视口。 */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {mounted.has("draw") && (
        <div className="flex-1 min-h-0 min-w-0" style={{ display: sub === "draw" ? undefined : "none" }}>
          <Suspense fallback={<Fallback />}>
            <Draw deviceKey={deviceKey} onToast={onToast} onRecharge={onRecharge} onGoSkillPack={() => go("skillpack")} />
          </Suspense>
        </div>
      )}
      {mounted.has("video") && (
        <div className="flex-1 min-h-0 min-w-0" style={{ display: sub === "video" ? undefined : "none" }}>
          <Suspense fallback={<Fallback />}>
            <Video deviceKey={deviceKey} onToast={onToast} onRecharge={onRecharge} onGoSkillPack={() => go("skillpack")} />
          </Suspense>
        </div>
      )}
      {(sub === "reel" || sub === "tts") && (
        <Suspense fallback={<Fallback />}>
          <Studio kind={sub} onRecharge={onRecharge} onToast={onToast} />
        </Suspense>
      )}
      {mounted.has("music") && (
        <div className="flex-1 min-h-0 min-w-0" style={{ display: sub === "music" ? undefined : "none" }}>
          <Suspense fallback={<Fallback />}>
            <Music onToast={onToast} onRecharge={onRecharge} />
          </Suspense>
        </div>
      )}
      {mounted.has("skillpack") && (
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto pr-1 pb-5" style={{ display: sub === "skillpack" ? undefined : "none" }}>
          <Suspense fallback={<Fallback />}>{skills}</Suspense>
        </div>
      )}
      {mounted.has("qrmerge") && (
        <div className="flex-1 min-h-0 min-w-0" style={{ display: sub === "qrmerge" ? undefined : "none" }}>
          <Suspense fallback={<Fallback />}>
            <QrMerge deviceKey={deviceKey} onToast={onToast} onRecharge={onRecharge} />
          </Suspense>
        </div>
      )}
      </div>
    </div>
  );
}
