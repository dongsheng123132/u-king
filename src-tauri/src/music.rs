//! 桌面歌曲入口。提交、锁、任务单、轮询和音频校验都由内嵌 CLI 负责。
use serde::Serialize;
use serde_json::Value;
use std::io::{self, BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use tauri::Emitter;

// 不排队第二次点击。跨进程和重启后的去重由 music-job.mjs 的同钱包任务单负责。
static RUNNING: Mutex<()> = Mutex::new(());
const UNKNOWN: &str = "无法确认歌曲任务的结果，请先核对原订单和钱包账单，避免重复付费。";
const RETRIEVE: &str = "暂未取到有效音频，请保留任务号，稍后继续取回。";

fn begin() -> Result<std::sync::MutexGuard<'static, ()>, String> {
    RUNNING
        .try_lock()
        .map_err(|_| "已有歌曲任务正在处理，请勿重复提交。".into())
}

#[derive(Serialize)]
pub struct MusicResult {
    task_id: String,
    files: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<&'static str>,
}

impl MusicResult {
    // GUI 需要保留未完成卡片。脚本则依据退出码决定能否进入下一步。
    pub fn delivered(self) -> Result<Self, String> {
        if self.files.is_empty() {
            return Err(format!(
                "music_not_delivered: task_id={} {}",
                self.task_id,
                self.message.unwrap_or(RETRIEVE)
            ));
        }
        Ok(self)
    }
}

fn valid_id(id: &str) -> bool {
    id.len() <= 192
        && id.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._:-".contains(&b))
        && !id.to_ascii_lowercase().starts_with("sk-")
}

enum Request<'a> {
    Create(&'a str),
    Retrieve(&'a str),
}

fn request<'a>(
    prompt: &'a str,
    task_id: Option<&'a str>,
    confirmed: bool,
) -> Result<Request<'a>, String> {
    let prompt = prompt.trim();
    if let Some(id) = task_id.map(str::trim) {
        if !valid_id(id) || !prompt.is_empty() {
            return Err("取回歌曲时只需填写有效的原任务号。".into());
        }
        return Ok(Request::Retrieve(id));
    }
    if !confirmed {
        return Err("生成歌曲会消耗设备钱包额度，请先确认。".into());
    }
    if prompt.is_empty() || prompt.contains('\0') || prompt.chars().count() > 2000 {
        return Err("请填写 1 到 2000 字的歌曲描述。".into());
    }
    Ok(Request::Create(prompt))
}

// 仅释放歌曲所需的原版脚本，不依赖已安装的技能，也不改动用户编辑过的副本。
struct Scripts(PathBuf);

impl Scripts {
    fn prepare(dir: &Path) -> io::Result<Self> {
        macro_rules! scripts {
            ($($name:literal),+) => {
                [$(($name, include_str!(concat!("../skills/aigc/scripts/", $name)))),+]
            };
        }
        let nonce = getrandom::u64().map_err(|_| io::ErrorKind::Other)?;
        let root = dir.join(format!(".run-{nonce:016x}"));
        std::fs::create_dir(&root)?;
        let scripts = Self(root);
        for (name, source) in scripts!(
            "gen-music.mjs",
            "music-cli.mjs",
            "music-job.mjs",
            "xiapan-api.mjs",
            "xiapan-files.mjs",
            "xiapan-http.mjs"
        ) {
            std::fs::write(scripts.0.join(name), source)?;
        }
        Ok(scripts)
    }
}

