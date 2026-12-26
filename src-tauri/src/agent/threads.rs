//! 「这个工作台会话，上一轮接的是哪条 AI 线程」—— **落盘**，重启后还在。
//!
//! # 它治什么病
//!
//! `claude -p` / `codex exec` 是一轮一进程：多轮靠 `--resume <session_id>` /
//! `resume <thread_id>` 续接。谁记住这个 id，谁就决定了「下一句话是接着上文说，
//! 还是从零开始」。
//!
//! 原来记在 `claude.rs::last_sessions()` / `codex.rs::last_threads()` 里，
//! 两个 `OnceLock<Mutex<HashMap<..>>>` —— **纯内存**。于是：
//!
//! - 关掉 U-King（哪怕不重启电脑）→ 映射没了；
//! - 下次打开，工作台会话还在（`tasks.json` 落了盘）、聊天记录也还在
//!   （`ChatPanel` 存了 localStorage）→ **界面上一切如常**；
//! - 用户接着上文问一句「那就按刚才说的改吧」→ 后端没有 resume id，
//!   起一个**全新会话**，AI 完全不知道「刚才」是什么。
//!
//! 最坏的形状不是「丢了」，是**丢了但看不出来**：屏幕上明明白白摆着上下文，
//! 只有模型不知道。用户于是判断成「这 AI 怎么变笨了」，而不是「状态没存」。
//!
//! # 三条纪律
//!
//! 1. **写盘是原子的**（临时文件 + rename）。这份文件在用户正干活时被反复重写，
//!    半截文件 = 全部会话的续接能力一起丢（宪法第 10 条）。
//! 2. **内存是缓存，盘是真相**，但读只在进程首次访问时做一次 —— 每轮对话都读盘
//!    是在热路径上加 IO，没必要。同进程内谁都改不了它，多进程的情况见下条。
//! 3. **过期条目要清**。会话 id 不会自己失效，但那家工具的会话记录会被它自己清理；
//!    留着一堆指向已删会话的 id，`--resume` 会当场失败。超过 `KEEP_DAYS` 的直接丢，
//!    退回「开新会话」—— 这是安全的降级方向（少一段上文，不是错一段上文）。
//!
//! # 不做乐观并发的理由
//!
//! U-King 是单实例（多开会导致定时任务 N 倍烧 token，已另行拦截）。真出现两个进程
//! 同时写，最坏结果是一条会话的 resume id 被覆盖成另一条 —— 退化成「开个新会话」，
//! 跟今天每次重启的行为一样，不会写坏别的东西。为这个场景引一套 version 对账
//! 不划算，但**这个判断依赖单实例**，哪天允许多开了要回来重看这段。

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

/// 多久没用的续接 id 就丢掉（见模块头第 3 条）。
const KEEP_DAYS: i64 = 30;
const DAY_MS: i64 = 86_400_000;

