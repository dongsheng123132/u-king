// U-Chat uses the existing video order, download and history commands. Opening
// a chat reads only local history. Continuing a job never calls generate_video.
import { useEffect, useState, useSyncExternalStore } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { Clapperboard, Download, Play, RotateCcw } from "lucide-react";
import { VIDEO_MODELS } from "./lib/models";
import { askConfirm } from "./lib/confirm";
import { useI18n } from "./i18n";

type VideoItem = {
  id: number;
  prompt: string;
  model: string;
  task_id: string;
  status: string;
  have_video: boolean;
  error?: string | null;
};

type State = { items: VideoItem[]; ready: boolean; active?: string; error?: string; unknown?: string };
let state: State = { items: [], ready: false };
const listeners = new Set<() => void>();
function subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }
function update(patch: Partial<State>) {
  state = { ...state, ...patch };
  listeners.forEach(fn => fn());
}
let serial = 0;
async function refresh() {
  const request = ++serial;
  try {
    const items = await invoke<VideoItem[]>("list_video_history");
    if (request === serial) update({ items, ready: true });
  } catch {
    if (request === serial) update({ ready: false });
  }
}

const model = VIDEO_MODELS[0];
const button = "inline-flex h-8 items-center gap-1.5 rounded-lg border border-ink-5/30 px-3 text-xs text-ink-1 hover:text-accent disabled:opacity-50";

export function Video({ text, sessionId, onToast }: {
  text?: string; sessionId: string; onToast: (s: string) => void;
}) {
  const { t } = useI18n();
  const { items, ready, active, error, unknown } = useSyncExternalStore(subscribe, () => state);
  const [player, setPlayer] = useState<{ id: number; url: string }>();
  useEffect(() => { void refresh(); }, []);
  const matches = (item: VideoItem) => item.model === model.id && item.prompt === text &&
    (item.have_video || item.status !== "failed");
  const list = text ? items.filter(matches).slice(0, 1) : items;
  const fee = model.price5s == null ? t("价格以服务器实际扣费为准。")
    : t("预估约 ¥{price} / 5 秒（按 480p，实扣以服务器为准）", { price: model.price5s.toFixed(1) });

  async function submit() {
    if (!text || state.active || state.unknown === text || !state.ready || state.items.some(matches)) return;
    update({ active: sessionId, error: undefined });
    try {
      const price = t("本次使用 {model}，将从虾盘云钱包扣费。", { model: model.label });
      if (!await askConfirm([price, fee, text].join("\n\n"), t("确认付费生成视频？"))) return;
      await refresh();
      if (!state.ready || state.items.some(matches)) return;
      const id = await invoke<number>("generate_video", { prompt: text, model: model.id, image: null });
      await refresh();
      if (state.items.some(item => item.id === id && item.have_video)) onToast(t("视频生成完成"));
    } catch {
      update({ unknown: text, error: t("请先核对视频记录和账单，勿重复提交。") });
    } finally {
      await refresh();
      update({ active: undefined });
    }
  }
  async function retry(id: number) {
    if (state.active) return;
    update({ active: sessionId, error: undefined });
    try {
      await invoke("resume_video", { id });
    } catch (e) {
      onToast(t("原任务暂时还没下载下来：") + String(e));
    } finally {
      await refresh();
      update({ active: undefined });
    }
  }
  async function play(id: number) {
    try { setPlayer({ id, url: convertFileSrc(await invoke<string>("read_video", { id })) }); }
    catch (e) { onToast(t("无法播放：") + String(e)); }
  }
  async function save(id: number) {
    try {
      const path = await invoke<string | null>("export_video", { id });
      if (path) onToast(t("已保存到：") + path);
    } catch (e) { onToast(t("保存失败：") + String(e)); }
  }

  return <div className="mt-2 space-y-2 text-xs text-ink-2">
    {!ready ? <button className={button} disabled={!!active} onClick={() => void refresh()}>{t("重新读取")}</button>
      : !list.length && (text ? <div className="flex flex-wrap items-center gap-2">
        <button data-action-id="runtime.creator.video.submit" onClick={() => void submit()} disabled={!!active || unknown === text}
          className="inline-flex h-9 items-center gap-2 rounded-lg bg-accent px-3 font-medium text-white hover:bg-accent-600 disabled:opacity-50">
          <Clapperboard size={15}/>{t("生成视频")}
        </button>
        <span>{fee}</span>
      </div> : <p>{t("没有找到已完成的本机作品。")}</p>)}
    {active && <p role="status">{t("正在处理视频，请勿重复提交。")}</p>}
    {error && (!text || unknown === text) && <p role="alert">{error}</p>}
    {list.map(it => <div key={it.id} className="space-y-2 border-t border-ink-5/20 py-2">
      {!text && <p className="break-words text-ink-1">{it.prompt}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto break-all">{t("任务号")} · {it.task_id}</span>
        {it.have_video ? <>
          <button className={button} onClick={() => void play(it.id)}><Play size={13} />{t("播放视频")}</button>
          <button className={button} onClick={() => void save(it.id)}><Download size={13}/>{t("下载")}</button>
        </> : it.status === "failed" ? <span>{it.error || t("视频生成失败")}</span> :
          <button className={button} disabled={!!active} onClick={() => void retry(it.id)}>
            <RotateCcw size={13}/>{it.status === "running" ? t("继续查询") : t("重试下载（不重新扣费）")}
          </button>}
      </div>
      {player?.id === it.id && <video className="max-h-72 max-w-full rounded-lg" src={player.url} controls />}
    </div>)}
  </div>;
}
