//! 每任务追加式事件日志（turn journal）—— 学自 Orca/T3 的「事件日志 + 投影」最小实现。
//!
//! 每一轮发给前端的事件都按到达顺序追加到 `~/.uking/turn-journal/<hash>.jsonl`，
//! 每条带任务内单调递增的 `seq` 与 `turnId`。它解决三件事：
//! 1. Channel 丢事件/丢 done 时前端可以按 `seq` 游标重放补齐，不用只靠 `received/expected` 猜；
//! 2. 页面刷新后冷恢复可以从日志重放整轮事件，重建与后端一致的消息投影；
//! 3. 落盘前做字节预算（工具大输出头尾截断），避免一条日志把存档撑爆。
//!
//! 纯 std、无 SQLite 依赖；日志只是可丢的加速/恢复证据，写失败绝不影响对话本身。
use crate::{device::sha256_hex_bytes, installer, ulog};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

/// 单个任务日志文件超过该大小时轮转成 `.1`（只留最近两份）。
const MAX_JOURNAL_BYTES: u64 = 8 * 1024 * 1024;
/// 工具输出落盘/下发前的字节上限（超了保留头尾并标注原字节数）。
const MAX_TOOL_OUTPUT_BYTES: usize = 16 * 1024;
const TOOL_HEAD_BYTES: usize = 8 * 1024;
/// 单次读取的条数与字节上限（前端分页用 `afterSeq` 续读）。
const MAX_READ_ENTRIES: usize = 2000;
const READ_PAGE_BYTES: usize = 2 * 1024 * 1024;
const TTL_SECS: u64 = 7 * 86400;
const MAX_JOURNALS: usize = 64;
const DIR_NAME: &str = "turn-journal";

/// 每个任务日志文件的当前最大 seq 缓存（同一进程内单调递增）。
fn seq_map() -> &'static Mutex<HashMap<String, u64>> {
    static MAP: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn valid_engine(engine: &str) -> bool {
    matches!(engine, "claude" | "codex" | "chat")
}

fn journal_name(engine: &str, task: &str) -> String {
    format!("{}.jsonl", sha256_hex_bytes(format!("{engine}\0{task}").as_bytes()))
}

fn journal_dir(create: bool) -> io::Result<PathBuf> {
    let dir = installer::uking_home().join(DIR_NAME);
    if create {
        fs::create_dir_all(&dir)?;
    }
    Ok(dir)
}

fn is_journal_entry(name: &str) -> bool {
    let Some(base) = name.strip_suffix(".jsonl").or_else(|| name.strip_suffix(".jsonl.1")) else {
        return false;
    };
    base.len() == 64 && base.bytes().all(|b| b.is_ascii_hexdigit())
}

/// 在字符边界截断到不超过 `max` 字节的前缀。
fn head_boundary(s: &str, max: usize) -> usize {
    if s.len() <= max {
        return s.len();
    }
    let mut end = max;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    end
}

/// 在字符边界截断到不超过 `max` 字节的后缀，返回起始字节下标。
fn tail_boundary(s: &str, max: usize) -> usize {
    if s.len() <= max {
        return 0;
    }
    let mut start = s.len() - max;
    while start < s.len() && !s.is_char_boundary(start) {
        start += 1;
    }
    start
}

pub(crate) fn truncate_tool_output(output: &str) -> Option<String> {
    if output.len() <= MAX_TOOL_OUTPUT_BYTES {
        return None;
    }
    let head_end = head_boundary(output, TOOL_HEAD_BYTES);
    let tail_start = tail_boundary(output, MAX_TOOL_OUTPUT_BYTES - TOOL_HEAD_BYTES);
    let removed = tail_start.saturating_sub(head_end);
    Some(format!(
        "{}\n…（输出过长，已截断 {removed} 字节；原文共 {} 字节，仅保留开头与结尾）…\n{}",
        &output[..head_end],
        output.len(),
        &output[tail_start..],
    ))
}

/// 落盘（以及转发给前端）前的事件字节预算。只动已知的大字段，不改事件语义。
pub(crate) fn budget_event(mut event: Value) -> Value {
    let kind = event["kind"].as_str().unwrap_or("").to_string();
    if matches!(kind.as_str(), "tool_end" | "tool") {
        let original = event["output"].as_str().map(str::len).unwrap_or(0);
        let truncated = event["output"].as_str().and_then(truncate_tool_output);
        if let Some(truncated) = truncated {
            if let Some(obj) = event.as_object_mut() {
                obj.insert("output".into(), Value::String(truncated));
                obj.insert("output_truncated".into(), Value::Bool(true));
                obj.insert("output_bytes".into(), json!(original));
            }
        }
    }
    event
}

