/**
 * U-Chat 会话保存串行协调器 + 运行/关闭互斥栅栏 + LRU 淘汰期间的轻量内存态（engine / draft）。
 *
 * 解决三类问题：
 * 1. 持久化与归档竞态（P1）：
 *    - 同一会话的多次 `chat_archive_commit` 按序串行提交，
 *      确保 `Chat.tsx` 只有在「最新一次保存真正落盘成功」后才解除保活；
 *    - 追踪每个会话的运行状态（`busy`）：会话正在回复/停止收尾中时拒绝归档，
 *      绝不丢掉流式尾部消息；
 *    - 关闭归档会话前（`SessionList.tsx`）先调用 `flushSessionBeforeArchive(sid)`：
 *      立刻挂起 `closing` 阻止新发送、冲刷去抖定时器、挂起 `archiving` 栅栏并等待在途保存全部完成，
 *      防止卸载清理再把尾部消息写回活跃区 `~/.uking/chats/<sid>.jsonl`。
 * 2. LRU 淘汰重挂不丢状态（P2）：
 *    - 空闲会话被 `UWorkspace` 从 DOM 回收后，用户选过的对话引擎（例如「轻助手」）和
 *      未发送草稿（轻助手与 Claude/Codex 面板各自独立）保存在内存 Map 里，切回重挂时原样恢复。
 */
import { chatEngineKey, rememberChatEngine } from "./session";
import type { Engine } from "./types";
import { type CreationSkill, skillIds } from "../lib/creationGroups";

const skillKey = (id: string) => "uking.chat.creation." + id;

export function rememberCreationSkill(id: string, skill: CreationSkill) {
  // The new session is explicitly opened with the U-Chat skill, even before its first message.
  rememberChatEngine(id, "uking");
  patchSessionUiState(id, { creator: skill, creatorEmpty: true, engine: "uking" });
  try { localStorage.setItem(skillKey(id), skill); } catch { /* In-memory only. */ }
}

export function creationSkillFor(id: string): CreationSkill | undefined {
  const active = getSessionUiState(id).creator;
  if (active) return active;
  try {
    const stored = localStorage.getItem(skillKey(id));
    return skillIds.find(key => stored === key);
  } catch { return undefined; }
}

type SessionUiState = {
  creator?: CreationSkill;
  creatorEmpty?: boolean;
  engine?: Engine;
  cloudModel?: string;
  draft?: string;
  repair?: boolean;
  panelDraft?: string;
  followDriver?: boolean;
};

type SaveSlot = {
  /** 当前正在执行（或排队）的写链尾部 Promise。 */
  chain: Promise<void>;
  /** 递增序号：每次 enqueue 分配一个新序号。 */
  seq: number;
  /** 最近一次已经落盘成功的序号。 */
  persistedSeq: number;
  /** 注册在挂载组件上的去抖冲刷器：归档前调用它把去抖区里的最新消息立即送入保存队列。 */
  flusher: (() => Promise<boolean>) | null;
  /** 是否正在回复或停止收尾中：为 true 时拒绝归档。 */
  busy: boolean;
  /** 正在执行归档冲刷（阻塞新发送），防止冲刷窗口期并发开新一轮。 */
  closing: boolean;
  /** 是否已进入归档提交态：为 true 时拒绝新的落盘，防止归档后卸载清理把活跃文件重新建出来。 */
  archiving: boolean;
};

export type ArchivePrepResult = "ok" | "busy" | "save_failed";

const saveSlots = new Map<string, SaveSlot>();
const uiStates = new Map<string, SessionUiState>();
const terminals = new Map<string, Set<symbol>>();
const watchers = new Set<() => void>();
let updating = false;

// Acquired synchronously before mounting a tab, including the delayed first open.
// The release belongs to one tab only. EOF, close and a late response may race.
export function holdTerminal(sid: string): (() => void) | null {
  if (isSessionClosing(sid)) return null;
  const slots = terminals.get(sid) ?? new Set<symbol>();
  const token = Symbol();
  slots.add(token);
  terminals.set(sid, slots);
  if (slots.size === 1) watchers.forEach(notify => notify());
  return () => {
    if (!slots.delete(token) || slots.size) return;
    terminals.delete(sid);
    watchers.forEach(notify => notify());
  };
}

