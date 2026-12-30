//! 工作台聊天历史的**文件化存档** —— `~/.uking/chats/<sessionId>.jsonl`。
//!
//! ## 它治什么病（2026-08-25，fable5 架构评审 + 客户机实锤）
//!
//! 聊天历史原来只存在 WebView 的 localStorage 里，有三个结构性病：
//! 1. **配额满静默丢历史**：WebView localStorage 只有几 MB，「保存失败就放弃」意味着
//!    聊得越多的人越容易丢——丢的还恰恰是最该留的长对话；
//! 2. **孤儿档永不回收**：「新建对话」（工具型会话）不落 tasks.json，但它的 localStorage
//!    存档照写。会话一关，档案变成没有任何 UI 能再摸到的孤儿；
//! 3. **删除要反向扫全库**：关会话时得遍历 localStorage 找前缀匹配的 key 才能清干净，
//!    元数据（tasks.json）与消息（localStorage）劈在两个互不知情的存储层。
//!
//! 消息按 JSONL 保存。追加和替换都通过同目录的临时文件提交，归档在目录句柄之间移动。
//! 活跃区与归档区共用一把锁，保存不能与移动或更新清单交错。

pub(crate) mod panel;

use crate::fs::confined::Directory;
use serde::{Deserialize, Serialize};
use std::ffi::OsStr;
use std::fs::File;
use std::io::{self, Read, Write};
use std::path::PathBuf;

/// 单个会话存档的硬上限（字节）。超过后拒绝追加并提示压缩 —— 防止单会话把盘写穿。
/// 400KB ≈ 一部中长篇小说，正常对话一辈子摸不到；真摸到说明该开新会话了。
const MAX_ARCHIVE_BYTES: u64 = 400 * 1024;

fn uking_home() -> PathBuf {
    // 认 `UKING_TEST_HOME` 沙箱（与 aitasks/automation 同口径）——测试写真实家目录是宪法 10。
    if let Ok(t) = std::env::var("UKING_TEST_HOME") {
        if !t.is_empty() {
            return PathBuf::from(t);
        }
    }
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".into());
    PathBuf::from(home).join(".uking")
}

fn chats_dir(create: bool) -> io::Result<Directory> {
    let home = std::path::absolute(uking_home())?;
    let parent = home
        .parent()
        .ok_or_else(|| io::Error::other("聊天目录缺少父目录"))?;
    let name = home
        .file_name()
        .ok_or_else(|| io::Error::other("聊天目录无效"))?;
    Directory::root(parent)?
        .child(name, create)?
        .child(OsStr::new("chats"), create)
}

fn archive_path(session_id: &str) -> Option<String> {
    if session_id.is_empty()
        || session_id.len() > 120
        || session_id.starts_with('.')
        || !session_id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
    {
        return None;
    }
    Some(format!("{session_id}.jsonl"))
}

fn filename(session_id: &str) -> io::Result<String> {
    archive_path(session_id).ok_or_else(|| io::Error::other(format!("非法会话 id: {session_id}")))
}

fn optional<T>(result: io::Result<T>) -> io::Result<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn open_file(dir: &Directory, name: &str) -> io::Result<Option<File>> {
    optional(dir.open_file(OsStr::new(name)))
}

fn archived_dir(chats: &Directory, create: bool) -> io::Result<Directory> {
    chats.child(OsStr::new("archived"), create)
}

// 残缺行不能静默消失。加载与写入共用校验，避免旧页面的定时保存覆盖损坏的档案。
fn parse_lines(raw: &str) -> impl Iterator<Item = io::Result<serde_json::Value>> + '_ {
    raw.lines()
        .enumerate()
        .filter(|(_, line)| !line.trim().is_empty())
        .map(|(i, line)| {
            serde_json::from_str(line).map_err(|_| {
                io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!("聊天存档第 {} 行不完整，已保留原文件", i + 1),
                )
            })
        })
}

