//! 安装到当前用户的「应用程序」。不覆盖已有应用，不提权，不改隔离属性。
use super::{latest, sha512_base64, Release};
use crate::{fs::confined::Directory, installer};
use std::{
    ffi::OsStr,
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::OnceLock,
};

const APP: &str = "DeepSeek Harness.app";
const MINIMUM: [u32; 3] = [13, 0, 0];
const REQUIREMENT: &str = r#"=anchor apple generic and identifier "com.deepseek.dsh" and certificate leaf[subject.OU] = "NAN929V4UM""#;
type Progress<'a> = &'a (dyn Fn(&str) + Send + Sync);

fn version(s: &str) -> Option<[u32; 3]> {
    let mut result = [0; 3];
    for (i, part) in s.trim().split('.').enumerate() {
        *result.get_mut(i)? = part.parse().ok()?;
    }
    Some(result)
}

fn run(cmd: &mut Command, seconds: u64, phase: &str) -> Result<String, String> {
    let mut owned = Command::new(cmd.get_program());
    owned.args(cmd.get_args());
    let out = installer::output_with_timeout(owned, seconds)
        .ok_or_else(|| format!("{phase}超时或无法运行，请重试。"))?;
    if !out.status.success() {
        let detail = String::from_utf8_lossy(&out.stderr);
        return Err(format!(
            "{phase}失败。{}",
            detail.trim().chars().take(240).collect::<String>()
        ));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_owned())
}

fn eligibility(arm: bool, system: &str) -> Result<[u32; 3], String> {
    if !arm {
        return Err("官方桌面版需要 Apple 芯片和 macOS 13 或更高版本。".into());
    }
    match version(system) {
        Some(v) if v >= MINIMUM => Ok(v),
        Some(_) => Err(format!(
            "当前是 macOS {system}，升级到 macOS 13 或更高版本后可安装官方桌面版。"
        )),
        None => {
            Err("未能识别 macOS 版本。官方桌面版需要 Apple 芯片和 macOS 13 或更高版本。".into())
        }
    }
}

fn host() -> &'static Result<[u32; 3], String> {
    static HOST: OnceLock<Result<[u32; 3], String>> = OnceLock::new();
    HOST.get_or_init(|| {
        // Rosetta 下进程本身可能是 x86_64，检查物理芯片能力。
        let arm = cfg!(target_arch = "aarch64")
            || run(
                Command::new("/usr/sbin/sysctl").args(["-n", "hw.optional.arm64"]),
                3,
                "检测 Apple 芯片",
            )
            .as_deref()
                == Ok("1");
        let os = run(
            Command::new("/usr/bin/sw_vers").arg("-productVersion"),
            3,
            "检测系统版本",
        );
        eligibility(arm, &os.unwrap_or_default())
    })
}

pub(super) fn supported() -> bool {
    host().is_ok()
}

pub(super) fn compatibility_reason() -> String {
    host().as_ref().err().cloned().unwrap_or_default()
}

fn applications() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .map(|p| p.join("Applications"))
}

#[derive(serde::Deserialize)]
struct BundleInfo {
    #[serde(rename = "CFBundleIdentifier")]
    identifier: String,
    #[serde(rename = "CFBundleExecutable")]
    executable: String,
    #[serde(rename = "LSMinimumSystemVersion")]
    minimum: String,
    #[serde(rename = "CFBundleShortVersionString")]
    version: String,
}

/// 返回已检查的版本号。每次探测只调用一次 plutil，避免拖慢工具列表。
fn check_structure(app: &Path, os: [u32; 3]) -> Result<String, String> {
    for entry in [
        "",
        "Contents",
        "Contents/MacOS",
        "Contents/MacOS/DeepSeek Harness",
        "Contents/Info.plist",
    ] {
        let p = if entry.is_empty() {
            app.to_path_buf()
        } else {
            app.join(entry)
        };
        if p.symlink_metadata().map_or(true, |m| m.is_symlink()) {
            return Err("DSH 应用不完整，请从 DeepSeek 官网重新下载。".into());
        }
    }
    let json = run(
        Command::new("/usr/bin/plutil")
            .args(["-convert", "json", "-o", "-"])
            .arg(app.join("Contents/Info.plist")),
        5,
        "读取 DSH 应用信息",
    )?;
    let info: BundleInfo =
        serde_json::from_str(&json).map_err(|_| "无法识别 DSH 应用信息，请检查安装包是否完整。")?;
    if !installer::is_executable_file(&app.join("Contents/MacOS/DeepSeek Harness"))
        || info.identifier != "com.deepseek.dsh"
        || info.executable != "DeepSeek Harness"
        || info.version.trim().is_empty()
    {
        return Err("应用身份与 DeepSeek Harness 不符，已停止。".into());
    }
    let minimum = info.minimum;
    if os < version(&minimum).ok_or("无法确认新版 DSH 所需的 macOS 版本。")? {
        return Err(format!(
            "这个版本的 DSH 需要 macOS {minimum} 或更高版本，请先更新系统。"
        ));
    }
    Ok(info.version)
}