impl Drop for Scripts {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn command(node: &str, home: &Path, scripts: &Path, dir: &Path, req: &Request<'_>) -> Command {
    let mut cmd = crate::installer::base_command(node);
    // CLI 的 os.homedir() 必须和宿主（含测试沙箱）一致，不能让外部环境覆盖设备钱包。
    cmd.env("HOME", home)
        .env("USERPROFILE", home)
        .env_remove("XIAPAN_API_KEY")
        .env_remove("NODE_OPTIONS")
        .current_dir(scripts)
        .arg(scripts.join("gen-music.mjs"))
        .args(["--json", "--out"])
        .arg(dir.join("uking-music"))
        .arg(match req {
            // 用等号使以 -- 开头的描述仍是一个参数值。
            Request::Create(prompt) => format!("--prompt={prompt}"),
            Request::Retrieve(id) => format!("--task-id={id}"),
        })
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    if let Some(system) = Path::new(&crate::installer::system_tool("curl")).parent() {
        cmd.env("PATH", system);
    }
    cmd
}

// 只识别 CLI 已写入任务单之后的通知。警告、进度、上游错误一律不转发。
fn watch_task(stderr: impl Read, notify: impl FnOnce(&str)) -> Option<String> {
    let mut reader = BufReader::new(stderr);
    let mut line = String::new();
    while reader
        .by_ref()
        .take(1024)
        .read_line(&mut line)
        .is_ok_and(|n| n > 0)
    {
        if let Some(text) = line.trim().strip_prefix("任务 ") {
            if let Some(id) = text
                .strip_suffix("（已提交）")
                .or_else(|| text.strip_suffix("（继续）"))
                .filter(|id| valid_id(id))
            {
                notify(id);
                let _ = io::copy(&mut reader, &mut io::sink());
                return Some(id.to_owned());
            }
        }
        line.clear();
    }
    let _ = io::copy(&mut reader, &mut io::sink());
    None
}

fn safe_error(error: &str) -> &'static str {
    match error {
        s if s.starts_with("找不到可用的虾盘云密钥") || s.starts_with("钱包验证未通过") => {
            "请在设备钱包中检查绑定状态和余额。"
        }
        s if s.starts_with("请先核对当前钱包的可用余额") => {
            "请先核对设备钱包的可用余额。"
        }
        s if s.starts_with("当前密钥没有该模型") => "当前设备钱包尚未开通歌曲生成权限。",
        s if s.starts_with("云端未能生成作品") => {
            "云端未能生成歌曲，请保留原任务号并核对订单。"
        }
        s if s.starts_with("请检查生成参数") => "请检查歌曲描述。",
        s if s.starts_with("需要系统 curl") => "未找到系统 curl，请修复运行环境。",
        s if s.starts_with("原任务单不完整") => {
            "本地任务单不完整，已暂停提交。请用原任务号取回。"
        }
        _ => UNKNOWN,
    }
}

fn song_path(dir: &Path, path: &str) -> bool {
    let p = Path::new(path);
    p.parent() == Some(dir)
        && p.file_stem()
            .and_then(|s| s.to_str())
            .and_then(|s| s.strip_prefix("uking-music-"))
            .is_some_and(|suffix| {
                !suffix.is_empty()
                    && suffix
                        .bytes()
                        .all(|b| b.is_ascii_digit() || b" ()".contains(&b))
            })
        && matches!(
            p.extension().and_then(|s| s.to_str()),
            Some("mp3" | "wav" | "m4a" | "ogg" | "flac" | "aac" | "opus")
        )
        && p.symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() > 0)
}

fn result(
    stdout: &[u8],
    success: bool,
    known_id: Option<&str>,
    dir: &Path,
) -> Result<MusicResult, String> {
    let json = serde_json::from_slice::<Value>(stdout).unwrap_or_default();
    let returned = json["task_id"].as_str().filter(|id| valid_id(id));
    let message = safe_error(json["error"].as_str().unwrap_or_default());
    let id = known_id.or(returned).ok_or(message)?;
    let mut files = Vec::new();
    let mut partial = json["missing_clips"].as_u64().unwrap_or(0) > 0;
    if success && json["ok"] == true && returned == Some(id) {
        for clip in json["files"].as_array().into_iter().flatten() {
            if let Some(path) = clip["path"].as_str().filter(|p| song_path(dir, p)) {
                files.push(path.to_owned());
            } else {
                partial = true;
            }
        }
    }
    let message = if files.is_empty() {
        Some(if message == UNKNOWN {
            RETRIEVE
        } else {
            message
        })
    } else if partial {
        Some("已保存部分歌曲，其余歌曲请稍后用原任务号取回。")
    } else {
        None
    };
    Ok(MusicResult {
        task_id: id.to_owned(),
        files,
        message,
    })
}

