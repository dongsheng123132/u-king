//! Detached terminal windows own a launch ticket and a set of real PTYs.
//! Neither the initial command nor a transcript is carried in a reloadable URL.
use super::*;
use std::sync::atomic::AtomicU64;

struct Launch {
    generation: u64,
    cwd: String,
    cmd: Option<String>,
    lesson_id: Option<String>,
    consumed: bool,
    opening: usize,
}
static NEXT: AtomicU64 = AtomicU64::new(1);

fn launches() -> &'static Mutex<HashMap<String, Launch>> {
    static MAP: OnceLock<Mutex<HashMap<String, Launch>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn register(label: &str, cwd: String, cmd: Option<String>, lesson_id: Option<String>) -> Result<(), String> {
    let mut map = launches().lock().map_err(|_| "终端窗口状态不可用")?;
    if map.contains_key(label) {
        return Err("终端窗口正在打开，请稍候".into());
    }
    map.insert(
        label.into(),
        Launch {
            generation: NEXT.fetch_add(1, Ordering::Relaxed),
            cwd,
            cmd,
            lesson_id,
            consumed: false,
            opening: 0,
        },
    );
    Ok(())
}

pub(crate) fn forget(label: &str) {
    let generation = launches()
        .lock()
        .ok()
        .and_then(|mut m| m.remove(label))
        .map(|w| w.generation);
    if let Some(owner) = generation {
        for id in live(owner).unwrap_or_default() {
            take_session(&id, true);
        }
    }
}

fn live(owner: u64) -> Result<Vec<String>, String> {
    let mut ids: Vec<_> = sessions()
        .lock()
        .map_err(|_| "终端状态不可用")?
        .iter()
        .filter(|(_, s)| s.owner == Some(owner))
        .map(|(id, _)| id.clone())
        .collect();
    ids.sort();
    Ok(ids)
}

#[derive(serde::Serialize)]
pub struct Plan {
    cwd: String,
    cmd: Option<String>,
    lesson_id: Option<String>,
    ticket: Option<String>,
    opening: bool,
    live: Vec<String>,
}

fn plan(label: &str) -> Result<Plan, String> {
    let map = launches().lock().map_err(|_| "终端窗口状态不可用")?;
    let w = map.get(label).ok_or("窗口已关闭")?;
    Ok(Plan {
        cwd: w.cwd.clone(),
        cmd: w.cmd.clone(),
        lesson_id: w.lesson_id.clone(),
        ticket: (!w.consumed).then(|| w.generation.to_string()),
        opening: w.opening != 0,
        live: live(w.generation)?,
    })
}

#[tauri::command]
pub fn term_window_plan(window: tauri::Window) -> Result<Plan, String> {
    plan(window.label())
}

pub(crate) struct Opening {
    label: String,
    pub(crate) owner: u64,
}

pub(crate) fn begin(label: &str, ticket: Option<&str>) -> Result<Option<Opening>, String> {
    if !label.starts_with("uking-term-") && ticket.is_none() {
        return Ok(None);
    }
    let mut map = launches().lock().map_err(|_| "终端窗口状态不可用")?;
    let w = map.get_mut(label).ok_or("窗口已关闭")?;
    if let Some(id) = ticket {
        if w.consumed || w.generation.to_string() != id {
            return Err("该启动请求已处理，请刷新以连接原终端".into());
        }
        w.consumed = true;
        w.cmd = None;
        w.lesson_id = None;
    }
    w.opening += 1;
    Ok(Some(Opening {
        label: label.into(),
        owner: w.generation,
    }))
}

impl Drop for Opening {
    fn drop(&mut self) {
        let mut map = launches().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(w) = map
            .get_mut(&self.label)
            .filter(|w| w.generation == self.owner)
        {
            w.opening = w.opening.saturating_sub(1);
        } else {
            drop(map);
            for id in live(self.owner).unwrap_or_default() {
                take_session(&id, true);
            }
        }
    }
}

#[tauri::command]
pub fn term_attach(
    window: tauri::Window,
    session_id: String,
    on_data: Channel<Vec<u8>>,
) -> Result<String, String> {
    attach(window.label(), session_id, on_data)
}

pub(super) fn attach(
    label: &str,
    session_id: String,
    on_data: Channel<Vec<u8>>,
) -> Result<String, String> {
    let map = launches().lock().map_err(|_| "终端窗口状态不可用")?;
    let owner = map.get(label).ok_or("窗口已关闭")?.generation;
    let mut all = sessions().lock().map_err(|_| "终端状态不可用")?;
    let s = all
        .get_mut(&session_id)
        .filter(|s| s.owner == Some(owner))
        .ok_or("原终端已结束")?;
    *s.output.lock().map_err(|_| "终端连接异常")? = on_data;
    s.last_seen = Instant::now();
    Ok(session_id)
}

pub(super) fn window_owner(label: &str) -> Result<Option<u64>, String> {
    if !label.starts_with("uking-term-") {
        return Ok(None);
    }
    launches()
        .lock()
        .map_err(|_| "终端窗口状态不可用")?
        .get(label)
        .map(|w| Some(w.generation))
        .ok_or_else(|| "窗口已关闭".into())
}

// A session id is never reused in this process. A close racing the check
// can make this operation a no-op, but cannot redirect it to another PTY.
pub(super) fn check_owner(label: &str, id: &str) -> Result<(), String> {
    let owner = window_owner(label)?;
    let map = sessions().lock().map_err(|_| "终端状态不可用")?;
    if map.get(id).is_some_and(|s| s.owner != owner) {
        return Err("终端属于其他窗口".into());
    }
    Ok(())
}

#[tauri::command]
pub fn term_close(window: tauri::Window, session_id: String) -> Result<(), String> {
    check_owner(window.label(), &session_id)?;
    super::term_close(session_id)
}

#[tauri::command]
pub fn term_write(window: tauri::Window, session_id: String, data: String) -> Result<(), String> {
    check_owner(window.label(), &session_id)?;
    super::term_write(session_id, data)
}

#[tauri::command]
pub fn term_resize(
    window: tauri::Window,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    check_owner(window.label(), &session_id)?;
    super::term_resize(session_id, cols, rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reload_and_double_open_cannot_consume_the_launch_twice() {
        let label = "uking-term-demo";
        register(label, String::new(), Some("codex".into()), Some("demo".into())).unwrap();
        assert!(register(label, String::new(), None, None).is_err());
        let first = plan(label).unwrap();
        assert_eq!(first.lesson_id.as_deref(), Some("demo"));
        let ticket = first.ticket.as_deref();
        let opening = begin(label, ticket).unwrap();
        assert!(plan(label).unwrap().opening);
        assert!(plan(label).unwrap().cmd.is_none());
        assert!(plan(label).unwrap().lesson_id.is_none());
        assert!(begin(label, ticket).is_err());
        drop(opening);
        assert!(!plan(label).unwrap().opening);
        assert!(plan(label).unwrap().ticket.is_none());
        forget(label);
        register(label, String::new(), None, None).unwrap();
        assert!(begin(label, ticket).is_err());
        forget(label);
    }
}
