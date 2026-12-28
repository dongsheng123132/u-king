/**
 * AI 创作 —— AI 作图 / 视频片段 / 漫剧 / 配音 / AI 歌曲 / CLI 与技能 / 海报二维码。
 *
 * 信息架构梳理：作图、视频片段和海报二维码是可直接使用的创作能力，统一放在核心入口「AI 创作」，
 * 不再散落在侧栏其它位置。（创作画布 2026-10-04 删除，见收敛方案证据表。）
 *
 * 本页只是壳：内部标签切换 + 懒挂载保活（访问过的 tab 用 display 切换不卸载，
 * 作图历史/视频轮询等页内状态不丢）。三个原页面（Draw/Video/QrMerge）保持独立、
 * 原路由不动（AI 专家页等深链仍可直达）。删除本页只需动 App.tsx + Sidebar（铁律④）。
 */
import { lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import { Clapperboard, PanelsTopLeft, Mic, ExternalLink, Image as ImageIcon, Music2, QrCode, Terminal } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { cn } from "./lib/cn";
import { useI18n } from "./i18n";
import type { DeviceKey } from "./lib/types";

const Draw = lazy(() => import("./Draw").then((m) => ({ default: m.Draw })));
const Video = lazy(() => import("./Video").then((m) => ({ default: m.Video })));
const Studio = lazy(() => import("./components/Studio"));
const Music = lazy(() => import("./components/Music").then((m) => ({ default: m.Music })));
const QrMerge = lazy(() => import("./QrMerge").then((m) => ({ default: m.QrMerge })));

/** 与 App.tsx 的 DeviceKey 同构（透传，不加工）。 */
export type SubTab = "draw" | "video" | "reel" | "tts" | "music" | "qrmerge" | "skillpack";

const SUBS: { id: SubTab; label: string; icon: typeof ImageIcon }[] = [
  { id: "draw", label: "AI 作图", icon: ImageIcon },
  // 视频是可被 CLI 编排复用的原子片段；这里直接提供视频片段入口。
  { id: "video", label: "视频片段", icon: Clapperboard },
  { id: "reel", label: "AI 漫剧", icon: PanelsTopLeft },
  { id: "tts", label: "AI 配音", icon: Mic },
  { id: "music", label: "AI 歌曲", icon: Music2 },
  { id: "qrmerge", label: "AI 海报二维码", icon: QrCode },
  { id: "skillpack", label: "CLI 与技能", icon: Terminal },
];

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
  const { t } = useI18n();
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
      {/* 创作功能栏只在这个唯一的创作入口出现；不在全局侧栏再放第二组入口。 */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 md:flex-row">
      <nav aria-label={t("AI 创作")} className="flex shrink-0 gap-1.5 overflow-x-auto md:w-36 md:flex-col md:overflow-y-auto md:overflow-x-hidden">
        {SUBS.map((s) => {
          const Icon = s.icon;
          const on = sub === s.id;
          return (
            <button
              key={s.id}
              data-testid={`create-${s.id}`}
              aria-pressed={on}
              onClick={() => go(s.id)}
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 px-3.5 h-9 rounded-lg border text-[13px] font-medium transition-colors md:w-full",
                on
                  ? "border-accent/40 bg-accent/[0.10] text-accent"
                  : "border-white/[0.08] text-ink-2 hover:bg-white/[0.04]",
              )}
            >
              <Icon size={14} />
              {t(s.label)}
            </button>
          );
        })}
        {/* 在线创作（2026-10-21 用户要求；2026-11-03 改名）：站外的创作站入口。
            站上不只是作图 —— 还有视频/画布等创作能力，所以不许再叫「在线作图」。 */}
        <button
          onClick={() => {
            void openUrl("https://tu.u-claw.org.cn/").catch(() => {});
          }}
          title={t("在线创作站：https://tu.u-claw.org.cn/（作图 / 视频 / 音乐，用浏览器打开）")}
          className="inline-flex shrink-0 items-center gap-1.5 px-3.5 h-9 rounded-lg border border-white/[0.08] text-ink-2 hover:bg-white/[0.04] md:w-full"
        >
          <ExternalLink size={14} />
          {t("在线创作")}
        </button>
      </nav>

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
    </div>
  );
}