/// 一条记忆：某个工作台会话在某个大脑上接的那条线程。
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Thread {
    /// 那家工具自己的 session_id / thread_id。
    id: String,
    /// 最近一次续上的时间（epoch ms），过期清理用。
    #[serde(default)]
    at: i64,
    /// 建这条线程时顶栏"换模型"的值；None = 跟 preset 默认走，或老数据没记过。
    /// 换模型 + --resume 旧 sid = 网关 thinking-400（2026-09-07 定性），开轮时比对用。
    /// Option + serde(default)：老盘数据没这个键照样装得上，Unknown 不断续接、只不参与判定。
    #[serde(default)]
    model: Option<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct File {
    #[serde(default)]
    version: u32,
    /// agent（`claude` / `codex`）→ task_id → 线程。
    #[serde(default)]
    agents: HashMap<String, HashMap<String, Thread>>,
    /// 每个会话「客户显式要求断开」的次数（[`forget`] 每调一次 +1）。
    ///
    /// 🔴 跟账本放进**同一个结构、同一把锁**：一轮对话从开轮读到旧 sid、到收尾写新 sid
    /// 之间隔着几十秒 —— 客户在这个窗口里点了「清空对话」，收尾那一笔再写回去，等于刚清
    /// 的会话又被接上（人看到的是「清了还在」）。检查和写入必须在同一把锁里，否则
    /// 「查了没变 → 对方清空 → 这边写回」这个交错照样漏（sol 会审 2026-11-23 第三轮）。
    ///
    /// 按 task_id 记而不是全局一个数：全局计数会让「在 A 会话点清空」误伤 B 会话正在跑的那一轮。
    /// `serde(default)`：老盘没有这个键照样装得上。
    #[serde(default)]
    resets: HashMap<String, u64>,
}

fn path() -> PathBuf {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".into());
    PathBuf::from(home).join(".uking").join("agent-threads.json")
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 从**指定路径**装载并清过期。
///
/// 收 `p` 而不是自己去问 `path()`，是为了让「关掉再打开还在不在」这件事**能被测**：
/// 测试可以在临时目录里做一次真的写-读往返，而不用去改 `USERPROFILE`
///（并行测试串 env 是本仓库栽过的坑，报错里的「实际值」看着还都对）。
/// 只测纯序列化会漏掉真正会坏的那一段 —— 原子写、Windows 的 rename 覆盖、目录不存在。
fn load_from(p: &Path) -> File {
    let raw = std::fs::read_to_string(p).ok();
    let mut f: File = raw
        .as_deref()
        .and_then(|s| serde_json::from_str::<File>(s).ok())
        // 整盘 parse 失败时逐条抢救（Opus 评审 B）：一条坏记录不许带走整盘好记录。
        .or_else(|| raw.as_deref().and_then(salvage))
        .unwrap_or_default();
    let cutoff = now_ms() - KEEP_DAYS * DAY_MS;
    for m in f.agents.values_mut() {
        m.retain(|_, t| t.at >= cutoff && !t.id.trim().is_empty());
    }
    f.version = 1;
    f
}

/// 整盘 typed parse 失败时的抢救通道：按 agent→task 逐条转 Thread，坏的跳过、好的留下。
/// 结构对不上（连 agents 层都没有）就返回 None → 调用方按空盘起。绝不 panic。
fn salvage(s: &str) -> Option<File> {
    let v: serde_json::Value = serde_json::from_str(s).ok()?;
    let mut agents: HashMap<String, HashMap<String, Thread>> = HashMap::new();
    for (agent, tasks) in v.get("agents")?.as_object()? {
        let mut m = HashMap::new();
        for (task, t) in tasks.as_object()? {
            if let Ok(th) = serde_json::from_value::<Thread>(t.clone()) {
                if !th.id.trim().is_empty() {
                    m.insert(task.clone(), th);
                }
            }
        }
        if !m.is_empty() {
            agents.insert(agent.clone(), m);
        }
    }
    Some(File { version: 1, agents, resets: HashMap::new() })
}

/// 进程内缓存。首次访问时从盘上装载并顺手清过期。
fn cache() -> &'static Mutex<File> {
    static C: OnceLock<Mutex<File>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(load_from(&path())))
}

/// 原子落盘：先写同目录的临时文件，再 rename 覆盖。**不带 `?`** ——
/// 存不下续接 id 不该让这一轮对话失败（那才是更大的损失），
/// 失败只是退回「下次开新会话」，跟没这个模块时一个样。
fn flush_to(p: &Path, f: &File) {
    let Some(dir) = p.parent() else { return };
    let _ = std::fs::create_dir_all(dir);
    let Ok(s) = serde_json::to_string_pretty(f) else { return };
    let tmp = p.with_extension("json.tmp");
    if std::fs::write(&tmp, s).is_err() {
        return;
    }
    // 直接 rename 覆盖。**别在这之前先 remove_file** —— Rust 的 `fs::rename` 在 Windows 上
    // 走的是 `MoveFileEx(..., MOVEFILE_REPLACE_EXISTING)`，本来就能覆盖；先删一次反而凭空
    // 造出一个「文件不存在」的窗口，那一瞬崩掉就把**全部**会话的续接能力一起丢了。
    //（这里原本写着「Windows 上 rename 覆盖会失败，得先删」并照做了 —— 是变异验证把它证伪的：
    // 把那行删掉，用例照样全绿。绿的原因不是用例没盖到，是那行本来就没在起作用。）
    if std::fs::rename(&tmp, p).is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
}