pub(super) fn find_app() -> Option<(PathBuf, String)> {
    let os = *host().as_ref().ok()?;
    applications()
        .into_iter()
        .chain([PathBuf::from("/Applications")])
        .map(|dir| dir.join(APP))
        .find_map(|app| check_structure(&app, os).ok().map(|v| (app, v)))
}

pub fn display_version() -> Option<String> {
    find_app().map(|(_, v)| v)
}

fn verify(app: &Path) -> Result<(), String> {
    run(
        Command::new("/usr/bin/codesign")
            .args(["--verify", "--deep", "--strict", "-R", REQUIREMENT])
            .arg(app),
        150,
        "校验 DeepSeek 官方签名",
    )?;
    run(
        Command::new("/usr/sbin/spctl")
            .args(["-a", "-t", "exec"])
            .arg(app),
        90,
        "macOS 安全检查",
    )?;
    Ok(())
}

pub fn launch() -> Result<(), String> {
    host().clone()?;
    let (app, _) = find_app().ok_or("没有找到可用的 DeepSeek Harness 桌面版，请先安装。")?;
    // 启动前核实开发者身份。完整验签和公证在安装阶段执行，日常启动仍由系统检查。
    run(
        Command::new("/usr/bin/codesign")
            .args(["--verify", "-R", REQUIREMENT])
            .arg(&app),
        45,
        "校验 DSH 签名",
    )?;
    run(
        Command::new("/usr/bin/open").arg(app),
        20,
        "打开 DSH 桌面版",
    )?;
    Ok(())
}

fn validate_release(r: &Release) -> Result<(), String> {
    if !r
        .url
        .starts_with("https://download.deepseek.com/dsh-desk/bin/mac-arm64/")
        || !r.url.ends_with(".zip")
        || r.url.contains("..")
        || !(1..=1_073_741_824).contains(&r.size)
        || r.sha512_b64.len() != 88
    {
        return Err("官方清单未提供有效的 Apple 芯片版安装包。".into());
    }
    Ok(())
}

fn download(r: &Release, dest: &Path) -> Result<(), String> {
    run(
        Command::new("/usr/bin/curl")
            .args([
                "-q",
                "-fsS",
                "--proto",
                "=https",
                "--connect-timeout",
                "15",
                "--speed-limit",
                "1024",
                "--speed-time",
                "45",
                "--retry",
                "2",
                "--max-time",
                "900",
                "--max-filesize",
                &r.size.to_string(),
                "-o",
            ])
            .arg(dest)
            .arg(&r.url),
        1200,
        "下载 DSH 桌面版",
    )?;
    Ok(())
}

fn install_release(
    parent: &Path,
    r: &Release,
    progress: Progress<'_>,
    fetch: impl FnOnce(&Release, &Path) -> Result<(), String>,
) -> Result<String, String> {
    let os = host().clone()?;
    validate_release(r)?;
    if parent.join(APP).symlink_metadata().is_ok() {
        return Err("「应用程序」里已经有同名项目，已保留原件。请检查后重试。".into());
    }
    if !parent.exists() {
        fs::create_dir(parent).map_err(|e| format!("无法创建个人应用程序目录：{e}"))?;
    }
    let dest =
        Directory::absolute(parent).map_err(|e| format!("无法安全访问个人应用程序目录：{e}"))?;
    let stage = installer::mac_private_stage(parent, ".dsh-install.")?;
    let result = (|| {
        let zip = stage.join("dsh.zip");
        progress(&format!(
            "正在下载 DSH 桌面版 {}（约 {} MB）…",
            r.version,
            r.size / 1_000_000
        ));
        // 直接量取 curl 正在写入的文件。下载完成或报错时立即结束采样，再进入下一阶段。
        std::thread::scope(|scope| {
            use std::sync::mpsc::{channel, RecvTimeoutError};
            let (done, rx) = channel::<()>();
            let path = &zip;
            scope.spawn(move || {
                let mut shown = 0;
                while let Err(RecvTimeoutError::Timeout) =
                    rx.recv_timeout(std::time::Duration::from_secs(1))
                {
                    let bytes = path.metadata().map_or(0, |m| m.len()).min(r.size);
                    if bytes != shown {
                        progress(&format!(
                            "正在下载 DSH 桌面版 · {}%（{} / {} MB）",
                            100 * bytes / r.size,
                            bytes / 1_000_000,
                            r.size / 1_000_000
                        ));
                        shown = bytes;
                    }
                }
            });
            let result = fetch(r, &zip);
            drop(done);
            result
        })?;
        progress("正在校验安装包…");
        if !zip.metadata().is_ok_and(|m| m.len() == r.size) || sha512_base64(&zip)? != r.sha512_b64
        {
            return Err("下载不完整或校验不通过，请重试。".into());
        }
        progress("正在解压，随后将验证 DeepSeek 官方签名…");
        run(
            Command::new("/usr/bin/ditto")
                .args(["-x", "-k"])
                .arg(&zip)
                .arg(&stage),
            300,
            "解压 DSH",
        )?;
        let app = stage.join(APP);
        if check_structure(&app, os)? != r.version {
            return Err("安装包版本与官方清单不一致。".into());
        }
        verify(&app)?;
        let source = Directory::absolute(&stage).map_err(|e| e.to_string())?;
        // 同卷原子移入，禁止覆盖同时安装的版本或用户原有的文件。
        source
            .rename_bundle(OsStr::new(APP), &dest, OsStr::new(APP), false)
            .map_err(|e| format!("无法放入个人应用程序目录，已保留原件：{e}"))?;
        Ok(format!("DSH 桌面版 {} 已安装。", r.version))
    })();
    if let Err(e) = fs::remove_dir_all(&stage) {
        crate::ulog::write("dshdesk", &format!("清理暂存目录失败：{e}"));
    }
    result
}

