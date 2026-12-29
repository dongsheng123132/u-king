import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "../i18n";
import { askConfirm } from "../lib/confirm";

type Status = { on_proxy: boolean; running: boolean; direct: boolean; model: string; label: string };
type Route = { kind: "xiapan" | "custom"; model: string; base_url?: string; key?: string };

async function readStatus() {
  const status = await invoke<Status>("codex_proxy_status");
  if (typeof status?.on_proxy !== "boolean") throw new Error();
  return status;
}

// 即使检测不到 Codex，已有路由也要能关闭。实际启停、备份和恢复仍由 codex_proxy.rs 负责。
export function CodexRouteCard({ installed, onChanged }: { installed: boolean; onChanged: () => void }) {
  const { t } = useI18n();
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState("");
  const [custom, setCustom] = useState(false);
  const [model, setModel] = useState("");
  const [base, setBase] = useState("");
  const [key, setKey] = useState("");

  useEffect(() => {
    let active = true;
    readStatus().then(s => { if (active) setStatus(s); }, () => {})
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, []);

  async function apply(route: Route | null) {
    if (busy || !status) return;
    setBusy(true);
    setMessage("");
    try {
      if (!await askConfirm(route
        ? t("切换会改写本机 Codex 配置，后续使用可能计费。继续吗？")
        : t("关闭路由并恢复之前的 Codex 配置？"))) return;
      if (route) await invoke("codex_proxy_start", { route });
      else await invoke("codex_proxy_stop");
      setKey("");
      setCustom(false);
      const next = await readStatus();
      setStatus(next);
      onChanged();
      setMessage(next.on_proxy === !!route && (!route || (next.running && (route.kind === "xiapan"
        ? next.direct : !next.direct && next.model === route.model)))
        ? t("配置已更新，请重启 Codex。")
        : t("路由状态与预期不符，请检查配置。"));
    } catch {
      setStatus(await readStatus().catch(() => null));
      setMessage(t("未能确认切换结果，请检查 Codex 配置。"));
    } finally {
      setBusy(false);
    }
  }

  if (!installed && !status?.on_proxy && !message) return null;
  const button = "px-3 py-2 rounded-lg border border-ink-5/30 text-xs hover:text-accent disabled:opacity-40";
  const input = "w-full min-w-0 rounded-lg bg-bg-1 border border-ink-5/30 px-3 py-2 text-xs";
  return (
    <section data-testid="codex-route" className="space-y-3 rounded-card border border-ink-5/20 p-4">
      <h3 className="text-sm font-semibold text-ink-0">{t("Codex 模型路由")}</h3>
      <div className="text-xs text-ink-2 break-all" role="status">
        {!status ? busy ? t("检测中") : t("无法读取路由状态")
          : !status.on_proxy ? t("未启用")
          : <>{status.direct ? t("虾盘云直连") : status.running ? t("本地代理") : t("代理未运行")} · {status.label || status.model}</>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {!status && !busy && <button className={button} onClick={async () => {
          setBusy(true);
          setStatus(await readStatus().catch(() => null));
          setBusy(false);
        }}>{t("重试")}</button>}
        {installed && <>
          {/* 内置路由由后端固定为直连模型，不提供无效的模型选择。 */}
          <button className={button} disabled={busy || !status || (status.on_proxy && status.direct)}
            onClick={() => void apply({ kind: "xiapan", model: "deepseek-v4-flash" })}>{t("虾盘云直连")}</button>
          <button className={button} disabled={busy || !status} aria-expanded={custom}
            onClick={() => { setCustom(!custom); setKey(""); }}>{t("自定义端点")}</button>
        </>}
        {status?.on_proxy && <button className={button} disabled={busy}
          onClick={() => void apply(null)}>{t("关闭路由并恢复配置")}</button>}
      </div>
      {custom && installed && <form className="space-y-2" onSubmit={e => {
        e.preventDefault();
        if (!key.trim() || !base.trim() || !model.trim() || /["\\\r\n]/.test(model)) {
          setMessage(t("请检查端点、模型名和 API Key。"));
          return;
        }
        let url: URL;
        try {
          url = new URL(base.trim());
        } catch {
          setMessage(t("请检查端点、模型名和 API Key。"));
          return;
        }
        if (url.username || url.password || url.search || url.hash ||
          !(url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
          setMessage(t("请使用 HTTPS 或本机地址。"));
          return;
        }
        void apply({ kind: "custom", base_url: base.trim(), model: model.trim(), key: key.trim() });
      }}>
        <p className="text-xs text-ink-3">{t("使用自己的 OpenAI 兼容端点和密钥。配置保存在本机，需保持 U-King 运行。")}</p>
        <input required type="url" aria-label="Base URL" placeholder="https://example.com/v1" className={input}
          value={base} onChange={e => setBase(e.target.value)} />
        <div className="flex gap-2">
          <input required aria-label={t("模型名")} placeholder={t("模型名")} className={input}
            value={model} onChange={e => setModel(e.target.value)} />
          <input required aria-label="API Key" placeholder="API Key" type="password" autoComplete="off" className={input}
            value={key} onChange={e => setKey(e.target.value)} />
        </div>
        <button className={button} disabled={busy || !status}>{t("接入自定义端点")}</button>
      </form>}
      {message && <p className="text-xs text-ink-2" role="status">{message}</p>}
    </section>
  );
}
