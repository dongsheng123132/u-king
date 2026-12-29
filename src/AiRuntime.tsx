// Windows 使用 ukrt，macOS 使用 macopt。体检、优化和复原均不依赖账号。
import { askConfirm } from "./lib/confirm";

import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import { useI18n } from "./i18n";
// 「AI 工具专项修复」：Codex 工作站下架后，「这个 agent 装好没 / 跑得起来没 / 配对没」
// 这半边能力接到这儿。独立组件，删它只动本文件 + lib.rs（去 agent_launch_probe）。
import { AgentRepair } from "./AgentRepair";
import { ACTION, createTauriActionClient } from "./generated/action-client";
// 使用数据面板（metrics.rs 的 GUI 投影）。同样是独立组件，删它只动本文件。
import { MetricsPanel } from "./components/MetricsPanel";
import { buildDoctorPrompt, type DoctorReport as Doctor } from "./airuntime/doctorPrompt";
import { APP_VERSION } from "./version";

const callAction = createTauriActionClient(invoke, {
  command: "action_parity_call",
  requestArgument: "request",
  surface: "desktop",
});

/** 云端下发的「AI 工具最新提示」（fetch_optimize_advice / advice.rs）。改服务器即热更新，不发 exe。 */
type Advice = { id: string; title: string; detail: string; url: string; severity: string };

/** 整机一览快照 —— 复用共享命令 hardware.rs::detect_hardware，只取展示字段。
 *  本模块自包含：不跨 import 别的功能页（守模块独立铁律），直接调后端命令即可。 */
type HwGlance = {
  ram_total_mb: number;
  gpu_name: string | null;
  gpu_vram_mb: number | null;
  gpu_accelerated: boolean;
  cpu_cores: number;
  recommend: { model_label: string; can_run_decent: boolean };
};

/** 每轮底座账单（src-tauri/src/context_bill.rs::context_bill 只读返回）。 */
type ContextBill = {
  claude_base_tokens: number;
  claude_skills: { dir: string; count: number; chars: number };
  claude_skills_off: { dir: string; count: number; chars: number };
  uking_skills: { dir: string; count: number; chars: number };
  memory_files: { key: string; path: string; bytes: number }[];
};

const MEMORY_LABEL: Record<string, string> = {
  claude_md: "全局 CLAUDE.md",
  agents_md: "全局 AGENTS.md",
  llms_txt: "U-King 说明书 llms.txt",
};

