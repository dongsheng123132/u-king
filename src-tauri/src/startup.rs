//! Windows 主窗口沿用原配置和 WebView2 数据目录，实际创建成功才进事件循环。

use std::{fs, io, path::Path};
use tauri::utils::config::WindowConfig;

/// 只关掉本次进程中 main 的自动构建。没有要求自动创建的窗口不能擅自打开。
pub(super) fn defer_main(windows: &mut [WindowConfig]) -> Option<WindowConfig> {
    let main = windows.iter_mut().find(|w| w.create && w.label == "main")?;
    let original = main.clone();
    main.create = false;
    Some(original)
}

pub(super) fn open_main(
    dir: Option<&Path>,
    mut build: impl FnMut() -> tauri::Result<()>,
    mut retry: impl FnMut(&tauri::Error) -> bool,
) -> bool {
    let mut attempt = || {
        if let Some(dir) = dir {
            match fs::metadata(dir) {
                Ok(meta) if meta.is_dir() => (),
                Ok(_) => return Err(io::Error::from(io::ErrorKind::AlreadyExists).into()),
                Err(e) if e.kind() == io::ErrorKind::NotFound => fs::create_dir_all(dir)?,
                Err(e) => return Err(e.into()),
            }
        }
        // 目录可见不代表 WebView2 能写入它。用真实建窗结果，不写探针或切换用户配置。
        build()
    };
    // 短暂拒绝访问只自动重试一次。后续必须由用户显式重试，避免循环启动。
    let mut retried = false;
    loop {
        match attempt() {
            Ok(()) => return true,
            Err(tauri::Error::Io(e)) if !retried && e.kind() == io::ErrorKind::PermissionDenied => {
                retried = true;
                std::thread::sleep(std::time::Duration::from_millis(150));
            }
            Err(e) if !retry(&e) => return false,
            Err(_) => (),
        }
    }
}

#[cfg(windows)]
pub(super) fn show_error(dir: Option<&Path>, err: &tauri::Error, can_retry: bool) -> bool {
    // 此时没有 WebView，也没有运行中的 Tauri 事件循环。
    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(
            hwnd: *mut core::ffi::c_void,
            text: *const u16,
            caption: *const u16,
            utype: u32,
        ) -> i32;
    }
    const MB_RETRYCANCEL: u32 = 5;
    const MB_ICONERROR: u32 = 0x10;
    const IDRETRY: i32 = 4;
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<_>>();
    let title = wide("U-King");
    let location = dir.map(|p| format!("\n{}", p.display())).unwrap_or_default();
    let text = wide(&format!(
        "无法启动界面。请检查 WebView2、文件夹权限和磁盘空间，修复后重试。请勿删除原数据。\n\
         Cannot open the app. Check WebView2, folder permissions and free disk space, then retry. Keep existing data.\n{location}\n{err}"
    ));
    // SAFETY: 两个以 NUL 结尾的缓冲区在同步调用期间保持有效。
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            title.as_ptr(),
            MB_ICONERROR | if can_retry { MB_RETRYCANCEL } else { 0 },
        ) == IDRETRY
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defers_only_auto_created_main_and_preserves_window_options() {
        let mut windows = [WindowConfig::default(), WindowConfig::default()];
        windows[0].label = "demo".into();
        windows[1].visible = false;
        windows[1].additional_browser_args = Some("--demo".into());
        let main = defer_main(&mut windows).unwrap();
        assert!(main.create && !main.visible);
        assert_eq!(main.additional_browser_args.as_deref(), Some("--demo"));
        assert!(windows[0].create && !windows[1].create);
        assert!(defer_main(&mut windows).is_none());
    }

    #[test]
    fn transient_denial_recovers_without_prompt() {
        let mut attempts = 0;
        assert!(open_main(
            Some(&std::env::temp_dir()),
            || {
                attempts += 1;
                if attempts == 1 {
                    Err(io::Error::from(io::ErrorKind::PermissionDenied).into())
                } else {
                    Ok(())
                }
            },
            |_| panic!("unexpected prompt"),
        ));
        assert_eq!(attempts, 2);
    }

    #[test]
    fn persistent_denial_stops_on_cancel_after_one_manual_retry() {
        let (mut attempts, mut prompts) = (0, 0);
        assert!(!open_main(
            None,
            || {
                attempts += 1;
                assert!(attempts <= 3);
                Err(io::Error::from(io::ErrorKind::PermissionDenied).into())
            },
            |e| {
                assert!(matches!(e, tauri::Error::Io(err) if err.kind() == io::ErrorKind::PermissionDenied));
                prompts += 1;
                prompts == 1
            },
        ));
        assert_eq!((attempts, prompts), (3, 2));
    }

    #[test]
    fn non_io_build_failure_does_not_automatically_retry_or_claim_success() {
        let mut attempts = 0;
        assert!(!open_main(None, || {
            attempts += 1;
            Err(tauri::Error::InvalidWindowHandle)
        }, |_| false));
        assert_eq!(attempts, 1);
    }

    #[test]
    fn creates_missing_directory_and_preserves_existing_data_or_blocking_file() {
        let root = std::env::temp_dir().join(format!("uking-webview-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let dir = root.join("demo");
        assert!(open_main(Some(&dir), || Ok(()), |_| false));
        let file = dir.join("settings");
        fs::write(&file, "demo").unwrap();
        assert!(open_main(Some(&dir), || Ok(()), |_| false));
        assert!(!open_main(Some(&file), || panic!("blocked path"), |e| {
            assert!(matches!(e, tauri::Error::Io(err) if err.kind() == io::ErrorKind::AlreadyExists));
            false
        }));
        assert_eq!(fs::read_to_string(&file).unwrap(), "demo");
        fs::remove_file(file).unwrap();
        fs::remove_dir(dir).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
