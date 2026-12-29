import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke } from "@tauri-apps/api/core";
import { ACTION, createTauriActionClient } from "../generated/action-client";
import { useI18n } from "../i18n";
import { copyToClipboard } from "../lib/clipboard";

const call = createTauriActionClient(invoke, { surface: "gui:local-models" });
type Engine = { id: string; installed: boolean; endpoint?: string; models?: string[] };
const button = "shrink-0 rounded-lg px-3 py-2 font-medium text-accent bg-accent/10 hover:bg-accent/15 disabled:opacity-50";

// 只拼接普通模型名。排除云标签、相对路径和终端元字符。
function canRun(name: string) {
  return typeof name === "string" && /^[a-z0-9][a-z0-9._/-]*(?::[a-z0-9][a-z0-9._-]*)?$/i.test(name)
    && !/(cloud|\.\.|\/\.)/i.test(name);
}

export function LocalModels({ codex }: { codex: boolean }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [engines, setEngines] = useState<Engine[]>();
  const [chosen, setChosen] = useState("");
  const [message, setMessage] = useState("");
  const ollama = engines?.find(x => x.id === "ollama");
  const models = ollama?.endpoint === "http://127.0.0.1:11434/v1" ? ollama.models?.filter(canRun) ?? [] : [];
  const model = models.includes(chosen) ? chosen : models[0];
  const llama = engines?.find(x => x.id === "llamacpp")?.endpoint;
  const endpoint = llama && /^http:\/\/127\.0\.0\.1:\d{1,5}\/v1$/.test(llama) ? llama : "";

  async function inspect() {
    if (busy) return;
    setBusy(true);
    setMessage("");
    setEngines(undefined);
    try {
      const r = await call(ACTION.RUNTIME_LOCALLLM_INSPECT, {});
      if (!r.ok || !Array.isArray(r.result.engines)) throw new Error();
      setEngines(r.result.engines);
    } catch {
      setMessage(t("检测失败，请确认本机服务已启动后重试。"));
    } finally {
      setBusy(false);
    }
  }

  const row = (text: string, label: string) => (
    <div className="flex flex-wrap items-center gap-2">
      <code className="flex-1 break-all select-text">{text}</code>
      <button className={button} onClick={async () => setMessage(await copyToClipboard(text) ? t("已复制") : t("复制失败"))}>{label}</button>
    </div>
  );
  return (
    <section data-testid="local-models" className="space-y-3 rounded-card border border-ink-5/20 p-4 text-xs text-ink-2">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-ink-0">{t("本地模型")}</h3>
          <p className="mt-1">{t("检测本机的 Ollama 和 llama.cpp。不会下载模型或修改配置。")}</p>
        </div>
        <button className={button} disabled={busy} onClick={inspect} data-action-id={ACTION.RUNTIME_LOCALLLM_INSPECT}>
          {busy ? t("检测中…") : engines ? t("重新检测") : t("检测本机模型")}
        </button>
      </div>
      {model ? <>
        <select aria-label={t("本地模型")} value={model} onChange={e => { setChosen(e.target.value); setMessage(""); }}
          className="max-w-full rounded-lg border border-ink-5/20 bg-bg-1 p-2 text-ink-1">
          {models.map(m => <option key={m} value={m}>{m}</option>)}
        </select>
        {row("ollama run " + model, t("复制 Ollama 命令"))}
        {codex && row("codex --oss --local-provider ollama -m " + model, t("复制 Codex 命令"))}
        <p>{t("请确认终端连接本机 Ollama，再粘贴运行。Codex 需要支持工具调用的模型。")}</p>
      </> : engines && !endpoint && <p>{ollama?.endpoint
        ? t("没有可用的本地模型。请先在 Ollama 下载模型，再重新检测。")
        : t("未检测到本机服务。请启动 Ollama 或通过 U-King CLI 启动 llama.cpp，再重新检测。")}</p>}
      {endpoint && row(endpoint, t("复制 llama.cpp 地址"))}
      <div className="border-t border-ink-5/15 pt-3">
        <button type="button" className="text-accent hover:underline" onClick={() =>
          void openUrl("https://ollama.com/library").catch(() => setMessage(t("请在浏览器打开 https://ollama.com/library")))}>
          {t("浏览 Ollama 模型库")} ↗
        </button>
        <span className="ml-2">{t("在浏览器中选择模型。下载后回到这里重新检测。")}</span>
      </div>
      {message && <p role="status">{message}</p>}
    </section>
  );
}
