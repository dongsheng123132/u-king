//! 本地工作台的回复凭据。只把配置摘要和时间写盘，界面只能拿到匹配的时间。
//! 安装、查余额、模型探测和终端启动都不经过这里。
use crate::{device::sha256_hex_bytes, installer, providers};
use serde_json::{json, Value};
use std::{
    fs, io,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

// 对不可读、过大的文件保守返回未知。不存在和空文件不能混在一起。
pub(super) fn read_small_file(path: &Path) -> Option<Option<Vec<u8>>> {
    match fs::metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Some(None),
        Ok(m) if m.is_file() && m.len() <= 4 * 1024 * 1024 => fs::read(path).ok().map(Some),
        _ => None,
    }
}

fn file_id(path: &Path) -> Option<Option<String>> {
    Some(read_small_file(path)?.map(|data| sha256_hex_bytes(&data)))
}

fn fields(path: &Path, keys: &[&str]) -> Option<Vec<Value>> {
    let obj: Value = match read_small_file(path)? {
        None => Value::Null,
        Some(data) => serde_json::from_slice(&data).ok()?,
    };
    Some(keys.iter().map(|k| obj[*k].clone()).collect())
}

fn environment(keys: &[&str]) -> Vec<Option<String>> {
    keys.iter().map(|key| std::env::var(key).ok()).collect()
}

// 配置摘要不可用时不复用历史结果。只跟踪本工具，避免另一个工具切模型导致失效。
// .claude.json 还承载会话计数等易变状态，仅取影响登录与路由的字段。
fn fingerprint(tool: &str) -> Option<String> {
    let home = installer::user_home_dir();
    let local = installer::uking_home();
    let sandbox = std::env::var_os("UKING_TEST_HOME").is_some_and(|s| !s.is_empty());
    let config = match tool {
        "claude" => {
            let dir = home.join(".claude");
            let alt = std::env::var_os("CLAUDE_CONFIG_DIR")
                .filter(|v| !sandbox && !v.is_empty())
                .map(std::path::PathBuf::from);
            let extra = match alt {
                Some(dir) => Some((
                    file_id(&dir.join("settings.json"))?,
                    file_id(&dir.join(".credentials.json"))?,
                    fields(
                        &dir.join(".claude.json"),
                        &["env", "oauthAccount", "primaryApiKey"],
                    )?,
                )),
                None => None,
            };
            json!([
                extra,
                file_id(&dir.join("settings.json"))?,
                file_id(&dir.join(".credentials.json"))?,
                fields(
                    &home.join(".claude.json"),
                    &["env", "oauthAccount", "primaryApiKey"]
                )?,
                environment(&[
                    "ANTHROPIC_BASE_URL",
                    "ANTHROPIC_API_KEY",
                    "ANTHROPIC_AUTH_TOKEN",
                    "CLAUDE_CODE_OAUTH_TOKEN",
                    "ANTHROPIC_MODEL",
                    "CLAUDE_CONFIG_DIR"
                ]),
            ])
        }
        "codex" => {
            let dir = home.join(".codex");
            let alt = installer::codex_home_dir();
            let extra = if !sandbox && alt != dir {
                Some((
                    file_id(&alt.join("config.toml"))?,
                    file_id(&alt.join("auth.json"))?,
                ))
            } else {
                None
            };
            json!([
                extra,
                file_id(&dir.join("config.toml"))?,
                file_id(&dir.join("auth.json"))?,
                file_id(&local.join("codex-route.json"))?,
                environment(&["OPENAI_BASE_URL", "OPENAI_API_KEY", "CODEX_HOME"]),
            ])
        }
        _ => return None,
    };
    let route = fields(&local.join("active-drivers.json"), &[tool])?;
    let wallet = fields(&local.join("device.json"), &["key"])?;
    let snapshot = serde_json::to_vec(&(tool, config, route, wallet)).ok()?;
    Some(sha256_hex_bytes(&snapshot))
}

fn path(tool: &str) -> std::path::PathBuf {
    installer::uking_home().join(format!("last-reply-{tool}.json"))
}

pub(crate) struct Configs {
    claude: Option<String>,
    codex: Option<String>,
}

impl Configs {
    pub(crate) fn read() -> Self {
        Self {
            claude: fingerprint("claude"),
            codex: fingerprint("codex"),
        }
    }

