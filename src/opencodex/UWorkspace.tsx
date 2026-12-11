/**
 * U-Workspace（工作台）—— 复用基座的会话管理（SessionList + store）+ 我们增强的对话（Chat）。
 *
 * 2026-10-21 用户拍板**回到原样但做减法**：
 * - 保留：左侧项目/会话列表 + 右侧 U-Chat（底座 Claude Code）+ 右侧可切终端。
 * - 去掉：任务护照面板、文件树/预览/浏览器/创作等右侧入口（见 Chat.tsx 的 RIGHT_META 收敛），
 *   这些在 10-19/10-20 两个批次里已经被判为冗余，不再回到界面。
 * - 维护助手不在这一层：它退到维护场景（装机失败 / 体检异常 / 「更多」），见 App.tsx。
 *
 * 会话是 display 保活的：切会话不杀 PTY、不丢对话；切走再回来接着看。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { WorkbenchProvider, useWorkbench } from "./store";
import { dirBasename, type Task, type Engine } from "./types";
import { SessionList } from "./SessionList";
import { Chat } from "./Chat";
import { queueHandoff } from "./handoff";
import { useI18n } from "../i18n";

/**
 * 最多同时在 DOM 里保活多少个空闲会话（LRU）。
 *
 * 🔴 2026-11-27 线上实证（P0）：以前 `state.tasks.map` 一次性把全部历史任务挂载到 DOM，
 * 346 条历史任务一开工作台就瞬间并发 346 次 detect_stack + 346 次 get_driver_status +
 * 346 次 get_device_key，把 Tokio blocking 线程池堵到 42 秒。
 * 改为「按需懒挂载 + LRU 最多保活 6 个 + 任何正在运行（status=running）的会话绝不卸载」：
 * 既保住多会话切换不杀 PTY / 不丢流式进度，又把冷启动并发从 O(N) 降到 O(1)。
 */
const KEEP_ALIVE_MAX = 6;

export function UWorkspace({ visible = true, onToast, pendingChatPrompt, onConsumedChat, onInstallClaude, onRecharge, paneMode }: {
  /** 工作台 tab 当前是否可见（display 保活时切回要通知子面板刷新就绪状态） */
  visible?: boolean;
  onToast?: (m: string) => void;
  /** 一条待投递的对话（别的页面「让 AI 帮我…」）—— 来了就开会话、把它发给 AI。 */
  pendingChatPrompt?: { prompt: string; engine?: Engine; passportId?: string } | null;
  onConsumedChat?: () => void;
  onInstallClaude?: () => void;
  onRecharge?: () => void;
  /** 侧栏两个入口共用同一个 UWorkspace 实例时，决定每个 Chat 默认停在对话态还是终端态。 */
  paneMode?: "chat" | "cli";
}) {
  return (
    <WorkbenchProvider>
      <Inner visible={visible} onToast={onToast} pendingChatPrompt={pendingChatPrompt} onConsumedChat={onConsumedChat} onInstallClaude={onInstallClaude} onRecharge={onRecharge} paneMode={paneMode} />
    </WorkbenchProvider>
  );
}