fn save(session_id: &str, items: &[serde_json::Value], append: bool, expected: Option<&str>) -> io::Result<String> {
    let name = filename(session_id)?;
    let (_guard, chats) = lock_chats_create()?;
    if let Some(archived) = optional(archived_dir(&chats, false))? {
        if open_file(&archived, &name)?.is_some() {
            return Err(io::Error::other("会话已归档，请先恢复再保存"));
        }
    }
    let mut data = Vec::new();
    let mut old = String::new();
    if let Some(file) = open_file(&chats, &name)? {
        if append && file.metadata()?.len() > MAX_ARCHIVE_BYTES {
            return Err(io::Error::other("这个会话的存档已到大小上限，请新建一个会话继续"));
        }
        (&file).read_to_string(&mut old)?;
        for line in parse_lines(&old) { line?; }
        if append {
            data.extend_from_slice(old.as_bytes());
            if !data.is_empty() && !data.ends_with(b"\n") {
                data.push(b'\n');
            }
        }
    }
    for item in items {
        serde_json::to_writer(&mut data, item)?;
        data.write_all(b"\n")?;
    }
    let revision = blake3::hash(&data).to_hex().to_string();
    if old.as_bytes() == data && !data.is_empty() {
        return Ok(revision); // acknowledgement lost after a successful commit
    }
    if expected.is_some_and(|v| v != native_revision(&old)) {
        return Err(io::Error::other("对话已在其他窗口更新，已拒绝覆盖"));
    }
    let check = || {
        if read_native(&chats, &name)? != old {
            return Err(io::Error::other("对话已在其他窗口更新，已拒绝覆盖"));
        }
        Ok(())
    };
    #[cfg(windows)]
    chats.write_file_with_flush(OsStr::new(&name), &data, false, true, check)?;
    #[cfg(unix)]
    {
        chats.write_file(OsStr::new(&name), &data, false, check)?;
        chats.sync()?;
    }
    if read_native(&chats, &name)?.as_bytes() != data {
        return Err(io::Error::other("保存对话后校验失败"));
    }
    Ok(revision)
}

fn native_revision(raw: &str) -> String {
    blake3::hash(raw.as_bytes()).to_hex().to_string()
}

fn read_native(dir: &Directory, name: &str) -> io::Result<String> {
    let mut raw = String::new();
    if let Some(mut file) = open_file(dir, name)? {
        file.read_to_string(&mut raw)?;
    }
    Ok(raw)
}

#[derive(Serialize)]
pub struct NativeSnapshot {
    items: Vec<serde_json::Value>,
    revision: String,
}

fn native_snapshot(id: &str) -> io::Result<NativeSnapshot> {
    let name = filename(id)?;
    let raw = match lock_chats_existing()? {
        Some((_guard, dir)) => read_native(&dir, &name)?,
        None => String::new(),
    };
    Ok(NativeSnapshot {
        items: parse_lines(&raw).collect::<io::Result<_>>()?,
        revision: native_revision(&raw),
    })
}

#[tauri::command]
pub async fn chat_archive_snapshot(session_id: String) -> Result<NativeSnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || native_snapshot(&session_id))
        .await.map_err(|_| "读取会话失败".to_owned())?.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn chat_archive_commit(
    session_id: String, items: Vec<serde_json::Value>, expected_revision: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || save(&session_id, &items, false, Some(&expected_revision)))
        .await.map_err(|_| "保存会话失败".to_owned())?.map_err(|e| e.to_string())
}

#[tauri::command]
pub fn chat_archive_append(
    session_id: String,
    items: Vec<serde_json::Value>,
) -> Result<(), String> {
    if items.is_empty() {
        return Ok(());
    }
    save(&session_id, &items, true, None).map(|_| ()).map_err(|e| format!("追加聊天存档失败：{e}"))
}

#[tauri::command]
pub fn chat_archive_load(session_id: String) -> Result<Vec<serde_json::Value>, String> {
    native_snapshot(&session_id).map(|s| s.items).map_err(|e| format!("读取聊天存档失败：{e}"))
}

// Used only by local self-checks. The WebView must submit its read revision.
#[cfg(test)]
pub fn chat_archive_replace(
    session_id: String,
    items: Vec<serde_json::Value>,
) -> Result<(), String> {
    save(&session_id, &items, false, None).map(|_| ()).map_err(|e| format!("替换聊天存档失败：{e}"))
}

#[tauri::command]
pub fn chat_archive_list() -> Vec<String> {
    let Ok(Some((_guard, dir))) = lock_chats_existing() else {
        return Vec::new();
    };
    let mut out: Vec<_> = dir
        .entries()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|name| {
            let id = name.strip_suffix(".jsonl")?;
            archive_path(id)?;
            let file = open_file(&dir, &name).ok().flatten()?;
            (file.metadata().ok()?.len() > 0).then(|| id.to_string())
        })
        .collect();
    out.sort();
    out
}

#[tauri::command]
pub fn chat_archive_delete(session_id: String) -> Result<(), String> {
    let delete = || -> io::Result<()> {
        let name = filename(&session_id)?;
        if let Some((_guard, dir)) = lock_chats_existing()? {
            remove_file(&dir, &name)?;
        }
        Ok(())
    };
    delete().map_err(|e| format!("删除聊天存档失败：{e}"))
}

fn remove_file(dir: &Directory, name: &str) -> io::Result<()> {
    if open_file(dir, name)?.is_some() {
        optional(dir.remove(OsStr::new(name)))?;
    }
    Ok(())
}

