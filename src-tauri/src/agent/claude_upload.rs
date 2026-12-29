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
    let node = crate::installer::find_node()?;
    #[cfg(windows)]
    let curl = crate::installer::system_tool("curl");
    #[cfg(not(windows))]
    let curl = String::from("/usr/bin/curl");
    // A missing runtime or an old curl leaves the original command untouched.
    let (handle, port, local) = start(&node, &curl, key, SOURCE)?;
    cmd.env("ANTHROPIC_BASE_URL", format!("http://127.0.0.1:{port}"))
        .env("ANTHROPIC_AUTH_TOKEN", &local)
        .env("ANTHROPIC_API_KEY", &local)
        .env("NO_PROXY", "127.0.0.1,localhost")
        .env("no_proxy", "127.0.0.1,localhost");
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