/// 只读模式开关。**默认关**（写照旧），由组合根 `lib.rs` 在本进程是「并行调试实例」时打开。
///
/// 🔴 为什么是注入而不是去问 `instance` 模块：模块独立铁律禁止新模块之间横向 import
/// （`check-module-coupling` 会当场拦下 —— 它拦过这一版）。要共享要么下沉到公共层，
/// 要么让组合根去问、把结果传进来。这里选后者：`threads.rs` 压根不需要认识「并行实例」，
/// 它只需要知道「这轮要不要落盘」。
static READONLY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 并行调试实例启动时由 `lib.rs` 调一次。
pub fn set_readonly(on: bool) {
    READONLY.store(on, std::sync::atomic::Ordering::Relaxed);
}

pub(super) fn readonly() -> bool {
    READONLY.load(std::sync::atomic::Ordering::Relaxed)
}

fn flush(f: &File) {
    // 🔴 **并行调试实例只读**（见 `instance.rs`）。两个 U-King 并行跑时各有一份 `cache()`，
    // 都往同一个 `agent-threads.json` 落盘 = 最后写入者获胜（宪法 16 禁的那条）。
    // 更糟的是这份存的正是「续接哪条 AI 线程」—— 被对方的旧快照覆盖掉，
    // 用户会看到满屏上下文而 AI 完全不知道刚才是什么，判断成「这 AI 变笨了」。
    //
    // 调试实例照旧在**进程内**记（`cache()` 是内存的，续接在本次运行里完全正常），
    // 只是关掉就没了 —— 而主实例那份不会被踩。失败方向：调试实例少存一点，不是主实例丢状态。
    //
    // **刻意放在 `flush` 而不是 `flush_to`**：`flush_to` 收显式路径，是给单元测试做
    // 真 IO 往返用的（见它自己的注释），拦在那儿会让测试恒绿地什么都不写。
    if READONLY.load(std::sync::atomic::Ordering::Relaxed) {
        return;
    }
    flush_to(&path(), f);
}

/// 这个工作台会话上一轮接的是哪条线程（没有 = 该开新会话）。
pub fn recall(agent: &str, task_id: &str) -> Option<String> {
    recall_with_model(agent, task_id).map(|(id, _)| id)
}

/// 连模型一起取回（换模型自动断续接用）。第二项 None = 老数据，没记过（未知，不断续接）。
pub fn recall_with_model(agent: &str, task_id: &str) -> Option<(String, Option<String>)> {
    cache()
        .lock()
        .ok()?
        .agents
        .get(agent)?
        .get(task_id)
        .map(|t| (t.id.clone(), t.model.clone()))
}

/// 模型覆写归一化：空白按没传算。remember 存的和开轮比的必须是同一口径，
/// 否则 "x" vs "x " 能把续接全断掉。
pub fn norm_model(s: Option<&str>) -> Option<String> {
    s.map(str::trim).filter(|v| !v.is_empty()).map(str::to_string)
}

/// 记住这一轮的线程 id。**每轮都调**（那家工具可能在续接后换了 id），
/// id 相同就只刷新时间戳、不重复写盘。
#[cfg(test)]
pub fn remember(agent: &str, task_id: &str, id: &str) {
    remember_with_model(agent, task_id, id, None);
}

/// 连模型一起记。model = 本轮顶栏"换模型"的值（None = 跟 preset 默认）。
#[cfg(test)]
pub fn remember_with_model(agent: &str, task_id: &str, id: &str, model: Option<&str>) {
    remember_with_model_at_epoch(agent, task_id, id, model, None);
}