/// 当前毫秒时间戳（照抄 tasks.rs 的实现，文件不存在等异常时返回 0）。
fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 归档清单落盘结构。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArchivedSessionInfo {
    pub session_id: String,
    /// 归档时的会话名（前端传，列表直接显示，不用再猜）
    pub name: String,
    /// 归档时会话绑定的项目文件夹（恢复时按它重建任务）。旧清单没有此字段 → None，
    /// 恢复时只挪文件不重建卡片。
    #[serde(default)]
    pub dir: Option<String>,
    pub message_count: u64,
    pub size_bytes: u64,
    pub archived_at_ms: i64,
}

#[derive(Debug, Serialize, Deserialize)]
struct ArchivedManifest {
    version: u32,
    sessions: Vec<ArchivedSessionInfo>,
}

impl Default for ArchivedManifest {
    fn default() -> Self {
        Self {
            version: 1,
            sessions: Vec::new(),
        }
    }
}

// Archiving and all active history writes share both an in-process mutex and a confined
// OS advisory lock file so parallel sidecar instances cannot lose manifest updates.
static ARCHIVE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
const ARCHIVE_LOCK_FILE: &str = ".archive.lock";

struct ArchiveLock {
    // Field drop order matters: release the OS file lock before the in-process mutex.
    _file: File,
    _process: std::sync::MutexGuard<'static, ()>,
}

fn archive_guard() -> std::sync::MutexGuard<'static, ()> {
    // 中毒的锁说明有 panic 过，但守卫数据本身无不变量可破坏 —— 拿回继续用。
    match ARCHIVE_LOCK.lock() {
        Ok(g) => g,
        Err(p) => p.into_inner(),
    }
}

fn lock_chats_create() -> io::Result<(ArchiveLock, Directory)> {
    let process = archive_guard();
    let chats = chats_dir(true)?;
    let file = chats.lock_file(OsStr::new(ARCHIVE_LOCK_FILE))?;
    Ok((ArchiveLock { _file: file, _process: process }, chats))
}

fn lock_chats_existing() -> io::Result<Option<(ArchiveLock, Directory)>> {
    let process = archive_guard();
    let Some(chats) = optional(chats_dir(false))? else {
        return Ok(None);
    };
    let file = chats.lock_file(OsStr::new(ARCHIVE_LOCK_FILE))?;
    Ok(Some((ArchiveLock { _file: file, _process: process }, chats)))
}

const MANIFEST: &str = "manifest.json";

fn read_archived_manifest(dir: &Directory) -> io::Result<ArchivedManifest> {
    match open_file(dir, MANIFEST)? {
        Some(file) => Ok(serde_json::from_reader(std::io::BufReader::new(file))?),
        None => Ok(ArchivedManifest::default()),
    }
}

fn write_archived_manifest(dir: &Directory, manifest: &ArchivedManifest) -> io::Result<()> {
    let data = serde_json::to_vec_pretty(manifest)?;
    let check = || open_file(dir, MANIFEST).map(|_| ());
    #[cfg(windows)]
    return dir.write_file_with_flush(OsStr::new(MANIFEST), &data, false, true, check);
    #[cfg(unix)]
    {
        dir.write_file(OsStr::new(MANIFEST), &data, false, check)?;
        dir.sync()
    }
}

// Move the history and update the index under one lock. Keep the original history
// recoverable if the index cannot be written.
fn move_history(
    from: &Directory,
    to: &Directory,
    name: &str,
    manifest: &Directory,
    index: &ArchivedManifest,
) -> io::Result<()> {
    if open_file(to, name)?.is_some() {
        return Err(io::Error::other("目标位置已有同名会话，请先处理现有记录"));
    }
    let name = OsStr::new(name);
    from.move_history_to(name, to)?;
    if let Err(error) = write_archived_manifest(manifest, index) {
        if let Err(revert) = to.move_history_to(name, from) {
            return Err(io::Error::other(format!(
                "更新归档清单失败：{error}。移动会话回原位置失败：{revert}"
            )));
        }
        return Err(error);
    }
    Ok(())
}

