//! Directory handles used for writes that must stay within a selected directory.

#[cfg(any(target_os = "macos", target_os = "linux"))]
mod platform {
    use std::ffi::{c_int, CString, OsStr};
    use std::fs::{File, OpenOptions};
    use std::io::{self, Write};
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::OpenOptionsExt;
    use std::path::{Component, Path};

    #[cfg(target_os = "macos")]
    const FLAGS: OpenFlags = OpenFlags {
        directory: 0x100000,
        nofollow: 0x100,
        cloexec: 0x1000000,
        nonblock: 0x4,
        create: 0x200,
        exclusive: 0x800,
    };
    #[cfg(target_os = "linux")]
    const FLAGS: OpenFlags = OpenFlags {
        directory: if cfg!(any(target_arch = "arm", target_arch = "aarch64")) {
            0x4000
        } else {
            0x10000
        },
        nofollow: if cfg!(any(target_arch = "arm", target_arch = "aarch64")) {
            0x8000
        } else {
            0x20000
        },
        cloexec: 0x80000,
        nonblock: 0x800,
        create: 0x40,
        exclusive: 0x80,
    };

    struct OpenFlags {
        directory: c_int,
        nofollow: c_int,
        cloexec: c_int,
        nonblock: c_int,
        create: c_int,
        exclusive: c_int,
    }

    #[cfg(target_os = "macos")]
    type Mode = u16;
    #[cfg(target_os = "linux")]
    type Mode = std::ffi::c_uint;

    unsafe extern "C" {
        fn openat(dir: c_int, name: *const std::ffi::c_char, flags: c_int, ...) -> c_int;
        fn mkdirat(dir: c_int, name: *const std::ffi::c_char, mode: Mode) -> c_int;
        fn renameat(
            from_dir: c_int,
            from: *const std::ffi::c_char,
            to_dir: c_int,
            to: *const std::ffi::c_char,
        ) -> c_int;
        fn linkat(
            from_dir: c_int,
            from: *const std::ffi::c_char,
            to_dir: c_int,
            to: *const std::ffi::c_char,
            flags: c_int,
        ) -> c_int;
        fn unlinkat(dir: c_int, name: *const std::ffi::c_char, flags: c_int) -> c_int;
    }

    pub(crate) fn valid_name(name: &OsStr) -> bool {
        !name.as_bytes().contains(&0)
    }

    fn name_cstr(name: &OsStr) -> io::Result<CString> {
        let mut components = Path::new(name).components();
        if !matches!(components.next(), Some(Component::Normal(part)) if part == name)
            || components.next().is_some()
        {
            return Err(io::Error::other("需要单个普通路径段"));
        }
        CString::new(name.as_bytes()).map_err(io::Error::other)
    }

    pub(crate) struct Directory(File);

    impl Directory {
        pub(crate) fn root(path: &Path) -> io::Result<Self> {
            Self::absolute(&path.canonicalize()?)
        }

        pub(crate) fn absolute(absolute: &Path) -> io::Result<Self> {
            let mut dir = Self(
                OpenOptions::new()
                    .read(true)
                    .custom_flags(FLAGS.directory)
                    .open("/")?,
            );
            if !absolute.is_absolute() {
                return Err(io::Error::other("需要绝对目录路径"));
            }
            for part in absolute.components() {
                match part {
                    Component::RootDir => {}
                    Component::Normal(name) => dir = dir.child(name, false)?,
                    _ => return Err(io::Error::other("目录包含无效路径段")),
                }
            }
            Ok(dir)
        }

        pub(crate) fn duplicate(&self) -> io::Result<Self> {
            self.0.try_clone().map(Self)
        }

