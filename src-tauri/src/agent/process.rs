//! 对话命令的生命周期。只有正常结束才解除托管，宿主非正常退出也收回本轮进程组。
//! 用仍持有的句柄终止任务，不根据重启前记录的 PID 清理进程。
use std::{
    io,
    process::{Child, Command},
    sync::{Arc, Mutex},
};

#[derive(Clone)]
pub(super) struct Stop(Arc<Mutex<Option<platform::Group>>>);

impl Stop {
    pub(super) fn cancel(&self) {
        let group = self.0.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(group) = group {
            group.close(false);
        }
    }

    // 返回本轮是否已被中断。收尾后，迟到的停止请求不能再触碰进程组。
    pub(super) fn finish(&self, success: bool) -> bool {
        let group = self.0.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(group) = group {
            group.close(success);
            false
        } else {
            true
        }
    }
}

pub(super) fn spawn(cmd: &mut Command) -> io::Result<(Child, Stop)> {
    let (child, group) = platform::Group::spawn(cmd)?;
    Ok((child, Stop(Arc::new(Mutex::new(Some(group))))))
}

#[cfg(unix)]
mod platform {
    use super::*;
    use std::{io::Write, os::unix::process::CommandExt, process::Stdio};

    pub(super) struct Group(Child);
    impl Group {
        pub(super) fn spawn(cmd: &mut Command) -> io::Result<(Child, Self)> {
            // 组长先启动，宿主独占管道写端。被强退时内核关闭写端，组长收到 EOF
            // 只结束自己的组。脚本不插入路径、提示词或命令，不继承 shell 初始化配置。
            let leader = Command::new("/bin/sh")
                .env_clear()
                .args([
                    "-c",
                    r#"IFS= read -r state && [ "$state" = done ] && exit 0; kill -KILL 0"#,
                ])
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .process_group(0)
                .spawn()?;
            let group = Self(leader);
            match cmd.process_group(group.0.id() as i32).spawn() {
                Ok(child) => Ok((child, group)),
                Err(e) => {
                    group.close(true);
                    Err(e)
                }
            }
        }

        pub(super) fn close(mut self, success: bool) {
            if let Some(mut pipe) = self.0.stdin.take() {
                if success {
                    let _ = pipe.write_all(b"done\n");
                }
            }
            // 中断路径不能被组长阻塞。子进程由发起线程 wait，组长另行回收。
            let _ = std::thread::Builder::new().spawn(move || {
                let _ = self.0.wait();
            });
        }
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::os::windows::process::{ChildExt, CommandExt};
    use windows_sys::Win32::System::{
        JobObjects::*,
        Threading::{ResumeThread, CREATE_NO_WINDOW, CREATE_SUSPENDED},
    };

    pub(super) struct Group(OwnedHandle);
    impl Group {
        fn configure(&self, kill_on_close: bool) -> io::Result<()> {
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            if kill_on_close {
                limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            }
            // SAFETY: 有效作业句柄，结构和长度均与信息类一致，函数不持有指针。
            let ok = unsafe {
                SetInformationJobObject(
                    self.0.as_raw_handle(),
                    JobObjectExtendedLimitInformation,
                    std::ptr::from_ref(&limits).cast(),
                    std::mem::size_of_val(&limits) as u32,
                )
            };
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }

        pub(super) fn spawn(cmd: &mut Command) -> io::Result<(Child, Self)> {
            // SAFETY: 无名且不可继承，最后一个句柄随宿主退出关闭。
            let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            let group = Self(unsafe { OwnedHandle::from_raw_handle(handle) });
            group.configure(true)?;
            // 先挂起再加入作业，避免 CLI 在分配前就启动了不受托管的子进程。
            // 使用 Rust 1.100 的 ChildExt 持有主线程句柄，避免根据线程号重新查找。
            let mut child = cmd
                .creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED)
                .spawn()?;
            // SAFETY: 主线程与进程句柄均借自存活的 Child，仅在成功加入作业后恢复。
            if unsafe {
                AssignProcessToJobObject(group.0.as_raw_handle(), child.as_raw_handle()) == 0
                    || ResumeThread(child.main_thread_handle().as_raw_handle()) == u32::MAX
            } {
                let err = io::Error::last_os_error();
                let _ = child.kill();
                let _ = child.wait();
                return Err(err);
            }
            Ok((child, group))
        }

