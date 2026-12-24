//! Temporary local recovery evidence. No prompt, command, error, billing or tool payload.
use crate::{device::sha256_hex_bytes, fs::confined::Directory, installer};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    ffi::OsStr,
    io::{self, Read},
    path::Path,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

const TTL: u64 = 7 * 86400;
const MAX_ENTRIES: usize = 64;
const MAX_TEXT: usize = 512 * 1024;
const MAX_BYTES: u64 = (MAX_TEXT * 6 + 1024) as u64;
static WRITES: Mutex<()> = Mutex::new(());

fn dir(home: &Path, create: bool) -> io::Result<Directory> {
    let home = std::path::absolute(home)?;
    let invalid = || io::Error::other("invalid home");
    Directory::root(home.parent().ok_or_else(invalid)?)?
        .child(home.file_name().ok_or_else(invalid)?, create)?
        .child(OsStr::new("turn-receipts"), create)
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn prefix(engine: &str, task: &str) -> String {
    sha256_hex_bytes(format!("{engine}\0{task}").as_bytes())
}
fn files(d: &Directory) -> io::Result<Vec<String>> {
    Ok(d.entries()?
        .into_iter()
        .filter(|s| s.len() == 128 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .collect())
}

#[derive(Serialize, Deserialize)]
struct Record {
    key: String,
    at: u64,
    events: usize,
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
}
fn valid(status: &str) -> bool {
    matches!(
        status,
        "ok" | "error" | "timeout" | "interrupted" | "cancelled" | "incomplete"
    )
}

pub(super) struct Key {
    name: String,
    claude: bool,
    task: String,
    epoch: u64,
}
impl Key {
    pub(super) fn new(engine: &str, task: &str, turn: &str) -> Option<Self> {
        if !matches!(engine, "claude" | "codex" | "chat")
            || task.is_empty()
            || task.len() > 1024
            || turn.is_empty()
            || turn.len() > 512
        {
            return None;
        }
        Some(Self {
            name: prefix(engine, task) + &sha256_hex_bytes(turn.as_bytes()),
            claude: engine == "claude",
            task: task.into(),
            epoch: super::threads::reset_epoch(task),
        })
    }
    pub(super) fn persist(&self, events: usize, done: &Value, text: Option<&str>) {
        if super::threads::readonly() {
            return;
        }
        let Some(status) = done["status"].as_str().filter(|s| valid(s)) else {
            return;
        };
        let Ok(_guard) = WRITES.lock() else { return };
        if super::threads::reset_epoch(&self.task) != self.epoch {
            return;
        }
        if dir(&installer::uking_home(), true)
            .and_then(|d| self.save(&d, events, status, text, now()))
            .is_err()
        {
            crate::ulog::write("chat", "temporary turn receipt unavailable");
        }
    }
    fn save(
        &self,
        d: &Directory,
        events: usize,
        status: &str,
        text: Option<&str>,
        at: u64,
    ) -> io::Result<()> {
        let record = Record {
            key: self.name.clone(),
            at,
            events,
            status: status.into(),
            text: text
                .filter(|s| {
                    self.claude && status == "ok" && s.len() <= MAX_TEXT && !s.trim().is_empty()
                })
                .map(str::to_owned),
        };
        d.write_file(
            OsStr::new(&self.name),
            &serde_json::to_vec(&record)?,
            false,
            || Ok(()),
        )?;
        let mut others = Vec::new();
        for name in files(d)? {
            if name == self.name {
                continue;
            }
            let Ok(m) = d
                .open_file(OsStr::new(&name))
                .and_then(|f| f.metadata())
                .and_then(|m| m.modified())
            else {
                continue;
            };
            others.push((m, name));
        }
        others.sort_unstable_by(|a, b| b.cmp(a));
        for (i, (modified, name)) in others.into_iter().enumerate() {
            if i >= MAX_ENTRIES - 1 || modified.elapsed().is_ok_and(|age| age.as_secs() > TTL) {
                let _ = d.remove(OsStr::new(&name));
            }
        }
        Ok(())
    }
    fn read(&self, d: &Directory, at: u64) -> Option<Value> {
        let f = d.open_file(OsStr::new(&self.name)).ok()?;
        let meta = f.metadata().ok()?;
        if !meta.is_file() || meta.len() > MAX_BYTES {
            return None;
        }
        let r: Record = serde_json::from_reader(f.take(MAX_BYTES + 1)).ok()?;
        if r.key != self.name || r.at == 0 || at.checked_sub(r.at)? > TTL || !valid(&r.status) {
            return None;
        }
        let mut result = json!({"events":r.events,"done":{"kind":"done","status":r.status}});
        if let Some(text) = r.text.filter(|s| {
            self.claude && r.status == "ok" && s.len() <= MAX_TEXT && !s.trim().is_empty()
        }) {
            result["finalText"] = Value::String(text);
        }
        Some(result)
    }
}

#[tauri::command]
pub async fn agent_turn_receipt(engine: String, task_id: String, turn_id: String) -> Option<Value> {
    let key = Key::new(&engine, &task_id, &turn_id)?;
    key.read(&dir(&installer::uking_home(), false).ok()?, now())
}
#[tauri::command]
pub async fn agent_turn_ack(engine: String, task_id: String, turn_id: String) -> bool {
    if super::threads::readonly() {
        return false;
    }
    let Some(key) = Key::new(&engine, &task_id, &turn_id) else {
        return false;
    };
    match dir(&installer::uking_home(), false).and_then(|d| d.remove(OsStr::new(&key.name))) {
        Ok(()) => true,
        Err(e) => e.kind() == io::ErrorKind::NotFound,
    }
}
pub(crate) fn clear_archived_session(session: &str) {
    clear("chat", session);
    for engine in ["claude", "codex"] {
        clear(engine, &format!("{session}-{engine}"));
    }
}

pub(super) fn clear(engine: &str, task: &str) {
    if super::threads::readonly() {
        return;
    }
    let Ok(_guard) = WRITES.lock() else { return };
    let Ok(d) = dir(&installer::uking_home(), false) else {
        return;
    };
    let key = prefix(engine, task);
    for name in files(&d)
        .unwrap_or_default()
        .into_iter()
        .filter(|n| n.starts_with(&key))
    {
        let _ = d.remove(OsStr::new(&name));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dropped_channel_still_leaves_only_the_confirmed_result_until_ack() {
        let _sb = crate::testsandbox::enter("demo-dropped-channel", &[".uking"]);
        let channel = tauri::ipc::Channel::new(|_| Err(tauri::Error::InvalidWindowHandle));
        let delivery = super::super::delivery::TurnDelivery::tracked(
            channel,
            "claude",
            "demo",
            Some("demo-turn"),
        );
        delivery.send(json!({"kind":"text", "text":"demo progress"}));
        delivery.capture_result(
            &json!({"type":"result","is_error":false,"subtype":"success","result":"demo final"}),
        );
        delivery.send(json!({"kind":"done","status":"ok","billing":{"detail":"private"}}));
        tauri::async_runtime::block_on(async {
            let check = || agent_turn_receipt("claude".into(), "demo".into(), "demo-turn".into());
            assert_eq!(
                check().await,
                Some(
                    json!({"events":1,"done":{"kind":"done","status":"ok"},"finalText":"demo final"})
                )
            );
            assert!(agent_turn_ack("claude".into(), "demo".into(), "demo-turn".into()).await);
            assert!(check().await.is_none());
        });
    }

    #[test]
    fn archive_preserves_receipts_until_permanent_deletion() {
        let _sb = crate::testsandbox::enter("demo-receipt-purge", &[".uking"]);
        let demo = "sess-demo";
        let keys = [
            ("chat", demo),
            ("claude", "sess-demo-claude"),
            ("codex", "sess-demo-codex"),
            ("claude", "sess-other-claude"),
        ]
        .map(|(engine, task)| Key::new(engine, task, "demo-turn").unwrap());
        for k in &keys {
            k.persist(1, &json!({"status":"ok"}), Some("demo answer"));
        }
        let d = dir(&installer::uking_home(), false).unwrap();
        crate::chatstore::chat_archive_replace(demo.into(), vec![json!({"text":"demo"})]).unwrap();
        crate::chatstore::chat_session_archive(demo.into(), "demo".into(), None).unwrap();
        assert!(keys.iter().all(|k| k.read(&d, now()).is_some()));
        crate::chatstore::chat_session_purge(demo.into()).unwrap();
        assert!(keys[..3].iter().all(|k| k.read(&d, now()).is_none()));
        assert!(keys[3].read(&d, now()).is_some());
    }

    #[test]
    fn scoped_temporary_evidence() {
        let sb = crate::testsandbox::enter_raw("turn-recovery");
        let home = sb.root().join(".uking");
        let d = dir(&home, true).unwrap();
        let key = |engine, task, turn| Key::new(engine, task, turn).unwrap();
        let demo = key("claude", "../demo", "turn1");
        demo.save(&d, 2497, "ok", Some("回复"), 1).unwrap();
        assert_eq!(
            demo.read(&dir(&home, false).unwrap(), 2).unwrap(),
            json!({"events":2497,"done":{"kind":"done","status":"ok"},"finalText":"回复"})
        );
        assert!(demo.read(&d, TTL + 2).is_none());
        for other in [
            key("chat", "../demo", "turn1"),
            key("claude", "demo", "turn1"),
            key("claude", "../demo", "turn2"),
        ] {
            assert!(other.read(&d, 2).is_none());
        }
        for (engine, status) in [("chat", "ok"), ("codex", "ok"), ("claude", "error")] {
            let k = key(engine, "demo", "turn3");
            k.save(&d, 1, status, Some("private"), 1).unwrap();
            assert!(k.read(&d, 2).unwrap().get("finalText").is_none());
        }
        d.write_file(OsStr::new(&demo.name), b"{", false, || Ok(()))
            .unwrap();
        assert!(demo.read(&d, 2).is_none());
    }
}