        fn open(&self, name: &std::ffi::CStr, flags: c_int) -> io::Result<File> {
            // The caller supplies one component. Neither directories nor leaves follow links.
            let fd = unsafe {
                openat(
                    self.0.as_raw_fd(),
                    name.as_ptr(),
                    flags | FLAGS.nofollow | FLAGS.cloexec,
                    0o600u32,
                )
            };
            if fd < 0 {
                Err(io::Error::last_os_error())
            } else {
                Ok(unsafe { File::from_raw_fd(fd) })
            }
        }

        pub(crate) fn child(&self, name: &OsStr, create: bool) -> io::Result<Self> {
            let name = name_cstr(name)?;
            match self.open(&name, FLAGS.directory) {
                Err(e) if create && e.kind() == io::ErrorKind::NotFound => {
                    let result = unsafe { mkdirat(self.0.as_raw_fd(), name.as_ptr(), 0o777) };
                    if result != 0 {
                        let error = io::Error::last_os_error();
                        if error.kind() != io::ErrorKind::AlreadyExists {
                            return Err(error);
                        }
                    }
                    self.open(&name, FLAGS.directory).map(Self)
                }
                result => result.map(Self),
            }
        }

        pub(crate) fn create_child(&self, name: &OsStr) -> io::Result<Self> {
            let name = name_cstr(name)?;
            if unsafe { mkdirat(self.0.as_raw_fd(), name.as_ptr(), 0o777) } != 0 {
                return Err(io::Error::last_os_error());
            }
            self.open(&name, FLAGS.directory).map(Self)
        }

        pub(crate) fn open_file(&self, name: &OsStr) -> io::Result<File> {
            // Do not block on a FIFO before fstat can reject it.
            let file = self.open(&name_cstr(name)?, FLAGS.nonblock)?;
            if !file.metadata()?.is_file() {
                return Err(io::Error::other("需要普通文件"));
            }
            Ok(file)
        }

        pub(crate) fn open_lock_file(&self, name: &OsStr) -> io::Result<File> {
            use std::os::unix::fs::MetadataExt;
            unsafe extern "C" { fn geteuid() -> u32; }

            let file = self.open(&name_cstr(name)?, 2 | FLAGS.create | FLAGS.nonblock)?;
            let meta = file.metadata()?;
            if !meta.is_file() || meta.nlink() != 1
                || meta.uid() != unsafe { geteuid() } || meta.mode() & 0o177 != 0
            {
                return Err(io::Error::other("聊天存档锁需要当前用户独占的普通文件"));
            }
            Ok(file)
        }

        pub(super) fn directory_identity(&self) -> io::Result<(u64, u64)> {
            Self::identity(&self.0)
        }

        #[cfg(target_os = "macos")]
        pub(crate) fn metadata(&self) -> io::Result<std::fs::Metadata> {
            self.0.metadata()
        }

        pub(crate) fn rename(&self, from: &OsStr, target: &Self, to: &OsStr) -> io::Result<()> {
            let from = name_cstr(from)?;
            let to = name_cstr(to)?;
            let result = unsafe {
                renameat(
                    self.0.as_raw_fd(),
                    from.as_ptr(),
                    target.0.as_raw_fd(),
                    to.as_ptr(),
                )
            };
            if result == 0 {
                Ok(())
            } else {
                Err(io::Error::last_os_error())
            }
        }

        /// Publish the destination before acknowledging an archive or restore.
        pub(crate) fn move_history_to(&self, name: &OsStr, target: &Self) -> io::Result<()> {
            #[cfg(target_os = "macos")]
            self.rename_bundle(name, target, name, false)?;
            #[cfg(not(target_os = "macos"))]
            self.rename(name, target, name)?;
            target.sync()?;
            self.sync()
        }

        pub(crate) fn sync(&self) -> io::Result<()> {
            self.0.sync_all()
        }

