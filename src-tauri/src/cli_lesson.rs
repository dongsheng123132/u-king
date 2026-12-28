//! The lesson owns one new folder per attempt. Callers never supply a path or file content.
use crate::fs::confined::Directory;
use serde_json::{json, Value};
use std::{
    io::{ErrorKind, Read},
    path::Path,
};

const ROOT: &str = "U-King-Labs";
const OUTPUT: &str = "待办清单.txt";
const NOTES: [(&str, &str); 3] = [
    (
        "01 分工记录.txt",
        "周六市集筹备会\n小林周四前交摊位图。小夏周五前备好桌牌。\n",
    ),
    (
        "02 摊位确认.txt",
        "场地回复\n阿宁负责确认摊位号，截止时间是周四。\n",
    ),
    (
        "03 临时调整.txt",
        "最新通知\n小林交摊位图的截止时间由周四提前到周三，其余分工不变。\n",
    ),
];

pub(crate) fn run(input: &Value, create: bool) -> Result<Value, String> {
    let id = input["lesson_id"].as_str().unwrap_or_default();
    lesson(&crate::installer::user_home_dir(), id, create)
}

fn lesson(home: &Path, id: &str, create: bool) -> Result<Value, String> {
    if !home.is_absolute() || id.len() != 16 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("invalid_input: 无效的练习编号或主目录".into());
    }
    let name = format!("market-{id}");
    let cwd = home.join(ROOT).join(&name);
    let io = |e: std::io::Error| format!("无法访问练习目录：{e}");
    let root = Directory::root(home)
        .and_then(|dir| dir.child(ROOT.as_ref(), create))
        .map_err(io)?;
    // Only the creator may populate a directory. Retries never repair or overwrite old files.
    let dir = if create {
        match root.create_child(name.as_ref()) {
            Ok(dir) => {
                for (file, text) in NOTES {
                    dir.write_file(file.as_ref(), text.as_bytes(), true, || Ok(()))
                        .map_err(io)?;
                }
                dir
            }
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {
                root.child(name.as_ref(), false).map_err(io)?
            }
            Err(e) => return Err(io(e)),
        }
    } else {
        root.child(name.as_ref(), false).map_err(io)?
    };
    for (file, text) in NOTES {
        let mut bytes = Vec::new();
        dir.open_file(file.as_ref())
            .map_err(io)?
            .take(text.len() as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(io)?;
        if bytes != text.as_bytes() {
            return Err("示例记录已改动。原文件已保留，请新建练习。".into());
        }
    }
    let output = match dir.open_file(OUTPUT.as_ref()) {
        Ok(f) if f.metadata().map_err(io)?.len() > 0 => Some(cwd.join(OUTPUT)),
        Ok(_) => None,
        Err(e) if e.kind() == ErrorKind::NotFound => None,
        Err(e) => return Err(io(e)),
    };
    // Never start a lesson in a folder with other material (including a previous output).
    let pristine = dir.entries().map_err(io)?.iter().all(|entry| {
        NOTES.iter().any(|(file, _)| entry == file)
            || entry == ".DS_Store"
            || entry == "desktop.ini"
    });
    Ok(json!({ "cwd": cwd, "output": output, "pristine": pristine }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    const ID: &str = "01abcde123456789";

    #[test]
    fn lesson_is_confined_and_retries_do_not_replace_files() {
        let home = std::env::temp_dir().join(format!(
            "uking-lesson-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        fs::create_dir(&home).unwrap();
        assert!(lesson(&home, "../../bad-folder", true).is_err());
        assert!(lesson(&home, ID, false).is_err());
        assert!(!home.join(ROOT).exists());
        let init = lesson(&home, ID, true).unwrap();
        assert_eq!(init["pristine"], true);
        assert_eq!(init, lesson(&home, ID, true).unwrap());
        let cwd = Path::new(init["cwd"].as_str().unwrap());
        assert_eq!(fs::read_dir(cwd).unwrap().count(), 3);
        let out = cwd.join(OUTPUT);
        fs::write(&out, "").unwrap();
        let empty = lesson(&home, ID, false).unwrap();
        assert!(empty["output"].is_null());
        assert_eq!(empty["pristine"], false);
        fs::write(&out, "用户结果").unwrap();
        assert_eq!(lesson(&home, ID, true).unwrap()["output"], json!(out));
        assert_eq!(fs::read_to_string(&out).unwrap(), "用户结果");
        #[cfg(unix)]
        {
            fs::remove_file(&out).unwrap();
            std::os::unix::fs::symlink(cwd.join(NOTES[0].0), &out).unwrap();
            assert!(lesson(&home, ID, false).is_err());
        }
        let first = cwd.join(NOTES[0].0);
        fs::write(&first, "保留我的修改").unwrap();
        assert!(lesson(&home, ID, true).is_err());
        assert_eq!(fs::read_to_string(first).unwrap(), "保留我的修改");
        fs::remove_dir_all(home).unwrap();
    }
}
