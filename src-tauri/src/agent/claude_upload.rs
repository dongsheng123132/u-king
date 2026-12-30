//! Per-turn upload compression, enabled only for the bundled wallet route.
//! Start before Claude receives the prompt. Once started we never replay a POST.
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

const SOURCE: &str = include_str!("../../resources/claude-upload.cjs");
const WALLET_URL: &str = "https://api.u-claw.org.cn";

pub(super) struct Upload(Child);

impl Drop for Upload {
    fn drop(&mut self) {
        // Pipe EOF also covers application exit. Node cancels any outstanding curl.
        drop(self.0.stdin.take());
        for _ in 0..20 {
            if matches!(self.0.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn managed_key<'a>(env: &'a [(String, String)], model: Option<&str>) -> Option<&'a str> {
    let get = |k: &str| env.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str());
    if !model?.starts_with("deepseek-")
        || get("ANTHROPIC_BASE_URL")?.trim_end_matches('/') != WALLET_URL
    {
        return None;
    }
    let key = get("ANTHROPIC_AUTH_TOKEN")?;
    (key.len() >= 8 && get("ANTHROPIC_API_KEY")? == key).then_some(key)
}

// Claude Code 2.1.263 / 2.1.358 reapply settings.env after inheriting the
// process environment. A saved URL + bearer can otherwise go straight to the
// gateway with the loopback-only x-api-key, which takes precedence there.
fn can_override(path: &Path, wallet: Option<&str>) -> bool {
    let bytes = match super::replies::read_small_file(path) {
        Some(Some(data)) => data,
        Some(None) => return true,
        None => return false,
    };
    let Ok(doc) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return false;
    };
    if !doc.is_object() || doc.get("apiKeyHelper").is_some() {
        return false;
    }
    let Some(env) = doc.get("env") else {
        return true;
    };
    let Some(env) = env.as_object() else {
        return false;
    };
    // The local key must come exclusively from the child environment. Even
    // an explicitly empty API_KEY in settings would erase that key.
    if env.contains_key("ANTHROPIC_API_KEY") || env.contains_key("ANTHROPIC_CUSTOM_HEADERS") {
        return false;
    }
    match wallet {
        Some(key) => {
            env.get("ANTHROPIC_BASE_URL").is_none_or(|v| {
                v.as_str()
                    .is_some_and(|s| s.trim_end_matches('/') == WALLET_URL)
            }) && env
                .get("ANTHROPIC_AUTH_TOKEN")
                .is_none_or(|v| v.as_str() == Some(key))
        }
        None => {
            !env.contains_key("ANTHROPIC_BASE_URL") && !env.contains_key("ANTHROPIC_AUTH_TOKEN")
        }
    }
}

// Check before *any* wallet variables are injected. Simply skipping the
// relay would leave a real wallet API key alongside a project's own bearer.
pub(super) fn project_allows_wallet(cwd: &Path) -> bool {
    let home = crate::installer::user_home_dir();
    let Ok(cwd) = std::path::absolute(cwd) else {
        return false;
    };
    for dir in cwd.ancestors() {
        if !can_override(&dir.join(".claude/settings.local.json"), None) {
            return false;
        }
        if dir == home {
            break;
        }
        if !can_override(&dir.join(".claude/settings.json"), None) {
            return false;
        }
    }
    true
}

fn configure_relay(cmd: &mut Command, port: u16, local: &str) {
    let url = format!("http://127.0.0.1:{port}");
    // --settings wins over the saved env. Only non-secret values go in argv.
    // Keep the same route in the environment for CLI subprocesses.
    let settings = serde_json::json!({"env": {
        "ANTHROPIC_BASE_URL": url,
        "ANTHROPIC_AUTH_TOKEN": ""
    }});
    cmd.arg("--settings")
        .arg(settings.to_string())
        .env("ANTHROPIC_BASE_URL", url)
        .env("ANTHROPIC_AUTH_TOKEN", "")
        .env("ANTHROPIC_API_KEY", local)
        .env("NO_PROXY", "127.0.0.1,localhost")
        .env("no_proxy", "127.0.0.1,localhost");
}

fn start(node: &Path, curl: &str, key: &str, source: &str) -> Option<(Upload, u16, String)> {
    if !node.is_absolute() || !node.is_file() || !Path::new(curl).is_absolute() {
        return None;
    }
    let mut cmd = Command::new(node);
    cmd.args(["--input-type=commonjs", "-e", source])
        .current_dir(std::env::temp_dir())
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("NODE_DEBUG")
        .env_remove("NODE_INSPECT_RESUME_ON_START")
        .env_remove("SSLKEYLOGFILE")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut handle = Upload(cmd.spawn().ok()?);
    let out = handle.0.stdout.take()?;
    let (tx, rx) = mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("upload-start".into())
        .spawn(move || {
            let mut hello = String::new();
            if BufReader::new(out.take(512)).read_line(&mut hello).is_ok() {
                let _ = tx.send(hello);
            }
        })
        .ok()?;
    let pipe = handle.0.stdin.as_mut()?;
    writeln!(pipe, "{}", serde_json::json!({"key":key,"curl":curl})).ok()?;
    let hello = rx.recv_timeout(Duration::from_secs(3)).ok()?;
    let data: serde_json::Value = serde_json::from_str(&hello).ok()?;
    let port = u16::try_from(data["port"].as_u64()?).ok()?;
    let token = data["local"].as_str()?.strip_prefix("sk-")?;
    if port < 1024 || token.len() != 48 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some((handle, port, format!("sk-{token}")))
}

