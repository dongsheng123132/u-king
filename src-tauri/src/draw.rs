//! AI 作图历史持久化 —— 关 app 也不丢（修「记录不见了」）。
//!
//! 图片本体（base64 PNG 可能几 MB）单独落 `~/.uking/draw/<id>.png`，
//! 历史索引 `~/.uking/draw/history.json` 只存元数据 + 文件名，避免一份巨型 JSON。
//! 读历史时把 PNG 重新读成 data URL 回前端（前端 <img src> 直接用）。
//!
//! 纯 std + serde_json，照抄 tasks.rs 的落盘范式，零新依赖。

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// 一条作图记录（成功有 file，失败有 error）。前端 DrawItem 的持久化镜像。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DrawRecord {
    pub id: i64,
    pub prompt: String,
    pub model: String,
    pub size: String,
    /// 成功：图片文件名（draw/ 下的 <id>.png）。失败为 None。
    #[serde(default)]
    pub file: Option<String>,
    #[serde(default)]
    pub revised: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    pub ts: i64,
}

/// 回前端用：把 file 换成可直接渲染的 data URL（src 字段），不暴露磁盘路径。
#[derive(Debug, Clone, Serialize)]
pub struct DrawItemOut {
    pub id: i64,
    pub prompt: String,
    pub model: String,
    pub size: String,
    pub src: Option<String>,
    pub temporary: bool,
    pub revised: Option<String>,
    pub error: Option<String>,
    pub ts: i64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct HistoryFile {
    version: u32,
    items: Vec<DrawRecord>,
}

const MAX_ITEMS: usize = 30;

// 串行修改历史。持久化失败的图片只留在本次进程中，仍可通过原有下载入口另存。
static TEMPORARY: std::sync::Mutex<Vec<(DrawRecord, Vec<u8>)>> = std::sync::Mutex::new(Vec::new());

fn draw_dir() -> PathBuf {
    crate::installer::uking_home().join("draw")
}

fn history_path() -> PathBuf {
    draw_dir().join("history.json")
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn read_file() -> Result<HistoryFile, String> {
    match std::fs::read(history_path()) {
        Ok(data) => serde_json::from_slice::<HistoryFile>(&data)
            .map_err(|_| "作图历史格式异常，已保留原文件".to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(HistoryFile::default()),
        Err(e) => Err(format!("读取作图历史失败: {e}")),
    }
}

fn image_path(record: &DrawRecord) -> Option<PathBuf> {
    let name = record.file.as_ref()?;
    (name == &format!("{}.png", record.id)).then(|| draw_dir().join(name))
}

fn persist(
    history: &mut HistoryFile,
    record: &DrawRecord,
    bytes: Option<&[u8]>,
) -> Result<(), String> {
    std::fs::create_dir_all(draw_dir()).map_err(|e| e.to_string())?;
    if let (Some(data), Some(path)) = (bytes, image_path(record)) {
        crate::fs::atomic::atomic_write_owner_only(&path, data)?;
    }
    history.items.insert(0, record.clone());
    let expired = history.items.split_off(history.items.len().min(MAX_ITEMS));
    history.version = 1;
    let index = serde_json::to_vec_pretty(history).map_err(|e| e.to_string())?;
    if let Err(error) = crate::fs::atomic::atomic_write_owner_only(&history_path(), &index) {
        // 索引未接纳新图时清理本轮新文件。若写入成功但回读失败则保守保留。
        if let (Some(path), Ok(current)) = (image_path(record), read_file()) {
            if !current.items.iter().any(|r| r.id == record.id) {
                let _ = std::fs::remove_file(path);
            }
        }
        return Err(error);
    }
    // 旧图片只能在索引成功提交之后淘汰。
    for path in expired.iter().filter_map(image_path) {
        let _ = std::fs::remove_file(path);
    }
    Ok(())
}

/// 把一条 base64 PNG（或失败记录）存进历史。成功时把 b64 落成 <id>.png。
/// 返回这条记录的 id（前端用它做 key / 下载文件名）。
pub fn save_record(
    prompt: &str,
    model: &str,
    size: &str,
    b64: Option<&str>,
    revised: Option<&str>,
    error: Option<&str>,
) -> Result<i64, String> {
    let bytes = b64.filter(|s| !s.is_empty()).map(b64_decode).transpose()?;
    let mut temporary = TEMPORARY.lock().unwrap_or_else(|e| e.into_inner());
    let mut disk = read_file();
    let mut id = now_ms();
    while temporary.iter().any(|(r, _)| r.id == id)
        || disk
            .as_ref()
            .is_ok_and(|f| f.items.iter().any(|r| r.id == id))
        || draw_dir().join(format!("{id}.png")).exists()
    {
        id += 1;
    }
    let record = DrawRecord {
        id,
        prompt: prompt.to_string(),
        model: model.to_string(),
        size: size.to_string(),
        file: bytes.as_ref().map(|_| format!("{id}.png")),
        revised: revised.map(String::from),
        error: error.map(String::from),
        ts: id,
    };
    let saved = match &mut disk {
        Ok(f) => persist(f, &record, bytes.as_deref()),
        Err(e) => Err(e.clone()),
    };
    if let Err(reason) = saved {
        let Some(data) = bytes else {
            return Err(reason);
        };
        temporary.insert(0, (record, data));
        temporary.truncate(MAX_ITEMS);
    }
    Ok(id)
}

/// 按文件魔数识别真实图片格式 `(mime, ext)`：上游模型可能返回 PNG / JPEG / WebP / GIF，
/// 若历史里存进了损坏的非图片字节（例如老版本误落盘的 HTML/JSON 错误页）返回 None。
pub fn detect_image_format(b: &[u8]) -> Option<(&'static str, &'static str)> {
    if b.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some(("image/png", "png"))
    } else if b.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some(("image/jpeg", "jpg"))
    } else if b.len() > 12 && b.starts_with(b"RIFF") && &b[8..12] == b"WEBP" {
        Some(("image/webp", "webp"))
    } else if b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a") {
        Some(("image/gif", "gif"))
    } else {
        None
    }
}