fn node_path() -> Option<PathBuf> {
    let path = crate::installer::find_node().filter(|p| p.is_absolute() && p.is_file())?;
    let version = crate::installer::base_command(path.to_str()?)
        .env_remove("NODE_OPTIONS")
        .arg("--version")
        .output()
        .ok()?;
    let major = std::str::from_utf8(&version.stdout)
        .ok()?
        .trim()
        .trim_start_matches('v')
        .split('.')
        .next()?
        .parse::<u32>()
        .ok()?;
    (version.status.success() && major >= 20).then_some(path)
}

/// 首次创作的运行环境检查。安装单独确认，与付费提交互不触发。
#[tauri::command]
pub async fn prepare_music_runtime(confirmed: bool) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if node_path().is_some() {
            return Ok(true);
        }
        if !confirmed {
            return Ok(false);
        }
        let _guard = begin()?;
        let skill = crate::installer::load_skill()?;
        crate::installer::ensure_node_min(&skill, Some("20.0.0"), &|_, _| {})?;
        Ok(node_path().is_some())
    })
    .await
    .map_err(|_| "请检查 Node.js 运行环境。")?
}

pub fn run(
    prompt: &str,
    task_id: Option<&str>,
    confirmed: bool,
    notify: impl FnOnce(&str) + Send,
) -> Result<MusicResult, String> {
    let req = request(prompt, task_id, confirmed)?;
    let _guard = begin()?;
    let home = crate::installer::user_home_dir();
    let dir = crate::installer::uking_home().join("music");
    if !dir.is_absolute() || dir.is_symlink() {
        return Err("请检查歌曲保存目录。".into());
    }
    let node =
        node_path().ok_or("需要 Node.js 20 或更高版本，请先在 U-King 的歌曲页准备运行环境。")?;
    std::fs::create_dir_all(&dir).map_err(|_| "无法创建歌曲保存目录，请检查写入权限。")?;
    let scripts = Scripts::prepare(&dir).map_err(|_| "无法准备歌曲脚本，请检查写入权限。")?;
    let mut child = command(
        node.to_str().ok_or("Node.js 路径无效。")?,
        &home,
        &scripts.0,
        &dir,
        &req,
    )
    .spawn()
    .map_err(|_| "无法启动 Node.js，请检查运行环境。")?;
    let stderr = child.stderr.take();
    let (out, observed) = std::thread::scope(|scope| {
        let watcher = scope.spawn(move || stderr.and_then(|pipe| watch_task(pipe, notify)));
        (child.wait_with_output(), watcher.join().ok().flatten())
    });
    let known_id = match req {
        Request::Create(_) => observed.as_deref(),
        Request::Retrieve(id) => Some(id),
    };
    match out {
        Ok(out) => result(&out.stdout, out.status.success(), known_id, &dir),
        Err(_) => result(&[], false, known_id, &dir),
    }
}

