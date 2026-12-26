use std::{
    fs::{self, File, OpenOptions, TryLockError},
    io,
    path::{Path, PathBuf},
    time::Duration,
};

// Keep the lock file in place. Closing the handle releases the OS lock, even after a crash.
pub(super) fn acquire(runtime: &Path) -> Result<File, String> {
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(runtime.join(".node-install.lock"))
        .map_err(|e| format!("无法创建 Node 安装锁，请检查运行目录的写入权限：{e}"))?;
    match lock.try_lock() {
        Ok(()) => Ok(lock),
        Err(TryLockError::WouldBlock) => {
            Err("另一个任务正在安装便携 Node，请等待安装完成后重试。".into())
        }
        Err(TryLockError::Error(e)) => Err(format!("无法锁定 Node 安装目录：{e}")),
    }
}

pub(super) fn probe_error(program: &str, code: i32, output: &str) -> String {
    let output = output.trim();
    let reason = if output.is_empty() {
        "没有错误输出，请检查系统防护记录".into()
    } else {
        super::tail(output, 200)
    };
    format!("{program} 自检失败（退出码 {code}）：{reason}")
}

pub(super) fn probe_after_extract(
    mut probe: impl FnMut() -> Result<(), String>,
    wait: impl FnOnce(),
) -> Result<(), String> {
    probe().or_else(|_| {
        wait();
        probe()
    })
}

type Log<'a> = dyn Fn(&str, &str) + Send + Sync + 'a;

// 清单和运行时只走系统 curl。禁用用户 curlrc，重定向也必须是 HTTPS。
// 通用 API 的 .NET 文本兜底不会写 -o 指定的二进制文件，不能在这里当下载成功。
fn https_command(
    url: &str,
    out: Option<&Path>,
    timeout: &str,
) -> Result<std::process::Command, String> {
    if !url.starts_with("https://") {
        return Err("安装源必须使用 HTTPS".into());
    }
    let mut cmd = super::base_command("curl");
    cmd.args([
        "-q",
        "--proto",
        "=https",
        "--proto-redir",
        "=https",
        "-gfsSL",
        "--connect-timeout",
        "15",
        "-m",
        timeout,
    ]);
    if let Some(path) = out {
        // 只给 curl ASCII 文件名，中文用户目录由系统作为工作目录传递。
        cmd.current_dir(path.parent().ok_or("缺少 Node 下载目录")?)
            .arg("-o")
            .arg(path.file_name().ok_or("缺少 Node 文件名")?);
    }
    cmd.arg("--").arg(url);
    Ok(cmd)
}

pub(super) fn https_get(url: &str, out: Option<&Path>, timeout: &str) -> Result<String, String> {
    let mut cmd = https_command(url, out, timeout)?;
    super::with_path(&mut cmd, None);
    let (code, message) = super::capture(cmd, "系统 curl")?;
    curl_result(code, message)
}

fn curl_result(code: i32, message: String) -> Result<String, String> {
    if code == 0 {
        return Ok(message);
    }
    let hint = if code == 35 && message.to_ascii_lowercase().contains("0x80092013") {
        "无法访问证书吊销服务，请检查网络和系统时间。"
    } else {
        ""
    };
    Err(format!(
        "curl 退出码 {code}：{hint}{}",
        super::tail(&message, 300)
    ))
}

fn sources(skill: &super::Skill, url: &str, dir: &str, sha: &str) -> Result<Vec<String>, String> {
    if sha.trim().len() != 64 || !sha.trim().bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("安装清单缺少有效的 Node SHA-256，已停止下载，请更新清单。".into());
    }
    let version = &skill.node.version;
    if !version.starts_with('v')
        || !valid_version(&version[1..])
        || !dir.starts_with(&format!("node-{version}-"))
        || !dir
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
        || dir.ends_with('.')
        || !url.starts_with("https://")
    {
        return Err("安装清单中的 Node 版本、目录或 HTTPS 地址无效".into());
    }
    // 备用地址跟随清单中的目标包，不能把 Windows 包拼成 macOS 的压缩格式。
    let extension = if dir.starts_with(&format!("node-{version}-win-")) {
        "zip"
    } else {
        "tar.gz"
    };
    let package = format!("{dir}.{extension}");
    let mut urls = vec![url.to_owned()];
    let mut add = |candidate: String| {
        if !urls.contains(&candidate) {
            urls.push(candidate);
        }
    };
    // 通用备份目录未必已同步新版 Node，先尝试有版本目录的国内镜像。
    add(format!(
        "https://mirrors.aliyun.com/nodejs-release/{version}/{package}"
    ));
    if let Some(base) = skill
        .mirror_fallback
        .as_ref()
        .filter(|s| s.starts_with("https://"))
    {
        add(format!("{}/{package}", base.trim_end_matches('/')));
    }
    add(format!("https://nodejs.org/dist/{version}/{package}"));
    Ok(urls)
}

