import { BarChart3, Cpu, KeyRound, LifeBuoy, Plug, Settings, Wallet } from "lucide-react";
import { useI18n } from "../i18n";
import { cn } from "../lib/cn";

export type SettingsTab = "tools" | "providers" | "account" | "usage" | "local" | "advanced";
type Section = SettingsTab | "support";

export function SettingsTabs({ active, onSelect }: { active: Section; onSelect: (id: Section) => void }) {
  const { t, lang } = useI18n();
  const sections = [
    ["tools", t("工具分配"), t("哪个 AI 用哪家、用什么模型"), Plug],
    ["providers", t("供应商库"), t("增删改各家 API，所有 AI 共用一份"), KeyRound],
    ["account", t("账号 · 充值"), t("余额 · 充值 · 内置 Key · 一键配好"), Wallet],
    ["usage", t("用量账单"), t("钱花在哪了"), BarChart3],
    ["local", t("本地模型"), t("使用本机的 Ollama 或 llama.cpp"), Cpu],
    ["advanced", t("高级"), t("工具状态与 Codex 路由"), Settings],
    ["support", t("技术支持"), t("技术支持 · 报告问题 · 加微信找我们"), LifeBuoy],
  ] as const;

  return (
    <div role="group" aria-label={t("AI 设置")}
      className="inline-flex flex-wrap max-w-full p-1 gap-0.5 rounded-xl border border-white/[0.08] bg-bg-1/60">
      {sections.map(([id, label, hint, Icon]) => (
        <button
          key={id}
          data-testid={`manager-subtab-${id}`}
          aria-pressed={active === id}
          onClick={() => onSelect(id)}
          title={hint}
          className={cn(
            "inline-flex items-center justify-center whitespace-nowrap lg:gap-1.5 lg:px-3.5 h-10 rounded-lg text-[12.5px] transition-colors",
            lang === "en" ? "gap-1 px-1.5" : "gap-1.5 px-2",
            active === id
              ? "bg-accent/[0.14] text-accent font-semibold ring-1 ring-inset ring-accent/40"
              : "text-ink-2 hover:text-ink-0 hover:bg-white/[0.04]",
          )}
        >
          <Icon size={14} className={active === id ? "text-accent" : "text-ink-4"} />
          {label}
        </button>
      ))}
    </div>
  );
}
