import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { createPortal } from "react-dom";
import { ArrowRight, CornerDownLeft, History, MessageSquare, Search, X } from "lucide-react";
import { ToolIcon } from "../components/ToolIcon";
import { useI18n } from "../i18n";
import { isMac } from "../lib/platform";
import { setFollowDriver } from "./sessionSaveBus";
import { useWorkbench } from "./store";
import { dirBasename, type Task } from "./types";
import { recentSessions, relativeTimeLabel, sessionTime } from "./sessionRecency";

function SessionMark({ task }: { task: Task }) {
  return (
    <span className="grid place-items-center shrink-0 h-8 w-8 rounded-lg bg-bg-3/70 text-accent">
      {task.tool ? <ToolIcon tool={task.tool} size={20} /> : <MessageSquare size={16} />}
    </span>
  );
}

/** 首次启动创建的空白主目录没有可继续的内容。 */
function hasHistory(tasks: readonly Task[]) {
  if (tasks.length !== 1) return tasks.length > 0;
  const t = tasks[0];
  return t.kind === "tool" || !!(t.name && t.name !== dirBasename(t.dir));
}

/** 只创建空白 Claude 会话。取消选择时不改当前会话，也不走自动发送的交接通道。 */
export function StartClaudeChat({ onEnter, fromSetup = false }: { onEnter?: () => void; fromSetup?: boolean }) {
  const { t: tr } = useI18n();
  const { state, addSession, retryLoad } = useWorkbench();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  async function start() {
    if (pending || !state.loaded || state.loadFailed) return;
    setPending(true);
    setFailed(false);
    try {
      const dir = await openDialog({ directory: true, multiple: false, title: tr("选择项目文件夹") });
      if (!active.current || typeof dir !== "string" || !dir.trim()) return;
      const id = addSession(dir, "claude", `claude · ${dirBasename(dir)}`, "");
      if (fromSetup) setFollowDriver(id, true);
      onEnter?.();
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }
  if (state.loadFailed) return <button onClick={retryLoad}>{tr("重新读取")}</button>;
  return (
    <div className="flex items-center gap-2">
      <button data-testid="start-claude-chat" disabled={pending || !state.loaded} onClick={() => void start()}
        className="inline-flex items-center gap-1.5 min-h-8 px-3.5 rounded-lg bg-accent text-white text-[12px] font-semibold hover:bg-accent-600 disabled:opacity-50">
        <MessageSquare size={13} />{fromSetup ? tr("选文件夹，开始 Claude 对话") : tr("选择文件夹开始对话")}
      </button>
      {failed && <span role="alert" className="text-xs text-ink-2">{tr("无法打开文件夹选择器，请重试。")}</span>}
    </div>
  );
}

export function ResumeSession({ onEnter }: { onEnter: () => void }) {
  const { t: tr } = useI18n();
  const { state, activate, retryLoad } = useWorkbench();
  if (state.loadFailed) {
    return (
      <div role="alert" className="text-xs text-ink-2">
        {tr("无法读取会话列表")}
        <button className="ml-2 font-medium text-accent hover:underline" onClick={retryLoad}>{tr("重新读取")}</button>
      </div>
    );
  }
  if (!state.loaded) return <div className="h-9" />;
  if (!state.tasks.length) return <StartClaudeChat onEnter={onEnter} />;
  const active = state.tasks.find((t) => t.id === state.activeId);
  if (!active || !hasHistory(state.tasks)) {
    return (
      <button onClick={onEnter} className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-accent text-white text-[12px] font-semibold hover:bg-accent-600">
        <MessageSquare size={13} />{tr("一键开始对话")}
      </button>
    );
  }

  const folder = dirBasename(active.dir);
  const duplicate = state.tasks.some((t) => t.dir !== active.dir && t.name === active.name && dirBasename(t.dir) === folder);
  const project = duplicate ? active.dir : folder;
  return (
    <button
      data-testid="resume-session"
      onClick={() => { activate(active.id); onEnter(); }}
      title={[active.name, active.dir].filter(Boolean).join("\n")}
      className="group flex flex-1 min-w-0 items-center gap-3 rounded-lg text-left focus-visible:outline-accent"
    >
      <SessionMark task={active} />
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 text-[11.5px] text-ink-3">
          <span className="shrink-0 font-medium text-accent">{tr("继续上次")}</span>
          {project && project !== active.name && <span className="truncate">· {project}</span>}
          <span className="shrink-0">{relativeTimeLabel(sessionTime(active), Date.now(), tr, true)}</span>
        </span>
        <span className="block truncate text-[14px] font-semibold text-ink-0 group-hover:text-accent">
          {active.name || project || tr("新对话")}
        </span>
      </span>
      <ArrowRight size={16} className="shrink-0 text-accent transition-transform group-hover:translate-x-0.5" />
    </button>
  );
}

/** 只在当前可见页面监听。终端、组合输入及其他弹层保留自己的按键。 */
export function SessionJump({ enabled = true, compact, onEnter }: {
  enabled?: boolean;
  compact?: boolean;
  onEnter: () => void;
}) {
  const { t: tr } = useI18n();
  const { state, activate } = useWorkbench();
  const [open, setOpen] = useState(false);
  const available = !!hasHistory(state.tasks);
  useEffect(() => {
    if (!enabled || !available) { setOpen(false); return; }
    if (open) return;
    const handle = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229 || e.altKey || e.shiftKey) return;
      if (!(isMac() ? e.metaKey : e.ctrlKey) || e.key.toLowerCase() !== "k") return;
      if (e.target instanceof Element && e.target.closest(".xterm, [contenteditable=true]")) return;
      const overlays = document.querySelectorAll('dialog[open], [aria-modal="true"], [role="menu"], .fixed.inset-0');
      if (Array.from(overlays).some((el) => {
        if (el.checkVisibility) return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
        const style = getComputedStyle(el);
        return el.getClientRects().length > 0 && style.visibility === "visible" && style.opacity !== "0";
      })) return;
      e.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, [enabled, available, open]);

  if (!available) return null;
  const shortcut = isMac() ? "⌘K" : "Ctrl K";
  return (
    <>
      <button
        data-testid="recent-sessions"
        aria-label={tr("最近会话")}
        aria-haspopup="dialog"
        title={tr("最近会话") + " · " + shortcut}
        onClick={() => setOpen(true)}
        className={compact
          ? "grid place-items-center w-7 h-7 rounded-md text-ink-3 hover:bg-bg-3 hover:text-accent"
          : "inline-flex items-center gap-1.5 px-2.5 h-8 rounded-lg border border-white/[0.10] bg-bg-2 text-[12px] text-ink-1 hover:border-accent/40 hover:text-accent"}
      >
        <History size={14} />
        {!compact && <>{tr("最近会话")}<kbd className="ml-1 text-[10.5px] text-ink-3">{shortcut}</kbd></>}
      </button>
      {open && enabled && (
        <SessionDialog
          tasks={state.tasks}
          activeId={state.activeId}
          onClose={() => setOpen(false)}
          onSelect={(id) => {
            setOpen(false);
            activate(id);
            onEnter();
          }}
        />
      )}
    </>
  );
}

function SessionDialog({ tasks, activeId, onClose, onSelect }: {
  tasks: Task[];
  activeId: string | null;
  onClose: () => void;
  onSelect: (id: string) => void;
}) {
  const { t: tr } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const results = useMemo(() => {
    const sorted = recentSessions(tasks, query);
    return query.trim() ? sorted : sorted.slice(0, 8);
  }, [tasks, query]);
  const index = Math.min(cursor, results.length - 1);

  useLayoutEffect(() => {
    const el = dialog.current!;
    const prev = document.activeElement;
    if (typeof el.showModal === "function") {
      el.showModal();
      input.current?.focus();
      return () => el.close();
    }
    // 旧版 macOS 的 WebKit 没有原生模态框。
    el.setAttribute("open", "");
    input.current?.focus();
    return () => { if (prev instanceof HTMLElement) prev.focus(); };
  }, []);
  useLayoutEffect(() => {
    document.getElementById(listId + index)?.scrollIntoView({ block: "nearest" });
  }, [listId, index, query]);

  const native = typeof HTMLDialogElement !== "undefined" && typeof HTMLDialogElement.prototype.showModal === "function";
  const picker = (
    <dialog
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-label={tr("最近会话")}
      className="m-auto p-0 w-[530px] max-w-[92vw] rounded-2xl bg-bg-2 text-ink-1 border border-white/[0.10] shadow-pop backdrop:bg-black/30"
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (native || e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === "Escape") onClose();
        if (e.key === "Tab") {
          e.preventDefault();
          if (e.target === input.current) dialog.current?.querySelector("button")?.focus();
          else input.current?.focus();
        }
      }}
    >
      <div>
        <div className="flex gap-3 items-center px-4 h-14 border-b border-white/[0.08]">
          <Search size={18} className="text-ink-3 shrink-0" />
          <input
            ref={input}
            role="combobox"
            autoComplete="off"
            aria-label={tr("搜索会话、项目或工具")}
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={index >= 0 ? listId + index : undefined}
            placeholder={tr("搜索会话、项目或工具")}
            value={query}
            onChange={(e) => { setQuery(e.target.value); setCursor(0); }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229 || !results.length) return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setCursor((index + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length);
              } else if (e.key === "Enter") {
                e.preventDefault();
                onSelect(results[index].id);
              }
            }}
            className="flex-1 min-w-0 text-sm outline-none bg-transparent placeholder:text-ink-3"
          />
          <button onClick={onClose} title={tr("关闭")} className="grid place-items-center h-7 w-7 text-ink-3 rounded-md hover:bg-bg-3"><X size={15} /></button>
        </div>
        <div className="flex justify-between items-center px-4 pt-3 pb-1 text-[11.5px] text-ink-3" aria-live="polite">
          {query.trim() ? tr("{n} 个匹配会话", { n: results.length }) : tr("最近会话")}
        </div>
        <div role="listbox" id={listId} aria-label={tr("最近会话")} className="px-2 pb-2 max-h-[52vh] overflow-y-auto">
          {results.map((t, i) => (
            <div
              key={t.id}
              id={listId + i}
              role="option"
              aria-selected={i === index}
              title={t.dir}
              onMouseMove={() => setCursor(i)}
              onClick={() => onSelect(t.id)}
              className={"cursor-pointer flex items-center gap-3 px-2.5 py-2 rounded-lg " + (i === index ? "bg-accent/[0.10]" : "")}
            >
              <SessionMark task={t} />
              <div className="flex-1 min-w-0">
                <div className="flex gap-2 items-center">
                  <span className="truncate text-[13px] font-medium text-ink-0">{t.name || dirBasename(t.dir) || tr("新对话")}</span>
                  {t.id === activeId && <span className="shrink-0 text-[10.5px] text-accent">{tr("当前会话")}</span>}
                </div>
                <div className="truncate text-left text-[11.5px] text-ink-3" dir="rtl"><bdi dir="ltr">{t.dir || tr("未绑定文件夹")}</bdi></div>
              </div>
              <span className="shrink-0 text-[11px] text-ink-3 tabular-nums">{relativeTimeLabel(sessionTime(t), Date.now(), tr, true)}</span>
              <CornerDownLeft size={14} className={i === index ? "text-accent" : "invisible"} />
            </div>
          ))}
        </div>
        {!results.length && <div className="py-8 text-center text-[13px] text-ink-3">{tr("没有匹配的会话")}</div>}
        <div className="flex gap-4 items-center px-4 py-2.5 border-t border-white/[0.08] text-[11px] text-ink-3">
          <span>↑ ↓　{tr("选择会话")}</span><span>Enter　{tr("打开")}</span><span className="ml-auto">Esc　{tr("关闭")}</span>
        </div>
      </div>
    </dialog>
  );
  return native ? picker : createPortal(
    <div className="fixed inset-0 z-[90] flex bg-black/30" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      {picker}
    </div>,
    document.body,
  );
}