pub(super) fn attach(
    cmd: &mut Command,
    delegation: &[(String, String)],
    model: Option<&str>,
) -> Option<Upload> {
    let key = managed_key(delegation, model)?;
    let home = crate::installer::user_home_dir();
    if !can_override(&home.join(".claude/settings.json"), Some(key))
        || !can_override(&home.join(".claude.json"), None)
    {
        return None;
    }
    let node = crate::installer::find_node()?;
    #[cfg(windows)]
    let curl = crate::installer::system_tool("curl");
    #[cfg(not(windows))]
    let curl = String::from("/usr/bin/curl");
    // A missing runtime or an old curl leaves the original command untouched.
    let (handle, port, local) = start(&node, &curl, key, SOURCE)?;
    configure_relay(cmd, port, &local);
    Some(handle)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upload_only_for_managed_deepseek() {
        let mut env = vec![
            ("ANTHROPIC_BASE_URL".into(), WALLET_URL.into()),
            ("ANTHROPIC_API_KEY".into(), "demo-device".into()),
            ("ANTHROPIC_AUTH_TOKEN".into(), "demo-device".into()),
        ];
        let model = Some("deepseek-flash");
        assert_eq!(managed_key(&env, model), Some("demo-device"));
        assert_eq!(
            managed_key(&env, Some("deepseek-v4-pro")),
            Some("demo-device")
        );
        assert_eq!(managed_key(&env, None), None);
        assert_eq!(managed_key(&env, Some("other")), None);
        assert_eq!(managed_key(&[], model), None);
        env[0].1 = format!("{WALLET_URL}.example.org");
        assert_eq!(managed_key(&env, model), None);
        env[0].1 = WALLET_URL.into();
        env[2].1 = "demo-other".into();
        assert_eq!(managed_key(&env, model), None);
        assert!(SOURCE.contains(&format!("const origin = '{WALLET_URL}'")));
    }

    #[test]
    fn saved_wallet_cannot_mix_gateway_bearer_with_loopback_key() {
        let mut cmd = Command::new("claude");
        cmd.env("ANTHROPIC_AUTH_TOKEN", "demo-wallet")
            .env("ANTHROPIC_API_KEY", "demo-wallet");
        configure_relay(&mut cmd, 12345, "demo-local");
        let args: Vec<_> = cmd.get_args().map(|v| v.to_str().unwrap()).collect();
        assert_eq!(args[0], "--settings");
        assert!(!args.join(" ").contains("demo-"));
        let overrides: serde_json::Value = serde_json::from_str(args[1]).unwrap();
        let mut env = serde_json::Map::new();
        for (k, v) in cmd.get_envs() {
            env.insert(
                k.to_str().unwrap().into(),
                serde_json::json!(v.unwrap().to_str().unwrap()),
            );
        }
        // Reproduce Claude's precedence: process < settings.json < --settings.
        env.insert("ANTHROPIC_BASE_URL".into(), WALLET_URL.into());
        env.insert("ANTHROPIC_AUTH_TOKEN".into(), "demo-wallet".into());
        env.extend(overrides["env"].as_object().unwrap().clone());
        assert_eq!(env["ANTHROPIC_BASE_URL"], "http://127.0.0.1:12345");
        assert_eq!(env["ANTHROPIC_AUTH_TOKEN"], "");
        assert_eq!(env["ANTHROPIC_API_KEY"], "demo-local");
    }

    #[test]
    fn relay_respects_explicit_routes_and_unreadable_settings() {
        let sandbox = crate::testsandbox::enter("claude-relay", &[".claude"]);
        let dir = sandbox.root().join(".claude");
        let path = dir.join("settings.json");
        let wallet = serde_json::json!({"env":{
            "ANTHROPIC_BASE_URL":WALLET_URL,"ANTHROPIC_AUTH_TOKEN":"demo-wallet"
        }});
        std::fs::write(&path, wallet.to_string()).unwrap();
        assert!(can_override(&path, Some("demo-wallet")));
        assert!(!can_override(&path, Some("demo-other")));
        assert!(!can_override(&path, None));
        for raw in [
            r#"{"env":{"ANTHROPIC_API_KEY":""}}"#,
            r#"{"env":{"ANTHROPIC_API_KEY":"demo-wallet"}}"#,
            r#"{"env":{"ANTHROPIC_BASE_URL":"https://example.com"}}"#,
            r#"{"apiKeyHelper":"demo"}"#,
            r#"{"env":{"ANTHROPIC_CUSTOM_HEADERS":"demo"}}"#,
            "{",
        ] {
            std::fs::write(&path, raw).unwrap();
            assert!(!can_override(&path, Some("demo-wallet")));
        }
        std::fs::write(&path, r#"{"permissions":{"defaultMode":"plan"}}"#).unwrap();
        assert!(can_override(&path, None));
        assert!(!can_override(&dir, None));
    }

    #[test]
    fn unavailable_node_leaves_original_transport() {
        assert!(start(Path::new("not-a-binary"), "curl", "demo-device", SOURCE).is_none());
    }

    #[test]
    #[ignore = "requires local Node and system curl with variable expansion"]
    fn local_transport_lifetime() {
        let node = crate::installer::find_node().unwrap();
        #[cfg(windows)]
        let curl = crate::installer::system_tool("curl");
        #[cfg(not(windows))]
        let curl = String::from("/usr/bin/curl");
        let (guard, port, id) = start(&node, &curl, "demo-device", SOURCE).unwrap();
        assert_ne!(id, "demo-device");
        let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
        let accepts =
            || std::net::TcpStream::connect_timeout(&addr, Duration::from_secs(1)).is_ok();
        assert!(accepts());
        drop(guard);
        assert!(!accepts());
        assert!(start(&node, "/no/such/curl", "demo-device", SOURCE).is_none());
    }
}
