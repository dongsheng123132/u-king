//! WebView2 is required before Tauri can create a window. NSIS and the
//! portable app share this check, download policy and installation path.
#![allow(dead_code)]

pub const DOWNLOAD_PAGE: &str = "https://developer.microsoft.com/microsoft-edge/webview2/";
const RUNTIME_URL: &str = "https://go.microsoft.com/fwlink/?linkid=2124701";
const OFFLINE_NAME: &str = "MicrosoftEdgeWebView2RuntimeInstallerX64.exe";

#[cfg(windows)]
pub fn installed() -> bool {
    // Same loader as the app. A leftover directory or registry value is not enough.
    tauri::webview_version().is_ok_and(|v| valid_version(&v))
}

#[cfg(not(windows))]
pub fn installed() -> bool {
    true
}

fn valid_version(v: &str) -> bool {
    v.split('.')
        .next()
        .and_then(|n| n.parse::<u32>().ok())
        .is_some_and(|n| n > 0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Ready,
    Installed,
    Declined,
    Failed,
}

pub fn ensure() -> Outcome {
    #[cfg(windows)]
    {
        let exe = std::env::current_exe().ok();
        ensure_at(exe.as_deref().and_then(std::path::Path::parent), false)
    }
    #[cfg(not(windows))]
    Outcome::Ready
}

#[cfg(windows)]
pub fn ensure_at(dir: Option<&std::path::Path>, silent: bool) -> Outcome {
    if installed() {
        return Outcome::Ready;
    }
    let local = dir.map(|p| p.join(OFFLINE_NAME)).filter(|p| p.is_file());
    if !silent {
        let source = if local.is_some() {
            "将验证并使用同一目录下的微软独立安装包。"
        } else {
            "将从微软下载独立安装包（约 300 MB）。网速较慢时可能需要十几分钟。"
        };
        if !ask_yes_no(
            &format!(
                "U-King 需要 Microsoft Edge WebView2 才能显示界面。\n\n{source}\n\n现在安装吗？"
            ),
            "U-King · 安装运行库",
        ) {
            return Outcome::Declined;
        }
    }
    match setup(local.as_deref()) {
        Ok(()) => Outcome::Installed,
        Err(reason) => {
            eprintln!("WebView2: {reason}");
            if !silent {
                alert(&format!("{reason}\n\n请在微软官网下载 Evergreen 独立安装程序（x64），装好后重新运行 U-King。也可以将 {OFFLINE_NAME} 放到 U-King 安装包旁边再试。"), "U-King · WebView2 未就绪");
                open_url(DOWNLOAD_PAGE);
            }
            Outcome::Failed
        }
    }
}

// Resume only a partial file created by this attempt. A server that no longer
// accepts the requested range needs a fresh download, never an appended copy.
fn download(mut attempt: impl FnMut(bool) -> Option<i32>) -> bool {
    let mut resume = false;
    for _ in 0..5 {
        match attempt(resume) {
            Some(0) => return true,
            Some(33 | 36 | 22) if resume => resume = false,
            Some(18 | 28 | 56 | 92) => resume = true,
            Some(6 | 7 | 35) => continue,
            _ => return false,
        }
    }
    false
}

#[cfg(windows)]
fn run(cmd: &mut std::process::Command, seconds: u64, installing: bool) -> Option<i32> {
    use std::os::windows::process::CommandExt;
    use std::time::{Duration, Instant};
    let mut child = cmd.creation_flags(0x0800_0000).spawn().ok()?;
    let start = Instant::now();
    loop {
        if let Some(status) = child.try_wait().ok()? {
            return status.code();
        }
        if start.elapsed() >= Duration::from_secs(seconds) {
            if !installing {
                let _ = child.kill();
                let _ = child.wait();
            }
            return None;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

#[cfg(windows)]
fn setup(local: Option<&std::path::Path>) -> Result<(), &'static str> {
    use crate::installer::system_tool;
    use std::{fs, process::Command};
    let mut nonce = [0u8; 16];
    getrandom::fill(&mut nonce).map_err(|_| "无法创建临时目录。")?;
    let dir = std::env::temp_dir().join(format!("uking-wv2-{:032x}", u128::from_ne_bytes(nonce)));
    fs::create_dir(&dir).map_err(|_| "无法创建运行库临时目录。")?;
    let file = dir.join(OFFLINE_NAME);
    let result = (|| {
        if let Some(src) = local {
            fs::copy(src, &file).map_err(|_| "无法读取同目录下的 WebView2 独立安装包。")?;
        } else if !download(|resume| {
            let mut curl = Command::new(system_tool("curl"));
            curl.args([
                "-q",
                "-fsSL",
                "--proto",
                "=https",
                "--connect-timeout",
                "12",
                "--max-time",
                "300",
                "--speed-limit",
                "1024",
                "--speed-time",
                "30",
            ]);
            if resume && file.is_file() {
                curl.args(["--continue-at", "-"]);
            }
            run(curl.arg("-o").arg(&file).arg(RUNTIME_URL), 315, false)
        }) {
            return Err("运行库下载中断，请检查网络或改用离线安装。");
        }

        // Keep the verified file open without write/delete sharing until launch.
        use std::os::windows::fs::OpenOptionsExt;
        let _lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&file)
            .map_err(|_| "无法读取下载的运行库。")?;
        let mut verify = Command::new(system_tool("powershell"));
        // The bootstrapper and standalone package share a publisher. Reject
        // small bootstrapper files and unrelated Microsoft-signed executables.
        verify.env("UKING_WV2_PACKAGE", &file).args([
            "-NoProfile", "-NonInteractive", "-Command", r#"
            $ErrorActionPreference = 'Stop'
            $file = Get-Item -LiteralPath $env:UKING_WV2_PACKAGE
            if ($file.Length -lt 10MB) { exit 1 }
            $s = Get-AuthenticodeSignature -LiteralPath $file.FullName
            if ($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch '(^|,\s*)CN=Microsoft Corporation(,|$)') { exit 1 }
            if ($file.VersionInfo.OriginalFilename -ne 'MicrosoftEdgeUpdateSetup.exe') { exit 1 }
            exit 0
            "#,
        ]);
        if run(&mut verify, 60, false) != Some(0) {
            return Err("无法验证微软独立安装包或数字签名，已停止安装。");
        }
        if installed() {
            return Ok(());
        }
        let code = run(Command::new(&file).args(["/silent", "/install"]), 360, true);
        for _ in 0..20 {
            if installed() {
                return Ok(());
            }
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
        if code.is_none() {
            Err("等待微软安装程序超时。请检查运行库是否仍在安装。")
        } else {
            Err("微软安装程序已退出，但 U-King 仍无法加载 WebView2。")
        }
    })();
    let _ = fs::remove_file(file);
    let _ = fs::remove_dir(dir);
    result
}

// ───────────────────────── 原生对话框（不依赖 WebView）─────────────────────────

#[cfg(windows)]
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

// hwnd 用 `*mut c_void` 而不是 isize —— **必须和 guard.rs 里那份声明逐字一致**。
// 同一个 extern 符号在一个 crate 里声明两次且签名不同，rustc 会报
// `clashing_extern_declarations`；真正危险的是它只是个 warning，编得过、跑得可能也对，
// 直到某天 ABI 对不上才炸，而那时候没人会想到是两处声明打架。
#[cfg(windows)]
extern "system" {
    fn MessageBoxW(
        hwnd: *mut core::ffi::c_void,
        text: *const u16,
        caption: *const u16,
        utype: u32,
    ) -> i32;
    fn ShellExecuteW(
        hwnd: *mut core::ffi::c_void,
        op: *const u16,
        file: *const u16,
        params: *const u16,
        dir: *const u16,
        show: i32,
    ) -> isize;
}

#[cfg(windows)]
fn ask_yes_no(text: &str, caption: &str) -> bool {
    const MB_YESNO: u32 = 0x0000_0004;
    const MB_ICONWARNING: u32 = 0x0000_0030;
    const MB_SETFOREGROUND: u32 = 0x0001_0000;
    const IDYES: i32 = 6;
    let t = wide(text);
    let c = wide(caption);
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            t.as_ptr(),
            c.as_ptr(),
            MB_YESNO | MB_ICONWARNING | MB_SETFOREGROUND,
        ) == IDYES
    }
}

#[cfg(windows)]
fn alert(text: &str, caption: &str) {
    const MB_OK: u32 = 0x0000_0000;
    const MB_ICONERROR: u32 = 0x0000_0010;
    const MB_SETFOREGROUND: u32 = 0x0001_0000;
    let t = wide(text);
    let c = wide(caption);
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            t.as_ptr(),
            c.as_ptr(),
            MB_OK | MB_ICONERROR | MB_SETFOREGROUND,
        );
    }
}

