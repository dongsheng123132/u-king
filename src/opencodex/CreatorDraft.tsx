import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import { ArrowUpRight, MessagesSquare } from "lucide-react";
import { useI18n } from "../i18n";
import { askConfirm } from "../lib/confirm";
import { type DraftTarget, getSessionUiState, patchSessionUiState, isSessionClosing } from "./sessionSaveBus";
import { useWorkbench } from "./store";

// Only the current in-memory editing session knows its destination. No tool calls,
// navigation on mount, file permissions or paid media actions in either direction.
export type { DraftTarget } from "./sessionSaveBus";

export const CreatorRoute = createContext<{
  home?: string;
  inChat: boolean;
  chat: () => void;
  edit: (kind: DraftTarget["kind"]) => void;
  toast: (message: string) => void;
} | null>(null);

export function DiscussDraft({ target, disabled }: { target: DraftTarget; disabled: boolean }) {
  const { t } = useI18n();
  const route = useContext(CreatorRoute);
  const { state, addSession, activate } = useWorkbench();
  const comic = target.kind === "reel";
  if (!route) return null;
  function start() {
    const text = target.read();
    if (!route || text === null || !state.loaded || state.loadFailed) return;
    const intro = comic
      ? t("帮我写或修改漫剧分镜，保留原意。每行一镜，格式为「画面 | 旁白」。只输出分镜正文，不生成图片或视频。")
      : t("帮我构思或修改一首原创歌曲，给出曲风、演唱风格和歌词。只输出可用于制作的文字，暂不生成歌曲。");
    const draft = text.trim() ? text + "\n\n" + intro : intro + "\n\n" + t("我的想法是");
    const pending = state.tasks.find(task => {
      const saved = getSessionUiState(task.id);
      return saved.creator === target && saved.engine === "uking" && saved.draft === draft && !isSessionClosing(task.id);
    });
    if (pending) activate(pending.id);
    else {
      const id = addSession(route.home || ".", "uking", t("新对话"), "");
      patchSessionUiState(id, { engine: "uking", draft, creator: target });
    }
    route.chat();
  }
  return <button type="button" data-testid="creator-discuss" onClick={start}
    disabled={disabled || !state.loaded || state.loadFailed}
    title={t("带到 U-Chat 输入框，手动发送后按所选模型计费。")}
    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-accent/25 px-3 text-[13px] font-medium text-accent hover:bg-accent/[0.06] disabled:opacity-50">
    <MessagesSquare size={14} />{comic ? t("去 U-Chat 写分镜") : t("去 U-Chat 写歌")}
  </button>;
}

export function UseDraft({ sessionId, content }: { sessionId: string; content: string }) {
  const { t } = useI18n();
  const route = useContext(CreatorRoute);
  const { state } = useWorkbench();
  const target = getSessionUiState(sessionId).creator;
  const [checking, setChecking] = useState(false);
  const active = useRef(false);
  const visible = route?.inChat && state.activeId === sessionId;
  useLayoutEffect(() => {
    active.current = !!visible;
    return () => { active.current = false; };
  }, [visible]);
  if (!target || !route || !visible) return null;
  const comic = target.kind === "reel";
  const apply = async () => {
    const next = content.trim();
    if (!next || checking || isSessionClosing(sessionId)) return;
    if (next.length > (comic ? 6000 : 2000)) return route.toast(t("回复过长，请先在对话里精简，再带回创作。"));
    const current = target.read();
    if (current === null) return route.toast(t("正在制作，请稍后再使用这份草稿。"));
    setChecking(true);
    try {
      if (current && current !== next && !await askConfirm(t("用这条回复替换制作页的草稿？可以恢复原稿，不会提交生成任务。"), t("使用这版草稿？"))) return;
      if (!active.current || isSessionClosing(sessionId) || target.read() !== current) return;
      if (current !== next) target.replace(next);
      route.edit(target.kind);
    } finally { setChecking(false); }
  };
  return <button type="button" data-testid="creator-use-draft" disabled={checking} onClick={() => void apply()}
    className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent/[0.09] px-3 text-xs font-medium text-accent hover:bg-accent/[0.15]">
    {comic ? t("带回漫剧草稿") : t("带回歌曲草稿")}<ArrowUpRight size={14}/>
  </button>;
}