fn last_seq_in(path: &Path) -> u64 {
    let Ok(mut file) = fs::File::open(path) else {
        return 0;
    };
    let Ok(len) = file.metadata().map(|m| m.len()) else {
        return 0;
    };
    if len == 0 {
        return 0;
    }
    let window = len.min(64 * 1024);
    if file.seek(SeekFrom::Start(len - window)).is_err() {
        return 0;
    }
    let mut buf = Vec::new();
    if file.take(window).read_to_end(&mut buf).is_err() {
        return 0;
    }
    let text = String::from_utf8_lossy(&buf);
    for line in text.lines().rev() {
        if let Ok(entry) = serde_json::from_str::<Value>(line) {
            if let Some(seq) = entry["seq"].as_u64() {
                return seq;
            }
        }
    }
    0
}

fn prune(dir: &Path, keep: &str) {
    let Ok(rd) = fs::read_dir(dir) else {
        return;
    };
    let now = now_secs();
    let mut others: Vec<(u64, PathBuf, String)> = Vec::new();
    for entry in rd.flatten() {
        let Some(name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if !is_journal_entry(&name) || name == keep {
            continue;
        }
        let modified = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        if now.saturating_sub(modified) > TTL_SECS {
            let _ = fs::remove_file(entry.path());
            continue;
        }
        others.push((modified, entry.path(), name));
    }
    others.sort_unstable_by(|a, b| b.0.cmp(&a.0));
    for (_, path, _) in others.into_iter().skip(MAX_JOURNALS.saturating_sub(1)) {
        let _ = fs::remove_file(path);
    }
}

/// 记录一条事件并分配任务内单调 `seq`。返回带 `seq` 的事件（分配/写盘失败时原样返回，
/// 绝不阻塞或打断对话）。`event` 的 `seq` 同时写进日志信封与事件本身，前端据此去重/续读。
pub(crate) fn record(engine: &str, task: &str, turn: Option<&str>, event: Value) -> Value {
    let mut event = budget_event(event);
    if !valid_engine(engine) || task.is_empty() || task.len() > 1024 {
        return event;
    }
    let Ok(dir) = journal_dir(true) else {
        return event;
    };
    let name = journal_name(engine, task);
    let current = dir.join(&name);
    let backup = dir.join(format!("{name}.1"));
    // 缓存键用完整路径：测试沙箱和多用户目录下同名任务不会串号。
    let cache_key = current.to_string_lossy().into_owned();
    let mut map = match seq_map().lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    let entry_seq = match map.get(&cache_key).copied() {
        Some(seq) => seq + 1,
        None => last_seq_in(&backup).max(last_seq_in(&current)) + 1,
    };
    let entry = json!({
        "seq": entry_seq,
        "turnId": turn,
        "at": now_secs(),
        "event": &event,
    });
    let line = entry.to_string();
    let line_len = line.len() as u64 + 1;
    let size = fs::metadata(&current).map(|m| m.len()).unwrap_or(0);
    let existed = size > 0 || current.exists();
    if size > 0 && size + line_len > MAX_JOURNAL_BYTES {
        let _ = fs::remove_file(&backup);
        if fs::rename(&current, &backup).is_err() {
            // 轮转失败就继续追加；宁可文件超大，也不丢本次事件。
        }
    }
    let written = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&current)
        .and_then(|mut f| {
            f.write_all(line.as_bytes())?;
            f.write_all(b"\n")?;
            f.flush()
        });
    match written {
        Ok(()) => {
            map.insert(cache_key, entry_seq);
            drop(map);
            if !existed {
                prune(&dir, &name);
            }
            if let Some(obj) = event.as_object_mut() {
                obj.insert("seq".into(), json!(entry_seq));
            }
            event
        }
        Err(_) => {
            drop(map);
            ulog::write("chat", "turn journal append unavailable");
            event
        }
    }
}