#[tauri::command]
pub fn chat_session_archive(
    session_id: String,
    name: String,
    dir: Option<String>,
) -> Result<ArchivedSessionInfo, String> {
    let archive = || -> io::Result<_> {
        let filename = filename(&session_id)?;
        let (_guard, chats) = lock_chats_create()?;
        let archived = archived_dir(&chats, true)?;
        let mut manifest = read_archived_manifest(&archived)?;
        let (panel_rows, panel_bytes) = panel::stats(&chats, &session_id)?;
        if panel_rows > 0 && open_file(&chats, &filename)?.is_none()
            && open_file(&archived, &filename)?.is_none()
        {
            // Panel-only sessions need a marker so the same restore and purge paths apply.
            chats.write_file(OsStr::new(&filename), b"", true, || Ok(()))?;
        }
        let Some(mut file) = open_file(&chats, &filename)? else {
            if open_file(&archived, &filename)?.is_some() {
                if let Some(entry) = manifest
                    .sessions
                    .iter_mut()
                    .find(|s| s.session_id == session_id)
                {
                    if !name.trim().is_empty() {
                        entry.name = name.trim().to_string();
                    }
                    let info = entry.clone();
                    write_archived_manifest(&archived, &manifest)?;
                    return Ok(info);
                }
                return Err(io::Error::other("归档记录缺少索引，请先打开归档列表核对"));
            }
            return Err(io::Error::other("这个会话还没有聊天记录，不用归档"));
        };
        let size_bytes = file.metadata()?.len();
        let mut history = String::new();
        file.read_to_string(&mut history)?;
        drop(file);
        let info = ArchivedSessionInfo {
            session_id,
            name: name.trim().to_string(),
            dir: dir.filter(|d| !d.trim().is_empty()),
            message_count: panel_rows + history.lines().filter(|l| !l.trim().is_empty()).count() as u64,
            size_bytes: size_bytes + panel_bytes,
            archived_at_ms: now_ms(),
        };
        manifest
            .sessions
            .retain(|s| s.session_id != info.session_id);
        manifest.sessions.insert(0, info.clone());
        // Publish the index first. A crash before rename leaves the active file
        // untouched. Listing already filters index entries with no archived file.
        if open_file(&archived, &filename)?.is_some() {
            return Err(io::Error::other("目标位置已有同名会话，请先处理现有记录"));
        }
        write_archived_manifest(&archived, &manifest)?;
        chats.move_history_to(OsStr::new(&filename), &archived)?;
        Ok(info)
    };
    archive().map_err(|e| format!("归档会话失败：{e}"))
}

#[cfg(test)]
pub fn chat_session_restore(session_id: String) -> Result<(), String> {
    restore_with_task(session_id, |_| Ok(()))
}

pub(crate) fn restore_with_task<T>(
    session_id: String,
    register: impl FnOnce(&ArchivedSessionInfo) -> Result<T, String>,
) -> Result<T, String> {
    let restore = || -> io::Result<T> {
        let name = filename(&session_id)?;
        let Some((_guard, chats)) = lock_chats_existing()? else {
            return Err(io::Error::other("归档区里没有这个会话"));
        };
        let archived = archived_dir(&chats, false)?;
        if open_file(&archived, &name)?.is_none() {
            return Err(io::Error::other("归档区里没有这个会话"));
        }
        let mut manifest = read_archived_manifest(&archived)?;
        if open_file(&chats, &name)?.is_some() {
            return Err(io::Error::other("已有同名活跃记录，已保留两份"));
        }
        let entry = manifest.sessions.iter().find(|s| s.session_id == session_id)
            .ok_or_else(|| io::Error::other("请先刷新归档列表"))?;
        // If the app exits after moving the file, its task must already exist.
        let task = register(entry).map_err(io::Error::other)?;
        manifest.sessions.retain(|s| s.session_id != session_id);
        move_history(&archived, &chats, &name, &archived, &manifest)?;
        Ok(task)
    };
    restore().map_err(|e| format!("恢复会话失败：{e}"))
}

#[tauri::command]
pub fn chat_archived_list() -> Vec<ArchivedSessionInfo> {
    let Ok(Some((_guard, chats))) = lock_chats_existing() else {
        return Vec::new();
    };
    let Ok(dir) = archived_dir(&chats, false) else {
        return Vec::new();
    };
    let Ok(mut manifest) = read_archived_manifest(&dir) else {
        return Vec::new();
    };
    // Drop missing histories from the index. Hide rejected entries without rewriting them.
    let before = manifest.sessions.len();
    let mut rejected = Vec::new();
    manifest.sessions.retain(|entry| {
        match filename(&entry.session_id).and_then(|name| open_file(&dir, &name)) {
            Ok(file) => file.is_some(),
            Err(_) => {
                rejected.push(entry.session_id.clone());
                true
            }
        }
    });
    let mut changed = manifest.sessions.len() != before;
    // Older builds renamed history before committing the manifest. Only
    // reconcile vetted regular files. Never infer a workspace or run a tool.
    let mut known: std::collections::HashSet<_> = manifest.sessions.iter()
        .map(|row| row.session_id.clone()).collect();
    for name in dir.entries().unwrap_or_default() {
        let Some(id) = name.strip_suffix(".jsonl") else { continue };
        if archive_path(id).is_none() || !known.insert(id.to_owned()) { continue; }
        let Ok(Some(mut file)) = open_file(&dir, &name) else { continue };
        let mut text = String::new();
        if file.read_to_string(&mut text).is_err() { continue; }
        let (rows, bytes) = panel::stats(&chats, id).unwrap_or_default();
        manifest.sessions.push(ArchivedSessionInfo {
            session_id: id.to_owned(), name: id.to_owned(), dir: None,
            message_count: rows + text.lines().filter(|l| !l.trim().is_empty()).count() as u64,
            size_bytes: bytes + text.len() as u64, archived_at_ms: 0,
        });
        changed = true;
    }
    if changed { let _ = write_archived_manifest(&dir, &manifest); }
    manifest
        .sessions
        .retain(|entry| !rejected.contains(&entry.session_id));
    manifest
        .sessions
        .sort_by(|a, b| b.archived_at_ms.cmp(&a.archived_at_ms));
    manifest.sessions
}

