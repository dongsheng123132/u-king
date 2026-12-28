import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { TerminalPage } from "./TerminalPage";
import type { TermRestore } from "./opencodex/term/useTermGroup";
import { startFileDrop } from "./lib/fileDrop";
import { useI18n } from "./i18n";

type Plan = { cwd: string; ticket: string | null; cmd: string | null; opening: boolean; live: string[] };

// Window URLs never authorise execution. The native window owns the single-use
// launch and decides which running tabs belong to this window after a reload.
export function TerminalWindow() {
  const { t } = useI18n();
  const [tabs, setTabs] = useState<TermRestore[]>();
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    startFileDrop();
    let alive = true;
    let timer: number;
    const end = Date.now() + 15000;
    const timeout = window.setTimeout(() => { alive = false; setFailed(true); }, 15000);
    const load = async () => {
      try {
        const plan = await invoke<Plan>("term_window_plan");
        if (!alive) return;
        if (plan.opening && Date.now() < end) {
          timer = window.setTimeout(load, 150);
          return;
        }
        if (plan.cwd) document.title = plan.cwd + " · U-CLI";
        const base = { cwd: plan.cwd || null, tool: null, cmd: null };
        setTabs(plan.ticket ? [{ ...base, cmd: plan.cmd, launchTicket: plan.ticket }]
          : plan.live.length ? plan.live.map(attachId => ({ ...base, attachId })) : [base]);
      } catch {
        if (alive) setFailed(true);
      }
      window.clearTimeout(timeout);
    };
    void load();
    return () => { alive = false; window.clearTimeout(timer); window.clearTimeout(timeout); };
  }, [retry]);

  return (
    <div className="h-screen w-screen bg-bg-0 overflow-hidden">
      {failed ? <button type="button" onClick={() => { setFailed(false); setRetry(n => n + 1); }}>
        {t("暂时无法连接终端，点击重新检查")}
      </button> : tabs && <TerminalPage active cwd={tabs[0].cwd ?? undefined} pendingRestores={tabs}
        pendingCmd={null} onConsumedCmd={() => {}} />}
    </div>
  );
}