function fmtKb(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function fmtApproxTok(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/** 影核协议动作 runtime.command_guard.inspect 的共享状态；GUI 只投影，不自行判断 PATH。 */
type CommandGuard = {
  platform: string;
  shims_dir: string;
  conflicts: number;
  commands: { name: string; preferred_path: string | null; resolved_path: string | null; shadowed: boolean }[];
};

/** 影核协议动作 runtime.network.inspect 的共享状态；只显示脱敏后的配置，不做联网探测。 */
type RuntimeNetwork = {
  platform: string;
  system_proxy: string | null;
  environment_proxies: { name: string; endpoint: string }[];
  wsl: { executable_found: boolean; config_found: boolean; auto_proxy: boolean | null; mirrored_networking: boolean | null };
  warnings: string[];
};

/** 每个体检项的收益标签与量化口径。measured=实测(benchmarks/token-ab.md)，其余=估算。 */
const GAINS: Record<string, { tag: "省Token" | "防翻车" | "提速" | "基础"; note: string; measured?: boolean }> = {
  npmrc: { tag: "省Token", measured: true, note: "实测：含 deprecated 依赖的 npm install 少喂 AI ~145 token/次（581 字节），大项目更多" },
  "git-quotepath": { tag: "省Token", measured: true, note: "实测：中文目录的 git status 转义多喂 ~70 token/次，且转义码 AI 读不懂→易重读" },
  "claude-perms": { tag: "省Token", note: "每拦 1 次权限确认 ≈ 多耗 1 轮 API 往返（数千 token · 估算）" },
  "claude-md": { tag: "省Token", note: "AI 免重复摸索环境，每个会话省数千 token（估算）" },
  "ps-quiet": { tag: "省Token", note: "长命令输出刷屏进上下文，单次省数百 token（估算）" },
  acp: { tag: "防翻车", note: "GBK 乱码引发的重试，单次翻车 ≈ 上万 token + 3~10 分钟（估算）" },
  longpaths: { tag: "防翻车", note: "node_modules 深层路径翻车重试，单次 ≈ 上万 token（估算）" },
  "git-longpaths": { tag: "防翻车", note: "Git 深路径报错 → AI 多轮试错（估算）" },
  devmode: { tag: "防翻车", note: "pnpm 关着开发者模式会用 junction 兜底，通常不影响；仅 Next.js standalone 等硬要真软链才需要" },
  home: { tag: "防翻车", note: "中文/空格用户目录是大量工具的翻车根源" },
  path: { tag: "提速", note: "PATH 干净 = 命令解析更快更稳" },
  pwsh7: { tag: "提速", note: "PowerShell 7 的 UTF-8 支持远好于 5.1" },
  wt: { tag: "提速", note: "Windows Terminal 渲染 UTF-8/emoji 不出豆腐块" },
  git: { tag: "基础", note: "Claude Code 必需组件" },
  "git-bash": { tag: "基础", note: "Claude Code 的 Bash 工具依赖" },
  node: { tag: "基础", note: "AI CLI 工具运行时" },
  claude: { tag: "基础", note: "用装机向导一键安装" },
  codex: { tag: "基础", note: "用装机向导一键安装" },
};

const TAG_STYLE: Record<string, string> = {
  省Token: "bg-success-500/15 text-success-400",
  防翻车: "bg-danger-500/15 text-danger-400",
  提速: "bg-accent/15 text-accent",
  基础: "bg-white/[0.06] text-ink-3",
};

/** MB → "N GB"（整机一览用；本模块自包含不跨模块 import）。 */
function fmtGb(mb: number): string {
  return mb ? `${(mb / 1024).toFixed(0)} GB` : "—";
}

export function AiRuntime({ onToast, onGoSetup, onGoManage, onGoSkillPack, onAskAI }: { onToast?: (msg: string) => void; onGoSetup?: () => void; onGoManage?: () => void; onGoSkillPack?: () => void; onAskAI?: (prompt: string) => void }) {
  const { t } = useI18n();
  const [report, setReport] = useState<Doctor | null>(null);
  const [before, setBefore] = useState<number | null>(null);
  const [rank, setRank] = useState<{ report: Doctor; value: number | null }>();
  const ranking = useRef(false);
  const checkId = useRef(0);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [lastLog, setLastLog] = useState<string>("");
  const [advice, setAdvice] = useState<Advice[]>([]);
  const [hw, setHw] = useState<HwGlance | null>(null);
  const [contextBill, setContextBill] = useState<ContextBill | null>(null);
  const [commandGuard, setCommandGuard] = useState<CommandGuard | null>(null);
  const [runtimeNetwork, setRuntimeNetwork] = useState<RuntimeNetwork | null>(null);

  /** 体检引擎 = 平台：Windows 走 ukrt.exe，macOS 走原生 macopt（lib.rs::airuntime_doctor_routed）。
   *  这一个字段就够判平台了 —— 别在前端另起一套 platform 判定，两份判定迟早会漂。 */
  const isMac = report?.tool === "macopt";

  const doctor = useCallback(async (): Promise<Doctor | null> => {
    const id = ++checkId.current;
    setBefore(null);
    setRank(undefined);
    setBusy((b) => b ?? "doctor");
    try {
      const raw = await invoke<string>("airuntime_doctor");
      if (id !== checkId.current) return null;
      const d = JSON.parse(raw) as Doctor;
      if (!Array.isArray(d?.checks)) throw new Error(t("体检报告无效"));
      setReport(d);
      setErr(null);
      return d;
    } catch (e) {
      if (id === checkId.current) setErr(String(e));
      return null;
    } finally {
      if (id === checkId.current) setBusy((b) => (b === "doctor" ? null : b));
    }
  }, [t]);

  useEffect(() => {
    void doctor();
    return () => { checkId.current++; };
  }, [doctor]);

  const compareScore = async () => {
    if (!report || busy || ranking.current) return;
    ranking.current = true;
    const id = checkId.current;
    setBusy("rank");
    try {
      if (!await askConfirm(t("本次仅发送分数（{score}）、U-King 版本（{version}）和系统类型，向 U-King 查询排名。是否继续？",
        { score: report.score, version: APP_VERSION })) || id !== checkId.current) return;
      const request_id = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
      const r = await callAction(ACTION.RUNTIME_OPTIMIZER_RANK, { score: report.score, request_id }, {confirmed:true});
      const p = r.ok && r.result.score === report.score ? r.result.percentile : null;
      setRank({ report, value: typeof p === "number" && p >= 0 && p <= 100 ? p : null });
    } catch {
      setRank({ report, value: null });
    } finally {
      ranking.current = false;
      setBusy(null);
    }
  };

  // 云端「AI 工具最新提示」：只读探针命中的才返回；网络失败静默（回落内嵌兜底），不影响体检。
  useEffect(() => {
    invoke<Advice[]>("fetch_optimize_advice")
      .then(items => setAdvice(items ?? []))
      .catch(() => {});
  }, []);

  // 整机一览 + 每轮 Token 底座账单：只读扫描，失败静默，不影响体检主流程。
  const refreshBill = useCallback(() => {
    invoke<ContextBill>("context_bill").then(setContextBill).catch(() => {});
  }, []);
  useEffect(() => {
    invoke<HwGlance>("detect_hardware").then(setHw).catch(() => {});
    refreshBill();
  }, [refreshBill]);

  // 影核协议：桌面 GUI 与无头 CLI 只调用同一个 Action Core，不在前端复制 PATH 判定规则。
  useEffect(() => {
    callAction(ACTION.RUNTIME_COMMAND_GUARD_INSPECT, {})
      .then((envelope) => envelope.ok && setCommandGuard(envelope.result as unknown as CommandGuard))
      .catch(() => {});
  }, []);

  // 影核协议：不在 GUI 自己读环境变量；网络与 WSL 的状态与 CLI 来自同一只读 Action Core。
  useEffect(() => {
    callAction(ACTION.RUNTIME_NETWORK_INSPECT, {})
      .then((envelope) => envelope.ok && setRuntimeNetwork(envelope.result as unknown as RuntimeNetwork))
      .catch(() => {});
  }, []);

  const recheck = async () => {
    const after = await doctor();
    if (!after) {
      onToast?.(t("复查失败，请重新体检。"));
      return;
    }
    setBefore(report?.score ?? null);
    const remaining = after.checks.filter(c => c.status === "warn" || c.status === "fail").length;
    onToast?.(remaining ? t("复查完成，仍有 {n} 项可优化。", { n: remaining }) : t("未发现待优化项"));
  };

  const optimizeAll = async () => {
    if (busy) return;
    setBusy("optimize");
    let un: (() => void) | undefined;
    try {
      if (!await askConfirm(isMac
        ? t("将修复并优化本机配置，补装缺少的 Node 和 Git。复原配置不会卸载这些组件。继续吗？")
        : t("将修复并优化本机配置，补装缺少的 Node、Git 和 PowerShell 7。复原配置不会卸载这些组件。继续吗？"))) return;
      un = await listen<string>("uking:optimize_env", (e) => {
        setLastLog(prev => prev + "\n  " + String(e.payload));
      });
      const log1 = await invoke<string>("airuntime_run", { action: "fix" });
      setLastLog(log1);
      const log2 = await invoke<string>("airuntime_run", { action: "optimize" });
      setLastLog(
        log1 + "\n" + log2 + "\n\n" +
          (isMac
            ? t("[环境组件] 检查 / 补装 Node 与 Git（Apple 命令行开发者工具）…")
            : t("[环境组件] 检查 / 补装 Node、Git（含 Bash）与 PowerShell 7（首次需下载，请稍候）…"))
      );
      onToast?.(isMac ? t("正在补装缺失的环境组件（Git / Node）…") : t("正在补装缺失的环境组件（Git / Node / PowerShell 7）…"));
      let env: { node: string; git: string; pwsh: string; command_guard: string } = { node: "?", git: "?", pwsh: "?", command_guard: "?" };
      try {
        env = await invoke<{ node: string; git: string; pwsh: string; command_guard: string }>("optimize_env");
      } catch (e) {
        const failure = t("环境组件安装未完成：{e}", { e: String(e) });
        setLastLog(prev => prev + "\n" + failure);
        await doctor();
        onToast?.(failure);
        return;
      }
      const tag = (s: string) => (s === "ok" ? t("✔ 就绪") : s === "skip" ? t("— 跳过") : s.replace(/^fail:\s*/, "✖ "));
      // 哪几件事做了，以**后端返回的 skip** 为准，不在前端重算一遍平台规则：
      // Mac 上 pwsh / command_guard 都是 Windows 专属，后端返回 skip → 这里干脆不提。
      // 以前一律照排，于是 Mac 用户在「AI 优化大师」里看到的是「PowerShell 7：— 跳过」，
      // 一句跟他机器毫无关系的话（用户原话：「好像不对，优化 PowerShell 去了」）。
      const envParts = [
        t("Node：{node}", { node: tag(env.node) }),
        isMac ? t("Git：{git}", { git: tag(env.git) }) : t("Git（含 Bash）：{git}", { git: tag(env.git) }),
      ];
      if (env.pwsh !== "skip") envParts.push(t("PowerShell 7：{pwsh}", { pwsh: tag(env.pwsh) }));
      if (env.command_guard !== "skip") envParts.push(t("CLI 命令优先级：{guard}", { guard: tag(env.command_guard) }));
      setLastLog((prev) => prev + "\n\n" + t("[环境组件] ") + envParts.join(" · "));
      await recheck();
    } catch (e) {
      setErr(String(e));
      onToast?.(t("优化失败：{e}", { e: String(e) }));
    } finally {
      un?.();
      setBusy(null);
    }
  };

  // Windows 系统级修复仍需用户同意 UAC。
  const fixElevated = async () => {
    setBusy("elevated");
    try {
      if (!await askConfirm(t("启用长路径和开发者模式，需要管理员权限。"))) return;
      const out = await invoke<string>("airuntime_fix_elevated");
      setLastLog(out);
      await recheck();
    } catch (e) {
      // 常见是用户在 UAC 弹窗点了「否」——后端返回中文说明，直接透传给用户。
      onToast?.(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setBusy(null);
    }
  };

  const askAI = async () => {
    if (!report || busy !== null) return;
    setBusy("ask-ai");
    try {
      const prompt = buildDoctorPrompt(report);
      onAskAI?.(prompt);
      onToast?.(t("已生成体检草稿，核对后再发送。"));
    } finally {
      setBusy(null);
    }
  };

  const undo = async () => {
    if (busy) return;
    setBusy("undo");
    try {
      if (!await askConfirm(t("恢复上一次优化前的配置？已安装的组件会保留。"))) return;
      const out = await invoke<string>("airuntime_run", { action: "undo" });
      setLastLog(out);
      await doctor();
      onToast?.(t("已执行复原，请核对改动明细。"));
    } catch (e) {
      onToast?.(t("回滚失败：{e}", { e: String(e) }));
    } finally {
      setBusy(null);
    }
  };

  // —— 错误卡：ukrt 缺失/崩溃只影响本板块（进程级隔离） ——
  if (err && !report) {
    return (
      <div className="p-6 max-w-3xl">
        <h2 className="text-[15px] font-semibold text-ink-0 mb-3">{t("AI 优化大师")}</h2>
        <div className="rounded-card border border-danger-500/30 bg-danger-500/[0.06] p-4 text-[13px] text-ink-1">
          <div className="font-medium mb-1">{t("优化引擎未就绪")}</div>
          <div className="text-ink-3 break-all">{String(err)}</div>
          <button className="mt-3 px-3 py-1.5 rounded-card border border-white/10 hover:bg-white/[0.04]" onClick={() => void doctor()}>
            {t("重试")}
          </button>
        </div>
      </div>
    );
  }

  if (!report) {
    return (
      <div className="p-8 flex items-center gap-3 text-[13px] text-ink-3">
        <span className="inline-block w-3.5 h-3.5 rounded-full border-2 border-accent border-t-transparent animate-spin" />
        {t("正在扫描本机 AI 环境…（只读，不改任何配置）")}
      </div>
    );
  }

  const misses = report.checks
    .filter((c) => c.status === "warn" || c.status === "fail")
    .sort((a, b) => Number(b.status === "fail") - Number(a.status === "fail"));
  const passes = report.checks.filter((c) => c.status === "pass");
  const infos = report.checks.filter((c) => c.status === "info");
  const score = Number.isInteger(report.score) && report.score >= 0 && report.score <= 100 ? report.score : null;
  const currentRank = rank?.report === report ? rank : undefined;
  const nToken = misses.filter((c) => GAINS[c.id]?.tag === "省Token").length;
  const nCrash = misses.filter((c) => GAINS[c.id]?.tag === "防翻车").length;

  return (
    <div className="p-6 max-w-3xl space-y-4 overflow-y-auto h-full text-ink-0">
      {err && <div role="alert" className="text-xs text-danger-400 break-all">{err}</div>}
      {/* ===== 主仪表盘 ===== */}
      <div className="rounded-xl border border-white/[0.08] bg-bg-2 shadow-card p-5 flex flex-wrap items-center gap-5">
        {score !== null && <div role="meter" aria-label={t("AI 战斗力")} aria-valuenow={score} aria-valuemin={0} aria-valuemax={100}
          className="relative flex h-28 w-28 shrink-0 items-center justify-center">
          <svg aria-hidden="true" viewBox="0 0 112 112" className="absolute inset-0 h-full w-full -rotate-90">
            <circle cx="56" cy="56" r="50" fill="none" stroke="currentColor" strokeWidth="8" className="text-ink-5/20"/>
            <circle cx="56" cy="56" r="50" fill="none" stroke="currentColor" strokeWidth="8" strokeLinecap="round" pathLength="100"
              strokeDasharray={score + " 100"} className={score === 0 ? "hidden" : score >= 90 ? "text-success-600" : "text-accent"} />
          </svg>
          <div className="text-center"><strong className="text-[32px] leading-tight tabular-nums">{score}</strong>
            <div className="text-[11px] text-ink-3">{t("AI 战斗力")}</div>
          </div>
        </div>}
        <div className="flex-1 min-w-[min(240px,100%)]">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="text-[16px] font-semibold text-ink-0">{t("AI 优化大师")}</div>
            {score !== null && before !== null && <span className="text-xs font-medium tabular-nums text-accent">
              {t("优化前后")} {before} → {score}
            </span>}
          </div>
          <div className="text-[12px] text-ink-3 mt-1">
            {t("已达标 ")}<b className="text-ink-0">{passes.length}</b>{t(" 项 · 可优化 ")}<b className="text-ink-0">{misses.length}</b>{t(" 项")}
          </div>
          {score !== null && !err && <div className="mt-2 flex flex-wrap items-center gap-2 text-xs" role="status">
            {currentRank?.value != null ? <span data-testid="optimizer-rank" className="rounded-lg bg-accent/10 px-2 py-1 font-semibold text-accent">
              {t("超过 {n}% 的参评成绩", { n: currentRank.value })}
            </span> : <>
              <button data-action-id={ACTION.RUNTIME_OPTIMIZER_RANK} disabled={!!busy}
                className="font-semibold text-accent hover:underline disabled:opacity-50" onClick={compareScore}>
                {busy === "rank" ? t("查询排名中…") : t("查看排名")}
              </button>
              <span className="text-ink-3">{currentRank ? t("未取得排名，保留本机分数。") : t("满分 100，确认后才报分")}</span>
            </>}
          </div>}
          {(nToken > 0 || nCrash > 0) && (
            <div className="flex items-center gap-1.5 mt-2 flex-wrap">
              {nToken > 0 && (
                <span className="text-[10.5px] px-2 py-0.5 rounded-md bg-success-500/12 text-success-600 dark:text-success-400">
                  {t("省 Token 空间：{n} 处", { n: nToken })}
                </span>
              )}
              {nCrash > 0 && (
                <span className="text-[10.5px] px-2 py-0.5 rounded-md bg-danger-500/12 text-danger-700 dark:text-danger-400">
                  {t("翻车隐患：{n} 项", { n: nCrash })}
                </span>
              )}
            </div>
          )}
          <div className="flex items-center gap-2 mt-3.5 flex-wrap">
            <button
              className="px-4 py-2 rounded-lg bg-accent hover:bg-accent-600 text-white text-[13px] font-medium shadow-sm disabled:opacity-40 transition-colors"
              disabled={busy !== null || misses.length === 0}
              onClick={() => void optimizeAll()}
            >
              {busy === "optimize" ? t("正在优化…") : misses.length === 0 ? t("未发现待优化项") : t("一键优化")}
            </button>
            <button
              className="px-3.5 py-2 rounded-lg border border-accent/35 bg-accent/[0.07] text-[12px] font-medium text-accent hover:bg-accent/[0.14] disabled:opacity-40 transition-colors"
              disabled={busy !== null || !onAskAI}
              title={t("在工作台打开体检草稿，核对后再发送")}
              onClick={() => void askAI()}
            >
              {t("让 AI 给优化建议")}
            </button>
            {report.tool !== "macopt" &&
              report.checks.some((c) => (c.id === "longpaths" || c.id === "devmode") && (c.status === "warn" || c.status === "fail")) && (
                <button
                  className="px-3.5 py-2 rounded-lg border border-accent/35 bg-accent/[0.07] text-[12px] font-medium text-accent hover:bg-accent/[0.14] disabled:opacity-40 transition-colors"
                  disabled={busy !== null}
                  title={t("启用长路径和开发者模式，需要管理员权限。")}
                  onClick={() => void fixElevated()}
                >
                  {busy === "elevated" ? t("提权中…") : t("管理员修复")}
                </button>
              )}
            <button
              className="px-3 py-2 rounded-lg border border-white/[0.10] text-[12px] text-ink-2 hover:bg-bg-3/70 disabled:opacity-40 transition-colors"
              disabled={busy !== null}
              onClick={() => void undo()}
            >
              {t("一键复原")}
            </button>
            <button
              className="px-3 py-2 rounded-lg text-[12px] text-ink-4 hover:text-ink-1 disabled:opacity-40 transition-colors"
              disabled={busy !== null}
              onClick={() => { void doctor(); refreshBill(); }}
            >
              {t("重新体检")}
            </button>
          </div>
        </div>
      </div>

      {/* ===== 可优化项 ===== */}
      {misses.length > 0 && (
        <div className="rounded-card border border-white/[0.06] bg-bg-2 shadow-card">
          <div className="px-4 py-2.5 border-b border-white/[0.06] text-[12px] font-medium text-ink-2">
            {t("可优化项（{n}）", { n: misses.length })}
          </div>
          <div className="divide-y divide-white/[0.04]">
            {misses.map((c) => {
              const g = GAINS[c.id];
              return (
                <div key={c.id} className="px-4 py-2.5 flex items-start gap-3">
                  <span className={"mt-0.5 text-[13px] " + (c.status === "fail" ? "text-danger-400" : "text-ink-4")}>
                    {c.status === "fail" ? "✖" : "△"}
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[13px] font-medium">{c.name}</span>
                      {g && <span className={"text-[10px] px-1.5 py-0.5 rounded " + TAG_STYLE[g.tag]}>{t(g.tag)}</span>}
                      {g?.measured && <span className="text-[10px] px-1.5 py-0.5 rounded bg-success-500/15 text-success-400">{t("实测")}</span>}
                    </div>
                    <div className="text-[11px] text-ink-3 mt-0.5">{c.detail}</div>
                    {g && <div className="text-[10px] text-ink-5 mt-0.5">{t(g.note)}</div>}
                    {c.fix_hint && <div className="text-[10px] text-accent/90 mt-1">{t("建议做法")} · {c.fix_hint}</div>}
                  </div>
                  {/* claude/codex 这类 AI 工具是重下载，交给装机向导（有进度 + 自动修复），
                      别在优化大师里静默硬装；git/node 已由「一键优化」直接补上。 */}
                  {(c.id === "claude" || c.id === "codex") && onGoSetup && (
                    <button
                      onClick={onGoSetup}
                      className="shrink-0 self-center px-2.5 py-1 rounded-card border border-accent/40 bg-accent/[0.08] text-[11px] text-accent hover:bg-accent/[0.16]"
                    >
                      {t("去「我的 AI」安装")}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {infos.length > 0 && (
        <div className="rounded-card border border-accent/20 bg-accent/[0.04]">
          <div className="px-4 py-2.5 border-b border-white/[0.06] text-[12px] font-medium text-ink-2">
            {t("环境提示")}
          </div>
          <div className="divide-y divide-white/[0.04]">
            {infos.map((c) => (
              <div key={c.id} className="px-4 py-2.5 flex items-start gap-2.5">
                <span className="mt-0.5 text-[12px] text-ink-4">·</span>
                <div className="min-w-0">
                  <div className="text-[12px] text-ink-2">{c.name}</div>
                  <div className="text-[11px] text-ink-4 mt-0.5">{c.detail}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ===== 每轮 Token 底座体检（直观解释「为什么说一句你好也要 2~3 万 tokens」） ===== */}
      {contextBill && (() => {
        const skillsEstTok = Math.round(contextBill.claude_skills.chars * 0.7);
        const memBytes = contextBill.memory_files.reduce((s, f) => s + f.bytes, 0);
        const memEstTok = Math.round(memBytes / 3);
        const extraEstTok = skillsEstTok + memEstTok;
        const totalEstTok = contextBill.claude_base_tokens + extraEstTok;
        const heavy = contextBill.claude_skills.count > 0 || memBytes > 8192;
        return (
          <div className="rounded-xl border border-white/[0.08] bg-bg-2 shadow-card p-4">
            <div className="flex items-center justify-between gap-2 flex-wrap mb-3">
              <div>
                <div className="text-[13px] font-semibold text-ink-0 flex items-center gap-2">
                  {t("每轮 Token 底座体检")}
                  <span className={
                    "text-[10.5px] font-medium px-2 py-0.5 rounded-full " +
                    (heavy
                      ? "bg-warning-500/12 text-warning-700 dark:text-warning-400"
                      : "bg-success-500/12 text-success-600 dark:text-success-400")
                  }>
                    {heavy ? t("有瘦身空间") : t("已很精简")}
                  </span>
                </div>
                <div className="text-[11px] text-ink-4 mt-0.5">
                  {t("每发一句话前，AI 都会把系统说明 + 已装技能包 + 全局记忆文件一起带进上下文")}
                </div>
              </div>
              <div className="text-right">
                <div className="text-[15px] font-semibold font-mono tabular-nums text-ink-0">
                  ~{fmtApproxTok(totalEstTok)} tokens
                </div>
                <div className="text-[10px] text-ink-4">{t("每轮固定底座估算")}</div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="rounded-lg border border-white/[0.06] bg-bg-1/70 px-3 py-2.5">
                <div className="text-[10.5px] text-ink-4">{t("Claude Code 系统底座")}</div>
                <div className="text-[14px] font-semibold font-mono tabular-nums text-ink-0 mt-0.5">
                  ~{fmtApproxTok(contextBill.claude_base_tokens)}
                </div>
                <div className="text-[10px] text-ink-4 mt-0.5">{t("官方内置工具定义（固定）")}</div>
              </div>
              <div className="rounded-lg border border-white/[0.06] bg-bg-1/70 px-3 py-2.5">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[10.5px] text-ink-4">{t("已启用技能包")}</span>
                  {onGoSkillPack && contextBill.claude_skills.count > 0 && (
                    <button
                      onClick={onGoSkillPack}
                      className="text-[10.5px] text-accent hover:underline"
                    >
                      {t("去精简")}
                    </button>
                  )}
                </div>
                <div className={"text-[14px] font-semibold font-mono tabular-nums mt-0.5 " + (contextBill.claude_skills.count > 0 ? "text-warning-700 dark:text-warning-400" : "text-success-600 dark:text-success-400")}>
                  {t("{n} 个", { n: contextBill.claude_skills.count })}
                  {skillsEstTok > 0 && <span className="text-[11px] font-normal ml-1">(~{fmtApproxTok(skillsEstTok)})</span>}
                </div>
                <div className="text-[10px] text-ink-4 mt-0.5">
                  {contextBill.claude_skills.count > 0
                    ? t("停用不常用技能包可立省每轮开销")
                    : t("0 个外挂技能 · 零额外负担")}
                </div>
              </div>
              <div className="rounded-lg border border-white/[0.06] bg-bg-1/70 px-3 py-2.5">
                <div className="text-[10.5px] text-ink-4">{t("全局记忆文件")}</div>
                <div className={"text-[14px] font-semibold font-mono tabular-nums mt-0.5 " + (memBytes > 8192 ? "text-warning-700 dark:text-warning-400" : "text-ink-0")}>
                  {contextBill.memory_files.length > 0 ? fmtKb(memBytes) : t("未发现")}
                  {memEstTok > 0 && <span className="text-[11px] font-normal ml-1">(~{fmtApproxTok(memEstTok)})</span>}
                </div>
                <div className="text-[10px] text-ink-4 mt-0.5">
                  {memBytes > 8192 ? t("偏大，建议精简无关规则") : t("体量健康")}
                </div>
              </div>
            </div>

            {contextBill.memory_files.length > 0 && (
              <div className="mt-2.5 pt-2.5 border-t border-white/[0.06] space-y-1">
                {contextBill.memory_files.map((f) => (
                  <div key={f.key} className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-ink-2 truncate" title={f.path}>
                      {t(MEMORY_LABEL[f.key] ?? f.key)}
                      <span className="text-ink-4 font-mono ml-1.5">{fmtKb(f.bytes)}</span>
                      {f.bytes > 8192 && (
                        <span className="ml-1.5 text-[10px] text-warning-700 dark:text-warning-400">{t("偏大")}</span>
                      )}
                    </span>
                    <button
                      onClick={() => void openPath(f.path).catch(() => onToast?.(t("无法打开该文件")))}
                      className="shrink-0 text-[11px] text-accent hover:underline"
                    >
                      {t("打开检查")}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })()}

      {/* 建议只展示证据。全量优化由页头显式发起。 */}
      <MetricsPanel onToast={onToast} />

      {/* ===== 硬件概览（去掉过时的本地大模型推荐语，保持简洁） ===== */}
      {hw && (
        <div className="rounded-xl border border-white/[0.08] bg-bg-2 shadow-card p-4">
          <div className="text-[12px] font-medium text-ink-2 mb-2.5 flex items-center gap-2">
            {t("整机一览")}
            <span className="text-[10px] text-ink-4">{t("· 本机硬件快照")}</span>
          </div>
          <div className="grid grid-cols-3 gap-2.5">
            <div className="rounded-lg border border-white/[0.06] bg-bg-1/70 px-3 py-2">
              <div className="text-[10px] text-ink-4">{t("内存")}</div>
              <div className="text-[14px] font-semibold text-ink-0 mt-0.5 tabular-nums">{fmtGb(hw.ram_total_mb)}</div>
            </div>
            <div className="rounded-lg border border-white/[0.06] bg-bg-1/70 px-3 py-2">
              <div className="text-[10px] text-ink-4">{t("显卡")}</div>
              <div className={"text-[14px] font-semibold mt-0.5 " + (hw.gpu_accelerated ? "text-success-600 dark:text-success-400" : "text-ink-0")}>
                {hw.gpu_accelerated ? (hw.gpu_vram_mb ? fmtGb(hw.gpu_vram_mb) : t("可加速")) : t("无独显")}
              </div>
              {hw.gpu_name && (
                <div className="text-[9.5px] text-ink-4 mt-0.5 truncate" title={hw.gpu_name}>{hw.gpu_name}</div>
              )}
            </div>
            <div className="rounded-lg border border-white/[0.06] bg-bg-1/70 px-3 py-2">
              <div className="text-[10px] text-ink-4">CPU</div>
              <div className="text-[14px] font-semibold text-ink-0 mt-0.5 tabular-nums">{t("{n} 核", { n: hw.cpu_cores })}</div>
            </div>
          </div>
        </div>
      )}

      {/* ===== CLI 命令优先级（影核协议 Action Core 的 GUI 投影） =====
          只在 Windows 出：`inspect_cli_command_guard` 的非 Windows 分支是个空壳
          （commands 恒为 []、conflicts 恒为 0），照渲染就会在 Mac 上显示
          「✓ 没有检测到启动器抢占」—— 一句**根本没查过**的绿话。宁可不出，不出错。 */}
      {commandGuard && commandGuard.platform === "windows" && (
        <div data-action-id={ACTION.RUNTIME_COMMAND_GUARD_INSPECT} className="rounded-card border border-white/[0.06] bg-bg-2 shadow-card p-4">
          <div className="flex items-start gap-2.5">
            <span className={"mt-0.5 text-[13px] " + (commandGuard.conflicts ? "text-danger-400" : "text-success-400")}>
              {commandGuard.conflicts ? "⚠" : "✓"}
            </span>
            <div className="min-w-0">
              <div className="text-[13px] font-medium">{t("AI 命令优先级")}</div>
              <div className="text-[11px] text-ink-3 mt-0.5 leading-relaxed">
                {commandGuard.conflicts
                  ? t("发现 {n} 个命令被旧启动器抢占；点「一键优化」会建立 U-King 安全转发器，原文件不会删除。", { n: commandGuard.conflicts })
                  : t("Claude / Codex / OpenClaw / Hermes 当前没有检测到启动器抢占。")}
              </div>
              {commandGuard.conflicts > 0 && (
                <div className="text-[10px] text-ink-5 mt-1.5 break-all">
                  {commandGuard.commands.filter((c) => c.shadowed).map((c) => `${c.name}: ${c.resolved_path}`).join(" · ")}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===== 网络 / WSL 代理体检（影核协议 Action Core 的 GUI 投影） =====
          同样只在 Windows 出：WSL 是 Windows 概念，且 `inspect_runtime_network` 的非 Windows
          分支全是 None/空 → Mac 上会显示「✓ 没有发现明显冲突」的假绿。Mac 的代理诊断由
          macopt::proxy_check() 出（会认小火箭/Clash 这些进程），落在上面的「环境提示」里。 */}
      {runtimeNetwork && runtimeNetwork.platform === "windows" && (
        <div data-action-id={ACTION.RUNTIME_NETWORK_INSPECT} className="rounded-card border border-white/[0.06] bg-bg-2 shadow-card p-4">
          <div className="flex items-start gap-2.5">
            <span className={"mt-0.5 text-[13px] " + (runtimeNetwork.warnings.length ? "text-danger-400" : "text-success-400")}>
              {runtimeNetwork.warnings.length ? "⚠" : "✓"}
            </span>
            <div className="min-w-0">
              <div className="text-[13px] font-medium">{t("网络与 WSL 代理")}</div>
              <div className="text-[11px] text-ink-3 mt-0.5 leading-relaxed">
                {runtimeNetwork.warnings.length
                  ? t("发现 {n} 个可能让终端 AI 工具表现不一致的配置；当前只检查，不会改代理。", { n: runtimeNetwork.warnings.length })
                  : t("当前进程代理配置没有发现明显冲突。")}
              </div>
              <div className="text-[10px] text-ink-5 mt-1.5 leading-relaxed">
                {runtimeNetwork.system_proxy ? `${t("系统代理")}：${runtimeNetwork.system_proxy}` : t("系统代理：未开启")}
                {runtimeNetwork.environment_proxies.length > 0 && ` · ${t("进程代理")}：${runtimeNetwork.environment_proxies.map((p) => `${p.name}=${p.endpoint}`).join(" · ")}`}
                {runtimeNetwork.wsl.executable_found && ` · WSL：${runtimeNetwork.wsl.auto_proxy === true ? "autoProxy ✓" : runtimeNetwork.wsl.auto_proxy === false ? "autoProxy 已关闭" : "autoProxy 使用默认值"}`}
              </div>
              {runtimeNetwork.warnings.map((warning) => (
                <div key={warning} className="text-[10px] text-danger-400/90 mt-1.5 leading-relaxed">{warning}</div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ===== 云端「AI 工具新坑速报」（改服务器 JSON 即热更新，不发 exe；只读探针命中才显示） ===== */}
      {advice.length > 0 && (
        <div className="rounded-card border border-white/[0.06] bg-bg-2 shadow-card">
          <div className="px-4 py-2.5 border-b border-white/[0.06] text-[12px] font-medium text-ink-2 flex items-center gap-2">
            {t("AI 工具新坑速报")}
            <span className="text-[10px] text-ink-5">{t("· 云端更新，无需升级 App")}</span>
          </div>
          <div className="divide-y divide-white/[0.04]">
            {advice.map((a) => (
              <div key={a.id} className="px-4 py-2.5 flex items-start gap-2.5">
                <span className={"mt-0.5 text-[13px] " + (a.severity === "warn" ? "text-danger-400" : "text-accent")}>
                  {a.severity === "warn" ? "⚠" : "💡"}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium">{a.title}</div>
                  <div className="text-[11px] text-ink-3 mt-0.5 whitespace-pre-wrap leading-relaxed">{a.detail}</div>
                  {a.url && (
                    <button
                      onClick={() => void openUrl(a.url).catch(() => {})}
                      className="mt-1.5 text-[11px] text-accent hover:underline"
                    >
                      {t("查看详情 →")}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ===== AI 工具专项修复（Codex 工作站下架后的去处） ===== */}
      <AgentRepair onToast={onToast} onGoSetup={onGoSetup} onGoManage={onGoManage} />

      {/* ===== 已达标（收起） ===== */}
      <details className="rounded-card border border-white/[0.06] bg-bg-2">
        <summary className="px-4 py-2.5 text-[12px] text-ink-3 cursor-pointer select-none">
          {t("已达标（{n}）", { n: passes.length })}
        </summary>
        <div className="px-4 pb-3 space-y-1">
          {passes.map((c) => (
            <div key={c.id} className="text-[11px] text-ink-4">
              <span className="text-success-400 mr-1.5">✔</span>
              {c.name} · {c.detail}
            </div>
          ))}
        </div>
      </details>

      {/* ===== 本次改动明细 ===== */}
      {lastLog && (
        <details className="rounded-card border border-white/[0.06] bg-bg-2" open>
          <summary className="px-4 py-2.5 text-[12px] text-ink-3 cursor-pointer select-none">{t("本次改动明细")}</summary>
          <pre className="px-4 pb-3 text-[11px] text-ink-3 whitespace-pre-wrap leading-relaxed">{lastLog}</pre>
        </details>
      )}

      <div className="text-[10px] text-ink-5 pb-2">
        {/* 引擎名和 journal 落点都随平台走：Mac 是 macopt，写死 ukrt 会让 Mac 用户照着去找一个
            根本不存在的目录（~/.uking/ukrt/journal），也让「引擎 ukrt」这个 Windows 名字凭空出现。 */}
        {t("体检为只读操作 · 所有优化改前留底（~/.uking/{tool}/journal）· 「一键复原」按次回滚 · 引擎 {tool} v{ver}", {
          tool: report.tool || "ukrt",
          ver: report.version,
        })}
      </div>
    </div>
  );
}