/// 读全部历史（最近在前），图片读回带真实 MIME 的 data URL 给前端 <img>。
/// 历史文件若已损坏（不是有效图片），不返回坏 data URL，直接转成清晰错误提示避免前端空白与无效下载。
#[tauri::command]
pub fn list_draw_history() -> Result<Vec<DrawItemOut>, String> {
    let temporary = TEMPORARY.lock().unwrap_or_else(|e| e.into_inner());
    let mut records = match read_file() {
        Ok(f) => f.items,
        Err(e) if temporary.is_empty() => return Err(e),
        Err(_) => Vec::new(),
    };
    records.retain(|r| !temporary.iter().any(|(t, _)| t.id == r.id));
    let mut items = Vec::new();
    for (record, bytes) in temporary.iter() {
        items.push(history_item(record.clone(), Some(bytes), true));
    }
    drop(temporary);
    for record in records {
        let bytes = image_path(&record).and_then(|p| std::fs::read(p).ok());
        items.push(history_item(record, bytes.as_deref(), false));
    }
    items.sort_by_key(|r| std::cmp::Reverse(r.ts));
    Ok(items)
}

fn history_item(r: DrawRecord, data: Option<&[u8]>, temporary: bool) -> DrawItemOut {
    let src = data.and_then(|bytes| {
        let (mime, _) = detect_image_format(bytes)?;
        Some(format!("data:{mime};base64,{}", b64_encode(bytes)))
    });
    let error = r.error.or_else(|| {
        (src.is_none() && r.file.is_some())
            .then(|| "本地图片缺失或损坏，请先检查已另存的副本。".to_string())
    });
    DrawItemOut {
        id: r.id,
        prompt: r.prompt,
        model: r.model,
        size: r.size,
        src,
        temporary,
        revised: r.revised,
        error,
        ts: r.ts,
    }
}

pub fn export_bytes(id: i64) -> Result<Vec<u8>, String> {
    let temporary = TEMPORARY.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, bytes)) = temporary.iter().find(|(r, _)| r.id == id) {
        return Ok(bytes.clone());
    }
    let path = read_file()?
        .items
        .iter()
        .find(|r| r.id == id)
        .and_then(image_path)
        .ok_or("找不到该图片（可能已被清空）")?;
    std::fs::read(path).map_err(|e| format!("读取本地图片失败: {e}"))
}

#[tauri::command]
pub fn clear_draw_history(mut expected_ids: Vec<i64>) -> Result<(), String> {
    let mut temporary = TEMPORARY.lock().unwrap_or_else(|e| e.into_inner());
    let history = read_file()?;
    // 前端读历史后可能又有图片完成。只允许清空当前页面已经看过的那批记录。
    let mut current: Vec<_> = history
        .items
        .iter()
        .map(|r| r.id)
        .chain(temporary.iter().map(|(r, _)| r.id))
        .collect();
    current.sort_unstable();
    current.dedup();
    expected_ids.sort_unstable();
    if current != expected_ids {
        return Err("作图记录已变化，请刷新后重新确认".into());
    }
    // 某张图被占用时保留索引，下一次仍可找到并清理剩余文件。
    for path in history
        .items
        .iter()
        .filter_map(image_path)
        .chain(std::iter::once(history_path()))
    {
        if let Err(e) = std::fs::remove_file(path) {
            if e.kind() != std::io::ErrorKind::NotFound {
                return Err(format!("清空作图历史失败: {e}"));
            }
        }
    }
    temporary.clear();
    Ok(())
}