        pub(super) fn close(self, success: bool) {
            // 正常完成时保留用户明确让工具启动的后台服务。
            if success {
                let _ = self.configure(false);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        path::Path,
        process::Stdio,
        thread::sleep,
        time::{Duration, Instant},
    };

    fn fixture(root: &Path, role: &str) -> Command {
        let mut cmd = Command::new(std::env::current_exe().unwrap());
        cmd.args([
            "--exact",
            "agent::process::tests::host_exit_and_stop",
            "--nocapture",
        ])
        .env("UKING_TEST_PROCESS_ROLE", role)
        .env("UKING_TEST_HOME", root)
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::null());
        cmd
    }
    fn until(mut ready: impl FnMut() -> bool) {
        let start = Instant::now();
        while !ready() {
            assert!(
                start.elapsed() < Duration::from_secs(8),
                "测试进程未按时响应"
            );
            sleep(Duration::from_millis(20));
        }
    }

    // 同一份测试程序分别扮演宿主、命令和命令派生的写入者。仅宿主持有托管句柄。
    #[test]
    // service 模式故意让 writer 活到 release，Job Object 会负责回收它，不能提前 wait。
    #[allow(clippy::zombie_processes)]
    fn host_exit_and_stop() {
        if let Ok(role) = std::env::var("UKING_TEST_PROCESS_ROLE") {
            let root = std::path::PathBuf::from(std::env::var_os("UKING_TEST_HOME").unwrap());
            let sandbox = root.parent().unwrap();
            assert_eq!(sandbox.parent(), Some(std::env::temp_dir().as_path()));
            let run = sandbox.file_name().unwrap().to_str().unwrap()
                .strip_prefix("uking-test-process-").unwrap();
            let (pid, sequence) = run.split_once('-').unwrap();
            assert!(pid.parse::<u32>().is_ok() && sequence.parse::<u64>().is_ok());
            assert!(matches!(root.file_name().unwrap().to_str(),
                Some("host" | "stop" | "stall" | "success")));
            match role.as_str() {
                "host" => {
                    let (mut child, _stop) = spawn(&mut fixture(&root, "command")).unwrap();
                    child.wait().unwrap();
                }
                "command" | "service" => {
                    let mut writer = fixture(&root, "writer").spawn().unwrap();
                    if role == "command" {
                        writer.wait().unwrap();
                        fs::write(root.join("command-late"), b"unexpected").unwrap();
                    }
                }
                "writer" => {
                    fs::write(root.join("ready"), b"once").unwrap();
                    until(|| root.join("release").is_file());
                    fs::write(root.join("writer-late"), b"done").unwrap();
                }
                _ => panic!("unexpected test role"),
            }
            return;
        }
        let sb = crate::testsandbox::enter("process", &[]);
        for mode in ["host", "stop", "stall", "success"] {
            let dir = sb.root().join(mode);
            fs::create_dir(&dir).unwrap();
            if mode == "host" {
                let mut host = fixture(&dir, "host").spawn().unwrap();
                until(|| dir.join("ready").is_file());
                host.kill().unwrap();
                assert!(!host.wait().unwrap().success());
            } else {
                let ok = mode == "success";
                let (mut child, stop) =
                    spawn(&mut fixture(&dir, if ok { "service" } else { "command" })).unwrap();
                until(|| dir.join("ready").is_file());
                let wd = if mode == "stall" {
                    Some(super::super::Watchdog::spawn(
                        stop.clone(),
                        Duration::from_millis(100),
                    ))
                } else {
                    if !ok {
                        stop.cancel();
                    }
                    None
                };
                until(|| child.try_wait().unwrap().is_some());
                let status = child.wait().unwrap();
                // Windows Job Object 终止子进程时，退出码可能仍然报告为 0。
                // 该测试在下面用 writer-late / command-late 的副作用确认确实已收走，
                // 因此只在 Unix 保留「被停止必须非 0」这一退出码断言。
                if ok || !cfg!(windows) {
                    assert_eq!(status.success(), ok, "{mode}: 子进程状态 {status:?}");
                }
                assert_eq!(stop.finish(ok), !ok);
                if let Some(wd) = wd {
                    assert!(wd.stalled());
                    wd.finish();
                }
                stop.cancel(); // 迟到的停止不能影响已正常启动的服务
            }
            sleep(Duration::from_millis(150));
            fs::write(dir.join("release"), b"go").unwrap();
            if mode == "success" {
                until(|| dir.join("writer-late").is_file());
            } else {
                sleep(Duration::from_millis(220));
                assert!(!dir.join("writer-late").exists(), "{mode} 后孙进程仍然写入");
                assert!(!dir.join("command-late").exists(), "{mode} 后命令仍然写入");
            }
        }
    }
}