/// 带上「开轮时的断开计数」的快照：收尾时如果客户在本会话点过「清空对话」，这一笔不写。
///
/// **检查与写入在同一把锁里**（这是它存在的原因，不是风格问题）：分成两次上锁就仍能漏。
/// `epoch = None` = 不检查（供不关心这个窗口的调用方，如 codex 路径）。
pub fn remember_with_model_at_epoch(
    agent: &str,
    task_id: &str,
    id: &str,
    model: Option<&str>,
    epoch: Option<u64>,
) {
    let id = id.trim();
    if id.is_empty() || task_id.is_empty() {
        return;
    }
    let Ok(mut f) = cache().lock() else { return };
    if remember_into(&mut f, agent, task_id, id, model, epoch) {
        flush(&f);
    }
}

/// [`remember_with_model_at_epoch`] 的本体：只改传进来的这份账本，返回「有没有变」。
/// 同样为了测试能对**临时 File** 断言，不碰真实账本。
fn remember_into(
    f: &mut File,
    agent: &str,
    task_id: &str,
    id: &str,
    model: Option<&str>,
    epoch: Option<u64>,
) -> bool {
    if let Some(e) = epoch {
        if f.resets.get(task_id).copied().unwrap_or(0) != e {
            return false; // 这一轮跑的期间客户清空过这个会话 —— 不许把 sid 接回去
        }
    }
    let m = f.agents.entry(agent.to_string()).or_default();
    let now = now_ms();
    match m.get_mut(task_id) {
        // 同一条线程连着聊，只是刷新「最近用过」——一天最多写一次盘，别在热路径上抖 IO。
        // 但模型变了必须立即落盘：去抖窗口内换模型，下次开轮会拿着旧模型做比对，误判不断。
        Some(t) if t.id == id => {
            let stale = now - t.at > DAY_MS;
            let nm = norm_model(model);
            let model_changed = t.model != nm;
            t.at = now;
            if model_changed {
                t.model = nm;
            }
            if !stale && !model_changed {
                return false;
            }
        }
        _ => {
            m.insert(task_id.to_string(), Thread { id: id.to_string(), at: now, model: norm_model(model) });
        }
    }
    true
}

/// 磁盘记录失效只淘汰旧映射，不能当作用户清空会话，否则新一轮的线程和回执也会被丢弃。
pub(super) fn discard_missing(agent: &str, task_id: &str, id: &str) {
    let Ok(mut f) = cache().lock() else { return };
    if discard_missing_in(&mut f, agent, task_id, id) {
        flush(&f);
    }
}

fn discard_missing_in(f: &mut File, agent: &str, task_id: &str, id: &str) -> bool {
    let Some(entries) = f.agents.get_mut(agent) else { return false };
    if !entries.get(task_id).is_some_and(|entry| entry.id == id) { return false; }
    entries.remove(task_id).is_some()
}

/// 忘掉这个会话的上下文（「新对话」按钮）。下一轮从零开始。
///
/// 同时把该会话的「显式断开」计数 +1 —— 正在跑的那一轮收尾时会看到计数变了、不写回 sid
/// （见 [`File::resets`]）。
pub fn forget(agent: &str, task_id: &str) {
    let Ok(mut f) = cache().lock() else { return };
    if forget_in(&mut f, agent, task_id) {
        flush(&f);
    }
}

/// [`forget`] 的本体：只改传进来的这份账本。
/// 返回值 = **有没有删掉一条旧线程**（决定要不要落盘）；只递增断开计数时返回 false ——
/// 计数涨了也要拦住正在跑的那一轮，但不必为它写盘。
/// 抽出来是为了让测试能拿一个**临时 File** 跑，而不是往用户真实的
/// `~/.uking/agent-threads.json` 里写测试数据（sol 第四轮堵下来的那条）。
fn forget_in(f: &mut File, agent: &str, task_id: &str) -> bool {
    *f.resets.entry(task_id.to_string()).or_insert(0) += 1;
    f.agents.get_mut(agent).and_then(|m| m.remove(task_id)).is_some()
}