        #[cfg(target_os = "macos")]
        pub(crate) fn check_writable(&self) -> io::Result<()> {
            unsafe extern "C" {
                fn faccessat(dir: c_int, path: *const std::ffi::c_char, mode: c_int, flags: c_int) -> c_int;
            }
            const AT_EACCESS: c_int = 0x0010;
            const WRITE_AND_SEARCH: c_int = 3;
            let result = unsafe { faccessat(self.0.as_raw_fd(), c".".as_ptr(), WRITE_AND_SEARCH, AT_EACCESS) };
            if result == 0 { Ok(()) } else { Err(io::Error::last_os_error()) }
        }

        #[cfg(target_os = "macos")]
        pub(crate) fn supports_bundle_exchange(&self) -> io::Result<bool> {
            #[repr(C)]
            struct AttrList {
                bitmap_count: u16,
                reserved: u16,
                common: u32,
                volume: u32,
                directory: u32,
                file: u32,
                fork: u32,
            }
            #[repr(C)]
            struct VolumeCapabilities {
                length: u32,
                capabilities: [u32; 4],
                valid: [u32; 4],
            }
            unsafe extern "C" {
                fn fgetattrlist(
                    fd: c_int, attrs: *mut AttrList, buffer: *mut VolumeCapabilities,
                    size: usize, options: std::ffi::c_ulong,
                ) -> c_int;
            }
            const ATTR_VOL_INFO_AND_CAPABILITIES: u32 = 0x8002_0000;
            const VOL_CAPABILITIES_INTERFACES: usize = 1;
            const VOL_CAP_INT_RENAME_SWAP: u32 = 0x0004_0000;
            let mut attrs = AttrList {
                bitmap_count: 5, reserved: 0, common: 0, volume: ATTR_VOL_INFO_AND_CAPABILITIES,
                directory: 0, file: 0, fork: 0,
            };
            let mut buffer = VolumeCapabilities { length: 0, capabilities: [0; 4], valid: [0; 4] };
            let size = std::mem::size_of_val(&buffer);
            if unsafe { fgetattrlist(self.0.as_raw_fd(), &mut attrs, &mut buffer, size, 0) } != 0 {
                return Err(io::Error::last_os_error());
            }
            let index = VOL_CAPABILITIES_INTERFACES;
            Ok(buffer.length as usize == size
                && buffer.valid[index] & buffer.capabilities[index] & VOL_CAP_INT_RENAME_SWAP != 0)
        }

        /// The caller confines both directories to a private, current-user update location.
        #[cfg(target_os = "macos")]
        pub(crate) fn move_bundle_to_vacant(
            &self, from: &OsStr, target: &Self, to: &OsStr,
        ) -> io::Result<()> {
            match self.rename_bundle(from, target, to, false) {
                Err(e) if e.kind() == io::ErrorKind::Unsupported
                    || matches!(e.raw_os_error(), Some(22 | 45 | 78 | 102)) => {
                    match target.child(to, false) {
                        Err(e) if e.kind() == io::ErrorKind::NotFound => self.rename(from, target, to),
                        Err(e) => Err(e),
                        Ok(_) => Err(io::ErrorKind::AlreadyExists.into()),
                    }
                }
                result => result,
            }
        }

        #[cfg(target_os = "macos")]
        pub(crate) fn rename_bundle(
            &self, from: &OsStr, target: &Self, to: &OsStr, exchange: bool,
        ) -> io::Result<()> {
            unsafe extern "C" {
                fn renameatx_np(
                    from_dir: c_int, from: *const std::ffi::c_char,
                    to_dir: c_int, to: *const std::ffi::c_char, flags: u32,
                ) -> c_int;
            }
            const RENAME_SWAP: u32 = 0x00000002;
            const RENAME_EXCL: u32 = 0x00000004;
            let from = name_cstr(from)?;
            let to = name_cstr(to)?;
            let flags = if exchange { RENAME_SWAP } else { RENAME_EXCL };
            if unsafe {
                renameatx_np(self.0.as_raw_fd(), from.as_ptr(), target.0.as_raw_fd(), to.as_ptr(), flags)
            } == 0 {
                Ok(())
            } else {
                Err(io::Error::last_os_error())
            }
        }

