//! 产出箱的**只读**支持 —— 保留给旧会话里 `uking://artifact/<id>` 的图片/文件引用。
//!
//! 写入端（把 base64 落盘并返回引用）已在 2026-12 清理时移除：当前没有调用方。
//! 这里只负责按 id 读二进制、列出旧收件箱、标记已读，避免历史会话里的链接失效。
//!
//! **独立可插拔**：纯 std + serde_json，不 import 任何业务模块。

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Artifact {
    pub id: String,
    /// image | text | json | file
    pub kind: String,
    /// 产出者：小程序 id，或宿主动作 id
    pub source: String,
    /// 产生它的动作 id（有的话）
    #[serde(default)]
    pub action: Option<String>,
    /// 盘上的文件名（artifacts/ 下）
    pub file: String,
    #[serde(default)]
    pub w: Option<u32>,
    #[serde(default)]
    pub h: Option<u32>,
    pub bytes: u64,
    /// 一行人话，直接给终端客户端看
    #[serde(default)]
    pub message: Option<String>,
    pub ts: i64,
    /// 用户看过了没 —— 角标靠它计数
    #[serde(default)]
    pub seen: bool,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Index {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    items: Vec<Artifact>,
}

fn uking_home() -> PathBuf {
    if let Ok(p) = std::env::var("UKING_ARTIFACTS_ROOT") {
        return PathBuf::from(p);
    }
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".into());
    PathBuf::from(home).join(".uking")
}

fn dir() -> PathBuf {
    uking_home().join("artifacts")
}
fn index_path() -> PathBuf {
    dir().join("index.json")
}

fn read_index() -> Index {
    std::fs::read_to_string(index_path())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn write_index(i: &Index) {
    let _ = std::fs::create_dir_all(dir());
    if let Ok(s) = serde_json::to_string_pretty(i) {
        let _ = std::fs::write(index_path(), s);
    }
}

pub fn list() -> Vec<Artifact> {
    // 自愈：索引里有但文件没了的丢掉（用户可能手动删了目录）
    let mut idx = read_index();
    let before = idx.items.len();
    idx.items.retain(|a| dir().join(&a.file).exists());
    if idx.items.len() != before {
        write_index(&idx);
    }
    idx.items
}

pub fn mark_seen(ids: &[String]) {
    let mut idx = read_index();
    for a in idx.items.iter_mut() {
        if ids.is_empty() || ids.contains(&a.id) {
            a.seen = true;
        }
    }
    write_index(&idx);
}

/// 盘上的绝对路径 —— 这就是回给终端客户端的那个 path。
pub fn path_of(id: &str) -> Option<PathBuf> {
    list()
        .into_iter()
        .find(|a| a.id == id)
        .map(|a| dir().join(a.file))
}

pub fn read_bytes(id: &str) -> Option<Vec<u8>> {
    path_of(id).and_then(|p| std::fs::read(p).ok())
}