/// 某个会话当前的「显式断开」计数（开轮时取快照，收尾时比对）。
pub fn reset_epoch(task_id: &str) -> u64 {
    cache()
        .lock()
        .ok()
        .and_then(|f| f.resets.get(task_id).copied())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 每个用例一个自己的临时目录 —— 不共享路径就不需要锁，也不会跟别的用例串。
    /// **故意让父目录不存在**：`flush_to` 必须自己把它建出来（首次运行的真实形状）。
    fn tmp_path(tag: &str) -> PathBuf {
        std::env::temp_dir()
            .join(format!("uking-threads-test-{tag}-{}", std::process::id()))
            .join("agent-threads.json")
    }

    /// ★ 这条就是「关掉 U-King 再打开，会话还接得上吗」的判据。
    ///
    /// 做一次**真的**写-读往返（真文件、真目录、真 rename），而不是只把结构体
    /// 序列化再反序列化 —— 会坏的正是原子写、Windows 的 rename 覆盖、目录不存在
    /// 这几段，纯序列化测试对它们全盲。
    #[test]
    fn thread_id_survives_a_restart() {
        let p = tmp_path("restart");
        let _ = std::fs::remove_dir_all(p.parent().unwrap());

        // 第一次「运行」：记下这轮的 session_id。
        let mut f = load_from(&p);
        assert!(f.agents.is_empty(), "全新机器上该是空的");
        f.agents
            .entry("claude".into())
            .or_default()
            .insert("sess-abc".into(), Thread { id: "sid-1".into(), at: now_ms(), model: None });
        flush_to(&p, &f);
        assert!(p.exists(), "落盘没成 —— 重启后必然从零开始");

        // 覆盖写一次（同一个会话又聊了一轮，id 变了）—— 落盘目标已存在的那条路。
        let mut f = load_from(&p);
        f.agents.get_mut("claude").unwrap().insert(
            "sess-abc".into(),
            Thread { id: "sid-2".into(), at: now_ms(), model: None },
        );
        flush_to(&p, &f);

        // 第二次「运行」（= 重启后）：新进程从盘上装载。
        let back = load_from(&p);
        assert_eq!(
            back.agents["claude"]["sess-abc"].id, "sid-2",
            "重启后没取回最近那条线程 —— 用户会得到一个失忆的 AI"
        );
        let _ = std::fs::remove_dir_all(p.parent().unwrap());
    }

    /// 过期的、以及 id 为空的条目，装载时就该被丢掉。
    /// 空 id 尤其要挡：它会拼出 `--resume ` 这种半条命令。
    #[test]
    fn expired_and_blank_threads_are_dropped_on_load() {
        let p = tmp_path("expire");
        let _ = std::fs::remove_dir_all(p.parent().unwrap());
        let now = now_ms();

        let mut f = File::default();
        let m = f.agents.entry("claude".into()).or_default();
        m.insert("fresh".into(), Thread { id: "s-new".into(), at: now, model: None });
        m.insert("stale".into(), Thread { id: "s-old".into(), at: now - (KEEP_DAYS + 1) * DAY_MS, model: None });
        m.insert("blank".into(), Thread { id: "  ".into(), at: now, model: None });
        flush_to(&p, &f);

        let back = load_from(&p);
        let m = &back.agents["claude"];
        assert_eq!(m.len(), 1, "该只剩没过期且 id 非空的那条，实得 {:?}", m.keys().collect::<Vec<_>>());
        assert_eq!(m["fresh"].id, "s-new");
        let _ = std::fs::remove_dir_all(p.parent().unwrap());
    }

    /// 文件坏了（半截 / 不是 JSON）不许 panic，也不许把坏内容当成有效状态。
    /// 退回「空表 = 开新会话」是安全方向：少一段上文，不是错一段上文。
    #[test]
    fn corrupt_file_degrades_to_empty_not_panic() {
        let p = tmp_path("corrupt");
        let _ = std::fs::remove_dir_all(p.parent().unwrap());
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, "{\"agents\": {\"claude\": {\"a\": ").unwrap(); // 半截
        assert!(load_from(&p).agents.is_empty(), "坏文件该退成空表");
        let _ = std::fs::remove_dir_all(p.parent().unwrap());
    }

    /// 两个大脑各记各的：codex 的 thread_id 不许被 claude 的覆盖掉。
    #[test]
    fn agents_do_not_share_a_namespace() {
        let p = tmp_path("ns");
        let _ = std::fs::remove_dir_all(p.parent().unwrap());
        let now = now_ms();
        let mut f = File::default();
        f.agents.entry("claude".into()).or_default()
            .insert("same-task".into(), Thread { id: "claude-sid".into(), at: now, model: None });
        f.agents.entry("codex".into()).or_default()
            .insert("same-task".into(), Thread { id: "codex-tid".into(), at: now, model: None });
        flush_to(&p, &f);

        let back = load_from(&p);
        assert_eq!(back.agents["claude"]["same-task"].id, "claude-sid");
        assert_eq!(back.agents["codex"]["same-task"].id, "codex-tid");
        let _ = std::fs::remove_dir_all(p.parent().unwrap());
    }

    #[test]
    fn readonly_keeps_memory_but_defers_disk_until_writable() {
        struct ResetReadonly;
        impl Drop for ResetReadonly {
            fn drop(&mut self) {
                set_readonly(false);
            }
        }

        let sb = crate::testsandbox::enter_raw("threads-readonly-observable");
        std::env::set_var("USERPROFILE", sb.root());
        std::env::set_var("HOME", sb.root());
        let _reset = ResetReadonly;
        let p = sb.root().join(".uking/agent-threads.json");
        let _ = std::fs::remove_file(&p);

        set_readonly(true);
        remember("test-ro-agent", "test-ro-task", "sid-memory-only");
        assert_eq!(recall("test-ro-agent", "test-ro-task").as_deref(), Some("sid-memory-only"));
        assert!(!p.exists(), "只读轮不许写出 agent-threads.json");

        set_readonly(false);
        remember("test-ro-agent", "test-ro-task", "sid-persisted");
        let disk: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap();
        assert_eq!(disk.pointer("/agents/test-ro-agent/test-ro-task/id").and_then(|v| v.as_str()), Some("sid-persisted"));
    }

    #[test]
    fn remember_debounces_and_forget_updates_disk() {
        struct ResetReadonly;
        impl Drop for ResetReadonly {
            fn drop(&mut self) {
                set_readonly(false);
            }
        }

        let sb = crate::testsandbox::enter_raw("threads-debounce-forget");
        std::env::set_var("USERPROFILE", sb.root());
        std::env::set_var("HOME", sb.root());
        let _reset = ResetReadonly;
        set_readonly(false);
        let p = sb.root().join(".uking/agent-threads.json");
        let _ = std::fs::remove_file(&p);

        remember("test-debounce-agent", "test-debounce-task", "sid-first");
        assert!(p.exists(), "首次 remember 必须落盘");
        std::fs::remove_file(&p).unwrap();
        remember("test-debounce-agent", "test-debounce-task", "sid-first");
        assert!(!p.exists(), "相同 id 的去抖 remember 不许重建文件");

        remember("test-debounce-agent", "test-debounce-task", "sid-second");
        let disk: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap();
        assert_eq!(disk.pointer("/agents/test-debounce-agent/test-debounce-task/id").and_then(|v| v.as_str()), Some("sid-second"));

        forget("test-debounce-agent", "test-debounce-task");
        assert_eq!(recall("test-debounce-agent", "test-debounce-task"), None);
        let disk: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap();
        assert!(disk.pointer("/agents/test-debounce-agent/test-debounce-task").is_none());

        std::fs::remove_file(&p).unwrap();
        forget("test-debounce-agent", "test-debounce-absent");
        assert!(!p.exists(), "forget 不存在的 key 不许无故写盘");
    }

    #[test]
    fn load_keeps_entries_just_inside_retention_and_drops_old_ones() {
        let p = tmp_path("retention-boundary");
        let _ = std::fs::remove_dir_all(p.parent().unwrap());
        let now = now_ms();
        let mut f = File::default();
        let m = f.agents.entry("test-retention-agent".into()).or_default();
        m.insert("inside".into(), Thread { id: "sid-inside".into(), at: now - KEEP_DAYS * DAY_MS + 5_000, model: None });
        m.insert("outside".into(), Thread { id: "sid-outside".into(), at: now - KEEP_DAYS * DAY_MS - 5_000, model: None });
        flush_to(&p, &f);

        let back = load_from(&p);
        let m = &back.agents["test-retention-agent"];
        assert_eq!(m.get("inside").map(|t| t.id.as_str()), Some("sid-inside"));
        assert!(!m.contains_key("outside"));
        let _ = std::fs::remove_dir_all(p.parent().unwrap());
    }

    /// 老盘数据（没有 model 键）必须照样装得上 —— 发版后全量客户都是这个形状。
    /// None = 未知：不断续接，只是不参与"换模型"判定。
    #[test]
    fn old_file_without_model_loads_as_unknown() {
        let p = tmp_path("oldfmt");
        let _ = std::fs::remove_dir_all(p.parent().unwrap());
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, r#"{"agents":{"claude":{"t1":{"id":"sid-old","at":9999999999999}}}}"#).unwrap();
        let back = load_from(&p);
        let t = &back.agents["claude"]["t1"];
        assert_eq!(t.id, "sid-old");
        assert_eq!(t.model, None, "老数据 model 必须是 None（未知），不能编一个出来");
        let _ = std::fs::remove_dir_all(p.parent().unwrap());
    }

    /// 整盘 typed parse 失败时逐条抢救：一条坏记录不许带走整盘好记录（Opus 评审 B）。
    #[test]
    fn salvage_keeps_good_entries_when_one_is_corrupt() {
        let p = tmp_path("salvage");
        let _ = std::fs::remove_dir_all(p.parent().unwrap());
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        // "bad" 的 id 不是字符串 → 整盘 typed parse 必失败；"good" 必须被抢救回来。
        std::fs::write(
            &p,
            r#"{"agents":{"claude":{"good":{"id":"sid-good","at":9999999999999},"bad":{"id":42,"at":9999999999999}}}}"#,
        )
        .unwrap();
        let back = load_from(&p);
        assert_eq!(back.agents["claude"].get("good").map(|t| t.id.as_str()), Some("sid-good"));
        assert!(!back.agents["claude"].contains_key("bad"));
        let _ = std::fs::remove_dir_all(p.parent().unwrap());
    }

    /// remember_with_model 存的和 recall_with_model 取的必须是同一口径（含归一化）。
    #[test]
    fn model_roundtrip_through_remember() {
        struct ResetReadonly;
        impl Drop for ResetReadonly {
            fn drop(&mut self) { set_readonly(false); }
        }
        let sb = crate::testsandbox::enter_raw("threads-model-roundtrip");
        std::env::set_var("USERPROFILE", sb.root());
        std::env::set_var("HOME", sb.root());
        let _reset = ResetReadonly;
        set_readonly(false);
        remember_with_model("test-model-agent", "t1", "sid-m", Some("  deepseek-v4-pro  "));
        assert_eq!(
            recall_with_model("test-model-agent", "t1"),
            Some(("sid-m".to_string(), Some("deepseek-v4-pro".to_string()))),
            "首尾空白必须归一化掉"
        );
        // 同 id 换模型：必须立即落盘，不能等 24h 去抖窗口。
        std::fs::remove_file(sb.root().join(".uking/agent-threads.json")).unwrap();
        remember_with_model("test-model-agent", "t1", "sid-m", Some("qwen3.8-flash"));
        assert!(sb.root().join(".uking/agent-threads.json").exists(), "换模型必须立即落盘");
        assert_eq!(
            recall_with_model("test-model-agent", "t1").unwrap().1.as_deref(),
            Some("qwen3.8-flash")
        );
    }
}

