import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { FolderOpen, Loader2, Music2, Play, Wallet } from "lucide-react";
import { useI18n } from "../i18n";
import { DiscussDraft, type DraftTarget } from "../opencodex/CreatorDraft";
import { askConfirm } from "../lib/confirm";

type SongTask = { task_id: string; files: string[]; message?: string };
type MusicState = {
  prompt: string;
  original?: string;
  lookup: string;
  phase: "idle" | "prepare" | "confirm" | "submit" | "fetch";
  tasks: SongTask[];
  error: string;
};

// 只持久化最近的任务号。草稿、文件路径和正在进行的调用在本次运行内跨页面保留。
const historyKey = "uking.music.taskIds";
function loadTasks(): SongTask[] {
  try {
    const ids: unknown[] = JSON.parse(localStorage.getItem(historyKey) || "[]");
    return [...new Set(ids.filter((id): id is string => typeof id === "string" && /^(?!sk-)[a-z0-9][a-z0-9._:-]{0,191}$/i.test(id)))].slice(0, 10).map(task_id => ({ task_id, files: [] }));
  } catch { return []; }
}
let state: MusicState = { prompt: "", lookup: "", phase: "idle", tasks: loadTasks(), error: "" };
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
function update(patch: Partial<MusicState>) {
  state = { ...state, ...patch };
  listeners.forEach(fn => fn());
}
const songTarget: DraftTarget = {
  kind: "music",
  read: () => state.phase === "idle" ? state.prompt : null,
  replace: prompt => update({ prompt, original: state.prompt || undefined, error: "" }),
};
function phaseError(error: unknown) {
  // 安装器可能返回包含本机路径的诊断信息。创作页只显示可操作的提示。
  if (state.phase === "prepare") return "运行环境尚未就绪，请联系技术支持。";
  return error instanceof Error ? error.message : String(error);
}
function remember(task: SongTask) {
  const previous = state.tasks.find(it => it.task_id === task.task_id);
  const files = task.files.length ? task.files : previous?.files ?? [];
  const tasks = [{ ...task, files }, ...state.tasks.filter(it => it !== previous)].slice(0, 10);
  update({ tasks });
  try { localStorage.setItem(historyKey, JSON.stringify(tasks.map(it => it.task_id))); }
  catch { /* 存储不可用时仍在页面上保留可复制的任务号。 */ }
}