fn download(
    sources: &[String],
    path: &Path,
    attempt: u32,
    verify: impl Fn(&str) -> Result<(), String>,
    fetch: impl Fn(&str, &Path) -> Result<String, String>,
    log: &Log<'_>,
) -> Result<(), String> {
    let mut errors = Vec::new();
    let dest = path.to_str().ok_or("Node 下载路径无效")?;
    for (index, url) in sources.iter().enumerate() {
        if index > 0 {
            // 禁止新源复用上一个源的错误页或残包。
            if let Err(e) = fs::remove_file(path) {
                if e.kind() != io::ErrorKind::NotFound {
                    return Err(format!("清理 Node 残包失败：{e}"));
                }
            }
        }
        let url = super::with_cache_bust(url, attempt);
        let result = fetch(&url, path).and_then(|_| {
            if !path.is_file() {
                return Err("下载结束但找不到 Node 安装包，请检查目录权限和系统防护记录".into());
            }
            verify(dest)
        });
        match result {
            Ok(()) => return Ok(()),
            Err(e) => {
                let error = format!("Node 下载源 {} 失败：{e}", index + 1);
                log("out", &error);
                errors.push(error);
            }
        }
    }
    Err(errors.join("；"))
}

fn valid_version(value: &str) -> bool {
    value.split('.').count() == 3
        && value
            .split('.')
            .all(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
}

fn bin_dir(root: &Path) -> PathBuf {
    if cfg!(windows) {
        root.to_owned()
    } else {
        root.join("bin")
    }
}

// 绝对路径运行这份 Node 和它自带的 npm，不能从系统 PATH 借用另一套来通过自检。
pub(super) fn probe(root: &Path) -> Result<String, String> {
    let bin = bin_dir(root);
    let node = bin.join(if cfg!(windows) { "node.exe" } else { "node" });
    let npm = root.join(if cfg!(windows) {
        "node_modules/npm/bin/npm-cli.js"
    } else {
        "lib/node_modules/npm/bin/npm-cli.js"
    });
    let shim = bin.join(if cfg!(windows) { "npm.cmd" } else { "npm" });
    for file in [&node, &npm, &shim] {
        if !fs::metadata(file).is_ok_and(|meta| meta.is_file() && meta.len() > 0) {
            return Err(format!(
                "便携 Node 文件缺失、为空或无法访问：{}，请检查解压和系统防护记录",
                file.display()
            ));
        }
    }
    let mut version = String::new();
    for name in ["node", "npm"] {
        let mut cmd = super::base_command(node.to_str().ok_or("Node 路径无效")?);
        cmd.current_dir(root)
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH");
        if name == "npm" {
            cmd.arg(&npm);
        }
        cmd.arg("--version");
        let output = super::output_with_timeout(cmd, 20)
            .ok_or_else(|| format!("便携 {name} 无法启动或自检超时，请检查系统防护记录"))?;
        let stdout = super::decode_console_by_line(&output.stdout);
        if !output.status.success() {
            let message = stdout + &super::decode_console_by_line(&output.stderr);
            return Err(probe_error(
                name,
                output.status.code().unwrap_or(-1),
                &message,
            ));
        }
        let value = stdout.trim();
        if !valid_version(value.trim_start_matches('v')) {
            return Err(format!("便携 {name} 自检未返回有效版本号"));
        }
        if name == "node" {
            version = value.to_owned();
        }
    }
    Ok(version)
}

pub(super) fn install(
    runtime: &Path,
    skill: &super::Skill,
    log: &Log<'_>,
) -> Result<PathBuf, String> {
    let (url, dir, sha) = skill.node.for_platform()?;
    let urls = sources(skill, url, dir, sha)?;
    let target = runtime.join("node");
    let verify = |root: &Path| {
        probe_after_extract(
            || {
                let actual = probe(root)?;
                if actual != skill.node.version {
                    return Err(format!(
                        "便携 Node 版本不符，期望 {}，实得 {actual}",
                        skill.node.version
                    ));
                }
                Ok(())
            },
            || {
                log("out", "便携 Node 首次自检未过，稍后在原目录复查…");
                std::thread::sleep(Duration::from_millis(900));
            },
        )
    };
    let mut last = String::new();
    for attempt in 0..3 {
        let mut stage = Stage::new(runtime)?;
        let pkg = stage.root.join(if cfg!(windows) {
            "node.zip"
        } else {
            "node.tar.gz"
        });
        let candidate = stage.root.join(dir);
        log(
            "out",
            &format!("正在下载并校验便携 Node（第 {}/3 轮）…", attempt + 1),
        );
        let prepare = || {
            download(
                &urls,
                &pkg,
                attempt,
                |path| super::verify_download(path, sha, 5_000_000),
                |url, out| https_get(url, Some(out), "180"),
                log,
            )?;
            log("out", "Node 下载校验通过，正在独立目录解压并自检…");
            super::extract_archive(pkg.to_str().ok_or("Node 下载路径无效")?, &stage.root).map_err(
                |e| {
                    if pkg.is_file() {
                        e
                    } else {
                        format!("已校验的 Node 安装包消失或无法访问，请检查系统防护记录：{e}")
                    }
                },
            )?;
            let _ = fs::remove_file(&pkg);
            verify(&candidate)
        };
        if let Err(e) = prepare() {
            log("out", &e);
            last = e;
            continue;
        }
        // 只有下载/解压/暂存自检值得重下。切换阶段的错误直接返回，不能覆盖回滚现场。
        let bin = bin_dir(&target);
        stage.activate(
            &candidate,
            &target,
            || verify(&target).and_then(|_| super::add_user_path(&bin)),
            log,
        )?;
        return Ok(bin);
    }
    Err(format!(
        "便携 Node 安装未完成（已尝试 3 轮）。最后一次失败原因：{last}"
    ))
}

/// 同一卷上的独占暂存目录。只清理自己创建且未接收旧环境的目录。
struct Stage {
    root: PathBuf,
    keep: bool,
}

impl Drop for Stage {
    fn drop(&mut self) {
        if !self.keep {
            let _ = fs::remove_dir_all(&self.root);
        }
    }
}

fn ordinary_dir(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // 目录联接也是重解析点，不能沿它进入并移动外部目录中的工具。
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    meta.is_dir() && !meta.is_symlink()
}

fn rename(from: &Path, to: &Path) -> io::Result<()> {
    for delay in [0, 300, 600, 900, 1500, 2500] {
        if delay > 0 {
            std::thread::sleep(Duration::from_millis(delay));
        }
        match fs::symlink_metadata(to) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
            Ok(_) => return Err(io::ErrorKind::AlreadyExists.into()),
        }
        match fs::rename(from, to) {
            Err(e)
                if delay < 2500
                    && (e.kind() == io::ErrorKind::PermissionDenied
                        || matches!(e.raw_os_error(), Some(32 | 33))) =>
            {
                continue
            }
            result => return result,
        }
    }
    Err(io::ErrorKind::PermissionDenied.into())
}