#[cfg(windows)]
fn open_url(url: &str) {
    let op = wide("open");
    let file = wide(url);
    unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            op.as_ptr(),
            file.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_or_stale_version_is_not_ready() {
        for v in ["", "0.0.0.0", "broken.1"] {
            assert!(!valid_version(v));
        }
        assert!(valid_version("159.0.4402.78"));
    }

    #[test]
    fn partial_transfer_resumes_and_unsupported_range_restarts() {
        let mut calls = Vec::new();
        let mut results = [28, 56, 33, 0].into_iter();
        assert!(download(|r| {
            calls.push(r);
            results.next()
        }));
        assert_eq!(calls, [false, true, true, false]);
    }

    #[test]
    fn persistent_timeout_and_bad_https_fail_closed() {
        for (code, limit) in [(Some(28), 5), (Some(60), 1), (Some(22), 1), (None, 1)] {
            let mut count = 0;
            assert!(!download(|_| {
                count += 1;
                code
            }));
            assert_eq!(count, limit);
        }
    }

    #[test]
    fn installer_and_website_use_the_shared_preflight() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(
            config["bundle"]["windows"]["webviewInstallMode"]["type"],
            "skip"
        );
        let hooks = include_str!("../installer-hooks.nsh");
        assert!(hooks.contains("!macro NSIS_HOOK_PREINSTALL"));
        assert!(hooks.contains("--webview2-install"));
        assert!(hooks.contains("SetErrorLevel 2"));
        assert!(!include_str!("../../website/dl.ps1").contains("MicrosoftEdgeWebview2Setup.exe"));
    }

    #[test]
    fn probe_is_safe_and_fast() {
        let start = std::time::Instant::now();
        let _ = installed();
        assert!(start.elapsed().as_secs() < 5);
    }
}
