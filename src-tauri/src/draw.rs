//! AI 作图历史持久化 —— 关 app 也不丢（修「记录不见了」）。
//!
//! 图片本体（base64 PNG 可能几 MB）单独落 `~/.uking/draw/<id>.png`，
//! 历史索引 `~/.uking/draw/history.json` 只存元数据 + 文件名，避免一份巨型 JSON。
//! 读历史时把 PNG 重新读成 data URL 回前端（前端 <img src> 直接用）。
//!
//! 纯 std + serde_json，照抄 tasks.rs 的落盘范式，零新依赖。

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::time::{Duration, Instant};

/// 一条作图记录（成功有 file，失败有 error）。前端 DrawItem 的持久化镜像。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_token: Option<String>,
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

// 短时链接仅存在于生成它的进程内。历史文件、前端和动作调用都不持有 URL。
const DOWNLOAD_TTL: Duration = Duration::from_secs(15 * 60);
const EXPIRED: &str = "原图下载链接已失效，请查看服务商的历史记录。";
const CHANGED: &str = "作图记录已变化，请刷新后重试。";
const WRONG_OWNER: &str = "请切回生成原图时的账号和作图服务。";
const INCOMPLETE: &str = "原图未能完整下载，请稍后重试。";

struct Pending {
    record: DrawRecord,
    url: String,
    owner: String,
    token: String,
    created: Instant,
    downloading: bool,
}

struct Memory {
    temporary: Vec<(DrawRecord, Vec<u8>)>,
    pending: Vec<Pending>,
}

// 持久化、清空和下载结果写回共用一把锁，网络传输期间不持锁。
static MEMORY: std::sync::Mutex<Memory> = std::sync::Mutex::new(Memory {
    temporary: Vec::new(),
    pending: Vec::new(),
});