impl Stage {
    fn new(runtime: &Path) -> Result<Self, String> {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let root = runtime.join(format!(".node-{}-{stamp:x}", std::process::id()));
        fs::create_dir(&root).map_err(|e| format!("创建 Node 暂存目录失败：{e}"))?;
        Ok(Self { root, keep: false })
    }

    fn activate(
        &mut self,
        candidate: &Path,
        target: &Path,
        finish: impl FnOnce() -> Result<(), String>,
        log: &Log<'_>,
    ) -> Result<(), String> {
        if !fs::symlink_metadata(candidate).is_ok_and(|meta| ordinary_dir(&meta)) {
            return Err("Node 解压目录缺失或不是普通目录，已停止替换。".into());
        }
        let previous = self.root.join("previous");
        let has_old = match fs::symlink_metadata(target) {
            Ok(meta) if ordinary_dir(&meta) => true,
            Ok(_) => return Err("原 Node 路径不是普通目录，已停止替换。".into()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => false,
            Err(e) => return Err(format!("无法检查原 Node 目录：{e}")),
        };
        if has_old {
            rename(target, &previous)
                .map_err(|e| format!("无法备份原 Node 目录，请关闭占用它的程序后重试：{e}"))?;
            self.keep = true;
        }
        let mut activated = false;
        let mut moved = Vec::new();
        let result = (|| {
            rename(candidate, target).map_err(|e| format!("切换便携 Node 失败：{e}"))?;
            activated = true;
            if has_old && target.join("node_modules").is_dir() {
                carry_tools(&previous, target, &mut moved)
                    .map_err(|e| format!("保留原 npm 全局工具失败：{e}"))?;
            }
            finish()
        })();
        if let Err(error) = result {
            let rollback = (|| -> io::Result<()> {
                for rel in moved.iter().rev() {
                    rename(&target.join(rel), &previous.join(rel))?;
                }
                if activated && target.try_exists()? {
                    rename(target, candidate)?;
                }
                if has_old {
                    rename(&previous, target)?;
                }
                Ok(())
            })();
            if let Err(e) = rollback {
                self.keep = true;
                return Err(format!("{error}。自动回滚失败（{e}），请关闭占用程序，检查运行目录及保留的暂存目录：{}", self.root.display()));
            }
            self.keep = false;
            return Err(format!("{error}。已回滚本次切换。"));
        }
        if has_old {
            log(
                "out",
                &format!("原 Node 运行时保留在 {}", previous.display()),
            );
        }
        Ok(())
    }
}

// Windows 的 npm --prefix 指向 node 本身。仅迁移不与新版冲突的工具及其启动器，
// 不遍历包内链接。每次成功改名都登记，后续失败时按反序还原。
fn carry_tools(old: &Path, new: &Path, moved: &mut Vec<PathBuf>) -> io::Result<()> {
    for prefix in ["node_modules", ""] {
        let dir = old.join(prefix);
        match fs::symlink_metadata(&dir) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e),
            Ok(meta) if !ordinary_dir(&meta) => return Err(io::ErrorKind::InvalidInput.into()),
            _ => {}
        }
        if !ordinary_dir(&fs::symlink_metadata(new.join(prefix))?) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            let name = entry.file_name();
            let rel = Path::new(prefix).join(&name);
            // 新运行时缺失的核心文件也不能从旧目录补齐，自检必须能看见缺失。
            if matches!(
                rel.file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase()
                    .as_str(),
                "node" | "npm" | "npx" | "corepack"
            ) {
                continue;
            }
            if prefix.is_empty() {
                let ext = rel
                    .extension()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                if !matches!(ext.as_str(), "" | "cmd" | "ps1" | "exe")
                    || !entry.file_type()?.is_file()
                {
                    continue;
                }
            }
            let dest = new.join(&rel);
            if dest.try_exists()? {
                continue;
            }
            rename(&entry.path(), &dest)?;
            moved.push(rel);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strict_curl_uses_ascii_filename_and_preserves_certificate_errors() {
        let path = Path::new("demo 用户's目录/node.zip");
        assert!(https_command("http://example.com", None, "6").is_err());
        for output in [None, Some(path)] {
            let cmd = https_command("https://example.com", output, "6").unwrap();
            let args: Vec<_> = cmd.get_args().map(|s| s.to_str().unwrap()).collect();
            assert_eq!(args[0], "-q");
            assert!(args.windows(2).any(|w| w == ["--proto", "=https"]));
            assert!(args.windows(2).any(|w| w == ["--proto-redir", "=https"]));
            assert!(!args
                .iter()
                .any(|s| s.contains("revoke") || s.contains("insecure") || *s == "-k"));
            if output.is_some() {
                assert_eq!(cmd.get_current_dir(), path.parent());
                assert!(args.windows(2).any(|w| w == ["-o", "node.zip"]));
            }
        }
        let err = curl_result(35, "schannel 0X80092013".into()).unwrap_err();
        assert!(err.contains("吊销") && err.contains("35") && err.contains("0X80092013"));
        assert!(!curl_result(35, "TLS".into()).unwrap_err().contains("吊销"));
    }