function Inner({ visible, onToast, pendingChatPrompt, onConsumedChat, onInstallClaude, onRecharge, paneMode }: {
  visible: boolean;
  onToast?: (m: string) => void;
  pendingChatPrompt?: { prompt: string; engine?: Engine; passportId?: string } | null;
  onConsumedChat?: () => void;
  onInstallClaude?: () => void;
  onRecharge?: () => void;
  paneMode?: "chat" | "cli";
}) {
  const { t: tr } = useI18n();
  const { state, addTask, setTaskStatus, activate, renameTask } = useWorkbench();
  const autoCreated = useRef(false);
  // LRU 已访问会话 id 列表（队头最新）；只挂载「最近访问的 KEEP_ALIVE_MAX 个 ∪ 正在跑任务的 ∪ 锁定保活（开过终端或有待落盘消息）的」。
  const [recentIds, setRecentIds] = useState<string[]>([]);
  const [pinnedIds, setPinnedIds] = useState<Set<string>>(() => new Set());
  const setPinned = (id: string, pin: boolean) => {
    setPinnedIds((prev) => {
      if (pin === prev.has(id)) return prev;
      const next = new Set(prev);
      if (pin) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  useEffect(() => {
    const cur = state.activeId;
    if (!cur) return;
    setRecentIds((prev) => {
      if (prev[0] === cur && prev.length <= KEEP_ALIVE_MAX) return prev;
      return [cur, ...prev.filter((id) => id !== cur)].slice(0, KEEP_ALIVE_MAX);
    });
  }, [state.activeId]);

  const mountedTasks = useMemo(() => {
    const keep = new Set<string>(recentIds);
    if (state.activeId) keep.add(state.activeId);
    for (const id of pinnedIds) keep.add(id);
    for (const t of state.tasks) {
      if (t.status === "running") keep.add(t.id);
    }
    return state.tasks.filter((t) => keep.has(t.id));
  }, [state.tasks, state.activeId, recentIds, pinnedIds]);

  // 首次加载后一个会话都没有 → 用主目录自动建一个（不必先选文件夹就能聊，对齐 OpenCodex）
  useEffect(() => {
    if (!state.loaded || autoCreated.current || state.tasks.length > 0) return;
    autoCreated.current = true;
    invoke<{ home_dir?: string }>("get_env")
      .then((env) => { if (env?.home_dir) void addTask(env.home_dir, "manual", true); })
      .catch(() => {});
  }, [state.loaded, state.tasks.length, addTask]);

  // 「发一句话」handoff（AI 优化大师等页面的「让 AI 帮你…」）——
  // 建一个会话 → 把提示词投进信箱 → 激活它（Chat 挂载时自取并自动发给 AI）。
  useEffect(() => {
    if (!state.loaded || !pendingChatPrompt) return;
    void (async () => {
      const env = await invoke<{ home_dir?: string }>("get_env").catch(() => null);
      const dir = env?.home_dir || ".";
      const id = await addTask(dir, "manual", false);
      queueHandoff(id, {
        passportId: pendingChatPrompt.passportId ?? "dsh-hire",
        engine: pendingChatPrompt.engine ?? "claude",
        prompt: pendingChatPrompt.prompt,
      });
      activate(id);
    })();
    onConsumedChat?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.loaded, pendingChatPrompt, onConsumedChat]);

  return (
    <div className="flex h-full min-h-[420px] overflow-hidden bg-bg-2">
      {/* 左：SessionList（项目分组 + 会话）。 */}
      <SessionList onToast={onToast} />
      {/* 右：按需懒挂载 + LRU 保活（切会话不杀 PTY / 不丢对话，也不一次性挂载全部历史会话） */}
      <div className="flex-1 min-w-0 min-h-0 relative bg-bg-2">
        {state.tasks.length === 0 ? (
          <div className="absolute inset-0 grid place-items-center text-center px-8">
            <div className="text-ink-3 text-[13px]">{tr("左侧「新建项目」选个文件夹，开始干活")}</div>
          </div>
        ) : (
          mountedTasks.map((t: Task) => {
            const isActive = t.id === state.activeId;
            return (
              <div key={t.id} className="absolute inset-0" style={{ display: isActive ? "block" : "none" }}>
                {/* onStatus：会话跑起来/跑完/跑挂了都染左侧那个小圆点。
                    会话是 display 保活的 —— 你在看会话 A 时 B 照样在跑。 */}
                {/* 🔴 常驻挂载的会话不该有导航权：不往 Chat 传任何「跳去别的页」的回调。 */}
                <Chat sessionId={t.id} initialWorkspace={t.dir} isActive={visible && isActive} onToast={onToast} onInstallClaude={onInstallClaude} onRecharge={onRecharge} taskName={t.name}
                  paneMode={paneMode}
                  onKeepAliveChange={(pin) => setPinned(t.id, pin)}
                  onStatus={(s) => setTaskStatus(t.id, s)}
                  /* 自动命名接线：Chat 首条消息会调 onTitle 当会话标题；只改首条，用户手动改过的不覆盖。 */
                  /* 只覆盖「还没人起过名」的会话：目录名、旧默认「新对话」、
                     以及终端会话的「工具 · 目录」初始名（如 claude · my-project）。 */
                  onTitle={(title) => {
                    // 两种语言的默认名都认：切过语言的客户端里，旧会话名可能是「新对话」或「New chat」。
                    // 自动名用精确比对（`工具 · 目录`），不用前缀正则 —— 用户手动改成的
                    // 「claude · 修登录 bug」不该被首条消息覆盖。
                    const auto =
                      t.name === dirBasename(t.dir) ||
                      t.name === tr("新对话") ||
                      t.name === "新对话" ||
                      t.name === "New chat" ||
                      t.name === `${t.tool || "claude"} · ${dirBasename(t.dir)}`;
                    if (auto) void renameTask(t.id, title);
                  }} />
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