export function Music({ onToast, onRecharge }: { onToast: (s: string) => void; onRecharge: () => void }) {
  const { t } = useI18n();
  const { prompt, original, lookup, phase, tasks, error } = useSyncExternalStore(subscribe, () => state);
  const busy = phase !== "idle";
  const fee = t("生成歌曲按次从虾盘云钱包扣费，一次可能得到多首，实扣以服务器为准。查询原任务不再扣费。");
  const example = t("写一首送给朋友的生日歌，中文女声，轻快的木吉他伴奏，副歌适合大家一起唱。");

  async function run(taskId: string | null) {
    const text = state.prompt.trim();
    if (state.phase !== "idle" || (taskId === null ? !text : !taskId.trim())) return;
    // 确认框也是异步的。先锁住入口，切页、连点都不能再次发起付费调用。
    update({ phase: "prepare", error: "" });
    let unlisten: (() => void) | undefined;
    try {
      if (!await invoke<boolean>("prepare_music_runtime", { confirmed: false })) {
        if (await askConfirm(t("做歌曲需要 Node.js 20 或更高版本。现在下载并安装便携版？这一步不会生成歌曲或扣费。")) !== true) return;
        if (!await invoke<boolean>("prepare_music_runtime", { confirmed: true })) {
          update({ error: "运行环境尚未就绪，请联系技术支持。" });
          return;
        }
      }
      update({ phase: taskId === null ? "confirm" : "fetch" });
      if (taskId === null) {
        if (await askConfirm(`${fee}\n\n${text}`, t("确认付费生成歌曲？")) !== true) return;
        update({ phase: "submit" });
        // 最终回执可能要等数分钟。先记下任务号，即使退出应用也能按号取回。
        unlisten = await listen<{ task_id: string }>("uking:music_task", ({ payload }) => {
          if (unlisten && payload.task_id) {
            remember({ task_id: payload.task_id, files: [] });
            update({ phase: "fetch", prompt: "" });
          }
        });
      }
      const result = await invoke<SongTask>("run_music", taskId === null
        ? { prompt: text, taskId: null, confirmed: true }
        : { prompt: "", taskId, confirmed: false });
      if (!result.task_id) {
        update({ error: "未收到任务号，请先核对订单，勿重复提交。" });
        return;
      }
      remember(result);
      update(taskId === null ? { prompt: "" } : { lookup: "" });
      if (result.files.length) onToast(t("歌曲已保存到本机"));
    } catch (e) {
      update({ error: phaseError(e) });
    } finally {
      update({ phase: "idle" });
      unlisten?.();
      unlisten = undefined;
    }
  }

  const open = (path: string, reveal: boolean) =>
    void invoke(reveal ? "reveal_produced_file" : "open_produced_file", { path }).catch(() => onToast(t("无法打开歌曲，请检查文件是否仍在本机。")));
  const button = "inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/[0.10] px-3 h-8 text-[12px] text-ink-1 hover:bg-white/[0.04] disabled:opacity-50";
  return (
    <div className="h-full min-w-0 space-y-3 overflow-y-auto pr-1 pb-5">
      <section className="space-y-3 rounded-card border border-white/[0.06] bg-bg-2 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Music2 size={18} className="text-accent" />
          <label htmlFor="music-prompt" className="mr-auto text-[15px] font-semibold text-ink-0">{t("用一句话写首歌")}</label>
          <button className={button} onClick={onRecharge}><Wallet size={13} />{t("充值")}</button>
        </div>
        <textarea id="music-prompt" rows={3} maxLength={2000} value={prompt} disabled={busy}
          onChange={e => update({ prompt: e.target.value })} placeholder={example}
          className="block w-full resize-y rounded-lg border border-white/[0.08] bg-bg-3 p-3 text-[13px] text-ink-0 placeholder:text-ink-4 focus:border-accent/50 outline-none" />
        <div className="flex flex-wrap items-center gap-3">
          {!prompt && <button className={button} disabled={busy} onClick={() => update({ prompt: example })}>{t("填入示例")}</button>}
          <DiscussDraft target={songTarget} disabled={busy} />
          {original && <button className={button} disabled={busy} onClick={() => update({ prompt: original, original: undefined })}>{t("恢复原稿")}</button>}
          <p className="flex-1 min-w-[180px] text-[12px] text-ink-3">{fee}</p>
          <button data-action-id="runtime.creator.music.submit" disabled={busy || !prompt.trim()} onClick={() => void run(null)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 h-9 text-[13px] font-semibold text-white hover:bg-accent-600 disabled:opacity-50">
            <Music2 size={14} />{t("生成歌曲")}
          </button>
        </div>
        {phase === "prepare" && <p role="status" className="text-xs text-accent">{t("正在准备歌曲运行环境…")}</p>}
        {(phase === "submit" || phase === "fetch") && (
          <div role="status" className="flex items-center gap-2 text-[13px] text-accent">
            <Loader2 size={15} className="shrink-0 animate-spin" />
            {phase === "submit" ? t("提交中…") : t("正在等待歌曲并下载，可以切换页面，勿重复提交。")}
          </div>
        )}
        {error && <p role="alert" className="break-words text-[13px] text-danger-400">{t(error)}</p>}
      </section>
      <section className="space-y-3 rounded-card border border-white/[0.06] bg-bg-2 p-4">
        <details>
          <summary data-testid="music-retrieve" className="w-fit cursor-pointer text-[13px] text-ink-2 hover:text-ink-0">{t("按任务号取回歌曲")}</summary>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input id="music-task" value={lookup} disabled={busy} aria-label={t("粘贴任务号")} placeholder={t("粘贴任务号")}
              onChange={e => update({ lookup: e.target.value })}
              className="min-w-0 flex-1 rounded-lg border border-white/[0.08] bg-bg-3 px-3 h-8 text-[12px] text-ink-0 focus:border-accent/50 outline-none" />
            <button className={button} disabled={busy || !lookup.trim()} onClick={() => void run(lookup.trim())}>{t("取回歌曲")}</button>
          </div>
        </details>
        {tasks.map(task => (
          <div key={task.task_id} className="space-y-2 border-t border-white/[0.08] pt-3 text-[12px] text-ink-2">
            <div className="flex items-center gap-2">
              <span className="flex-1 select-text break-all">{t("任务号")} · {task.task_id}</span>
              <button className={button} disabled={busy} onClick={() => void run(task.task_id)}>{t("继续查询")}</button>
            </div>
            {task.message ? t(task.message) : !busy && !task.files.length && t("可继续查询原任务，无需重新生成。")}
            {task.files.map(path => (
              <div key={path} className="flex flex-wrap items-center gap-2">
                <span title={path} className="min-w-0 flex-1 truncate">{path.split(/[\\/]/).pop()}</span>
                {/\.(mp3|wav)$/i.test(path) && <button className={button} onClick={() => open(path, false)}><Play size={13} />{t("播放")}</button>}
                <button className={button} onClick={() => open(path, true)}><FolderOpen size={13} />{t("在文件夹中显示")}</button>
              </div>
            ))}
          </div>
        ))}
      </section>
    </div>
  );
}