    #[test]
    fn manifest_requires_digest_and_safe_directory_for_all_sources() {
        let skill = super::super::parse_embedded_skill(super::super::EMBEDDED_SKILL).unwrap();
        let node = &skill.node;
        let urls = sources(&skill, &node.url, &node.dir_name, &node.sha256).unwrap();
        assert!(urls.len() >= 2 && urls.last().unwrap().starts_with("https://nodejs.org/dist/"));
        for sha in ["", "bad", &"g".repeat(64)] {
            assert!(sources(&skill, &node.url, &node.dir_name, sha).is_err());
        }
        for dir in [
            "node",
            "..",
            &format!("{}\\..", node.dir_name),
            &format!("{}/..", node.dir_name),
        ] {
            assert!(sources(&skill, &node.url, dir, &node.sha256).is_err());
        }
    }

    #[test]
    fn versioned_mirror_matches_all_three_embedded_packages() {
        let skill = super::super::parse_embedded_skill(super::super::EMBEDDED_SKILL).unwrap();
        let n = &skill.node;
        for (url, dir, sha) in [
            (&n.url, &n.dir_name, &n.sha256),
            (&n.url_mac_arm64, &n.dir_name_mac_arm64, &n.sha256_mac_arm64),
            (&n.url_mac_x64, &n.dir_name_mac_x64, &n.sha256_mac_x64),
        ] {
            let package = url.rsplit('/').next().unwrap();
            let mirror = format!(
                "https://mirrors.aliyun.com/nodejs-release/{}/{package}",
                n.version
            );
            let official = format!("https://nodejs.org/dist/{}/{package}", n.version);
            let urls = sources(&skill, url, dir, sha).unwrap();
            assert_eq!(&urls[0], url);
            assert_eq!(urls[1], mirror);
            assert_eq!(urls.last(), Some(&official));
            let repeated = sources(&skill, &mirror, dir, sha).unwrap();
            assert_eq!(repeated.iter().filter(|s| *s == &mirror).count(), 1);
        }
    }