#[cfg(test)]
mod reset_epoch_tests {
    use super::*;

    /// ★ 所有用例只在**本地 File 值**上跑：不碰全局 `cache()`、不落盘。
    /// （sol 第四轮堵下来的真实事故：早先的写法会把 `sid-ok` 写进用户真实的
    /// `~/.uking/agent-threads.json`。）
    fn fresh() -> File {
        File::default()
    }

    #[test]
    fn missing_thread_does_not_invalidate_replacement_or_remove_a_newer_thread() {
        let mut f = fresh();
        assert!(remember_into(&mut f, "codex", "demo", "old", None, Some(0)));
        assert!(discard_missing_in(&mut f, "codex", "demo", "old"));
        assert!(remember_into(&mut f, "codex", "demo", "new", None, Some(0)));
        assert!(!discard_missing_in(&mut f, "codex", "demo", "old"));
        assert_eq!(f.agents["codex"]["demo"].id, "new");
    }

    /// 「清空对话」必须能被**正在跑的那一轮**看见：开轮时取快照，收尾时再取后如果变了，
    /// 就不许把 sid 写回去（否则客户刚清的会话又被接上，人看到的是「清了还在」）。
    #[test]
    fn clearing_bumps_so_an_inflight_turn_knows() {
        let mut f = fresh();
        let before = f.resets.get("task-epoch-write").copied().unwrap_or(0);
        forget_in(&mut f, "claude", "task-epoch-write");
        assert_ne!(f.resets.get("task-epoch-write").copied().unwrap_or(0), before);
    }

