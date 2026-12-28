// 三个创作入口共用原来的子页和深链。访问过的作图、视频等页面保活。
import { lazy, type ReactNode, Suspense, useEffect, useRef, useState } from "react";
import { Ellipsis, ExternalLink, Terminal } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { creationGroups as groups, type SubTab } from "./lib/creationGroups";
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
  const current = groups.find(group => group.tabs.some(([id]) => sub === id));
  const more = useRef<HTMLDetailsElement>(null);
  const go = (id: SubTab) => {
    if (more.current) more.current.open = false;
    select(id);
  };
  useEffect(() => {
    const dismiss = (e: PointerEvent) => {
      if (more.current?.open && !more.current.contains(e.target as Node)) more.current.open = false;
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, []);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
      <nav aria-label={t("AI 创作")} className="flex gap-1 rounded-xl bg-bg-3 p-1">
        {groups.map(({ id, label, icon: Icon, tabs }) => (
          <button key={id} data-testid={`create-group-${id}`} aria-pressed={id === current?.id}
            onClick={() => go(tabs[0][0])}
            className={cn("inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[13px] font-medium sm:px-3.5",
              id === current?.id ? "bg-accent/[0.14] text-accent" : "text-ink-2 hover:bg-white/[0.05]")}>
            <Icon size={15} />{t(label)}
          </button>
        ))}
      </nav>
      <div className="order-last flex items-center gap-4 px-1 text-[13px] md:order-none">
        {current ? current.tabs.map(([id, label]) => (
          <button key={id} data-testid={`create-${id}`} aria-pressed={id === sub} onClick={() => go(id)}
            className={cn("h-8 border-b-2", id === sub ? "border-accent font-medium text-ink-0" : "border-transparent text-ink-3 hover:text-ink-1")}>
            {t(label)}
          </button>
        )) : <span className="text-ink-1">{t("CLI 与技能")}</span>}
      </div>
      <details ref={more} className="relative ml-auto text-[13px] text-ink-2"
        onBlur={e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}
        onKeyDown={e => { if (e.key === "Escape") { e.currentTarget.open = false; e.currentTarget.querySelector("summary")?.focus(); } }}>
        <summary data-testid="create-more" aria-label={t("更多")}
          className="flex h-9 cursor-pointer list-none items-center gap-1 rounded-lg px-2 hover:bg-white/[0.05] [&::-webkit-details-marker]:hidden">
          <Ellipsis size={17} /><span className="hidden sm:inline">{t("更多")}</span>
        </summary>
        <div className="absolute right-0 z-20 mt-1 w-max rounded-xl border border-white/10 bg-bg-3 p-1 shadow-lg">
          <button data-testid="create-skillpack" onClick={() => go("skillpack")}
            className="flex h-9 w-full items-center gap-2 rounded-lg px-3 hover:bg-white/[0.06]">
            <Terminal size={14} />{t("CLI 与技能")}
          </button>
          <button onClick={() => {
            if (more.current) more.current.open = false;
            void openUrl("https://tu.u-claw.org.cn/").catch(() => onToast(t("无法打开在线创作站")));
          }} title={t("在线创作站：https://tu.u-claw.org.cn/（作图 / 视频 / 音乐，用浏览器打开）")}
            className="flex h-9 w-full items-center gap-2 rounded-lg px-3 hover:bg-white/[0.06]">
            <ExternalLink size={14} />{t("在线创作")}
          </button>
        </div>
      </details>
    </div>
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
    <div className="flex flex-col flex-1 min-h-0 min-w-0 w-full gap-4">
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
