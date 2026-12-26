import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "../i18n";
import type { DeviceKey } from "../lib/types";

type Bill = { days: number; items: { cny: number }[] };
const periods = [1, 7, 30];

// 只在钱包或账单页可见时查。三个区间独立返回，某个区间失败不能显示成零元。
export function WalletUsage({ wallet, failed }: { wallet: DeviceKey | null; failed: boolean }) {
  const { t } = useI18n();
  const [result, setResult] = useState<{
    wallet: DeviceKey;
    totals: Partial<Record<number, number | null>>;
  }>();

  useEffect(() => {
    if (!wallet?.key || failed) return;
    let active = true;
    setResult({ wallet, totals: {} });
    for (const days of periods) {
      const update = (amount: number | null) => {
        if (active) setResult(prev => prev?.wallet === wallet
          ? { wallet, totals: { ...prev.totals, [days]: amount } } : prev);
      };
      invoke<Bill>("query_usage_breakdown", { apiKey: wallet.key, days })
        .then(bill => {
          if (bill.days !== days || !Array.isArray(bill.items)) return update(null);
          const sum = bill.items.reduce((total, row) => total + row.cny, 0);
          update(Number.isFinite(sum) ? sum : null);
        })
        .catch(() => update(null));
    }
    return () => { active = false; };
  }, [wallet, failed]);

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[12px] text-ink-2" aria-live="polite">
      <span className="font-medium">{t("虾盘云钱包实扣")}</span>
      {periods.map(days => {
        const amount = failed || (wallet && !wallet.key) ? null
          : result?.wallet === wallet ? result?.totals[days] : undefined;
        return (
          <span key={days} className="inline-flex gap-1.5 items-center">
            {t("近 {n} 天", { n: days })}
            <b className="font-mono tabular-nums font-semibold text-ink-1">
              {amount === null ? t("暂未查到") : amount === undefined ? "…" : "¥" + amount.toFixed(2)}
            </b>
          </span>
        );
      })}
    </div>
  );
}