/// 读取 `seq > after_seq` 的事件（可按 turn 过滤），按写入顺序返回。
/// 返回 `{entries:[{seq,turnId,at,event}], latest, truncated}`；`truncated` 为真时
/// 用本页最后一个 `seq` 作为下一页的 `afterSeq` 继续读。
pub(crate) fn read(
    engine: &str,
    task: &str,
    after_seq: Option<u64>,
    turn: Option<&str>,
    limit: Option<usize>,
) -> Result<Value, String> {
    if !valid_engine(engine) || task.is_empty() || task.len() > 1024 {
        return Err("无效的对话任务".into());
    }
    let after = after_seq.unwrap_or(0);
    let cap = limit.unwrap_or(MAX_READ_ENTRIES).clamp(1, MAX_READ_ENTRIES);
    let dir = journal_dir(false).map_err(|e| e.to_string())?;
    let name = journal_name(engine, task);
    let files = [dir.join(format!("{name}.1")), dir.join(&name)];
    let mut entries: Vec<Value> = Vec::new();
    let mut latest: u64 = 0;
    let mut bytes = 0usize;
    let mut truncated = false;
    'files: for path in files {
        let Ok(file) = fs::File::open(&path) else {
            continue;
        };
        for line in BufReader::new(file).lines().map_while(Result::ok) {
            let Ok(entry) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let Some(seq) = entry["seq"].as_u64() else {
                continue;
            };
            latest = latest.max(seq);
            if seq <= after {
                continue;
            }
            if let Some(want) = turn {
                if entry["turnId"].as_str() != Some(want) {
                    continue;
                }
            }
            if entries.len() >= cap || bytes + line.len() > READ_PAGE_BYTES {
                truncated = true;
                break 'files;
            }
            bytes += line.len();
            entries.push(entry);
        }
    }
    Ok(json!({ "entries": entries, "latest": latest, "truncated": truncated }))
}

/// 清掉某个任务的全部日志（清空对话/归档删除时与回执一起清）。
pub(super) fn clear(engine: &str, task: &str) {
    if !valid_engine(engine) || task.is_empty() {
        return;
    }
    let name = journal_name(engine, task);
    let Ok(dir) = journal_dir(false) else {
        return;
    };
    let current = dir.join(&name);
    if let Ok(mut map) = seq_map().lock() {
        map.remove(current.to_string_lossy().as_ref());
    }
    let _ = fs::remove_file(&current);
    let _ = fs::remove_file(dir.join(format!("{name}.1")));
}

pub(crate) fn clear_archived_session(session: &str) {
    clear("chat", session);
    for engine in ["claude", "codex"] {
        clear(engine, &format!("{session}-{engine}"));
    }
}

