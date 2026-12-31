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
            Some("thinking") => row["text"].is_string(),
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

#[cfg(test)]
fn save_snapshot(task: &str, raw: &str, expected: Option<&str>) -> io::Result<String> {
    commit(task, raw, expected, false)
}

fn commit(task: &str, raw: &str, expected: Option<&str>, migrating: bool) -> io::Result<String> {
    let (marker, name) = identity(task)?;
    count(raw)?;
    let revision = digest(raw);
    let (_guard, chats) = lock_chats_create()?;
    active(&chats, &marker)?;
    let dir = panels(&chats, true)?;
    let old = raw_file(&dir, &name)?;
    if migrating {
        if old.as_deref().is_some_and(|v| v != raw) {
            return Err(io::Error::other("旧版与当前记录不同，已保留两份"));
        }
        // Never replace the original, even when returning from an older app.
        let backup = format!("{name}.legacy");
        if raw_file(&dir, &backup)?.is_none() {
            replace_checked(&dir, &backup, raw, None)?;
            #[cfg(unix)]
            chats.sync()?;
        }
        if raw_file(&dir, &backup)?.as_deref() != Some(raw) {
            return Err(io::Error::other("旧版记录副本不一致，已保留原件"));
        }
    }
    if old.as_deref() == Some(raw) {
        return Ok(revision); // retry after a lost acknowledgement
    }
    if old.as_deref().map(digest).as_deref() != expected {
        return Err(io::Error::other("对话存档已变化，已拒绝覆盖"));
    }
    let creating = old.is_none();
    replace_checked(&dir, &name, raw, old)?;
    #[cfg(unix)]
    if creating {
        chats.sync()?;
    }
    #[cfg(windows)]
    let _ = creating;
    Ok(revision)
}

fn replace_checked(dir: &Directory, name: &str, raw: &str, old: Option<String>) -> io::Result<()> {
    let check = || {
        if raw_file(dir, name)? != old {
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
    }
    if raw_file(dir, name)?.as_deref() != Some(raw) {
        return Err(io::Error::other("对话存档写入后校验失败"));
    }
    Ok(())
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
    migrating: Option<bool>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        commit(
            &task_id,
            &raw,
            expected_revision.as_deref(),
            migrating.unwrap_or(false),
        )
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
            remove_file(&dir, &format!("{name}.legacy"))?;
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
    fn original_survives_interruption_and_downgrade_until_purge() {
        crate::testsandbox::with_sandbox("panel-original", &[], |root| {
            let rev = commit(TASK, OLD, None, true).unwrap();
            let file = root.join("chats/panels").join(identity(TASK).unwrap().1);
            let backup = file.with_extension("json.legacy");
            std::fs::remove_file(&file).unwrap(); // interrupted before main file
            assert!(commit(TASK, NEW, None, true).is_err());
            assert_eq!(commit(TASK, OLD, None, true).unwrap(), rev);
            assert_eq!(commit(TASK, OLD, None, true).unwrap(), rev);
            save_snapshot(TASK, NEW, Some(&rev)).unwrap();
            assert!(commit(TASK, OLD, None, true).is_err());
            assert_eq!(load(TASK).unwrap().unwrap().raw, NEW);
            assert_eq!(std::fs::read_to_string(&backup).unwrap(), OLD);
            chat_session_archive("demo".into(), "demo".into(), None).unwrap();
            crate::chat_session_purge("demo".into()).unwrap();
            assert!(!backup.exists() && !file.exists());
        });
    }

    #[test]
    fn abrupt_exit_during_restore_keeps_the_last_committed_reply() {
        use std::{process::Command, time::{Duration, Instant}};
        const CHILD: &str = "UKING_TEST_RESTORE_CHILD";
        if let Some(root) = std::env::var_os(CHILD) {
            assert_eq!(std::env::var_os("UKING_TEST_HOME"), Some(root.clone()));
            assert!(PathBuf::from(root).join("restore-fixture").is_file());
            let version = commit(TASK, OLD, None, true).unwrap();
            save_snapshot(TASK, NEW, Some(&version)).unwrap();
            chat_session_archive("demo".into(), "demo".into(), None).unwrap();
            // Terminate with open file and lock handles, before the move back.
            restore_with_task::<()>("demo".into(), |_| std::process::exit(86)).unwrap();
            panic!("restore did not reach the interruption point");
        }
        crate::testsandbox::with_sandbox("abrupt-restore", &[], |root| {
            std::fs::write(root.join("restore-fixture"), b"").unwrap();
            let mut child = Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "chatstore::panel::tests::abrupt_exit_during_restore_keeps_the_last_committed_reply"])
                .env(CHILD, root)
                .spawn().unwrap();
            let deadline = Instant::now() + Duration::from_secs(15);
            loop {
                if let Some(status) = child.try_wait().unwrap() {
                    assert_eq!(status.code(), Some(86));
                    break;
                }
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    panic!("test child timed out");
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            assert_eq!(chat_archived_list().len(), 1);
            chat_session_restore("demo".into()).unwrap();
            assert!(chat_archived_list().is_empty());
            assert!(commit(TASK, OLD, None, true).is_err());
            assert_eq!(load(TASK).unwrap().unwrap().raw, NEW);
            let file = root.join("chats/panels").join(identity(TASK).unwrap().1);
            assert_eq!(std::fs::read_to_string(file.with_extension("json.legacy")).unwrap(), OLD);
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
    fn thinking_rows_are_valid_and_invalid_kinds_still_rejected() {
        crate::testsandbox::with_sandbox("panel-thinking", &[], |_| {
            let raw = r#"[{"kind":"text","role":"user","text":"你好"},{"kind":"thinking","text":"先看文件。"},{"kind":"text","role":"assistant","text":"好了"}]"#;
            let rev = save_snapshot(TASK, raw, None).unwrap();
            assert_eq!(load(TASK).unwrap().unwrap().raw, raw);
            assert!(save_snapshot(TASK, r#"[{"kind":"thinking"}]"#, Some(&rev)).is_err());
            assert!(save_snapshot(TASK, r#"[{"kind":"mystery","text":"x"}]"#, Some(&rev)).is_err());
            assert_eq!(load(TASK).unwrap().unwrap().raw, raw);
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