        pub(crate) fn remove(&self, name: &OsStr) -> io::Result<()> {
            let name = name_cstr(name)?;
            if unsafe { unlinkat(self.0.as_raw_fd(), name.as_ptr(), 0) } == 0 {
                Ok(())
            } else {
                Err(io::Error::last_os_error())
            }
        }

        pub(crate) fn write_file(
            &self,
            leaf: &OsStr,
            data: &[u8],
            new_only: bool,
            check: impl Fn() -> io::Result<()>,
        ) -> io::Result<()> {
            let temp = super::temp_name();
            let temp = OsStr::new(&temp);
            let mut file = self.open(&name_cstr(temp)?, 1 | FLAGS.create | FLAGS.exclusive)?;
            let result = file
                .write_all(data)
                .and_then(|()| file.sync_all())
                .and_then(|()| check())
                .and_then(|()| {
                    if new_only {
                        let dir = self.0.as_raw_fd();
                        if unsafe {
                            linkat(
                                dir,
                                name_cstr(temp)?.as_ptr(),
                                dir,
                                name_cstr(leaf)?.as_ptr(),
                                0,
                            )
                        } == 0
                        {
                            Ok(())
                        } else {
                            Err(io::Error::last_os_error())
                        }
                    } else {
                        self.rename(temp, self, leaf)
                    }
                });
            if new_only || result.is_err() {
                let _ = self.remove(temp);
            }
            result
        }

        pub(crate) fn identity(file: &File) -> io::Result<(u64, u64)> {
            use std::os::unix::fs::MetadataExt;
            let meta = file.metadata()?;
            Ok((meta.dev(), meta.ino()))
        }

        #[cfg(target_os = "linux")]
        pub(crate) fn entries(&self) -> io::Result<Vec<String>> {
            super::directory_entries(std::fs::read_dir(format!(
                "/proc/self/fd/{}",
                self.0.as_raw_fd()
            ))?)
        }

        #[cfg(target_os = "macos")]
        pub(crate) fn entries(&self) -> io::Result<Vec<String>> {
            use std::ffi::c_void;
            use std::os::fd::IntoRawFd;

            // Darwin's 64-bit dirent layout from <sys/dirent.h>.
            #[repr(C)]
            struct Dirent {
                inode: u64,
                offset: u64,
                record_len: u16,
                name_len: u16,
                kind: u8,
                name: [u8; 1024],
            }

            unsafe extern "C" {
                #[cfg_attr(target_arch = "x86_64", link_name = "fdopendir$INODE64")]
                fn fdopendir(fd: c_int) -> *mut c_void;
                #[cfg_attr(target_arch = "x86_64", link_name = "readdir$INODE64")]
                fn readdir(dir: *mut c_void) -> *const Dirent;
                fn closedir(dir: *mut c_void) -> c_int;
                fn __error() -> *mut c_int;
            }

            struct Stream(*mut c_void);
            impl Drop for Stream {
                fn drop(&mut self) {
                    unsafe { closedir(self.0) };
                }
            }

            // Open a fresh directory description so iteration does not change the root's offset.
            let fd = self
                .open(c".", FLAGS.directory)?
                .into_raw_fd();
            let stream = unsafe { fdopendir(fd) };
            if stream.is_null() {
                let error = io::Error::last_os_error();
                drop(unsafe { File::from_raw_fd(fd) });
                return Err(error);
            }
            let stream = Stream(stream);
            let mut names = Vec::new();
            loop {
                unsafe { *__error() = 0 };
                let entry = unsafe { readdir(stream.0) };
                if entry.is_null() {
                    let errno = unsafe { *__error() };
                    return if errno == 0 {
                        Ok(names)
                    } else {
                        Err(io::Error::from_raw_os_error(errno))
                    };
                }
                // readdir may return a variable-length record. Copy only the reported name bytes.
                let len = unsafe { (*entry).name_len as usize }.min(1024);
                let name = unsafe {
                    std::slice::from_raw_parts(std::ptr::addr_of!((*entry).name).cast::<u8>(), len)
                };
                if name != b"." && name != b".." {
                    let mut label = String::from_utf8_lossy(name).into_owned();
                    const DT_DIR: u8 = 4;
                    if unsafe { (*entry).kind } == DT_DIR {
                        label.push('/');
                    }
                    names.push(label);
                }
            }
        }
    }
}