#[tauri::command]
pub async fn agent_journal_read(
    engine: String,
    task_id: String,
    after_seq: Option<u64>,
    turn_id: Option<String>,
    limit: Option<usize>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        read(&engine, &task_id, after_seq, turn_id.as_deref(), limit)
    })
    .await
    .map_err(|_| "无法读取对话日志".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read_entries(engine: &str, task: &str, after: Option<u64>, turn: Option<&str>) -> Value {
        read(engine, task, after, turn, None).unwrap()
    }

    #[test]
    fn seq_is_monotonic_per_task_and_readable_by_cursor_and_turn() {
        let _sb = crate::testsandbox::enter("turn-journal-seq", &[".uking"]);
        let a = record("claude", "demo-claude", Some("t1"), json!({"kind":"text","text":"你"}));
        let b = record("claude", "demo-claude", Some("t1"), json!({"kind":"text_done","text":"你好"}));
        assert_eq!(a["seq"], 1);
        assert_eq!(a["text"], "你"); // 预算不改变小事件
        assert_eq!(b["seq"], 2);
        let other = record("codex", "demo-codex", Some("t2"), json!({"kind":"thinking","text":"想"}));
        assert_eq!(other["seq"], 1, "不同任务各自从 1 开始");
        record("claude", "demo-claude", Some("t3"), json!({"kind":"session","session_id":"s"}));
        let all = read_entries("claude", "demo-claude", None, None);
        let seqs: Vec<u64> = all["entries"].as_array().unwrap().iter().map(|e| e["seq"].as_u64().unwrap()).collect();
        assert_eq!(seqs, vec![1, 2, 3]);
        let after = read_entries("claude", "demo-claude", Some(2), None);
        assert_eq!(after["entries"].as_array().unwrap().len(), 1);
        assert_eq!(after["entries"][0]["seq"], 3);
        let turn = read_entries("claude", "demo-claude", Some(2), Some("t3"));
        assert_eq!(turn["entries"].as_array().unwrap().len(), 1);
        let none = read_entries("claude", "demo-claude", None, Some("nope"));
        assert!(none["entries"].as_array().unwrap().is_empty());
        assert_eq!(none["latest"], 3);
        // 重启后（清空 seq 缓存）序号从已有文件续上，不覆盖旧日志
        let key = journal_dir(false).unwrap().join(journal_name("claude", "demo-claude")).to_string_lossy().into_owned();
        seq_map().lock().unwrap().remove(&key);
        let next = record("claude", "demo-claude", Some("t4"), json!({"kind":"text","text":"续"}));
        assert_eq!(next["seq"], 4);
        assert!(read("nope", "demo", None, None, None).is_err());
    }

    #[test]
    fn tool_output_is_truncated_by_byte_budget_with_head_and_tail() {
        let _sb = crate::testsandbox::enter("turn-journal-budget", &[".uking"]);
        let huge = format!("HEAD{}TAIL", "中".repeat(20_000));
        let ev = record("claude", "demo-claude", Some("t1"), json!({"kind":"tool_end","id":"1","name":"Bash","output":huge,"is_error":false}));
        let out = ev["output"].as_str().unwrap();
        assert!(ev["output_truncated"] == true);
        assert_eq!(ev["output_bytes"].as_u64().unwrap() as usize, huge.len());
        assert!(out.len() < MAX_TOOL_OUTPUT_BYTES + 512);
        assert!(out.starts_with("HEAD中"));
        assert!(out.ends_with("中TAIL"));
        assert!(out.contains("已截断"));
        assert!(std::str::from_utf8(out.as_bytes()).is_ok());
        // 小输出原样保留，不带标记
        let small = record("claude", "demo-claude", Some("t1"), json!({"kind":"tool_end","id":"1","name":"Bash","output":"ok","is_error":false}));
        assert_eq!(small["output"], "ok");
        assert!(small.get("output_truncated").is_none());
        let stored = read_entries("claude", "demo-claude", None, Some("t1"));
        assert_eq!(stored["entries"][0]["event"]["output"].as_str().unwrap().len(), out.len());
    }

    #[test]
    fn rotation_keeps_latest_and_seq_continuous() {
        let _sb = crate::testsandbox::enter("turn-journal-rotate", &[".uking"]);
        let dir = journal_dir(true).unwrap();
        let name = journal_name("claude", "demo-claude");
        let current = dir.join(&name);
        // 预置一个接近上限的文件，使下一条触发轮转。
        let pad = "x".repeat(MAX_TOOL_OUTPUT_BYTES as usize);
        let mut bulk = String::new();
        for i in 0..520u64 {
            let line = json!({"seq": i + 1, "turnId":"t0", "at": 1, "event": { "kind":"tool_end", "id": "0", "output": pad }}).to_string();
            bulk.push_str(&line);
            bulk.push('\n');
        }
        assert!(bulk.len() as u64 > MAX_JOURNAL_BYTES);
        fs::create_dir_all(&dir).unwrap();
        fs::write(&current, &bulk).unwrap();
        let key = current.to_string_lossy().into_owned();
        seq_map().lock().unwrap().remove(&key);
        let next = record("claude", "demo-claude", Some("t1"), json!({"kind":"text","text":"新"}));
        assert_eq!(next["seq"], 521);
        assert!(dir.join(format!("{name}.1")).exists());
        let latest = read_entries("claude", "demo-claude", Some(520), None);
        assert_eq!(latest["entries"].as_array().unwrap().len(), 1);
        assert_eq!(latest["entries"][0]["turnId"], "t1");
        assert_eq!(latest["latest"], 521);
    }

    #[test]
    fn clear_and_purge_remove_only_that_task() {
        let _sb = crate::testsandbox::enter("turn-journal-clear", &[".uking"]);
        record("claude", "demo-claude", Some("t1"), json!({"kind":"text","text":"a"}));
        record("claude", "demo-claude", Some("t1"), json!({"kind":"text","text":"b"}));
        record("codex", "demo-codex", Some("t1"), json!({"kind":"text","text":"c"}));
        clear("claude", "demo-claude");
        assert!(read_entries("claude", "demo-claude", None, None)["entries"].as_array().unwrap().is_empty());
        assert_eq!(read_entries("codex", "demo-codex", None, None)["entries"].as_array().unwrap().len(), 1);
        clear_archived_session("demo");
        assert!(read_entries("codex", "demo-codex", None, None)["entries"].as_array().unwrap().is_empty());
    }
}