pub fn install(progress: Progress<'_>) -> Result<String, String> {
    static BUSY: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = BUSY.try_lock().map_err(|_| "DSH 正在安装，请稍候。")?;
    host().clone()?;
    if let Some((_, version)) = find_app() {
        return Ok(format!("已安装 DSH 桌面版 {version}。"));
    }
    progress("正在读取 DeepSeek 官方版本信息…");
    let parent = applications().ok_or("找不到个人应用程序目录。")?;
    install_release(&parent, &latest()?, progress, download)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn apple_silicon_also_requires_a_supported_os() {
        for v in ["13", "13.0", "13.0.1", "14.6", "26.1.2"] {
            assert!(eligibility(true, v).is_ok(), "{v}");
            assert!(eligibility(false, v).is_err(), "Intel {v}");
        }
        let extra_component = ["13", "0", "0", "1"].join(".");
        for v in ["", "13.x", &extra_component, "macOS", "12.7.6", "10.16"] {
            assert!(eligibility(true, v).is_err(), "{v}");
        }
        assert!(eligibility(true, "12.7.6").unwrap_err().contains("12.7.6"));
    }

    fn demo() -> Release {
        Release {
            version: "1.0.0".into(),
            url: "https://download.deepseek.com/dsh-desk/bin/mac-arm64/stable/demo.zip".into(),
            sha512_b64: "A".repeat(88),
            size: 4,
        }
    }

    #[test]
    fn rejects_wrong_architecture_type_and_oversized_downloads() {
        let mut r = demo();
        assert!(validate_release(&r).is_ok());
        for url in [
            "https://example.com/demo.zip",
            "https://download.deepseek.com/dsh-desk/bin/win-x64/demo.zip",
            "https://download.deepseek.com/dsh-desk/bin/mac-arm64/../demo.zip",
            "https://download.deepseek.com/dsh-desk/bin/mac-arm64/demo.exe",
        ] {
            r.url = url.into();
            assert!(validate_release(&r).is_err());
        }
        r = demo();
        r.size = u64::MAX;
        assert!(validate_release(&r).is_err());
        assert!(super::super::parse_feed(
            "version: ../escape\npath: https://download.deepseek.com/demo.zip\nsize: 1\nsha512: ab"
        )
        .is_err());
    }

    fn sandbox() -> PathBuf {
        let tmp = std::env::temp_dir().canonicalize().unwrap();
        installer::mac_private_stage(&tmp, ".demo-dsh.").unwrap()
    }

    #[test]
    fn invalid_download_and_existing_application_leave_no_changes() {
        if !supported() {
            return;
        }
        let root = sandbox();
        let error = install_release(&root, &demo(), &|_| {}, |_, dest| {
            fs::write(dest, b"demo").map_err(|e| e.to_string())
        })
        .unwrap_err();
        assert!(error.contains("校验"), "{error}");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
        let existing = root.join(APP);
        fs::write(&existing, "user1").unwrap();
        assert!(install_release(&root, &demo(), &|_| {}, |_, _| panic!(
            "should not download"
        ))
        .is_err());
        assert_eq!(fs::read_to_string(existing).unwrap(), "user1");
        fs::remove_dir_all(root).unwrap();
    }

    /// 显式运行才会从官方源下载。只安装到沙箱，不启动，不改真实应用和配置。
    #[test]
    #[ignore = "需要 Apple 芯片、网络和约 2 GB 临时空间"]
    fn official_mac_install_in_sandbox() {
        let root = sandbox();
        let r = latest().unwrap();
        let result = install_release(&root, &r, &|msg| eprintln!("{msg}"), download);
        let checked = check_structure(&root.join(APP), host().clone().unwrap());
        fs::remove_dir_all(root).unwrap();
        eprintln!("{}", result.unwrap());
        assert_eq!(checked.unwrap(), r.version);
    }
}