#[cfg(windows)]
mod platform {
    use std::ffi::OsStr;
    use std::fs::{self, File, OpenOptions};
    use std::io::{self, Write};
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::path::{Path, PathBuf};
    use std::sync::Arc;
    use std::time::Duration;

    const REPARSE_POINT: u32 = 0x400;
    const OPEN_REPARSE_POINT: u32 = 0x00200000;
    const BACKUP_SEMANTICS: u32 = 0x02000000;
    const SHARE_READ: u32 = 1;

    pub(crate) fn valid_name(name: &OsStr) -> bool {
        let name = name.to_string_lossy();
        !name.contains([':', '\0']) && !name.ends_with(['.', ' '])
    }

    fn checked(file: File, directory: bool) -> io::Result<File> {
        let meta = file.metadata()?;
        if meta.file_attributes() & REPARSE_POINT != 0
            || if directory {
                !meta.is_dir()
            } else {
                !meta.is_file()
            }
        {
            return Err(io::Error::other("需要普通文件或目录，禁止重解析点"));
        }
        Ok(file)
    }

    pub(crate) struct Directory {
        path: PathBuf,
        handles: Vec<Arc<File>>,
    }

    impl Directory {
        pub(crate) fn root(path: &Path) -> io::Result<Self> {
            Self::absolute(&path.canonicalize()?)
        }

        pub(crate) fn absolute(path: &Path) -> io::Result<Self> {
            if !path.is_absolute() {
                return Err(io::Error::other("需要绝对目录路径"));
            }
            let mut ancestors: Vec<_> = path.ancestors().filter(|p| p.has_root()).collect();
            ancestors.reverse();
            let mut handles = Vec::with_capacity(ancestors.len());
            for ancestor in ancestors {
                handles.push(Arc::new(Self::pin(ancestor)?));
            }
            Ok(Self {
                path: path.to_path_buf(),
                handles,
            })
        }

        fn pin(path: &Path) -> io::Result<File> {
            // Deny **deletion/rename of this directory** until the operation ends, while still
            // allowing our own rename of entries *inside* it.
            //
            // 🔴 `SHARE_READ` alone is wrong here, and macOS will never tell you: on Windows a
            // rename/move inside a directory requires the held directory handle to have shared
            // **write**. With read-only sharing every `MoveFileExW` under that directory fails
            // with 32 (ERROR_SHARING_VIOLATION) — even when the target file does not exist.
            // Measured 2026-11-29 on Windows Server 2022 (CreateFileW + MoveFileExW):
            //   no handle                     → ok (0)
            //   share = FILE_SHARE_READ       → err 32, target absent or not
            //   share = FILE_SHARE_READ|WRITE → ok
            // That single line is why six Windows-only tests were red in CI while the same
            // code was green on macOS and Linux.
            //
            // `FILE_SHARE_DELETE` stays denied on purpose: that (not write sharing) is what
            // stops another process from renaming or deleting the pinned path components.
            let file = OpenOptions::new()
                .read(true)
                .share_mode(SHARE_READ | 2)
                .custom_flags(BACKUP_SEMANTICS | OPEN_REPARSE_POINT)
                .open(path)?;
            checked(file, true)
        }

        pub(crate) fn duplicate(&self) -> io::Result<Self> {
            Ok(Self {
                path: self.path.clone(),
                handles: self.handles.clone(),
            })
        }

