import { useState, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Clapperboard, FolderOpen, Loader2, Mic, Play, Sparkles, Wallet } from "lucide-react";
import { ACTION, createTauriActionClient, type ActionInputMap } from "../generated/action-client";
import { useI18n } from "../i18n";
import { DiscussDraft, type DraftTarget } from "../opencodex/CreatorDraft";
import { askConfirm } from "../lib/confirm";

const call = createTauriActionClient(invoke, { surface: "desktop" });
type Kind = "tts" | "reel";
type Plan = { ready: boolean; blockers?: string[]; estimate_cny: number[]; billable_chars: number; shots?: number; video_count?: number };
type Draft = {
  text: string; voice: NonNullable<ActionInputMap["runtime.creator.plan"]["voice"]>; mode: "still" | "video"; ratio: "9:16" | "16:9";
  speech_model: "minimax-speech-2.8-turbo" | "minimax-speech-2.8-hd"; ambience: "auto" | "off";
  phase: string; error: string; plan?: Plan; file?: string; original?: string; reused?: boolean;
};
// Retain the current result across workspace navigation, without saving scripts in web storage.
const empty: Draft = { text: "", voice: "Cherry", mode: "still", ratio: "9:16", speech_model: "minimax-speech-2.8-turbo", ambience: "auto", phase: "", error: "" };
const drafts: Record<Kind, Draft> = { reel: { ...empty }, tts: { ...empty } };
const listeners = new Set<() => void>();
function subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }
function update(kind: Kind, patch: Partial<Draft>) {
  drafts[kind] = { ...drafts[kind], ...patch };
  listeners.forEach(fn => fn());
}

const reelTarget: DraftTarget = {
  kind: "reel",
  read: () => drafts.reel.phase ? null : drafts.reel.text,
  replace: text => update("reel", { text, original: drafts.reel.text || undefined, error: "", plan: undefined }),
};

const button = "inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/[0.10] px-3 h-9 text-[13px] text-ink-1 hover:bg-white/[0.04] disabled:opacity-50";
const primary = "inline-flex items-center justify-center gap-2 rounded-lg bg-accent px-4 h-10 text-[13px] font-semibold text-white hover:bg-accent-600 disabled:opacity-50";
const field = "rounded-lg border border-white/[0.10] bg-bg-3 px-3 py-2 text-[13px] text-ink-0";

type RecentFile = { file: string; modified: number };