// ── base64（纯 std，不引 crate）──────────────────────────────
const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn b64_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | (b[2] as u32);
        out.push(B64[((n >> 18) & 63) as usize] as char);
        out.push(B64[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            B64[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            B64[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn b64_decode(s: &str) -> Result<Vec<u8>, String> {
    // 反查表
    let mut rev = [255u8; 256];
    for (i, &c) in B64.iter().enumerate() {
        rev[c as usize] = i as u8;
    }
    let mut buf = 0u32;
    let mut bits = 0;
    let mut out = Vec::with_capacity(s.len() / 4 * 3);
    for c in s.bytes() {
        if c == b'=' || c.is_ascii_whitespace() {
            continue;
        }
        let v = rev[c as usize];
        if v == 255 {
            return Err("base64 含非法字符".into());
        }
        buf = (buf << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn damaged_index_preserves_the_original_and_still_allows_export() {
        let _sb = crate::testsandbox::enter("demo-draw-recovery", &[".uking/draw"]);
        let data = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
        let save = || save_record("demo", "demo", "1x1", Some(data), None, None).unwrap();
        let first = save();
        let index = std::fs::read(history_path()).unwrap();
        let original = export_bytes(first).unwrap();
        assert!(!list_draw_history().unwrap()[0].temporary);
        let first_path = draw_dir().join(format!("{first}.png"));
        std::fs::rename(&first_path, draw_dir().join("中文 备份.gif")).unwrap();
        assert!(list_draw_history().unwrap()[0].src.is_none());
        assert!(export_bytes(first).is_err());
        std::fs::rename(draw_dir().join("中文 备份.gif"), first_path).unwrap();
        std::fs::write(history_path(), b"{").unwrap();
        assert!(list_draw_history().is_err());
        let second = save();
        let items = list_draw_history().unwrap();
        assert_eq!(items.len(), 1);
        assert!(items[0].temporary);
        assert_eq!(
            items[0].src.as_deref(),
            Some(format!("data:image/gif;base64,{data}").as_str())
        );
        assert_eq!(export_bytes(second).unwrap(), original);
        assert!(clear_draw_history(vec![second]).is_err());
        assert_eq!(std::fs::read(history_path()).unwrap(), b"{");
        std::fs::write(history_path(), index).unwrap();
        assert_eq!(list_draw_history().unwrap().len(), 2);
        assert_eq!(export_bytes(first).unwrap(), original);
        assert!(clear_draw_history(vec![first]).is_err());
        assert_eq!(export_bytes(second).unwrap(), original);
        let occupied = draw_dir().join(format!("{first}.png"));
        std::fs::rename(&occupied, draw_dir().join("demo.gif")).unwrap();
        std::fs::create_dir(&occupied).unwrap();
        assert!(clear_draw_history(vec![second, first]).is_err());
        assert!(history_path().is_file());
        assert_eq!(export_bytes(second).unwrap(), original);
        std::fs::remove_dir(&occupied).unwrap();
        std::fs::rename(draw_dir().join("demo.gif"), &occupied).unwrap();
        clear_draw_history(vec![second, first]).unwrap();
        assert!(list_draw_history().unwrap().is_empty());
        assert!(export_bytes(second).is_err());
    }

    #[test]
    fn detect_image_format_recognizes_real_headers_and_rejects_error_pages() {
        assert_eq!(
            detect_image_format(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0]),
            Some(("image/png", "png"))
        );
        assert_eq!(
            detect_image_format(&[0xFF, 0xD8, 0xFF, 0xE0, 0]),
            Some(("image/jpeg", "jpg"))
        );
        assert_eq!(
            detect_image_format(b"RIFF\x24\x00\x00\x00WEBPVP8 "),
            Some(("image/webp", "webp"))
        );
        assert_eq!(
            detect_image_format(b"GIF89a\x01\x00"),
            Some(("image/gif", "gif"))
        );
        assert_eq!(detect_image_format(br#"{"error":"not found"}"#), None);
        assert_eq!(detect_image_format(b"<!DOCTYPE html>404"), None);
        assert_eq!(detect_image_format(b""), None);
    }
}
