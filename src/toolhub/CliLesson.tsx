import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowRight, Check, ChevronDown, Copy, FileText, Terminal } from "lucide-react";
import { ACTION, createTauriActionClient } from "../generated/action-client";
import { useI18n } from "../i18n";
import { copyToClipboard } from "../lib/clipboard";
import type { ToolInfo } from "../App";

const call = createTauriActionClient(invoke, { surface: "gui:cli-lesson" });
const practiceCommands = new Map([["claude-code", "claude"], ["codex", "codex"], ["antigravity-cli", "agy"]]);
const primary = "inline-flex items-center justify-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-xs font-semibold text-white hover:bg-accent-600 disabled:opacity-50";
const link = "inline-flex items-center gap-1.5 rounded-lg px-2 py-2 text-xs font-medium text-accent hover:bg-accent/[0.08] disabled:opacity-50";
type Folder = { cwd: string; output: string | null; pristine: boolean };

async function inspect(id: string) {
  const r = await call(ACTION.RUNTIME_LESSON_INSPECT, { lesson_id: id });
  if (!r.ok) throw new Error(r.error.message);
  return r.result as unknown as Folder;
}

// No session, provider or message state is shared with chat. The parent keeps the
// attempt ID while navigating between the installer, home and other pages.
export function CliLesson({ tools, choice, setChoice, describe, detecting, open, setOpen, attempt, setAttempt, install, manage, onUseFolder }: {
  tools: ToolInfo[];
  choice: string;
  setChoice: (tool: string) => void;
  describe: (tool: ToolInfo) => string;
  detecting: boolean;
  open: boolean;
  setOpen: (value: boolean) => void;
  attempt: string | null;
  setAttempt: (id: string | null) => void;
  install: () => void;
  manage: () => void;
  onUseFolder: (tool: ToolInfo) => void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const installed = tools.filter(x => x.installed && practiceCommands.has(x.id));
  const tool = installed.find(x => x.id === choice) ?? installed[0];
  const agy = tool?.id === "antigravity-cli";
  const service = agy ? t("用自己的 Google 账号登录 agy") : tool && describe(tool);
  const launch = async () => {
    if (!tool || busy || detecting) return;
    setBusy(true);
    setError("");
    try {
      setChoice(tool.id);
      const plan = await call(ACTION.RUNTIME_TOOL_LAUNCH, { tool_id: tool.id }, { confirmed: true });
      if (!plan.ok) throw new Error(plan.error.message);
      const next = plan.result as { next?: string; launch_cmd?: string; message?: string };
      if (next.next !== "embedded_pty" || next.launch_cmd !== practiceCommands.get(tool.id)) {
        throw new Error(next.message || t("请先检查工具是否可以启动。"));
      }
      let id = attempt;
      if (!id) {
        id = Array.from(crypto.getRandomValues(new Uint8Array(8)), n => n.toString(16).padStart(2, "0")).join("");
        const created = await call(ACTION.RUNTIME_LESSON_PREPARE, { lesson_id: id }, { confirmed: true });
        if (!created.ok) throw new Error(created.error.message);
        setAttempt(id);
      }
      // The host resolves and verifies the lesson folder, never falling back to HOME.
      await invoke("open_terminal_window", { lessonId: id, cmd: next.launch_cmd });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return <div className="mt-3 rounded-xl border border-accent/20 bg-accent/[0.035]" data-testid="cli-lesson">
    <button type="button" className="flex w-full items-center gap-3 p-3 text-left hover:bg-accent/[0.04] rounded-xl"
      data-testid="lesson-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
      <Terminal size={19} className="shrink-0 text-accent" />
      <span className="min-w-0 flex-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <strong className="text-sm text-ink-0">{t("用终端处理文件")}</strong>
        <span className="text-xs text-ink-2">{t("用中文把 3 份示例记录整理成一张待办清单")}</span>
      </span>
      <span className="inline-flex items-center gap-1 text-xs font-medium text-accent">
        {open ? t("收起练习") : attempt ? t("继续练习") : t("试试 CLI")}
        <ChevronDown size={15} className={open ? "rotate-180" : ""} />
      </span>
    </button>
    {open && <div className="mx-3 border-t border-accent/15 py-3 text-xs text-ink-2 space-y-2">
      <p className="leading-relaxed">{t("周六市集有一项任务临时改期。用虚构记录练习，不需要选自己的文件夹。")}</p>
      {detecting ? <p>{t("正在检测已安装的工具…")}</p> : tool ? <>
        <p className="break-words">{service && <strong className="mr-2 text-ink-1">{service}</strong>}
          {t("沿用当前工具的账号和模型。发送后可能按量计费，练习不会切换配置。")}</p>
        <div className="flex flex-wrap items-center gap-2">
          {installed.length > 1 ? <select aria-label={t("练习工具")} className="bg-bg-1 border border-accent/20 rounded-lg p-2 text-ink-1"
            disabled={busy} value={tool.id} onChange={e => setChoice(e.target.value)}>
            {installed.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select> : <strong className="text-ink-1">{tool.name}</strong>}
          <button type="button" data-testid="lesson-launch" data-action-id={ACTION.RUNTIME_LESSON_PREPARE}
            onClick={launch} className={primary} disabled={busy}>
            {busy ? t("正在打开…") : attempt ? t("打开练习终端") : t("新建示例并打开终端")}<ArrowRight size={14} />
          </button>
          {!agy && <button type="button" className={link} onClick={manage} disabled={busy}>{t("查看模型设置")}</button>}
        </div>
        {attempt && <div className="flex flex-wrap gap-1 items-center">
          <CheckOutput id={attempt} key={attempt} />
          <button className={link} disabled={busy} onClick={() => onUseFolder(tool)}>{t("换自己的文件夹")}</button>
          <button className={link} disabled={busy} onClick={() => { setAttempt(null); setError(""); }}>{t("重新练习，保留原文件")}</button>
        </div>}
      </> : !tools.length ? <p>{t("未能读取工具列表，请先刷新。")}</p> : <>
        <p className="leading-relaxed">{t("先装 Claude Code 和必要环境。可选虾盘云或自有兼容 Key，连通测试和使用可能计费。已有配置会保留。")}</p>
        <button data-testid="lesson-install" className={primary} onClick={install}>{t("安装后继续练习")}<ArrowRight size={14} /></button>
      </>}
      {error && <p role="alert" className="break-words text-danger-700 dark:text-danger-400">{error}</p>}
    </div>}
  </div>;
}

function CheckOutput({ id }: { id: string }) {
  const { t } = useI18n();
  const [found, setFound] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    try {
      const { output } = await inspect(id);
      if (output && found) await invoke("open_produced_file", { path: output });
      setFound(!!output);
      setMessage(output ? t("请核对小林的截止时间是否改到了周三。") : t("未找到非空的待办清单。先看终端是否仍在运行或等待授权，不要重复发送。"));
    } catch (e) {
      setFound(false);
      setMessage(String(e));
    } finally {
      setBusy(false);
    }
  };
  return <>
    <button data-testid="lesson-check" data-action-id={ACTION.RUNTIME_LESSON_INSPECT} className={link} onClick={check} disabled={busy}>
      <FileText size={14} />{found ? t("打开待办清单") : t("核对结果")}
    </button>
    {message && <span role="status" className="text-xs text-ink-2 break-words">{message}</span>}
  </>;
}

// Keep the task out of shell commands, launch URLs and the user's chat history.
export function TerminalLesson({ id }: { id: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState<boolean | null>(null);
  const prompt = t("只读取当前目录的 3 份市集记录。按最新通知整理负责人、任务和截止时间，另存为「待办清单.txt」。保留原件，不覆盖已有文件。");
  return <section data-testid="lesson-guide" className="shrink-0 max-h-[42%] overflow-y-auto bg-bg-1 px-4 py-3 text-xs text-ink-2">
    <div className="flex flex-wrap items-center gap-x-2">
      <strong className="text-sm text-ink-0 mr-2">{t("周六市集 · 终端练习")}</strong>
      <button data-testid="lesson-copy" className={primary} onClick={async () => setCopied(await copyToClipboard(prompt))}>
        {copied ? <Check size={14} /> : <Copy size={14} />}{copied ? t("已复制") : t("复制练习提示")}
      </button>
      {copied && <span className="text-accent">{t("在 AI 输入框粘贴，确认后按回车")}</span>}
      <CheckOutput id={id} />
    </div>
    <p className="mt-2 select-text rounded-lg bg-bg-3 px-3 py-2 leading-relaxed text-ink-1">{prompt}</p>
    <p className="mt-2 leading-relaxed">{copied === false && t("复制失败，请手动选中上面的文字。")}
      {t("等 AI 工具出现输入框后再粘贴，核对后按回车。不要贴到系统命令行。发送可能计费，只允许访问练习目录。")}</p>
  </section>;
}
