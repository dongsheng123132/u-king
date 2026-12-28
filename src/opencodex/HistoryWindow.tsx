import { useEffect, useState } from "react";
import { useI18n } from "../i18n";

// Only rendering is bounded. Callers keep absolute row indices and the original
// arrays for saving, approvals, file collection, recovery and model context.
export function useHistoryWindow(length: number, active: boolean, firstApproval = -1) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const start = expanded ? 0 : Math.max(0, Math.min(length - 250, firstApproval < 0 ? length : firstApproval));
  useEffect(() => {
    if (!active || !start) return;
    const find = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") setExpanded(true);
    };
    window.addEventListener("keydown", find, true);
    return () => window.removeEventListener("keydown", find, true);
  }, [active, start]);
  const earlier = start > 0 && <button type="button" data-testid="earlier-history"
    className="w-full py-2 text-xs text-accent hover:underline"
    onClick={() => setExpanded(true)}>{t("显示更早的 {n} 条记录", {n:start})}</button>;
  return { start, earlier };
}
