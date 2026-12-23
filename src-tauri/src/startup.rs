//! Windows 主窗口的 WebView2 数据目录。与 Tauri 共用原路径，避免切换到空白用户配置。

use std::{fs, io, path::Path};

pub(super) fn prepare_webview_dir(dir: &Path, retry: impl FnMut(&io::Error) -> bool) -> bool {
    prepare(
        || match fs::metadata(dir) {
            Ok(meta) if meta.is_dir() => Ok(()),
            Ok(_) => Err(io::ErrorKind::AlreadyExists.into()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => fs::create_dir_all(dir),
            Err(e) => Err(e),
        },
        retry,
    )
}

fn prepare(
    mut ensure: impl FnMut() -> io::Result<()>,
    mut retry: impl FnMut(&io::Error) -> bool,
) -> bool {
    // 短暂拒绝访问只自动重试一次。后续必须由用户显式重试，避免循环启动。
    let mut retried = false;
    loop {
        match ensure() {
            Ok(()) => return true,
            Err(e) if !retried && e.kind() == io::ErrorKind::PermissionDenied => {
                retried = true;
                std::thread::sleep(std::time::Duration::from_millis(150));
            }
            Err(e) if !retry(&e) => return false,
            Err(_) => (),
        }
    }
}

#[cfg(windows)]
pub(super) fn ask_retry(dir: &Path, err: &io::Error) -> bool {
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
    let title = wide("U-King · WebView2");
    let text = wide(&format!(
        "无法打开界面数据目录。请检查当前账户的文件夹权限和磁盘空间，修复后重试。请勿删除原数据。\n\
         Cannot open the app data folder. Check folder permissions and free disk space, then retry. Keep the existing data.\n\n{}\n{err}",
        dir.display()
    ));
    // SAFETY: 两个以 NUL 结尾的缓冲区在同步调用期间保持有效。
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            title.as_ptr(),
            MB_RETRYCANCEL | MB_ICONERROR,
        ) == IDRETRY
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transient_denial_recovers_without_prompt() {
        let mut attempts = 0;
        assert!(prepare(
            || {
                attempts += 1;
                if attempts == 1 {
                    Err(io::ErrorKind::PermissionDenied.into())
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
        assert!(!prepare(
            || {
                attempts += 1;
                assert!(attempts <= 3);
                Err(io::ErrorKind::PermissionDenied.into())
            },
            |e| {
                assert_eq!(e.kind(), io::ErrorKind::PermissionDenied);
                prompts += 1;
                prompts == 1
            },
        ));
        assert_eq!((attempts, prompts), (3, 2));
    }

    #[test]
    fn creates_missing_directory_and_preserves_existing_data_or_blocking_file() {
        let root = std::env::temp_dir().join(format!("uking-webview-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let dir = root.join("demo");
        assert!(prepare_webview_dir(&dir, |_| false));
        let file = dir.join("settings");
        fs::write(&file, "demo").unwrap();
        assert!(prepare_webview_dir(&dir, |_| false));
        assert!(!prepare_webview_dir(&file, |e| {
            assert_eq!(e.kind(), io::ErrorKind::AlreadyExists);
            false
        }));
        assert_eq!(fs::read_to_string(&file).unwrap(), "demo");
        fs::remove_file(file).unwrap();
        fs::remove_dir(dir).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