fn memory() -> std::sync::MutexGuard<'static, Memory> {
    let mut m = MEMORY.lock().unwrap_or_else(|e| e.into_inner());
    m.pending.retain(|p| p.created.elapsed() < DOWNLOAD_TTL);
    m
}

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
    if let Some(old) = history.items.iter_mut().find(|r| r.id == record.id) {
        *old = record.clone();
    } else {
        history.items.insert(0, record.clone());
    }
    let expired = history.items.split_off(history.items.len().min(MAX_ITEMS));
    history.version = 1;
    let index = serde_json::to_vec_pretty(history).map_err(|e| e.to_string())?;
    if let Err(error) = crate::fs::atomic::atomic_write_owner_only(&history_path(), &index) {
        // 索引未接纳新图时清理本轮新文件。若写入成功但回读失败则保守保留。
        if let (Some(path), Ok(current)) = (image_path(record), read_file()) {
            if !current
                .items
                .iter()
                .any(|r| r.id == record.id && r.file.is_some())
            {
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
    store_record(prompt, model, size, b64, revised, error, None)
}

pub(crate) fn save_missing_image(
    prompt: &str,
    model: &str,
    size: &str,
    revised: Option<&str>,
    error: &str,
    download: Option<(String, String)>,
) -> Result<i64, String> {
    store_record(prompt, model, size, None, revised, Some(error), download)
}

fn store_record(
    prompt: &str,
    model: &str,
    size: &str,
    b64: Option<&str>,
    revised: Option<&str>,
    error: Option<&str>,
    download: Option<(String, String)>,
) -> Result<i64, String> {
    let bytes = b64.filter(|s| !s.is_empty()).map(b64_decode).transpose()?;
    let mut state = memory();
    let temporary = &mut state.temporary;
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
    } else if let Ok(history) = disk {
        state.pending.retain(|p| history.items.contains(&p.record));
        if let Some((url, owner)) = download {
            static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let revision = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let token = format!("{id}-{revision}");
            state.pending.push(Pending {
                record,
                url,
                owner,
                token,
                created: Instant::now(),
                downloading: false,
            });
        }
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
    let state = memory();
    let temporary = &state.temporary;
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
    let records: Vec<_> = records
        .into_iter()
        .map(|r| {
            let token = state
                .pending
                .iter()
                .find(|p| p.record == r)
                .map(|p| p.token.clone());
            (r, token)
        })
        .collect();
    drop(state);
    for (record, token) in records {
        let bytes = image_path(&record).and_then(|p| std::fs::read(p).ok());
        let mut item = history_item(record, bytes.as_deref(), false);
        item.retry_token = token;
        items.push(item);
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
        retry_token: None,
        revised: r.revised,
        error,
        ts: r.ts,
    }
}

/// 只重取这张图。下载前、写回前均校验身份和原记录，清空或淘汰后的结果不能复活。
pub(crate) fn retry_download(
    id: i64,
    token: &str,
    current_owner: impl Fn() -> Result<String, String>,
    fetch: impl FnOnce(&str) -> Result<Vec<u8>, u16>,
) -> Result<&'static str, String> {
    let matches = |p: &Pending| p.record.id == id && p.token == token;
    let check = |p: &Pending| -> Result<HistoryFile, String> {
        let history = read_file()?;
        if !history.items.contains(&p.record) || draw_dir().join(format!("{id}.png")).exists() {
            return Err(CHANGED.into());
        }
        Ok(history)
    };
    let owner = || current_owner().map_err(|_| WRONG_OWNER.to_owned());
    let (url, expected) = {
        let mut state = memory();
        let pending = state
            .pending
            .iter_mut()
            .find(|p| matches(p))
            .ok_or(EXPIRED)?;
        if pending.downloading {
            return Err("这张原图正在下载，请稍候。".into());
        }
        check(pending)?;
        if owner()? != pending.owner {
            return Err(WRONG_OWNER.into());
        }
        pending.downloading = true;
        (pending.url.clone(), pending.owner.clone())
    };
    let result = fetch(&url);
    let mut state = memory();
    let index = state.pending.iter().position(matches).ok_or(EXPIRED)?;
    let pending = &mut state.pending[index];
    pending.downloading = false;
    let data = match result {
        Ok(bytes) if detect_image_format(&bytes).is_some() => bytes,
        Err(401 | 403 | 410) => {
            state.pending.remove(index);
            return Err(EXPIRED.into());
        }
        _ => return Err(INCOMPLETE.into()),
    };
    if owner()? != expected {
        return Err(WRONG_OWNER.into());
    }
    let mut history = check(pending)?;
    let mut record = pending.record.clone();
    record.file = Some(format!("{id}.png"));
    record.error = None;
    state.pending.remove(index);
    if persist(&mut history, &record, Some(&data)).is_err() {
        state.temporary.insert(0, (record, data));
        state.temporary.truncate(MAX_ITEMS);
        return Ok("temporary");
    }
    Ok("saved")
}

pub fn export_bytes(id: i64) -> Result<Vec<u8>, String> {
    let state = memory();
    let temporary = &state.temporary;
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
    let mut state = memory();
    let temporary = &mut state.temporary;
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
    state.pending.clear();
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

    fn missing() -> (i64, String) {
        let id = save_missing_image(
            "demo",
            "demo",
            "1x1",
            Some("revised"),
            INCOMPLETE,
            Some((
                "https://example.com/demo?sig=private".into(),
                "user1".into(),
            )),
        )
        .unwrap();
        let items = list_draw_history().unwrap();
        let item = items.iter().find(|i| i.id == id).unwrap();
        let token = item.retry_token.clone().unwrap();
        let disk = std::fs::read_to_string(history_path()).unwrap();
        for raw in [disk, serde_json::to_string(item).unwrap()] {
            assert!(!raw.contains("private") && !raw.contains("user1"));
        }
        (id, token)
    }

    #[test]
    fn retry_only_updates_the_original_and_rejects_duplicate_or_stale_calls() {
        let _sb = crate::testsandbox::enter("demo-original-image", &[]);
        let (id, token) = missing();
        let owner = || Ok("user1".to_string());
        let other = || Ok("user2".to_string());
        let no_fetch = |_: &str| panic!("不应请求下载");
        let gif = b64_decode("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==").unwrap();
        assert_eq!(
            retry_download(id, "old", owner, no_fetch),
            Err(EXPIRED.into())
        );
        assert_eq!(
            retry_download(id, &token, other, no_fetch),
            Err(WRONG_OWNER.into())
        );
        assert_eq!(
            retry_download(id, &token, owner, |_| Err(503)),
            Err(INCOMPLETE.into())
        );
        assert_eq!(
            retry_download(id, &token, owner, |_| Ok(b"html".to_vec())),
            Err(INCOMPLETE.into())
        );
        let switched = std::cell::Cell::new(false);
        let result = retry_download(
            id,
            &token,
            || if switched.get() { other() } else { owner() },
            |_| {
                switched.set(true);
                Ok(gif.clone())
            },
        );
        assert_eq!(result, Err(WRONG_OWNER.into()));
        assert!(export_bytes(id).is_err());
        let second = save_record("another", "demo", "1x1", None, None, Some("demo")).unwrap();
        let result = retry_download(id, &token, owner, |url| {
            assert_eq!(url, "https://example.com/demo?sig=private");
            assert!(retry_download(id, &token, owner, no_fetch)
                .unwrap_err()
                .contains("正在下载"));
            Ok(gif.clone())
        });
        assert_eq!(result, Ok("saved"));
        let items = list_draw_history().unwrap();
        assert_eq!(
            items.iter().map(|it| it.id).collect::<Vec<_>>(),
            [second, id]
        );
        assert!(items[1].retry_token.is_none() && items[1].error.is_none());
        assert_eq!(items[1].revised.as_deref(), Some("revised"));
        assert_eq!(export_bytes(id).unwrap(), gif);
        assert_eq!(
            retry_download(id, &token, owner, no_fetch),
            Err(EXPIRED.into())
        );
        clear_draw_history(vec![id, second]).unwrap();
    }

    #[test]
    fn expired_cleared_or_evicted_downloads_do_not_reappear() {
        let _sb = crate::testsandbox::enter("demo-expired-image", &[]);
        let owner = || Ok("user1".to_string());
        let (id, token) = missing();
        memory().pending[0].created -= DOWNLOAD_TTL;
        assert_eq!(
            retry_download(id, &token, owner, |_| panic!()),
            Err(EXPIRED.into())
        );
        assert!(list_draw_history().unwrap()[0].retry_token.is_none());
        let (revoked, t) = missing();
        assert_eq!(
            retry_download(revoked, &t, owner, |_| Err(403)),
            Err(EXPIRED.into())
        );
        assert!(list_draw_history().unwrap()[0].retry_token.is_none());
        let (active, t) = missing();
        let result = retry_download(active, &t, owner, |_| {
            clear_draw_history(vec![id, revoked, active]).unwrap();
            Ok(b"GIF89a...".to_vec())
        });
        assert_eq!(result, Err(EXPIRED.into()));
        assert!(list_draw_history().unwrap().is_empty());
        let (old, t) = missing();
        for _ in 0..MAX_ITEMS {
            save_record("demo", "demo", "1x1", None, None, Some("error")).unwrap();
        }
        assert_eq!(
            retry_download(old, &t, owner, |_| panic!()),
            Err(EXPIRED.into())
        );
        assert!(memory().pending.is_empty());
    }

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