        pub(crate) fn child(&self, name: &OsStr, create: bool) -> io::Result<Self> {
            let mut dir = self.duplicate()?;
            dir.path.push(name);
            let file = match Self::pin(&dir.path) {
                Err(e) if create && e.kind() == io::ErrorKind::NotFound => {
                    if let Err(e) = fs::create_dir(&dir.path) {
                        if e.kind() != io::ErrorKind::AlreadyExists {
                            return Err(e);
                        }
                    }
                    Self::pin(&dir.path)?
                }
                result => result?,
            };
            dir.handles.push(Arc::new(file));
            Ok(dir)
        }

        pub(crate) fn create_child(&self, name: &OsStr) -> io::Result<Self> {
            fs::create_dir(self.path.join(name))?;
            self.child(name, false)
        }

        pub(crate) fn open_file(&self, name: &OsStr) -> io::Result<File> {
            let file = OpenOptions::new()
                .read(true)
                .custom_flags(BACKUP_SEMANTICS | OPEN_REPARSE_POINT)
                .open(self.path.join(name))?;
            checked(file, false)
        }

        pub(super) fn open_lock_file(&self, name: &OsStr) -> io::Result<File> {
            let file = OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .share_mode(SHARE_READ | 2) // Allow competing locks, deny deletion.
                .custom_flags(OPEN_REPARSE_POINT)
                .open(self.path.join(name))?;
            checked(file, false)
        }

        pub(super) fn directory_identity(&self) -> io::Result<(u64, u64)> {
            let directory = self.handles.last()
                .ok_or_else(|| io::Error::other("需要目录句柄"))?;
            Self::identity(directory)
        }

        pub(crate) fn rename(&self, from: &OsStr, target: &Self, to: &OsStr) -> io::Result<()> {
            fs::rename(self.path.join(from), target.path.join(to))
        }

        pub(crate) fn move_history_to(&self, name: &OsStr, target: &Self) -> io::Result<()> {
            self.commit(name, target, name, true, true)
        }

        pub(crate) fn remove(&self, name: &OsStr) -> io::Result<()> {
            fs::remove_file(self.path.join(name))
        }

        pub(crate) fn write_file(
            &self,
            leaf: &OsStr,
            data: &[u8],
            new_only: bool,
            check: impl Fn() -> io::Result<()>,
        ) -> io::Result<()> {
            self.write_file_with_flush(leaf, data, new_only, false, check)
        }

        pub(crate) fn write_file_with_flush(
            &self,
            leaf: &OsStr,
            data: &[u8],
            new_only: bool,
            write_through: bool,
            check: impl Fn() -> io::Result<()>,
        ) -> io::Result<()> {
            let temp = super::temp_name();
            let temp = OsStr::new(&temp);
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .custom_flags(OPEN_REPARSE_POINT)
                .open(self.path.join(temp))?;
            let result = file.write_all(data).and_then(|()| file.sync_all());
            drop(file);
            let result = result.and_then(|()| {
                for delay in [25, 50, 100, 200] {
                    check()?;
                    match self.commit(temp, self, leaf, new_only, write_through) {
                        Err(e) if matches!(e.raw_os_error(), Some(5 | 32 | 33)) => {
                            std::thread::sleep(Duration::from_millis(delay));
                        }
                        result => return result,
                    }
                }
                check()?;
                self.commit(temp, self, leaf, new_only, write_through)
            });
            if result.is_err() {
                let _ = self.remove(temp);
            }
            result
        }