export function hasTerminal(sid: string) { return terminals.has(sid); }
export function watchTerminals(notify: () => void) {
  watchers.add(notify);
  return () => { watchers.delete(notify); };
}

export function hasDraft(sid: string) {
  return !!(getSessionUiState(sid).draft || uiStates.get(sid + "-claude")?.panelDraft || uiStates.get(sid + "-codex")?.panelDraft);
}

export function beginWorkspaceUpdate() {
  if (updating || [...saveSlots.values()].some(s => s.busy || s.closing || s.seq > s.persistedSeq) ||
      [...uiStates.values()].some(s => s.draft || s.panelDraft)) return false;
  try {
    for (let i = 0; i < sessionStorage.length; i++) {
      if (sessionStorage.key(i)?.startsWith("uking.repair-draft.")) return false;
    }
  } catch { /* in-memory drafts checked above */ }
  updating = true;
  return true;
}
export function endWorkspaceUpdate() { updating = false; }

function getSlot(sid: string): SaveSlot {
  let slot = saveSlots.get(sid);
  if (!slot) {
    slot = {
      chain: Promise.resolve(),
      seq: 0,
      persistedSeq: 0,
      flusher: null,
      busy: false,
      closing: false,
      archiving: false,
    };
    saveSlots.set(sid, slot);
  }
  return slot;
}

/** 同步更新会话是否正忙（运行中 / 停止收尾中 / 排队待发中）。 */
export function setSessionBusy(sid: string, busy: boolean): void {
  const slot = getSlot(sid);
  slot.busy = busy;
}

/** 查询会话当前是否正忙（阻止归档）。 */
export function isSessionBusy(sid: string): boolean {
  return hasTerminal(sid) || !!saveSlots.get(sid)?.busy;
}

/** 查询会话是否已进入关闭/归档栅栏（阻止新发送）。 */
export function isSessionClosing(sid: string): boolean {
  const slot = saveSlots.get(sid);
  return updating || Boolean(slot && (slot.closing || slot.archiving));
}

/** Queue the actual write. A different snapshot must never acknowledge this one. */
export function enqueueSessionSave(sid: string, write: () => Promise<void>): Promise<boolean> {
  const slot = getSlot(sid);
  if (slot.archiving) return Promise.resolve(false);
  const seq = ++slot.seq;
  const run = slot.chain.then(write).then(() => {
    slot.persistedSeq = seq;
    return true;
  }, () => false);
  slot.chain = run.then(() => {});
  return run;
}

/** 注册当前挂载 Chat 实例的去抖冲刷函数，返回注销函数。 */
export function registerSessionFlusher(sid: string, flusher: () => Promise<boolean>): () => void {
  const slot = getSlot(sid);
  slot.flusher = flusher;
  return () => {
    if (slot.flusher === flusher) slot.flusher = null;
  };
}

/**
 * 归档会话前调用：
 * 1. 若会话正忙或已处于归档流程，直接返回 `"busy"` 拒绝归档，绝不截断正在生成的流式尾部；
 * 2. 立即挂起 `closing = true` 拦截新发送，随后冲刷仍在 500ms 去抖中的最终快照；
 * 3. 挂起 `archiving = true` 阻止随后的卸载清理再往活跃区回写，并等待全部在途保存真正落盘完成；
 * 4. 若冲刷期间发生失败，解除全部栅栏并返回 `"save_failed"`。
 */
export async function flushSessionBeforeArchive(sid: string): Promise<ArchivePrepResult> {
  const slot = getSlot(sid);
  if (isSessionBusy(sid) || isSessionClosing(sid) || hasDraft(sid)) return "busy";

  slot.closing = true;
  let flushPromise: Promise<boolean> | null = null;
  if (slot.flusher) {
    try {
      flushPromise = slot.flusher();
    } catch {
      flushPromise = Promise.resolve(false);
    }
  }
  const targetSeq = slot.seq;
  slot.archiving = true;

  let flushedOk = true;
  if (flushPromise) {
    try {
      flushedOk = await flushPromise;
    } catch {
      flushedOk = false;
    }
  }
  await slot.chain;

  if (!flushedOk || slot.persistedSeq < targetSeq) {
    slot.closing = false;
    slot.archiving = false;
    return "save_failed";
  }
  return "ok";
}