function RecentWorks({ kind, open }: { kind: Kind; open: (file: string, reveal: boolean) => void }) {
  const { t, lang } = useI18n();
  const [items, setItems] = useState<RecentFile[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  async function show() {
    if (loading) return;
    if (items) { setItems(null); return; }
    setLoading(true);
    setError(false);
    try {
      const res = await call(ACTION.RUNTIME_CREATOR_RECENT, { kind });
      if (!res.ok || !Array.isArray(res.result.items)) { setError(true); return; }
      setItems(res.result.items as RecentFile[]);
    } catch { setError(true); }
    finally { setLoading(false); }
  }
  return <div className="border-t border-ink-3/15 pt-2 text-xs text-ink-2">
    <button className="inline-flex items-center gap-1.5 py-1.5 text-accent" disabled={loading}
      aria-expanded={!!items} data-testid="studio-recent" data-action-id={ACTION.RUNTIME_CREATOR_RECENT} onClick={() => void show()}>
      <FolderOpen size={15}/>{items ? t("收起本机作品") : t("查看本机最近作品")}
    </button>
    {loading && <span role="status">{t("正在检查文件…")}</span>}
    {error && <span role="alert">{t("无法读取本机作品，请稍后重试。")}</span>}
    {items && (items.length === 0 ? <p>{t("没有找到已完成的本机作品。")}</p> :
      <ul>{items.map(item => <li key={item.file} className="flex flex-wrap items-center gap-2 border-t border-ink-3/10 py-2">
        <div className="min-w-0 flex-1">
          <p className="font-medium text-ink-1">{kind === "tts" ? t("AI 配音") : t("AI 漫剧")} · {item.modified
            ? new Date(item.modified * 1000).toLocaleString(lang === "zh" ? "zh-CN" : "en", { dateStyle: "medium", timeStyle: "short" })
            : t("时间未知")}</p>
          <p className="mt-1 truncate text-ink-3" title={item.file}>{item.file.split(/[\\/]/).pop()}</p>
        </div>
        <button className={button} onClick={() => open(item.file, false)}>{t("播放")}</button>
        <button className={button} onClick={() => open(item.file, true)}>{t("在文件夹中显示")}</button>
      </li>)}</ul>)}
  </div>;
}

export default function Studio({ kind, onToast, onRecharge }: {
  kind: Kind; onToast: (s: string) => void; onRecharge: () => void;
}) {
  const { t } = useI18n();
  const d = useSyncExternalStore(subscribe, () => drafts[kind]);
  const { phase, text, voice, mode, ratio, speech_model, ambience, plan, file } = d;
  const comic = kind === "reel";
  const busy = !!phase;
  const example = comic ? t("小猫在雨里捡到一封信。\n它跟着脚印跑过石桥。\n桥那头，一只小狗正在等它。") : t("欢迎来到今天的故事。请闭上眼睛，听一听窗外的雨声。");
  const edit = (patch: Partial<Draft>) => update(kind, { ...patch, error: "", plan: undefined });
  const estimate = plan ? "¥" + [...new Set(plan.estimate_cny)].join(" – ¥") : "";
  const summary = !plan ? "" : !comic
    ? t("配音约 {n} 个计费字符", { n: plan.billable_chars })
    : plan.video_count
      ? t("{n} 张插画 · {m} 段云端视频 · 含配音和字幕", { n: plan.shots!, m: plan.video_count })
      : t("{n} 镜漫画 · 本机运镜 · 配音字幕 MP4", { n: plan.shots! });
  const voices: Record<Draft["voice"], string> = {
    Cherry: t("甜美女声"), Marcus: t("清朗男声"), Gentleman: t("温润男声"), LittleGirl: t("灵动童声"),
  };
  const hd = speech_model === "minimax-speech-2.8-hd";
  const quality = hd ? t("高清音质 HD") : t("标准音质");
  const price = t("预计 {price}，按虾盘云实际账单结算。", { price: estimate });

  async function run(task: "plan" | "script" | "submit" | "install") {
    if (drafts[kind].phase || !text.trim()) return;
    update(kind, { phase: "准备中…", error: "" });
    try {
      if (!await invoke<boolean>("prepare_music_runtime", { confirmed: false })) {
        if (!await askConfirm(t("需要 Node.js 20 或更高版本。现在安装便携版？不会提交作品。"))) return;
        if (!await invoke<boolean>("prepare_music_runtime", { confirmed: true })) throw new Error(t("运行环境尚未就绪，请联系技术支持。"));
      }
      if (task === "install") {
        if (!await askConfirm(t("安装剪辑和字幕工具 FFmpeg？完成后会重新检查，不会生成作品。"))) return;
        update(kind, { phase: "正在安装 FFmpeg…" });
        await invoke("install_capability_tool", { id: /Mac/.test(navigator.platform) ? "ffmpeg-full" : "ffmpeg" });
        task = "plan";
      }
      const input = { text, voice, speech_model, ...(comic ? { mode, ratio, ambience } : {}) };
      if (task === "plan") {
        const res = await call(ACTION.RUNTIME_CREATOR_PLAN, { ...input, kind });
        if (!res.ok) throw new Error(res.error.message);
        update(kind, { plan: res.result as Plan });
      } else if (task === "script") {
        if (!await askConfirm(t("将创意发给虾盘云写分镜，按文本用量扣费。这一步只写稿，不生成图片或视频。"), t("确认付费写分镜？"))) return;
        update(kind, { phase: "正在写分镜…" });
        const res = await call(ACTION.RUNTIME_CREATOR_REEL_SCRIPT, { text }, { confirmed: true });
        if (!res.ok) throw new Error(res.error.message);
        edit({ text: String(res.result.text), original: text });
      } else {
        if (!plan?.ready || !await askConfirm([summary, voices[voice] + " · " + quality, price, t("将提交所填内容，已完成的相同素材会优先复用。")].join("\n"), t("确认付费生成？"))) return;
        update(kind, { phase: comic ? "正在制作漫剧，可切换页面，请勿退出应用。" : "正在合成配音…" });
        const res = await call(comic ? ACTION.RUNTIME_CREATOR_REEL_SUBMIT : ACTION.RUNTIME_CREATOR_TTS_SUBMIT, input, { confirmed: true });
        if (!res.ok) throw new Error(res.error.message);
        update(kind, { file: String(res.result.file), reused: !!res.result.reused, plan: undefined });
        onToast(t("作品已保存到本机"));
      }
    } catch (e) {
      update(kind, { error: (e instanceof Error ? e.message : String(e)).replace(/^invalid_input: /, "") });
    } finally { update(kind, { phase: "" }); }
  }
  function open(path: string, reveal: boolean) {
    void invoke(reveal ? "reveal_produced_file" : "open_produced_file", { path })
      .catch(() => onToast(t("无法打开作品，请检查文件是否仍在本机。")));
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto pr-1 pb-5">
      <section className="mx-auto max-w-3xl space-y-4 rounded-card border border-white/[0.06] bg-bg-2 p-5">
        <div className="flex items-center gap-2">
          {comic ? <Clapperboard size={19} className="text-accent" /> : <Mic size={19} className="text-accent" />}
          <label htmlFor={kind} className="mr-auto font-semibold text-ink-0">{comic ? t("把故事变成漫剧") : t("把文字读成配音")}</label>
          <button className={button} onClick={onRecharge}><Wallet size={14} />{t("充值")}</button>
        </div>
        <p className="text-[13px] leading-relaxed text-ink-2">{comic ? t("每行一个镜头。可以只写一句话，也可以用「画面 | 旁白」分开写。") : t("输入要朗读的内容，生成可直接使用的 MP3。")}</p>
        {!text && <p className="text-xs text-accent">{t("第一次用？点「填入示例」，再点「免费预览费用」。预览不会提交作品。")}</p>}
        <textarea id={kind} value={text} maxLength={6000} rows={comic ? 6 : 5} disabled={busy}
          placeholder={example} onChange={e => edit({ text: e.target.value })}
          className={field + " block w-full resize-y leading-7 placeholder:text-ink-4 focus:border-accent/60 outline-none"} />
        <div className="flex flex-wrap items-center gap-2">
          {!text && <button className={button} disabled={busy} onClick={() => edit({ text: example })}>{t("填入示例")}</button>}
          {comic && <DiscussDraft target={reelTarget} disabled={busy} />}
          {d.original && <button className={button} disabled={busy} onClick={() => edit({ text: d.original, original: undefined })}>{t("恢复原稿")}</button>}
          <span className="ml-auto text-xs text-ink-3">{text.length} / 6000</span>
        </div>
        <div className="flex flex-wrap gap-2">
          {comic && <>
            <select className={field} aria-label={t("制作方式")} disabled={busy} value={mode} onChange={e => edit({ mode: e.target.value as Draft["mode"] })}>
              <option value="still">{t("漫画运镜 · 省钱")}</option><option value="video">{t("逐镜生成视频 · 费用较高")}</option>
            </select>
            <select className={field} aria-label={t("画幅")} disabled={busy} value={ratio} onChange={e => edit({ ratio: e.target.value as Draft["ratio"] })}>
              <option value="9:16">{t("竖屏 9:16")}</option><option value="16:9">{t("横屏 16:9")}</option>
            </select>
          </>}
          <select className={field} aria-label={t("音色")} disabled={busy} value={voice} onChange={e => edit({ voice: e.target.value as Draft["voice"] })}>
            {Object.entries(voices).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
          {voice === "LittleGirl" && <span className="self-center text-xs text-ink-2">{t("童声语速较慢，适合短台词。")}</span>}
        </div>
        <details key={"advanced-" + kind} className="group/advanced text-[13px] text-ink-2">
          <summary data-testid="studio-advanced" className="w-fit cursor-pointer hover:text-ink-0">
            {t("高级设置")}{hd && <span className="ml-2 font-medium text-accent group-open/advanced:hidden">{t("高清音质 HD")}</span>}
          </summary>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            {comic && <button className={button} disabled={busy || !text.trim()} data-action-id={ACTION.RUNTIME_CREATOR_REEL_SCRIPT}
              onClick={() => void run("script")}><Sparkles size={14} />{t("AI 写分镜 · 按量计费")}</button>}
            <select className={field} aria-label={t("配音音质")} disabled={busy} value={speech_model}
              onChange={e => edit({ speech_model: e.target.value as Draft["speech_model"] })}>
              <option value="minimax-speech-2.8-turbo">{t("标准音质")}</option>
              <option value="minimax-speech-2.8-hd">{t("高清音质 HD · 费用较高")}</option>
            </select>
            {comic && <label className="flex items-center gap-1.5">
              <input type="checkbox" className="accent-accent" disabled={busy} checked={ambience === "auto"}
                onChange={e => edit({ ambience: e.target.checked ? "auto" : "off" })} />
              {t("自动环境声")}
            </label>}
          </div>
        </details>
        <div className="flex flex-wrap items-center gap-3 border-t border-white/[0.08] pt-4">
          <div className="mr-auto flex-1 min-w-[170px] text-[13px] leading-6 text-ink-2">
            {plan ? <><p>{summary} · {quality}</p><strong className="text-ink-0">{price}</strong></> :
              !comic ? t("先免费核对用量，确认后才会扣费。") : mode === "still"
                ? t("默认只生成插画和配音，运镜与剪辑在本机完成。")
                : t("每张插画会作为首帧生成一段视频，按实际时长计费。")}
          </div>
          {!plan ? <button className={primary} disabled={busy || !text.trim()} data-action-id={ACTION.RUNTIME_CREATOR_PLAN} onClick={() => void run("plan")}>{t("免费预览费用")}</button>
            : !plan.ready ? <button className={button} disabled={busy} onClick={() => void run("install")}>{t("安装 FFmpeg")}</button>
            : comic ? <button className={primary} disabled={busy} data-action-id={ACTION.RUNTIME_CREATOR_REEL_SUBMIT} onClick={() => void run("submit")}>{t("生成漫剧")}</button>
            : <button className={primary} disabled={busy} data-action-id={ACTION.RUNTIME_CREATOR_TTS_SUBMIT} onClick={() => void run("submit")}>{t("生成配音")}</button>}
        </div>
        {plan?.blockers?.map(reason => <p className="text-sm text-danger-400" key={reason}>{t(reason)}</p>)}
        {busy && <div role="status" className="flex items-center gap-2 text-[13px] text-accent"><Loader2 size={14} className="animate-spin" />{t(phase)}</div>}
        {d.error && <p role="alert" className="break-words text-[13px] text-danger-400">{t(d.error)}</p>}
        {file && <div className="flex flex-wrap items-center gap-2 rounded-lg bg-bg-3 p-3 text-[13px] text-ink-1">
          <div className="min-w-0 flex-1"><div>{d.reused ? t("已取回原作品") : t("最近作品")}</div><p className="truncate text-xs text-ink-3" title={file}>{file.split(/[\\/]/).pop()}</p></div>
          <button className={button} onClick={() => open(file, false)}><Play size={13}/>{t("播放")}</button>
          <button className={button} onClick={() => open(file, true)}><FolderOpen size={13}/>{t("在文件夹中显示")}</button>
        </div>}
        <RecentWorks key={kind + (file ?? "")} kind={kind} open={open} />
      </section>
    </div>
  );
}