#[tauri::command]
pub async fn run_music(
    app: tauri::AppHandle,
    prompt: String,
    task_id: Option<String>,
    confirmed: bool,
) -> Result<MusicResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        run(&prompt, task_id.as_deref(), confirmed, |id| {
            let _ = app.emit("uking:music_task", serde_json::json!({"task_id":id}));
        })
    })
    .await
    .map_err(|_| UNKNOWN)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn requires_confirmation_and_never_turns_a_lookup_into_a_submission() {
        assert!(request("demo", None, false).is_err());
        for prompt in ["  ", "a\0b", &"歌".repeat(2001)] {
            assert!(request(prompt, None, true).is_err());
        }
        for id in [
            "",
            "../demo",
            "--force-new",
            "sk-demo",
            "a\nb",
            &"a".repeat(193),
        ] {
            assert!(request("", Some(id), false).is_err());
        }
        assert!(request("demo", Some("task-1"), true).is_err());
        assert!(matches!(
            request("", Some(" task-1 "), false),
            Ok(Request::Retrieve("task-1"))
        ));
        let first = begin().unwrap();
        assert!(begin().is_err());
        drop(first);
        assert!(begin().is_ok());
    }

    #[test]
    fn uses_embedded_entry_device_home_and_literal_arguments() {
        crate::testsandbox::with_sandbox("songs", &["歌曲 目录"], |home| {
            let dir = home.join("歌曲 目录");
            let scripts = Scripts::prepare(&dir).unwrap();
            assert!(scripts.0.join("gen-music.mjs").is_file());
            assert!(scripts.0.join("music-job.mjs").is_file());
            let prompt = "--force-new \"demo\" & $(demo)";
            for (req, arg) in [
                (
                    request(prompt, None, true).unwrap(),
                    format!("--prompt={prompt}"),
                ),
                (
                    request("", Some("demo"), false).unwrap(),
                    "--task-id=demo".to_string(),
                ),
            ] {
                let cmd = command("node", home, &scripts.0, &dir, &req);
                let argv: Vec<_> = cmd.get_args().collect();
                assert_eq!(argv.len(), 5);
                assert_eq!(argv[0], scripts.0.join("gen-music.mjs").as_os_str());
                assert_eq!(argv[4], std::ffi::OsStr::new(&arg));
                for name in ["HOME", "USERPROFILE"] {
                    assert!(cmd
                        .get_envs()
                        .any(|(k, v)| k == name && v == Some(home.as_os_str())));
                }
                assert!(cmd
                    .get_envs()
                    .any(|(k, v)| k == "XIAPAN_API_KEY" && v.is_none()));
            }
            let root = scripts.0.clone();
            drop(scripts);
            assert!(!root.exists());
        });
    }

    #[test]
    fn early_task_survives_interrupted_download_without_exposing_diagnostics() {
        let log = "warning\n任务 sk-demo（继续）\n任务 demo-1（已提交）\r\n任务 demo-2（继续）";
        let mut seen = Vec::new();
        let id = watch_task(log.as_bytes(), |id| seen.push(id.to_owned()));
        assert_eq!(seen, ["demo-1"]);
        let dir = Path::new("demo");
        let saved = result(b"invalid JSON", false, id.as_deref(), dir).unwrap();
        assert_eq!(saved.task_id, "demo-1");
        assert!(saved.files.is_empty());
        assert_eq!(saved.message, Some(RETRIEVE));
        assert!(saved.delivered().err().unwrap().contains("task_id=demo-1"));
        let failed = json!({"ok":false, "task_id":"demo-2", "error":"钱包验证未通过 sk-demo"});
        let saved = result(failed.to_string().as_bytes(), false, None, dir).unwrap();
        assert_eq!(saved.task_id, "demo-2");
        assert!(!serde_json::to_string(&saved).unwrap().contains("sk-demo"));
        let unsafe_error =
            br#"{"ok":false,"task_id":"sk-demo","error":"https://example.com/?key=demo"}"#;
        assert_eq!(
            result(unsafe_error, false, None, dir).err().as_deref(),
            Some(UNKNOWN)
        );
    }

    #[test]
    fn returns_only_delivered_songs_for_the_expected_task() {
        crate::testsandbox::with_sandbox("songs-output", &["music"], |home| {
            let dir = home.join("music");
            let file = dir.join("uking-music-1 (2).mp3");
            let foreign = home.join("uking-music-2.mp3");
            for path in [&file, &foreign] {
                std::fs::write(path, b"demo").unwrap();
            }
            let mut json = json!({"ok":true, "task_id":"demo", "files":[{"path":file}]});
            let complete = result(json.to_string().as_bytes(), true, Some("demo"), &dir).unwrap();
            assert_eq!(complete.files, [file.display().to_string()]);
            assert!(complete.message.is_none());
            let complete = complete.delivered().unwrap();
            json["files"] = json!([{"path":file}, {"path":foreign}]);
            json["missing_clips"] = json!(1);
            let bytes = serde_json::to_vec(&json).unwrap();
            let partial = result(&bytes, true, None, &dir).unwrap();
            assert_eq!(partial.files, complete.files);
            assert!(partial.message.is_some());
            assert!(result(&bytes, true, Some("other"), &dir)
                .unwrap()
                .files
                .is_empty());
        });
    }
}
