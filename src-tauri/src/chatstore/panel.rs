//! Workbench snapshots keep the original JSON bytes, including unknown fields. The
//! native chat's .jsonl file is also the archive marker for both panel engines.
use super::*;

#[derive(Serialize)]
pub struct Snapshot {
    raw: String,
    revision: String,
}

fn identity(task: &str) -> io::Result<(String, String)> {
    let session = task
        .strip_suffix("-claude")
        .or_else(|| task.strip_suffix("-codex"))
        .ok_or_else(|| io::Error::other("未知对话引擎"))?;
    // Hash the exact id so case-insensitive filesystems cannot alias two tasks.
    Ok((filename(session)?, format!("{}.json", digest(task))))
}

fn digest(raw: &str) -> String {
    blake3::hash(raw.as_bytes()).to_hex().to_string()
}

fn count(raw: &str) -> io::Result<u64> {
    let rows: Vec<serde_json::Value> =
        serde_json::from_str(raw).map_err(|_| io::Error::other("对话存档损坏，已保留原文件"))?;
    for row in &rows {
        let valid = match row["kind"].as_str() {
            Some("text") => {
                matches!(row["role"].as_str(), Some("user" | "assistant"))
                    && row["text"].is_string()
            }
            Some("tool") => {
                row["name"].is_string() && (row["output"].is_null() || row["output"].is_string())
            }
            Some("usage") => row["inTok"].is_number() && row["outTok"].is_number(),
            _ => false,
        };
        if !valid {
            return Err(io::Error::other("对话记录格式无效，已保留原文件"));
        }
    }
    Ok(rows.len() as u64)
}

fn raw_file(dir: &Directory, name: &str) -> io::Result<Option<String>> {
    let Some(mut file) = open_file(dir, name)? else {
        return Ok(None);
    };
    let mut raw = String::new();
    file.read_to_string(&mut raw)?;
    Ok(Some(raw))
}

fn active(chats: &Directory, marker: &str) -> io::Result<()> {
    if let Some(archived) = optional(archived_dir(chats, false))? {
        if open_file(&archived, marker)?.is_some() {
            return Err(io::Error::other("会话已归档，请先恢复"));
        }
    }
    Ok(())
}

fn panels(chats: &Directory, create: bool) -> io::Result<Directory> {
    chats.child(OsStr::new("panels"), create)
}

fn load(task: &str) -> io::Result<Option<Snapshot>> {
    let (marker, name) = identity(task)?;
    let Some((_guard, chats)) = lock_chats_existing()? else {
        return Ok(None);
    };
    active(&chats, &marker)?;
    let Some(dir) = optional(panels(&chats, false))? else {
        return Ok(None);
    };
    let Some(raw) = raw_file(&dir, &name)? else {
        return Ok(None);
    };
    count(&raw)?;
    Ok(Some(Snapshot {
        revision: digest(&raw),
        raw,
    }))
}

fn save_snapshot(task: &str, raw: &str, expected: Option<&str>) -> io::Result<String> {
    let (marker, name) = identity(task)?;
    count(raw)?;
    let revision = digest(raw);
    let (_guard, chats) = lock_chats_create()?;
    active(&chats, &marker)?;
    let dir = panels(&chats, true)?;
    let old = raw_file(&dir, &name)?;
    if old.as_deref() == Some(raw) {
        return Ok(revision); // retry after a lost acknowledgement
    }
    if old.as_deref().map(digest).as_deref() != expected {
        return Err(io::Error::other("对话存档已变化，已拒绝覆盖"));
    }
    let check = || {
        if raw_file(&dir, &name)? != old {
            return Err(io::Error::other("对话存档已变化，已拒绝覆盖"));
        }
        Ok(())
    };
    #[cfg(windows)]
    dir.write_file_with_flush(
        OsStr::new(&name),
        raw.as_bytes(),
        old.is_none(),
        true,
        check,
    )?;
    #[cfg(unix)]
    {
        dir.write_file(OsStr::new(&name), raw.as_bytes(), old.is_none(), check)?;
        dir.sync()?;
        if old.is_none() {
            chats.sync()?;
        }
    }
    if raw_file(&dir, &name)?.as_deref() != Some(raw) {
        return Err(io::Error::other("对话存档写入后校验失败"));
    }
    Ok(revision)
}

#[tauri::command]
pub async fn panel_history_load(task_id: String) -> Result<Option<Snapshot>, String> {
    tauri::async_runtime::spawn_blocking(move || load(&task_id))
        .await
        .map_err(|_| "无法读取对话存档".to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn panel_history_save(
    task_id: String,
    raw: String,
    expected_revision: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        save_snapshot(&task_id, &raw, expected_revision.as_deref())
    })
    .await
    .map_err(|_| "无法保存对话存档".to_string())?
    .map_err(|e| e.to_string())
}

// Called under the same archive lock. Keeping the sidecars in place means that
// archive/restore still commit with a single rename, even for mixed sessions.
pub(super) fn stats(chats: &Directory, session: &str) -> io::Result<(u64, u64)> {
    let Some(dir) = optional(panels(chats, false))? else {
        return Ok((0, 0));
    };
    let mut rows = 0;
    let mut bytes = 0;
    for engine in ["claude", "codex"] {
        let (_, name) = identity(&format!("{session}-{engine}"))?;
        if let Some(raw) = raw_file(&dir, &name)? {
            rows += count(&raw)?;
            bytes += raw.len() as u64;
        }
    }
    Ok((rows, bytes))
}

