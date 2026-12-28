import { lazy, type ReactNode, Suspense, useState } from "react";
import { ArrowUpRight, Image as ImageIcon, PanelsTopLeft, Terminal } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { creationSkills, skillIds, type SubTab } from "./lib/creationGroups";
import { useCreatorLauncher } from "./opencodex/CreatorSkill";
import { useI18n } from "./i18n";
import type { DeviceKey } from "./lib/types";

const Draw = lazy(() => import("./Draw").then(m => ({ default: m.Draw })));
const QrMerge = lazy(() => import("./QrMerge").then(m => ({ default: m.QrMerge })));

export function Create({ deviceKey, onToast, onRecharge, skills, initialSub: sub, onSelect }: {
  deviceKey: DeviceKey | null;
  onToast: (s: string) => void;
  onRecharge: () => void;
  skills: ReactNode;
  initialSub: SubTab;
  onSelect: (id: SubTab) => void;
}) {
  const { t } = useI18n();
  const { launch, ready } = useCreatorLauncher();
  const [visited, setVisited] = useState<SubTab[]>([sub]);
  function select(id: SubTab) {
    setVisited(prev => prev.includes(id) ? prev : [...prev, id]);
    onSelect(id);
  }
  const row = "flex min-h-9 shrink-0 items-center gap-2 rounded-lg px-3 text-left text-[13px] font-medium text-ink-2 hover:bg-bg-3 hover:text-accent aria-pressed:bg-accent/10 aria-pressed:text-accent";
  return (
    <div className="flex flex-col flex-1 min-h-0 min-w-0 w-full gap-3 lg:flex-row lg:gap-4">
      <nav aria-label={t("AI 创作")} data-testid="create-tools"
        className="flex shrink-0 flex-wrap items-center gap-1 lg:w-36 lg:min-h-0 lg:flex-col lg:flex-nowrap lg:items-stretch lg:overflow-y-auto">
        <button type="button" data-testid="create-canvas" title={t("在浏览器中打开 OpenTu 无限画布")}
          onClick={() => void openUrl("https://tu.u-claw.org.cn/").catch(() => onToast(t("无法打开在线画布，请检查默认浏览器。")))}
          className="flex min-h-9 shrink-0 items-center gap-2 rounded-lg bg-accent px-3 py-2 text-left text-white hover:bg-accent-600 lg:mb-2">
          <PanelsTopLeft size={16} />
          <span className="text-[13px] font-semibold">{t("在线画布")}<span className="hidden text-[11px] font-normal lg:block">OpenTu</span></span>
          <ArrowUpRight size={15} className="ml-auto" />
        </button>
        <button data-testid="create-draw" aria-pressed={sub === "draw"} className={row} onClick={() => select("draw")}>
          <ImageIcon size={15}/>{t("AI 作图")}
        </button>
        <div className="hidden mx-2 mt-2 border-t border-ink-5/30 px-1 pt-3 pb-1 text-xs font-medium text-ink-3 lg:block">{t("U-Chat 技能")}</div>
        <div className="hidden flex-col gap-1 lg:flex">
          {skillIds.map(id => {
            const { icon: Icon, title } = creationSkills[id];
            return <button key={id} data-testid={`create-${id}`} className={row} disabled={!ready} onClick={() => launch(id)}>
              <Icon size={15}/>{t(title)}
            </button>;
          })}
        </div>
        <select aria-label={t("U-Chat 技能")} data-testid="create-select" className="h-9 rounded-lg bg-bg-2 px-2 text-xs text-ink-1 lg:hidden"
          disabled={!ready} value="" onChange={e => { const id = skillIds.find(k => k === e.target.value); if (id) launch(id); }}>
          <option disabled value="">{t("U-Chat 技能")}</option>
          {skillIds.map(id => <option key={id} value={id}>{t(creationSkills[id].title)}</option>)}
        </select>
        <div className="hidden mx-2 my-2 border-t border-ink-5/30 lg:block" />
        <button data-testid="create-skillpack" aria-pressed={sub === "skillpack"} className={row} onClick={() => select("skillpack")}>
          <Terminal size={15}/>{t("CLI 与技能")}
        </button>
      </nav>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {(sub === "draw" || visited.includes("draw")) && <div className="flex-1 min-h-0 min-w-0" hidden={sub !== "draw"}>
          <Suspense fallback={null}><Draw deviceKey={deviceKey} onToast={onToast} onRecharge={onRecharge} onQr={() => select("qrmerge")} /></Suspense>
        </div>}
        {(sub === "qrmerge" || visited.includes("qrmerge")) && <div className="flex-1 min-h-0 min-w-0" hidden={sub !== "qrmerge"}>
          <Suspense fallback={null}><QrMerge deviceKey={deviceKey} onToast={onToast} onRecharge={onRecharge} /></Suspense>
        </div>}
        {(sub === "skillpack" || visited.includes("skillpack")) && <div className="min-h-0 min-w-0 flex-1 overflow-y-auto pr-1 pb-5" hidden={sub !== "skillpack"}>
          <Suspense fallback={null}>{skills}</Suspense>
        </div>}
      </div>
    </div>
  );
}