    pub(crate) fn version(&self, status: &providers::DriverStatus) -> String {
        let snapshot = serde_json::to_vec(&(status, &self.claude, &self.codex)).unwrap_or_default();
        crate::actions::version_of(&sha256_hex_bytes(&snapshot))
    }

    pub(crate) fn last_replies(&self) -> Value {
        let mut out = json!({});
        for (tool, id) in [("claude", &self.claude), ("codex", &self.codex)] {
            let Some(id) = id else { continue };
            let Some(receipt) = read_small_file(&path(tool))
                .flatten()
                .and_then(|data| serde_json::from_slice::<Value>(&data).ok())
            else {
                continue;
            };
            if receipt["config"].as_str() == Some(id.as_str()) {
                if let Some(at) = receipt["at"].as_u64().filter(|t| *t > 0 && *t <= now()) {
                    out[tool] = json!(at);
                }
            }
        }
        out
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub(super) struct Reply {
    tool: &'static str,
    start: Option<String>,
    has_text: bool,
}

impl Reply {
    pub(super) fn start(tool: &'static str, model: Option<&str>) -> Self {
        // 顶栏临时指定的模型不能替默认配置背书。
        let start = if model.is_some_and(|v| !v.trim().is_empty()) {
            None
        } else {
            fingerprint(tool)
        };
        Self {
            tool,
            start,
            has_text: false,
        }
    }

    // 只从 CLI 协议解析出的模型正文计数，排除本地提示、工具输出及用量。
    pub(super) fn observe(&mut self, event: &Value) {
        if matches!(event["kind"].as_str(), Some("text" | "text_done"))
            && event["text"].as_str().is_some_and(|v| !v.trim().is_empty())
        {
            self.has_text = true;
        }
    }

    pub(super) fn finish(self, done: &Value, completed: bool) {
        let Some(config) = self.start else { return };
        if !completed
            || !self.has_text
            || done["status"] != "ok"
            || fingerprint(self.tool).as_ref() != Some(&config)
        {
            return;
        }
        let dir = installer::uking_home();
        if fs::create_dir_all(dir).is_ok() {
            let data = json!({ "config": config, "at": now() });
            let _ = crate::fs::atomic::atomic_write_owner_only(
                &path(self.tool),
                data.to_string().as_bytes(),
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_completed_default_model_replies_count() {
        let _sb = crate::testsandbox::enter("demo-default-replies", &[]);
        for (kind, body, status, complete, model) in [
            ("text", " ", "ok", true, None),
            ("tool_end", "demo", "ok", true, None),
            ("notice", "demo", "ok", true, None),
            ("text", "demo", "ok", false, None),
            ("text_done", "demo", "timeout", true, None),
            ("text_done", "demo", "interrupted", true, None),
            ("text_done", "demo", "error", true, None),
            ("text_done", "demo", "ok", true, Some("demo-model")),
        ] {
            let mut r = Reply::start("claude", model);
            r.observe(&json!({"kind":kind, "text":body}));
            r.finish(&json!({"status":status}), complete);
            assert!(!path("claude").exists());
        }
    }

    #[test]
    fn receipts_are_per_tool_private_and_expire_on_key_change() {
        let sb = crate::testsandbox::enter("demo-reply-key", &[".claude", ".codex"]);
        let settings = sb.root().join(".claude/settings.json");
        let change = |key: &str| {
            fs::write(
                &settings,
                json!({"env":{"ANTHROPIC_AUTH_TOKEN":key}}).to_string(),
            )
            .unwrap()
        };
        change("demo-private");
        let mut r = Reply::start("claude", None);
        r.observe(&json!({"kind":"text_done", "text":"demo-content"}));
        r.finish(&json!({"status":"ok"}), true);
        let raw = fs::read_to_string(path("claude")).unwrap();
        assert!(!raw.contains("demo"));
        let before = Configs::read().last_replies();
        assert!(before["claude"].is_u64() && before["codex"].is_null());
        fs::write(sb.root().join(".codex/config.toml"), "model='demo'").unwrap();
        fs::write(sb.root().join(".claude.json"), r#"{"numStartups":2}"#).unwrap();
        assert_eq!(before, Configs::read().last_replies());
        let mut late = Reply::start("claude", None);
        late.observe(&json!({"kind":"text","text":"demo"}));
        change("demo-new");
        late.finish(&json!({"status":"ok"}), true);
        assert_eq!(Configs::read().last_replies(), json!({}));
        assert_eq!(raw, fs::read_to_string(path("claude")).unwrap());
    }
}