pub(crate) fn purge_archived_session(session_id: String, on_purged: impl FnOnce(&str)) -> Result<(), String> {
    let purge = || -> io::Result<()> {
        let name = filename(&session_id)?;
        let Some((_guard, chats)) = lock_chats_existing()? else {
            return Ok(());
        };
        let Some(archived) = optional(archived_dir(&chats, false))? else {
            return Ok(());
        };
        let mut manifest = read_archived_manifest(&archived)?;
        if manifest.sessions.iter().any(|s| s.session_id == session_id)
            && open_file(&archived, &name)?.is_some() && open_file(&chats, &name)?.is_none()
        {
            panel::purge(&chats, &session_id)?;
        }
        remove_file(&archived, &name)?;
        let before = manifest.sessions.len();
        manifest.sessions.retain(|s| s.session_id != session_id);
        if manifest.sessions.len() != before {
            write_archived_manifest(&archived, &manifest)?;
            // 旧版本可能同时留下同名活跃存档。只清除确属已删除会话的临时回执。
            if matches!(open_file(&chats, &name), Ok(None)) {
                on_purged(&session_id);
            }
        }
        Ok(())
    };
    purge().map_err(|e| format!("删除归档失败：{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat_session_purge;

    #[test]
    fn stale_native_writers_cannot_replace_a_new_reply() {
        crate::testsandbox::with_sandbox("native-version", &[], |_| {
            let old = native_snapshot("demo").unwrap().revision;
            let first = [serde_json::json!({"type":"text","content":"first"})];
            let second = [serde_json::json!({"type":"text","content":"second"})];
            let v = save("demo", &first, false, Some(&old)).unwrap();
            assert_eq!(save("demo", &first, false, Some(&old)).unwrap(), v);
            assert!(save("demo", &second, false, Some(&old)).is_err());
            assert_eq!(native_snapshot("demo").unwrap().items, first);
            save("demo", &second, false, Some(&v)).unwrap();
            assert!(save("demo", &first, false, Some(&v)).is_err());
            assert_eq!(native_snapshot("demo").unwrap().items, second);
        });
    }

    #[test]
    fn archive_path_rejects_traversal_and_weird_ids() {
        assert!(archive_path("sess-abc123-1").is_some());
        assert!(archive_path("native-chat").is_some());
        assert!(archive_path("sess-tool-claude-2").is_some());
        assert!(archive_path("").is_none());
        assert!(archive_path("../evil").is_none()); // 斜杠不在白名单
        assert!(archive_path("..").is_none());
        assert!(archive_path(".hidden").is_none()); // 点开头
        assert!(archive_path("有中文").is_none()); // 非 ASCII
        assert!(archive_path("a\\b").is_none()); // 反斜杠
        assert!(archive_path(&"x".repeat(121)).is_none()); // 超长
    }

    #[test]
    fn damaged_line_is_reported_without_rewriting_history() {
        crate::testsandbox::with_sandbox("demo-chat-damaged", &["chats"], |root| {
            let path = root.join("chats/demo.jsonl");
            let damaged = b"{}\n{\"demo\":\n{}\n";
            std::fs::write(&path, damaged).unwrap();
            let err = chat_archive_load("demo".into()).unwrap_err();
            assert!(err.contains("第 2 行") && !err.contains("demo"));
            assert!(chat_archive_replace("demo".into(), vec![]).is_err());
            assert!(chat_archive_append("demo".into(), vec![serde_json::json!({})]).is_err());
            assert_eq!(std::fs::read(&path).unwrap(), damaged);
            // IgnoredAny 允许不成对的 Unicode 转义。必须与读取路径同样严格。
            let invalid = br#"{"text":"\uD800"}"#;
            std::fs::write(&path, invalid).unwrap();
            assert!(chat_archive_load("demo".into()).is_err());
            assert!(chat_archive_replace("demo".into(), vec![]).is_err());
            assert_eq!(std::fs::read(&path).unwrap(), invalid);
            std::fs::write(&path, b"{}").unwrap();
            chat_archive_append("demo".into(), vec![serde_json::json!({})]).unwrap();
            assert_eq!(chat_archive_load("demo".into()).unwrap().len(), 2);
        });
    }

    #[test]
    fn roundtrip_replace_load_delete() {
        // 🔴 必须进全进程唯一沙箱（crate::testsandbox）：本用例真写盘（chats/<sid>.jsonl），
        // 裸跑 = 写真实 ~/.uking（宪法 10）。2026-08-26 实证：没进沙箱时它和真实会话数据
        // 相撞，单独跑绿、全量并行红，且污染的是客户形态的真实目录。
        let _sb = crate::testsandbox::enter("chatstore-roundtrip", &[".uking"]);
        let sid = "sess-test-roundtrip";
        let items = vec![
            serde_json::json!({"type":"text","role":"user","content":"你好"}),
            serde_json::json!({"type":"text","role":"assistant","content":"你好！"}),
            serde_json::json!({"type":"tool","name":"run_command","output":"ok"}),
        ];
        chat_archive_replace(sid.to_string(), items.clone()).expect("replace");
        let loaded = chat_archive_load(sid.to_string()).expect("load");
        assert_eq!(loaded.len(), 3);
        assert_eq!(loaded[0]["content"], "你好");
        chat_archive_append(
            sid.to_string(),
            vec![serde_json::json!({"type":"text","role":"user","content":"再来一条"})],
        )
        .expect("append");
        let loaded2 = chat_archive_load(sid.to_string()).expect("load2");
        assert_eq!(loaded2.len(), 4);
        chat_archive_delete(sid.to_string()).expect("delete");
        // 幂等：再删一次也不报错
        chat_archive_delete(sid.to_string()).expect("delete again");
        // 删完读回空
        assert!(chat_archive_load(sid.to_string())
            .expect("load empty")
            .is_empty());
    }

    #[test]
    #[cfg(unix)]
    fn chatstore_rejects_symlink_directories_files_and_manifest() {
        use std::os::unix::fs::symlink;

        crate::testsandbox::with_sandbox("chatstore-symlinks", &["outside"], |root| {
            let sid = "demo";
            let outside = root.join("outside");
            let chats = root.join("chats");
            let archived = chats.join("archived");
            let sentinel = outside.join("demo.jsonl");
            std::fs::write(&sentinel, b"null\n").unwrap();

            symlink(&outside, &chats).unwrap();
            assert!(chat_archive_load(sid.into()).is_err());
            assert!(chat_archive_replace(sid.into(), vec![]).is_err());
            assert!(chat_archive_list().is_empty());
            std::fs::remove_file(&chats).unwrap();
            std::fs::create_dir(&chats).unwrap();

            symlink(&sentinel, chats.join("demo.jsonl")).unwrap();
            assert!(chat_archive_load(sid.into()).is_err());
            assert!(chat_archive_append(sid.into(), vec![serde_json::json!(1)]).is_err());
            assert!(chat_archive_delete(sid.into()).is_err());
            assert!(chat_session_archive(sid.into(), String::new(), None).is_err());

            std::fs::remove_file(chats.join("demo.jsonl")).unwrap();
            std::fs::remove_dir(&archived).unwrap();
            symlink(&outside, &archived).unwrap();
            assert!(chat_archive_replace(sid.into(), vec![]).is_err());
            assert!(chat_session_restore(sid.into()).is_err());
            assert!(chat_session_purge(sid.into()).is_err());
            std::fs::remove_file(&archived).unwrap();
            std::fs::create_dir(&archived).unwrap();

            symlink(&sentinel, archived.join("manifest.json")).unwrap();
            chat_archive_replace(sid.into(), vec![serde_json::json!(1)]).unwrap();
            assert!(chat_session_archive(sid.into(), String::new(), None).is_err());
            assert!(chat_archived_list().is_empty());
            assert_eq!(
                chat_archive_load(sid.into()).unwrap(),
                vec![serde_json::json!(1)]
            );
            assert_eq!(std::fs::read(sentinel).unwrap(), b"null\n");
        });
    }

    #[test]
    fn interrupted_index_first_archive_preserves_subsequent_replies() {
        crate::testsandbox::with_sandbox("archive-intent", &[], |_| {
            let first = serde_json::json!({"type":"text","role":"user","content":"first"});
            let reply = serde_json::json!({"type":"text","role":"assistant","content":"reply"});
            chat_archive_replace("demo".into(), vec![first.clone()]).unwrap();
            {
                let (_guard, chats) = lock_chats_create().unwrap();
                let archived = archived_dir(&chats, true).unwrap();
                let pending = ArchivedSessionInfo {
                    session_id: "demo".into(), name: "before".into(), dir: None,
                    size_bytes: 0, message_count: 1, archived_at_ms: 1,
                };
                write_archived_manifest(&archived, &ArchivedManifest {
                    version: 1, sessions: vec![pending],
                }).unwrap();
                // Process death before the active file is renamed.
            }
            chat_archive_append("demo".into(), vec![reply.clone()]).unwrap();
            assert!(chat_session_restore("demo".into()).is_err());
            assert!(chat_archived_list().is_empty());
            let info = chat_session_archive("demo".into(), "after".into(), None).unwrap();
            assert_eq!(info.message_count, 2);
            chat_session_restore("demo".into()).unwrap();
            assert_eq!(chat_archive_load("demo".into()).unwrap(), vec![first, reply]);
        });
    }

    #[test]
    fn interrupted_archive_keeps_history_discoverable() {
        crate::testsandbox::with_sandbox("interrupted-archive", &[], |root| {
            let rows = vec![serde_json::json!({"type":"text","role":"assistant","content":"original"})];
            chat_archive_replace("demo".into(), rows.clone()).unwrap();
            let chats = root.join("chats");
            let archived = chats.join("archived");
            std::fs::create_dir_all(&archived).unwrap();
            // Old releases moved the file first. Simulate termination before the index commit.
            std::fs::rename(chats.join("demo.jsonl"), archived.join("demo.jsonl")).unwrap();
            let list = chat_archived_list();
            assert_eq!(list.len(), 1);
            assert_eq!(list[0].session_id, "demo");
            assert_eq!(list[0].message_count, 1);
            assert_eq!(chat_archived_list().len(), 1);
            let failed = restore_with_task::<()>("demo".into(), |_| Err("disk full".into()));
            assert!(failed.is_err());
            assert!(archived.join("demo.jsonl").exists());
            assert_eq!(chat_archived_list().len(), 1);
            chat_session_restore("demo".into()).unwrap();
            assert_eq!(chat_archive_load("demo".into()).unwrap(), rows);
        });
    }

    #[test]
    fn archive_and_save_are_serialized() {
        use serde_json::json;

        crate::testsandbox::with_sandbox("chatstore-concurrent", &[], |root| {
            let sid = "demo";
            chat_archive_replace(sid.into(), vec![json!("original")]).unwrap();
            let barrier = std::sync::Barrier::new(2);
            let written = std::thread::scope(|scope| {
                let writer = scope.spawn(|| {
                    barrier.wait();
                    chat_archive_append(sid.into(), vec![json!("concurrent")]).is_ok()
                });
                barrier.wait();
                chat_session_archive(sid.into(), "Demo".into(), None).unwrap();
                writer.join().unwrap()
            });
            assert!(!root.join("chats/demo.jsonl").exists());
            chat_session_restore(sid.into()).unwrap();
            let messages = chat_archive_load(sid.into()).unwrap();
            assert_eq!(messages[0], json!("original"));
            assert_eq!(messages.len(), if written { 2 } else { 1 });
            if written {
                assert_eq!(messages[1], json!("concurrent"));
            }
        });
    }

    #[test]
    #[cfg(unix)]
    fn replacement_is_atomic_and_private() {
        use std::os::unix::fs::PermissionsExt;

        crate::testsandbox::with_sandbox("chatstore-replace", &[], |root| {
            chat_archive_replace("demo".into(), vec![serde_json::json!("old")]).unwrap();
            let path = root.join("chats/demo.jsonl");
            let mut previous = File::open(&path).unwrap();
            chat_archive_replace("demo".into(), vec![serde_json::json!("new")]).unwrap();
            let mut old = String::new();
            previous.read_to_string(&mut old).unwrap();
            assert_eq!(old, "\"old\"\n");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), "\"new\"\n");
            assert_eq!(
                std::fs::metadata(path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        });
    }

    /// 归档全流程：写入活跃区 → 归档（挪走）→ 清单在 → 恢复（挪回）→ 彻底删除。
    /// 跑在 UKING_TEST_HOME 沙箱里（宪法 10），不碰真实 ~/.uking。
    #[test]
    fn archive_restore_purge_flow() {
        // 🔴 同上：真写盘（归档挪文件 + 改 manifest），必须持全进程唯一沙箱锁，
        // 否则与并行用例互踩（2026-08-26 全量跑两次稳定红的根因）。
        let _sb = crate::testsandbox::enter("chatstore-archive-flow", &[".uking"]);
        let sid = "sess-test-archive-flow";
        // ① 活跃区建档
        chat_archive_replace(
            sid.to_string(),
            vec![
                serde_json::json!({"type":"text","role":"user","content":"问题"}),
                serde_json::json!({"type":"text","role":"assistant","content":"回答"}),
            ],
        )
        .expect("setup");
        assert!(chat_archive_load(sid.to_string()).expect("load").len() == 2);

        // ② 归档：活跃区文件挪走，清单记上一笔
        let info = chat_session_archive(
            sid.to_string(),
            "测试会话".into(),
            Some("C:\\proj\\demo".into()),
        )
        .expect("archive");
        assert_eq!(info.message_count, 2);
        assert_eq!(info.name, "测试会话");
        assert_eq!(info.dir.as_deref(), Some("C:\\proj\\demo"));
        assert!(chat_archive_load(sid.to_string())
            .expect("active gone")
            .is_empty());
        let listed = chat_archived_list();
        assert!(
            listed.iter().any(|s| s.session_id == sid),
            "归档清单应包含该会话"
        );

        // ②b 重复归档（活跃区已没文件）必须幂等成功——前端关会话流程不能被打断
        let again = chat_session_archive(sid.to_string(), "".into(), None).expect("archive twice");
        assert_eq!(again.message_count, 2);
        assert_eq!(again.name, "测试会话"); // 空名字不覆盖原记录

        // ③ 恢复：挪回活跃区，清单移除
        chat_session_restore(sid.to_string()).expect("restore");
        assert!(chat_archived_list().iter().all(|s| s.session_id != sid));
        assert!(chat_archive_load(sid.to_string()).expect("back").len() == 2);

        // ④ 再归档一次；然后制造「活跃区与归档区并存」的冲突场景
        chat_session_archive(sid.to_string(), "再归档".into(), None).expect("archive2");
        assert!(chat_archive_replace(sid.into(), vec![serde_json::json!("迟到的保存")]).is_err());
        assert!(chat_archive_append(sid.into(), vec![serde_json::json!("迟到的追加")]).is_err());
        assert!(chat_archive_load(sid.into()).unwrap().is_empty());
        // A legacy state can still contain both files.
        let active = uking_home().join("chats").join(archive_path(sid).unwrap());
        std::fs::write(&active, b"null\n").unwrap();
        assert!(chat_session_restore(sid.into()).is_err());
        assert!(chat_archived_list().iter().any(|s| s.session_id == sid));
        chat_archive_delete(sid.into()).expect("clean active");

        // ⑥ 从归档区彻底删除（幂等）
        chat_session_purge(sid.to_string()).expect("purge");
        chat_session_purge(sid.to_string()).expect("purge again (idempotent)");
        assert!(chat_archived_list().iter().all(|s| s.session_id != sid));

        // ⑤ 活跃区没文件、归档区也没有 → 才是真的「没聊过」，拒绝白归档
        assert!(chat_session_archive("sess-never-existed".to_string(), "x".into(), None).is_err(),);
    }

    #[test]
    fn cross_handle_archive_lock_serializes_manifest_writes() {
        let _sb = crate::testsandbox::enter("chatstore-cross-lock", &[".uking"]);
        chat_archive_replace("sess-lock-a".into(), vec![serde_json::json!({"type":"text","role":"user","content":"a"})]).unwrap();
        chat_archive_replace("sess-lock-b".into(), vec![serde_json::json!({"type":"text","role":"user","content":"b"})]).unwrap();

        // Acquire the OS advisory lock directly via an independent handle to simulate a sidecar instance.
        let chats = chats_dir(true).unwrap();
        let external_lock = chats.lock_file(OsStr::new(ARCHIVE_LOCK_FILE)).unwrap();
        let released = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let released_bg = released.clone();
        let holder = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(120));
            released_bg.store(true, std::sync::atomic::Ordering::SeqCst);
            drop(external_lock);
        });

        let archived_after_release = {
            chat_session_archive("sess-lock-a".into(), "A".into(), None).unwrap();
            released.load(std::sync::atomic::Ordering::SeqCst)
        };
        holder.join().unwrap();
        assert!(archived_after_release, "chat_session_archive must wait for the cross-process lock");

        chat_session_archive("sess-lock-b".into(), "B".into(), None).unwrap();
        let list = chat_archived_list();
        assert!(list.iter().any(|s| s.session_id == "sess-lock-a"));
        assert!(list.iter().any(|s| s.session_id == "sess-lock-b"));
    }
}
