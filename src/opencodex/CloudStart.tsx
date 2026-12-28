import { ArrowUpRight, Code2, Image as ImageIcon, Headphones, MessagesSquare, Terminal, Wallet } from "lucide-react";
import { creationSkills, skillIds, type SubTab } from "../lib/creationGroups";
import { useI18n } from "../i18n";
import { ASTRA, NEON, DEEPSEEK_FLASH } from "../lib/featuredModels";
import type { DeviceKey } from "../lib/types";
import { useXiapanModels } from "../lib/useXiapanModels";
import { patchSessionUiState } from "./sessionSaveBus";
import { useCreatorLauncher } from "./CreatorSkill";
import { useWorkbench } from "./store";

export function CloudStart({ home, wallet, lesson, onEnter, onCodex, onCreate, onSupport, onWallet, onRecharge, onRefresh }: {
  home?: string;
  lesson: React.ReactNode;
  wallet: DeviceKey | null;
  onEnter: () => void;
  onCodex: () => void;
  onCreate: (page: SubTab) => void;
  onSupport: () => void;
  onWallet: () => void;
  onRecharge: () => void;
  onRefresh: () => void;
}) {
  const { t } = useI18n();
  const { ready, launch } = useCreatorLauncher();
  const { state, addSession } = useWorkbench();
  const { groups } = useXiapanModels();
  const available = (id: string) => groups.some(group => group.items.some(item => item.id === id));
  const start = (model: string) => {
    if (!state.loaded || state.loadFailed) return;
    // 跟新建对话一样只建空白会话。home 仅供归档分组，不把主目录授权给助手。
    const id = addSession(home || ".", "uking", t("新对话"), "");
    patchSessionUiState(id, { engine: "uking", cloudModel: model });
    onEnter();
  };
  const link = "inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-ink-2 hover:bg-accent/[0.07] hover:text-accent";
  return (
    <section data-testid="cloud-start" className="rounded-xl border border-white/[0.10] bg-bg-2 p-4 shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-2" data-testid="toolhub-wallet">
          <button className="flex items-center gap-2 text-sm font-semibold text-ink-0 hover:text-accent" onClick={onWallet}>
            <Wallet size={16} className="text-accent" />{t("虾盘云钱包")}
          </button>
          <span aria-live="polite">{wallet?.balance ? t("设备钱包余额 {bal}", { bal: wallet.balance.text }) : t("余额暂不可用")}</span>
          {wallet?.balance && wallet.low_balance && <span className="text-warning-700 dark:text-warning-400">{t("可能不足一次请求")}</span>}
          <button className="px-1 py-1.5 text-accent hover:underline" onClick={onRefresh}>{wallet?.balance ? t("刷新余额") : t("重新查询")}</button>
          {wallet?.balance && <button data-testid="cloud-recharge" onClick={wallet.recharge_url ? onRecharge : onWallet} className="h-8 rounded-lg bg-accent px-4 font-semibold text-white hover:bg-accent-600">
            {wallet.recharge_url ? t("充值") : t("充值与钱包")}
          </button>}
        </div>
        <button className={link} data-testid="cloud-support" onClick={onSupport}><Headphones size={14} />{t("技术支持与反馈")}</button>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="text-sm font-semibold text-ink-0">{t("直接对话")}</h2>
        <p className="text-xs leading-relaxed text-ink-2">{t("直接聊天无需安装。发送后按用量计费，旗舰模型费用较高。")}</p>
      </div>
      <div className="mt-2 grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr))]">
        {[
          { id: DEEPSEEK_FLASH, title: "DeepSeek Flash", hint: t("日常提问、整理文字"), Icon: MessagesSquare },
          { id: ASTRA, title: "GPT-6.3 Astra", hint: t("写代码、查错误、做方案"), Icon: Code2 },
          { id: NEON, title: "Gemini 4 Neon", hint: t("看图、读资料、做分析"), Icon: MessagesSquare },
        ].filter(item => available(item.id)).map(({ id, title, hint, Icon }) => (
          <button key={id} data-testid={`cloud-${id}`} disabled={!state.loaded || state.loadFailed} onClick={() => start(id)}
            aria-label={t("开始对话") + " · " + title}
            className="flex items-center gap-2 rounded-xl border border-accent/20 bg-bg-1 p-3 text-left hover:border-accent/60 disabled:opacity-60">
            <Icon size={17} className="shrink-0 text-accent" />
            <span className="min-w-0 flex-1"><strong className="block text-sm text-ink-0">{title}</strong><span className="text-xs text-ink-2">{hint}</span></span>
            <ArrowUpRight size={15} className="shrink-0 text-accent" />
          </button>
        ))}
      </div>
      {lesson}
      <div className="-mx-2 mt-2 flex flex-wrap items-center gap-x-2">
        {available(ASTRA) && <button className={link} data-testid="cloud-codex" onClick={onCodex}><Terminal size={14} />{t("安装或配置 Codex CLI · Astra 6.3")}</button>}
        <details>
          <summary className="cursor-pointer px-2 text-xs text-ink-2 hover:text-accent" data-testid="cloud-creative">{t("创作与技能")}</summary>
          <div className="flex flex-wrap">
            <button className={link} data-testid="cloud-draw" onClick={() => onCreate("draw")}><ImageIcon size={14}/>{t("AI 作图")}</button>
            {skillIds.map(id => {
              const { icon: Icon, title } = creationSkills[id];
              return <button className={link} key={id} disabled={!ready} data-testid={"cloud-" + id} onClick={() => launch(id)}>
                <Icon size={14} />{t(title)}
              </button>;
            })}
            <button className={link} data-testid="cloud-cli" onClick={() => onCreate("skillpack")}><Code2 size={14} />{t("CLI 与技能")}</button>
          </div>
        </details>
      </div>
    </section>
  );
}
