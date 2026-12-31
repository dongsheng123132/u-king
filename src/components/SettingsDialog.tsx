/**
 * 统一设置弹层 —— 侧栏顶部的齿轮打开。
 *
 * 2026-12-31 用户反馈「中英文和深浅色切换比较隐藏，入口统一一下」：
 * 以前语言/主题/检查更新/支持散在三处（侧栏底部折叠态的小图标、侧栏页脚「设置」、AI 设置页最底下那一行），
 * 用户要到页面最底下才找得到。现在只保留这一个入口，四组设置都摆在弹层里：
 * 外观（浅色/深色）· 语言（中文/English）· 更新（版本/检查更新/立即升级）· 支持与关于。
 *
 * 独立可插拔：只靠 props 通信，不读后端；删它只动 App.tsx（import + 一个 state）和 Sidebar.tsx（齿轮）。
 */
import { useEffect, useRef, type ReactNode } from "react";
import {
  ArrowUpCircle,
  Check,
  Globe,
  History,
  Languages,
  LifeBuoy,
  Moon,
  RefreshCw,
  Settings,
  Shield,
  Sun,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import { cn } from "../lib/cn";

export type SettingsUpdate = {
  has_update: boolean;
  checked_ok: boolean;
  latest?: string;
  failed_attempts?: number;
} | null;

export function SettingsDialog({
  open,
  onClose,
  theme,
  onThemeChange,
  version,
  update,
  checking,
  onRecheck,
  updating,
  updatePct,
  onUpdate,
  onReinstall,
  onShowChangelog,
  onOpenFeedback,
  onOpenSite,
  onOpenRights,
}: {
  open: boolean;
  onClose: () => void;
  theme: "light" | "dark";
  onThemeChange: (t: "light" | "dark") => void;
  version: string;
  update?: SettingsUpdate;
  checking?: boolean;
  onRecheck?: () => void;
  updating?: boolean;
  updatePct?: number | null;
  onUpdate?: () => void;
  onReinstall?: () => void;
  onShowChangelog?: () => void;
  onOpenFeedback?: () => void;
  onOpenSite?: () => void;
  onOpenRights?: () => void;
}) {
  const { t, lang, setLang } = useI18n();
  const panelRef = useRef<HTMLDivElement>(null);
  // 宿主可能传内联 onClose；它每次重渲染都变，直接放依赖数组会在后台轮询刷新时
  // 反复把焦点抢回弹层，打断键盘导航。用 ref 取最新回调，只在打开时挂监听并聚焦一次。
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    panelRef.current?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (!open) return null;

  const hasUpdate = !!update?.has_update;
  const updateFailed = update?.failed_attempts ?? 0;
  const segment = (active: boolean) =>
    cn(
      "flex-1 inline-flex items-center justify-center gap-1.5 h-9 rounded-lg border text-[12.5px] font-medium transition-colors",
      active
        ? "border-accent/50 bg-accent/[0.12] text-accent"
        : "border-white/[0.08] bg-white/[0.02] text-ink-2 hover:text-ink-0 hover:bg-white/[0.05]",
    );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={t("设置")}
        data-testid="settings-dialog"
        className="w-full max-w-[440px] max-h-[85vh] overflow-auto rounded-card bg-bg-1 border border-white/[0.08] shadow-2xl outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.06]">
          <div className="flex items-center gap-2">
            <Settings size={16} className="text-accent" />
            <span className="text-[15px] font-semibold text-ink-1">{t("设置")}</span>
          </div>
          <button
            onClick={onClose}
            data-testid="settings-close"
            aria-label={t("关闭")}
            title={t("关闭")}
            className="w-7 h-7 grid place-items-center rounded text-ink-4 hover:text-ink-1 hover:bg-white/[0.06]"
          >
            <X size={16} />
          </button>
        </div>

        <div className="px-5 py-4 space-y-5">
          {/* 外观：深浅主题 */}
          <section>
            <h3 className="text-[11.5px] font-semibold uppercase tracking-wide text-ink-4 mb-2">
              {t("外观")}
            </h3>
            <div className="flex gap-2" role="group" aria-label={t("外观")}>
              <button
                type="button"
                aria-pressed={theme === "light"}
                data-testid="settings-theme-light"
                onClick={() => onThemeChange("light")}
                className={segment(theme === "light")}
              >
                <Sun size={14} />
                {t("浅色")}
                {theme === "light" && <Check size={13} />}
              </button>
              <button
                type="button"
                aria-pressed={theme === "dark"}
                data-testid="settings-theme-dark"
                onClick={() => onThemeChange("dark")}
                className={segment(theme === "dark")}
              >
                <Moon size={14} />
                {t("深色")}
                {theme === "dark" && <Check size={13} />}
              </button>
            </div>
          </section>

          {/* 语言 */}
          <section>
            <h3 className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-wide text-ink-4 mb-2">
              <Languages size={12} />
              {t("语言")}
            </h3>
            <div className="flex gap-2" role="group" aria-label={t("语言")}>
              {(["zh", "en"] as const).map((l) => (
                <button
                  key={l}
                  type="button"
                  aria-pressed={lang === l}
                  data-testid={`settings-lang-${l}`}
                  onClick={() => setLang(l)}
                  className={segment(lang === l)}
                >
                  {l === "zh" ? "中文" : "English"}
                  {lang === l && <Check size={13} />}
                </button>
              ))}
            </div>
          </section>

          {/* 更新 */}
          <section>
            <h3 className="text-[11.5px] font-semibold uppercase tracking-wide text-ink-4 mb-2">
              {t("更新")}
            </h3>
            <div className="rounded-lg border border-white/[0.08] bg-white/[0.02] px-3.5 py-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[12.5px] text-ink-1 font-medium">
                    {t("当前版本")} <span className="font-mono">v{version}</span>
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-ink-3" role="status">
                    {updating
                      ? updatePct == null
                        ? t("检查中…")
                        : t("升级中 {pct}%", { pct: updatePct })
                      : hasUpdate
                        ? updateFailed > 0
                          ? t("自动升级失败过 {n} 次，可下载官网安装包覆盖安装", { n: updateFailed })
                          : t("发现新版本 v{ver}", { ver: update?.latest ?? "" })
                        : update?.checked_ok === false
                          ? t("暂时检查不到更新")
                          : t("已是最新版本")}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {hasUpdate && onUpdate && (
                    updateFailed > 0 && onReinstall ? (
                      <button
                        type="button"
                        onClick={onReinstall}
                        disabled={updating}
                        className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-accent text-white text-[12px] font-semibold hover:bg-accent-600 disabled:opacity-60"
                      >
                        <ArrowUpCircle size={14} />
                        {t("下载安装包重装")}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={onUpdate}
                        disabled={updating}
                        className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-accent text-white text-[12px] font-semibold hover:bg-accent-600 disabled:opacity-60"
                      >
                        <ArrowUpCircle size={14} />
                        {t("立即升级")}
                      </button>
                    )
                  )}
                  {onRecheck && (
                    <button
                      type="button"
                      onClick={onRecheck}
                      disabled={checking || updating}
                      data-testid="settings-recheck"
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-white/[0.10] text-[12px] text-ink-2 hover:text-ink-0 hover:bg-white/[0.04] disabled:opacity-60"
                    >
                      <RefreshCw size={13} className={checking ? "animate-spin" : ""} />
                      {checking ? t("检查中…") : t("检查更新")}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* 支持与关于 */}
          <section>
            <h3 className="text-[11.5px] font-semibold uppercase tracking-wide text-ink-4 mb-2">
              {t("支持与关于")}
            </h3>
            <div className="rounded-lg border border-white/[0.08] bg-white/[0.02] divide-y divide-white/[0.06]">
              {onShowChangelog && (
                <SettingsRow icon={<History size={14} />} label={t("查看更新日志")} onClick={onShowChangelog} />
              )}
              {onOpenFeedback && (
                <SettingsRow icon={<LifeBuoy size={14} />} label={t("技术支持 · 报告问题")} onClick={onOpenFeedback} />
              )}
              {onOpenRights && (
                <SettingsRow icon={<Shield size={14} />} label={t("商用与版权说明")} onClick={onOpenRights} />
              )}
              {onOpenSite && (
                <SettingsRow icon={<Globe size={14} />} label={t("打开官网")} onClick={onOpenSite} />
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

function SettingsRow({ icon, label, onClick }: { icon: ReactNode; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full flex items-center gap-2.5 px-3.5 h-10 text-left text-[12.5px] text-ink-2 hover:text-ink-0 hover:bg-white/[0.04] first:rounded-t-lg last:rounded-b-lg transition-colors"
    >
      <span className="text-ink-4">{icon}</span>
      <span className="flex-1 min-w-0 truncate">{label}</span>
    </button>
  );
}