/** 归档失败（保留原卡片）或会话从归档恢复时解除栅栏。 */
export function releaseSessionArchiveLock(sid: string): void {
  const slot = saveSlots.get(sid);
  if (slot) {
    slot.closing = false;
    slot.archiving = false;
    slot.seq = 0;
    slot.persistedSeq = 0;
  }
}

/** ChatPanel 的草稿按 `${sid}-${engine}` 存（见 Chat.tsx 里 `taskId={`${sessionId}-${engine}`}`），
 *  而清理方只拿到裸 sid —— 不按引擎后缀再扫一遍，Claude/Codex 的草稿就会残留到同 id 的新会话。 */
const PANEL_ENGINES = ["claude", "codex"] as const;
function dropPanelUiStates(sid: string): void {
  for (const engine of PANEL_ENGINES) uiStates.delete(`${sid}-${engine}`);
}

/** 仅清理 LRU 内存态（保留 archiving 栅栏，直到组件彻底卸载/会话恢复或销毁）。 */
export function clearSessionUiState(sid: string): void {
  const slot = saveSlots.get(sid);
  if (slot) slot.closing = false; // archive transaction done, keep the write barrier

  uiStates.delete(sid);
  dropPanelUiStates(sid);
}

/** 彻底删除（purge）后释放该会话的全部内存槽位。 */
export function clearSessionMemory(sid: string): void {
  setFollowDriver(sid, false);
  try { localStorage.removeItem(skillKey(sid)); localStorage.removeItem(chatEngineKey(sid)); } catch { /* 隐私模式 */ }
  const slot = saveSlots.get(sid);
  if (slot) {
    slot.flusher = null;
    slot.busy = false;
    slot.closing = false;
    slot.archiving = false;
    saveSlots.delete(sid);
  }
  uiStates.delete(sid);
  dropPanelUiStates(sid);
}

/** 读取会话在 LRU 淘汰前暂存的引擎和草稿。 */
const repairKey = (sid: string) => "uking.repair-draft." + sid;

export function stageRepairDraft(sid: string, draft: string) {
  patchSessionUiState(sid, { engine: "uking", draft, repair: true });
}

export function getSessionUiState(sid: string): SessionUiState {
  const cached = uiStates.get(sid);
  if (cached) return cached;
  try {
    const draft = sessionStorage.getItem(repairKey(sid));
    if (draft) return { engine: "uking", draft, repair: true };
  } catch { /* memory remains available */ }
  return {};
}

/** 更新会话在 LRU 淘汰期间需保留的引擎或草稿。 */
export function patchSessionUiState(sid: string, patch: SessionUiState): void {
  const prev = getSessionUiState(sid);
  const next: SessionUiState = { ...prev, ...patch };
  if (next.repair && patch.draft !== undefined) {
    try {
      if (patch.draft) sessionStorage.setItem(repairKey(sid), patch.draft);
      else sessionStorage.removeItem(repairKey(sid));
    } catch { /* keep the editable draft in memory */ }
  }
  if ((!next.engine || next.engine === "claude") && !next.creator && !next.draft && !next.panelDraft && !next.followDriver) {
    uiStates.delete(sid);
  } else {
    uiStates.set(sid, next);
  }
}

// 推荐安装的首个会话跟随刚验证的配置。只标记这个会话，旧会话沿用自己的模型偏好。
const driverFlag = (sid: string) => "uking.followDriver." + sid;

export function setFollowDriver(sid: string, enabled: boolean) {
  patchSessionUiState(sid, { followDriver: enabled });
  try {
    if (enabled) localStorage.setItem(driverFlag(sid), "1");
    else localStorage.removeItem(driverFlag(sid));
  } catch { /* 存储不可用时仍保留本次启动的选择。 */ }
}

export function followsDriver(sid: string) {
  if (getSessionUiState(sid).followDriver) return true;
  try { return localStorage.getItem(driverFlag(sid)) === "1"; } catch { return false; }
}
