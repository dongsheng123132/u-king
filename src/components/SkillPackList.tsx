/**
 * 自带技能包清单 —— **装哪些由用户自己定**。
 *
 * 🔴 立项理由（客户 2026-08-18）：「有人抱怨我们安装了太多预制 skill，还无法删除。」
 * 那时确实只有装没有拆：16 个包一次性铺进 `~/.claude/skills` 等落点，
 * 动作表里跟 skill 相关的只有一条 install，界面上一个逐包开关都没有。
 *
 * 🔴 **挂在「技能包」页**（AI 创作 → 音乐与技能，`SkillPack` 下方、`Tutorial` 上方）。
 * 历史：曾挂在 U-Workspace 左栏「AI 专家」那一屏（`ExpertGallery`）；2026-10-04 专家墙下线，
 * 先把这张清单搬到这里，保住客户点名要的「能删」。
 *
 * 独立成文件是为了「一份实现」：以后哪里还要这张表，import 它，别再抄一份。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Download, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { ACTION, createTauriActionClient } from "../generated/action-client";
import { useI18n } from "../i18n";
import { cn } from "../lib/cn";

/** 走通用影核通道，不为技能包再开 tauri command。 */
const callAction = createTauriActionClient(invoke, {
  command: "action_parity_call",
  requestArgument: "request",
  surface: "desktop",
});

type PackRow = { name: string; what: string; installed: boolean; dirs: number };

/**
 * 自带技能包清单 —— **装哪些由用户自己定**。
 *
 * 🔴 立项理由（客户 2026-08-18）：「有人抱怨我们安装了太多预制 skill，还无法删除。」
 * 那时确实只有装没有拆：16 个包一次性铺进 `~/.claude/skills` 等落点，
 * 动作表里跟 skill 相关的只有一条 install，界面上一个逐包开关都没有。
 *
 * 这张表就是那句「能删能装就行，用户自己定」的落点：
 *  - `installed` 判据是**磁盘上真有那个目录**，不是「我们调过 install」——
 *    部分目标写入失败时，刷新仍会显示已完成的安装。
 *  - 删完立刻重扫，不做乐观更新：磁盘才是真相源
 */
export function SkillPackList({ onToast, refreshKey, onChanged }: {
  onToast: (s: string) => void;
  refreshKey?: unknown;
  onChanged?: () => void;
}) {
  const { t } = useI18n();
  const [rows, setRows] = useState<PackRow[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [error, setError] = useState("");
  const requestNumber = useRef(0);
  const [backups, setBackups] = useState<string[]>([]);
  const refresh = useCallback(async () => {
    const n = ++requestNumber.current;
    try {
      const env = await callAction(ACTION.RUNTIME_SKILLPACK_INSPECT, {});
      if (n !== requestNumber.current) return;
      if (!env.ok) throw new Error(env.error.message);
      setRows((env.result as { packs?: PackRow[] }).packs ?? []);
      setError("");
    } catch (e) {
      if (n === requestNumber.current) setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => void refresh(), [refresh, refreshKey]);

  const change = async (r: PackRow, remove: boolean) => {
    if (busy) return;
    setBusy(r.name);
    try {
      const action = remove ? ACTION.RUNTIME_SKILLPACK_UNINSTALL : ACTION.RUNTIME_SKILLPACK_INSTALL;
      const result = await callAction(action, { name: r.name }, { confirmed: true });
      if (!result.ok) throw new Error(result.error.message);
      if (remove) {
        const saved = Array.isArray(result.result.backups) ? result.result.backups.filter((v): v is string => typeof v === "string") : [];
        setBackups(saved);
        onToast(saved.length ? t("已移除 {name}，原文件已备份", { name: r.name }) : t("已删除 {name}", { name: r.name }));
      } else if (result.result.local_only === true) onToast(t("已导出到 {dir}，还没有装进 AI 工具。", { dir: String(result.result.default_dir) }));
      else onToast(r.installed ? t("已更新 {name}", { name: r.name }) : t("已装上 {name}", { name: r.name }));
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e));
    } finally {
      onChanged?.();
      await refresh();
      setBusy(null);
    }
  };

  const on = rows?.filter((r) => r.installed).length ?? 0;
  return (
    <section className="rounded-card border border-white/[0.06] bg-bg-2/70 px-5 py-4 space-y-3">
      <div>
        <h3 className="text-[13px] font-semibold text-ink-0">
          {t("自带技能包")}
          {rows && <span className="ml-1.5 text-[11px] font-normal text-ink-4">{t("装了 {on}/{all}", { on: String(on), all: String(rows.length) })}</span>}
        </h3>
        <p className="text-[11.5px] text-ink-4 mt-0.5">
          {t("启动时会更新已安装的原版技能。手改过的版本会保留，点“同步技能”可备份并覆盖到已安装的工具。")}
        </p>
      </div>
      {backups.length > 0 && (
        <div role="status" className="text-[12px] text-ink-2 break-all">
          {t("原文件已移到以下位置")}
          {backups.map(path => <div key={path} className="select-text font-mono">{path}</div>)}
        </div>
      )}
      {error ? (
        <div className="flex gap-3 text-[12px] text-ink-3" role="alert">
          <span>{error}</span>
          <button onClick={() => void refresh()} className="text-accent">{t("重试")}</button>
        </div>
      ) : !rows ? (
        <div className="text-[12px] text-ink-4">{t("正在查…")}</div>
      ) : (
        <div className="space-y-1">
          {rows.map((r) => (
            <div key={r.name} className="flex items-center gap-2.5 py-1.5 border-b border-white/[0.04] last:border-0">
              <span className={cn("w-1.5 h-1.5 rounded-full shrink-0", r.installed ? "bg-success-500" : "bg-ink-5/40")} />
              <div className="min-w-0 flex-1">
                <div className="text-[12px] text-ink-1 font-mono">{r.name}</div>
                <div className="text-[11px] text-ink-4 truncate" title={r.what}>{r.what}</div>
              </div>
              {r.installed && (
                <button
                  onClick={() => void change(r, false)}
                  disabled={!!busy}
                  data-action-id="runtime.skillpack.install"
                  className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md text-[11px] text-ink-3 hover:text-accent shrink-0 disabled:opacity-50"
                >
                  <RefreshCw size={12} /> {t("同步技能")}
                </button>
              )}
              <button
                onClick={() => void change(r, r.installed)}
                disabled={!!busy}
                data-action-id={r.installed ? "runtime.skillpack.uninstall" : "runtime.skillpack.install"}
                className={cn(
                  "inline-flex items-center gap-1 h-7 px-2.5 rounded-md text-[11px] shrink-0 disabled:opacity-50",
                  r.installed
                    ? "border border-white/[0.10] text-ink-3 hover:text-red-400 hover:border-red-400/40"
                    : "bg-accent text-white hover:bg-accent-600",
                )}
              >
                {busy === r.name ? <Loader2 size={12} className="animate-spin" /> : r.installed ? <Trash2 size={12} /> : <Download size={12} />}
                {busy === r.name ? t("处理中…") : r.installed ? t("删除") : t("装上")}
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