    /// ★ 清空是**按会话**的：在 A 会话点清空，不许让 B 会话正在跑的那一轮跟着丢 sid。
    #[test]
    fn clearing_one_session_does_not_touch_another() {
        let mut f = fresh();
        f.resets.insert("task-a".into(), 3);
        f.resets.insert("task-b".into(), 7);
        forget_in(&mut f, "claude", "task-a");
        assert_eq!(f.resets.get("task-a").copied(), Some(4));
        assert_eq!(f.resets.get("task-b").copied(), Some(7), "别的会话不许被误伤");
    }

    /// ★★ 收尾写账本必须**看得见**开轮之后发生的清空（sol 第三轮点出的 TOCTOU：
    /// 检查与写入若分两次上锁，「查了没变 → 对方清空 → 这边写回」照样漏）。
    #[test]
    fn writes_are_refused_when_the_session_was_cleared_mid_turn() {
        let mut f = fresh();
        // 开轮：取快照（此时计数 0）
        let epoch_at_start = f.resets.get("task-x").copied().unwrap_or(0);
        // 中途客户点了「清空对话」
        forget_in(&mut f, "claude", "task-x");
        // 收尾：带着旧快照来写 —— 必须被拒
        let wrote = remember_into(&mut f, "claude", "task-x", "sid-forbidden", Some("deepseek-flash"), Some(epoch_at_start));
        assert!(!wrote, "清空之后收尾不许写账");
        assert!(f.agents.get("claude").and_then(|m| m.get("task-x")).is_none(), "账本里不许出现这条 sid");

        // 反向：没发生清空时照常写（守卫不能把正常续接一起废掉）
        let epoch_ok = f.resets.get("task-y").copied().unwrap_or(0);
        let wrote_ok = remember_into(&mut f, "claude", "task-y", "sid-ok", Some("deepseek-flash"), Some(epoch_ok));
        assert!(wrote_ok);
        assert_eq!(
            f.agents.get("claude").and_then(|m| m.get("task-y")).map(|t| t.id.clone()).as_deref(),
            Some("sid-ok")
        );
    }
}