pub(super) fn purge(chats: &Directory, session: &str) -> io::Result<()> {
    if let Some(dir) = optional(panels(chats, false))? {
        for engine in ["claude", "codex"] {
            let (_, name) = identity(&format!("{session}-{engine}"))?;
            remove_file(&dir, &name)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const TASK: &str = "demo-claude";
    const OLD: &str = r#"[{"kind":"text","role":"user","text":"你好","extra":1}]"#;
    const NEW: &str = r#"[{"kind":"text","role":"user","text":"第二轮"}]"#;

    #[test]
    fn migration_is_exact_retryable_and_rejects_stale_writes() {
        crate::testsandbox::with_sandbox("panel-cas", &[], |_| {
            assert!(load(TASK).unwrap().is_none());
            assert!(save_snapshot("../demo-claude", OLD, None).is_err());
            assert!(save_snapshot("demo", OLD, None).is_err());
            let original = save_snapshot(TASK, OLD, None).unwrap();
            assert_eq!(save_snapshot(TASK, OLD, None).unwrap(), original);
            assert_eq!(load(TASK).unwrap().unwrap().raw, OLD);
            assert!(save_snapshot(TASK, NEW, None).is_err());
            assert!(save_snapshot(TASK, "[{}]", Some(&original)).is_err());
            let next = save_snapshot(TASK, NEW, Some(&original)).unwrap();
            assert!(save_snapshot(TASK, OLD, Some(&original)).is_err());
            assert_eq!(load(TASK).unwrap().unwrap().revision, next);
            assert!(load("demo-codex").unwrap().is_none());
            assert!(load("Demo-claude").unwrap().is_none());
            save_snapshot(TASK, "[]", Some(&next)).unwrap();
            assert_eq!(load(TASK).unwrap().unwrap().raw, "[]");
            assert!(save_snapshot(TASK, OLD, None).is_err());
        });
    }

    #[test]
    fn racing_windows_cannot_overwrite_one_another() {
        crate::testsandbox::with_sandbox("panel-concurrent", &[], |_| {
            let rev = save_snapshot(TASK, OLD, None).unwrap();
            let results = std::thread::scope(|s| {
                let first = s.spawn(|| save_snapshot(TASK, NEW, Some(&rev)));
                let second = s.spawn(|| save_snapshot(TASK, "[]", Some(&rev)));
                [first.join().unwrap(), second.join().unwrap()]
            });
            assert_eq!(results.iter().filter(|v| v.is_ok()).count(), 1);
            let winner = if results[0].is_ok() { NEW } else { "[]" };
            assert_eq!(load(TASK).unwrap().unwrap().raw, winner);
        });
    }

    #[test]
    fn panel_only_and_mixed_archives_keep_engines_separate() {
        crate::testsandbox::with_sandbox("panel-archive", &[], |_| {
            let rev = save_snapshot(TASK, OLD, None).unwrap();
            save_snapshot("demo-codex", NEW, None).unwrap();
            let info = chat_session_archive("demo".into(), "demo".into(), None).unwrap();
            assert_eq!(info.message_count, 2);
            assert_eq!(info.size_bytes, (OLD.len() + NEW.len()) as u64);
            assert!(load(TASK).is_err());
            assert!(save_snapshot(TASK, NEW, Some(&rev)).is_err());
            chat_session_restore("demo".into()).unwrap();
            assert_eq!(load(TASK).unwrap().unwrap().raw, OLD);
            assert_eq!(load("demo-codex").unwrap().unwrap().raw, NEW);
            chat_archive_replace("demo".into(), vec![serde_json::json!({"type":"text"})]).unwrap();
            crate::chat_session_purge("demo".into()).unwrap();
            assert_eq!(load(TASK).unwrap().unwrap().raw, OLD);
            assert_eq!(
                chat_session_archive("demo".into(), "demo".into(), None)
                    .unwrap()
                    .message_count,
                3
            );
            crate::chat_session_purge("demo".into()).unwrap();
            assert!(load(TASK).unwrap().is_none());
            assert!(load("demo-codex").unwrap().is_none());
            assert!(save_snapshot(TASK, NEW, Some(&rev)).is_err());
        });
    }

    #[test]
    fn more_than_ten_mib_survives_and_corruption_is_preserved() {
        crate::testsandbox::with_sandbox("panel-large", &[], |root| {
            let raw = serde_json::json!([{"kind":"text","role":"assistant","text":"文".repeat(4 * 1024 * 1024)}]).to_string();
            assert!(raw.len() > 10 * 1024 * 1024);
            let rev = save_snapshot(TASK, &raw, None).unwrap();
            assert_eq!(load(TASK).unwrap().unwrap().raw, raw);
            let path = root.join("chats/panels").join(identity(TASK).unwrap().1);
            std::fs::write(&path, b"[{").unwrap();
            assert!(load(TASK).is_err());
            assert!(save_snapshot(TASK, NEW, Some(&rev)).is_err());
            assert!(save_snapshot(TASK, NEW, None).is_err());
            assert_eq!(std::fs::read(path).unwrap(), b"[{");
        });
    }
}