    #[test]
    fn missing_or_bad_download_never_passes_or_leaks_into_another_source() {
        let sandbox = Stage::new(&std::env::temp_dir()).unwrap();
        let file = sandbox.root.join("node.zip");
        let sha = super::super::sha256_hex_bytes(b"demo");
        let verify = |s: &str| super::super::verify_download(s, &sha, 4);
        let urls = ["bad".to_owned(), "missing".to_owned(), "good".to_owned()];
        let fetch = |url: &str, path: &Path| {
            assert!(!path.exists());
            match url {
                "bad?ukcb=1" => fs::write(path, b"oops").unwrap(),
                "missing?ukcb=1" => (),
                "good?ukcb=1" => fs::write(path, b"demo").unwrap(),
                _ => panic!("unexpected URL"),
            }
            Ok(String::new())
        };
        let err = download(&urls[..2], &file, 1, verify, fetch, &|_, _| {}).unwrap_err();
        assert!(err.contains("SHA-256") && err.contains("找不到 Node 安装包"));
        download(&urls, &file, 1, verify, fetch, &|_, _| {}).unwrap();
        assert_eq!(fs::read(file).unwrap(), b"demo");
    }

    fn simulate_upgrade(
        finish: impl FnOnce(&Path, &Path) -> Result<(), String>,
        check: impl FnOnce(&Path, &Path, Result<(), String>),
    ) {
        let sandbox = Stage::new(&std::env::temp_dir()).unwrap();
        let mut stage = Stage::new(&sandbox.root).unwrap();
        let candidate = stage.root.join("new");
        let target = sandbox.root.join("node");
        for (dir, version) in [(&target, "old"), (&candidate, "new")] {
            fs::create_dir_all(dir.join("node_modules/npm")).unwrap();
            fs::write(dir.join("node.exe"), version).unwrap();
            fs::write(dir.join("node_modules/npm/bin"), version).unwrap();
        }
        fs::create_dir_all(target.join("node_modules/@demo/tool")).unwrap();
        fs::write(target.join("demo.cmd"), "shim").unwrap();
        let root = stage.root.clone();
        let result = stage.activate(
            &candidate,
            &target,
            || {
                assert!(target.join("node_modules/@demo/tool").is_dir());
                assert_eq!(fs::read(target.join("demo.cmd")).unwrap(), b"shim");
                assert_eq!(
                    fs::read(target.join("node_modules/npm/bin")).unwrap(),
                    b"new"
                );
                finish(&target, &candidate)
            },
            &|_, _| {},
        );
        drop(stage);
        check(&target, &root, result);
    }

    #[test]
    fn success_keeps_tools_active_and_previous_runtime_safe() {
        simulate_upgrade(
            |_, _| Ok(()),
            |target, root, result| {
                result.unwrap();
                assert_eq!(fs::read(target.join("node.exe")).unwrap(), b"new");
                assert_eq!(fs::read(root.join("previous/node.exe")).unwrap(), b"old");
                assert!(target.join("node_modules/@demo/tool").is_dir());
            },
        );
    }

