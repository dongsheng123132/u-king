//! 同目录临时写入、原子替换和回读校验，供需保护的配置和生成文件复用。
use std::path::{Path, PathBuf};

pub(crate) fn atomic_write_with_mode(
    path: &Path,
    data: &[u8],
    owner_only: bool,
) -> Result<(), String> {
    let staged = StagedConfig::write(path, data, owner_only)?;
    staged.commit(path)?;
    verify_config_write(path, data)
}

pub(crate) fn verify_config_write(path: &Path, data: &[u8]) -> Result<(), String> {
    match std::fs::read(path) {
        Ok(back) if back == data => Ok(()),
        Ok(back) => Err(format!(
            "文件写完后回读对不上（写入 {} 字节、读回 {} 字节）：{}。\
             多为杀毒软件/同步盘在我们写完后又动了它，或另一个程序把自己的内存副本刷了回来 —— \
             请把该目录加入杀软信任区，并确认相关程序已退出后重试。",
            data.len(),
            back.len(),
            path.display()
        )),
        Err(e) => Err(format!("文件写完后读不回来：{}：{e}", path.display())),
    }
}

pub(crate) fn atomic_write_owner_only(path: &Path, data: &[u8]) -> Result<(), String> {
    atomic_write_with_mode(path, data, true)
}

/// 可先准备多个配置，再逐项 rename。凭据临时文件创建时即为 0600。
pub(crate) struct StagedConfig(pub(crate) PathBuf);

impl StagedConfig {
    pub(crate) fn write(path: &Path, data: &[u8], owner_only: bool) -> Result<Self, String> {
        use std::io::Write;
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT: AtomicU64 = AtomicU64::new(0);
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("创建目录失败: {e}"))?;
        }
        let fname = path.file_name().and_then(|f| f.to_str()).unwrap_or("cfg");
        let tmp = path.with_file_name(format!(
            ".{fname}.uking-tmp.{}.{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        if owner_only {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options
            .open(&tmp)
            .map_err(|e| format!("创建临时文件失败: {e}"))?;
        let staged = Self(tmp);
        #[cfg(unix)]
        if owner_only {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(std::fs::Permissions::from_mode(0o600))
                .map_err(|e| format!("设置凭据临时文件权限失败: {e}"))?;
        }
        file.write_all(data)
            .map_err(|e| format!("写临时文件失败: {e}"))?;
        if owner_only {
            file.sync_all()
                .map_err(|e| format!("同步凭据临时文件失败: {e}"))?;
        }
        Ok(staged)
    }

    pub(crate) fn commit(&self, path: &Path) -> Result<(), String> {
        std::fs::rename(&self.0, path).map_err(|e| format!("替换目标文件失败: {e}"))
    }
}

impl Drop for StagedConfig {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}