        fn commit(&self, temp: &OsStr, target: &Self, leaf: &OsStr, new_only: bool, write_through: bool) -> io::Result<()> {
            use std::os::windows::ffi::OsStrExt;
            #[link(name = "kernel32")]
            unsafe extern "system" {
                fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32;
            }
            let wide = |dir: &Self, name: &OsStr| {
                dir.path
                    .join(name)
                    .as_os_str()
                    .encode_wide()
                    .chain([0])
                    .collect::<Vec<_>>()
            };
            // Paths are anchored by the open, non-reparse ancestor handles. Omitting
            // MOVEFILE_REPLACE_EXISTING makes creation fail if the leaf already exists.
            const MOVEFILE_WRITE_THROUGH: u32 = 0x8;
            let flags = u32::from(!new_only) | if write_through { MOVEFILE_WRITE_THROUGH } else { 0 };
            if unsafe { MoveFileExW(wide(self, temp).as_ptr(), wide(target, leaf).as_ptr(), flags) } != 0 {
                Ok(())
            } else {
                Err(io::Error::last_os_error())
            }
        }

        pub(crate) fn identity(file: &File) -> io::Result<(u64, u64)> {
            use std::os::windows::io::AsRawHandle;
            #[repr(C)]
            struct FileInfo {
                attributes: u32,
                creation: [u32; 2],
                access: [u32; 2],
                write: [u32; 2],
                volume: u32,
                size: [u32; 2],
                links: u32,
                index_high: u32,
                index_low: u32,
            }
            #[link(name = "kernel32")]
            unsafe extern "system" {
                fn GetFileInformationByHandle(
                    handle: std::os::windows::io::RawHandle,
                    info: *mut FileInfo,
                ) -> i32;
            }
            let mut info = std::mem::MaybeUninit::<FileInfo>::uninit();
            if unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) } == 0 {
                return Err(io::Error::last_os_error());
            }
            let info = unsafe { info.assume_init() };
            Ok((
                info.volume.into(),
                (u64::from(info.index_high) << 32) | u64::from(info.index_low),
            ))
        }

        pub(crate) fn entries(&self) -> io::Result<Vec<String>> {
            super::directory_entries(fs::read_dir(&self.path)?)
        }
    }
}

#[cfg(any(windows, target_os = "linux"))]
fn directory_entries(entries: std::fs::ReadDir) -> std::io::Result<Vec<String>> {
    entries
        .map(|entry| {
            let entry = entry?;
            let mut name = entry.file_name().to_string_lossy().into_owned();
            if entry.file_type()?.is_dir() {
                name.push('/');
            }
            Ok(name)
        })
        .collect()
}

pub(crate) use platform::{valid_name, Directory};

impl Directory {
    pub(crate) fn lock_file(&self, name: &std::ffi::OsStr) -> std::io::Result<std::fs::File> {
        use std::fs::TryLockError;
        use std::time::{Duration, Instant};

        let file = self.open_lock_file(name)?;
        let deadline = Instant::now() + Duration::from_secs(5);
        // The fresh handle owns an exclusive flock / LockFileEx until it closes.
        loop {
            match file.try_lock() {
                Ok(()) => return Ok(file),
                Err(TryLockError::WouldBlock) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(20));
                }
                Err(TryLockError::WouldBlock) => {
                    return Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "等待聊天存档锁超时"));
                }
                Err(TryLockError::Error(e)) => return Err(e),
            }
        }
    }

    pub(crate) fn lock_write_target(
        &self,
        _leaf: &std::ffi::OsStr,
    ) -> std::io::Result<std::sync::MutexGuard<'static, ()>> {
        use std::hash::{DefaultHasher, Hash, Hasher};
        use std::sync::Mutex;

        static LOCKS: [Mutex<()>; 64] = [const { Mutex::new(()) }; 64];
        let mut hash = DefaultHasher::new();
        self.directory_identity()?.hash(&mut hash);
        // macOS and Windows can expose the same leaf under alternate spellings.
        // Serialize siblings there so aliases always acquire the same lock.
        let lock = &LOCKS[(hash.finish() % LOCKS.len() as u64) as usize];
        Ok(lock.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

fn temp_name() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    format!(
        ".uking-write-{}-{}.tmp",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}