    #[test]
    fn failed_final_probe_or_path_write_restores_previous_runtime_and_tools() {
        simulate_upgrade(
            |_, _| Err("demo failure".into()),
            |target, root, result| {
                assert!(result.unwrap_err().contains("已回滚"));
                assert_eq!(fs::read(target.join("node.exe")).unwrap(), b"old");
                assert_eq!(
                    fs::read(target.join("node_modules/npm/bin")).unwrap(),
                    b"old"
                );
                assert_eq!(fs::read(target.join("demo.cmd")).unwrap(), b"shim");
                assert!(target.join("node_modules/@demo/tool").is_dir());
                assert!(!root.exists());
            },
        );
    }

    #[test]
    fn rollback_obstruction_keeps_both_directories_and_reports_recovery_path() {
        simulate_upgrade(
            |_, candidate| {
                fs::create_dir(candidate).unwrap();
                Err("demo failure".into())
            },
            |target, root, result| {
                let err = result.unwrap_err();
                assert!(err.contains("自动回滚失败") && err.contains(root.to_str().unwrap()));
                assert_eq!(fs::read(root.join("previous/node.exe")).unwrap(), b"old");
                assert_eq!(fs::read(target.join("node.exe")).unwrap(), b"new");
                assert!(root.join("previous/node_modules/@demo/tool").is_dir());
            },
        );
    }

    #[test]
    fn failed_first_install_leaves_no_broken_runtime() {
        let sandbox = Stage::new(&std::env::temp_dir()).unwrap();
        let mut stage = Stage::new(&sandbox.root).unwrap();
        let root = stage.root.clone();
        let candidate = root.join("new");
        let target = sandbox.root.join("node");
        fs::create_dir(&candidate).unwrap();
        let err = stage
            .activate(&candidate, &target, || Err("demo".into()), &|_, _| {})
            .unwrap_err();
        drop(stage);
        assert!(err.contains("已回滚"));
        assert!(!target.exists() && !root.exists());
    }

    #[cfg(unix)]
    #[test]
    fn linked_package_directory_never_moves_external_tools() {
        let sandbox = Stage::new(&std::env::temp_dir()).unwrap();
        let mut stage = Stage::new(&sandbox.root).unwrap();
        let candidate = stage.root.join("new");
        let target = sandbox.root.join("node");
        let external = sandbox.root.join("demo");
        fs::create_dir_all(candidate.join("node_modules")).unwrap();
        fs::create_dir_all(external.join("tool")).unwrap();
        fs::create_dir(&target).unwrap();
        std::os::unix::fs::symlink(&external, target.join("node_modules")).unwrap();
        let err = stage
            .activate(
                &candidate,
                &target,
                || panic!("must reject link"),
                &|_, _| {},
            )
            .unwrap_err();
        assert!(err.contains("已回滚"));
        assert!(external.join("tool").is_dir() && target.join("node_modules").is_symlink());
    }

    #[test]
    fn partial_install_cannot_borrow_npm_from_path() {
        let stage = Stage::new(&std::env::temp_dir()).unwrap();
        let bin = bin_dir(&stage.root);
        fs::create_dir_all(&bin).unwrap();
        fs::write(
            bin.join(if cfg!(windows) { "node.exe" } else { "node" }),
            "demo",
        )
        .unwrap();
        assert!(probe(&stage.root).unwrap_err().contains("npm-cli.js"));
    }

    #[test]
    fn concurrent_installer_cannot_replace_shared_node() {
        let dir = std::env::temp_dir().join(format!(
            "uking-test-node-lock-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&dir).unwrap();
        let first = acquire(&dir).unwrap();
        assert!(acquire(&dir).unwrap_err().contains("另一个任务"));
        drop(first);
        drop(acquire(&dir).unwrap());
        std::fs::remove_file(dir.join(".node-install.lock")).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn only_recheck_on_failure_and_keep_final_error() {
        probe_after_extract(|| Ok(()), || panic!("unexpected delay")).unwrap();
        let mut attempts = [Err("busy".into()), Ok(())].into_iter();
        probe_after_extract(|| attempts.next().unwrap(), || ()).unwrap();
        let mut attempts = [Err("busy".into()), Err("missing".into())].into_iter();
        assert_eq!(
            probe_after_extract(|| attempts.next().unwrap(), || ()).unwrap_err(),
            "missing"
        );
        assert!(probe_error("node", -42, "\n").contains("-42"));
        assert!(probe_error("npm", 1, "demo").ends_with("demo"));
    }
}
