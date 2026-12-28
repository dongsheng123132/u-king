//! AI 技能包导出 —— 把内嵌的 SKILL.md + CLI 脚本写到磁盘，供各 AI 工具
//! （OpenClaw / ClawX / Hermes / Claude Code 等）CLI 调用作图/视频。
//!
//! **独立可插拔模块**：纯 std、自带 reveal，删它只动 lib.rs（去 mod + command + handler）。
//! 复用 `installer`（问它要 Hermes 落点 / pi 装没装）、`fs::confined` 的原子写和 `ulog`，方向是「新模块 → 老公共助手」，
//! 不反向。`cleanup` 反过来依赖本模块的 [`all_skill_dirs_on_disk`] —— 目录表是本模块的事实，
//! 别让它在别处再存一份。`#[tauri::command]` 全在 lib.rs 转调
//! （本模块不碰 AppHandle）。技能包文件**不含任何人的 Key** —— 脚本运行时自己从
//! `~/.uking/device.json` 读，所以导出的文件夹可随意分发。

use std::path::{Path, PathBuf};
use std::sync::Mutex;

// Serialize the startup sweep and explicit changes to the same installation ledger.
static PACK_WRITES: Mutex<()> = Mutex::new(());

/// 一个技能包：文件夹名（= Claude/ClawX 的「技能名」）+ 内含文件清单。
struct Pack {
    name: &'static str,
    files: &'static [(&'static str, &'static str)],
}

/// AIGC 包：图片、视频、音频和歌曲。文件夹名 = `uking-aigc`。
pub(crate) fn creator_scripts() -> impl Iterator<Item = (&'static str, &'static str)> {
    AIGC.files.iter().filter_map(|(name, code)| name.strip_prefix("scripts/").map(|n| (n, *code)))
}

const AIGC: Pack = Pack {
    name: "uking-aigc",
    files: &[
        ("SKILL.md", include_str!("../skills/aigc/SKILL.md")),
        ("README.md", include_str!("../skills/aigc/README.md")),
        // Only load long image and video examples when that part of the skill is needed.
        ("EXAMPLES.md", include_str!("../skills/aigc/EXAMPLES.md")),
        ("MODELS.md", include_str!("../skills/aigc/MODELS.md")),
        ("scripts/gen-image.mjs", include_str!("../skills/aigc/scripts/gen-image.mjs")),
        ("scripts/gen-video.mjs", include_str!("../skills/aigc/scripts/gen-video.mjs")),
        ("scripts/creator.mjs", include_str!("../skills/aigc/scripts/creator.mjs")),
        ("scripts/reel-cast.mjs", include_str!("../skills/aigc/scripts/reel-cast.mjs")),
        ("scripts/reel-finish.mjs", include_str!("../skills/aigc/scripts/reel-finish.mjs")),
        ("scripts/reel-assets.mjs", include_str!("../skills/aigc/scripts/reel-assets.mjs")),
        ("scripts/gen-reel.mjs", include_str!("../skills/aigc/scripts/gen-reel.mjs")),
        ("scripts/gen-batch.mjs", include_str!("../skills/aigc/scripts/gen-batch.mjs")),
        ("scripts/gen-stitch.mjs", include_str!("../skills/aigc/scripts/gen-stitch.mjs")),
        ("scripts/gen-tts.mjs", include_str!("../skills/aigc/scripts/gen-tts.mjs")),
        ("scripts/gen-bgm.mjs", include_str!("../skills/aigc/scripts/gen-bgm.mjs")),
        ("scripts/music-cli.mjs", include_str!("../skills/aigc/scripts/music-cli.mjs")),
        ("scripts/music-job.mjs", include_str!("../skills/aigc/scripts/music-job.mjs")),
        ("scripts/xiapan-api.mjs", include_str!("../skills/aigc/scripts/xiapan-api.mjs")),
        ("scripts/xiapan-files.mjs", include_str!("../skills/aigc/scripts/xiapan-files.mjs")),
        ("scripts/xiapan-http.mjs", include_str!("../skills/aigc/scripts/xiapan-http.mjs")),
        ("scripts/gen-music.mjs", include_str!("../skills/aigc/scripts/gen-music.mjs")),
        ("scripts/gen-asr.mjs", include_str!("../skills/aigc/scripts/gen-asr.mjs")),
        ("scripts/list-models.mjs", include_str!("../skills/aigc/scripts/list-models.mjs")),
    ],
};

/// PPT/幻灯片包：`gen-pptx.mjs` 纯 std 出**真 .pptx**（零 npm 依赖，客户机便携 Node 直接跑）
/// + SKILL.md 教「先大纲后填充」+ HTML 预览兜底。给「PPT·文档专家」用。文件夹名 = `uking-ppt`。
const PPT: Pack = Pack {
    name: "uking-ppt",
    files: &[
        ("SKILL.md", include_str!("../skills/ppt/SKILL.md")),
        ("scripts/gen-pptx.mjs", include_str!("../skills/ppt/scripts/gen-pptx.mjs")),
    ],
};

/// Word 文档包：`gen-docx.mjs` 纯 std 出**真 .docx**（Markdown/结构化块→Word，零 npm 依赖）
/// + SKILL.md。给「文档专家」用。文件夹名 = `uking-docx`。
const DOCX: Pack = Pack {
    name: "uking-docx",
    files: &[
        ("SKILL.md", include_str!("../skills/docx/SKILL.md")),
        ("scripts/gen-docx.mjs", include_str!("../skills/docx/scripts/gen-docx.mjs")),
    ],
};

/// Excel 表格包：`gen-xlsx.mjs` 纯 std 出**真 .xlsx**（CSV/结构化数据→Excel,数字保数值可求和，
/// 零 npm 依赖）+ SKILL.md。给「数据表格专家」用。文件夹名 = `uking-xlsx`。
const XLSX: Pack = Pack {
    name: "uking-xlsx",
    files: &[
        ("SKILL.md", include_str!("../skills/xlsx/SKILL.md")),
        ("scripts/gen-xlsx.mjs", include_str!("../skills/xlsx/scripts/gen-xlsx.mjs")),
    ],
};

/// ★ 读文档包（2026-08-03 新增）：补上「能出不能进」这个缺口 —— 上面 DOCX/XLSX/PPT/WEB
/// 四个包全是**生成**，客户手上那份 Word/Excel/PDF 却一直读不了，而办公场景九成是
/// 「我有一份文件，帮我……」。`read-doc.py` 把文档转成 Markdown（markitdown 优先、pandoc 兜底），
/// 并且**默认按关键词只摘相关段落**：实测一份 356KB 招标文件整份转出来是 11.3 万 token，
/// 本地摘完只剩 7852（7%），而问题问的本来就是那几个点。文件夹名 = `uking-office-read`。
const OFFICE_READ: Pack = Pack {
    name: "uking-office-read",
    files: &[
        ("SKILL.md", include_str!("../skills/officeread/SKILL.md")),
        (
            "scripts/read-doc.py",
            include_str!("../skills/officeread/scripts/read-doc.py"),
        ),
    ],
};

/// 「帮我把这份合同里的甲方改一下」。补的是「读」和「从零生成」之间那一格 ——
/// 客户拿来的 Word 带着公司模板（页眉页脚 / 编号 / 样式），读出来再用 `uking-docx` 重新生成
/// 等于把模板全丢了，而且是**静默降级**，客户打开文件那一刻才发现。
///
/// 这里只改文字：未修改的部件**直接复制原始压缩字节**，样式/页眉页脚/图片是**字节级相同**。
/// 真实 Word 会把一句话拆进几十个 `<w:t>`（实测一段最多 103 个），所以按段落拼接后再匹配 ——
/// 直接在 XML 上做字符串替换基本搜不到。文件夹名 = `uking-office-edit`。
const OFFICE_EDIT: Pack = Pack {
    name: "uking-office-edit",
    files: &[
        ("SKILL.md", include_str!("../skills/officeedit/SKILL.md")),
        (
            "scripts/edit-office.mjs",
            include_str!("../skills/officeedit/scripts/edit-office.mjs"),
        ),
    ],
};





/// 工作台包 —— **全仓唯一一个不带脚本的技能包，这是故意的**。
///
/// 别的包都是「一段说明 + 几个能跑的脚本」；这个只有说明。因为它要干的事
/// （建目录、写说明书、拦住往桌面乱撒文件）**已经在动作核心里了**
/// （`runtime.workbench.scan` / `.inspect` / `.install`）。再给它一份脚本就是同一件事两份实现，
/// 而漂开的那次正好是出事那次（宪法第 8/13 条）。
///
/// 所以它的内容是**方法**：怎么只读盘点客户那个乱文件夹、该问哪 4 句、
/// manifest 怎么写才合格 —— 然后调动作去落盘。
///
/// 🔴 **闸门写在动作核心不写在这份 md 里**：提示词里写「别覆盖客户的文件」，
/// 模型有一天就是会覆盖。文件夹名 = `uking-workbench`。
const CAD: Pack = Pack {
    name: "uking-cad",
    files: &[
        ("SKILL.md", include_str!("../skills/cad/SKILL.md")),
        ("scripts/gen-dxf.mjs", include_str!("../skills/cad/scripts/gen-dxf.mjs")),
    ],
};
const WORKBENCH: Pack = Pack {
    name: "uking-workbench",
    files: &[("SKILL.md", include_str!("../skills/workbench/SKILL.md"))],
};

const UDRAMA: Pack = Pack {
    name: "udrama",
    files: &[
        ("SKILL.md", include_str!("../skills/udrama/SKILL.md")),
        ("MV.md", include_str!("../skills/udrama/MV.md")),
        ("scripts/cast.py", include_str!("../skills/udrama/scripts/cast.py")),
        ("scripts/mv_check.py", include_str!("../skills/udrama/scripts/mv_check.py")),
    ],
};

/// 全部技能包。新增一个包 = 这里加一行 + 上面定义。`export_to`/`install_into_tools` 自动一起释放。
const PACKS: &[&Pack] = &[
    &WORKBENCH,
    &AIGC,
    &PPT,
    &DOCX,
    &XLSX,
    &OFFICE_READ,
    &OFFICE_EDIT,
    &CAD,
    &UDRAMA,
];

/// 本 U-King 版本会装进各工具的技能包文件夹名（`uking-aigc` 等）。给 cleanup 的「安全卸载」
/// **精确匹配**用——只删这几个，绝不用 `uking-*` 泛匹配去误删同名的其它技能（如开发机上的
/// 这类技能名形如 `xxx-patrol` / `xxx-remote-install`，那不是本 app 装的）。
pub fn pack_names() -> Vec<&'static str> {
    PACKS.iter().map(|p| p.name).collect()
}

/// ★ 能力目录：`(技能名, 一句话能干什么)`，从每个包 **SKILL.md 的 frontmatter 现抽**。
///
/// 给「给 AI 的说明书」(llms.txt) 用。**编译而不是手抄**：加一个技能包 → 说明书自动多一条，
/// 不会出现「技能包发了三版、说明书还停在第一版」那种漂移（同 identity 从动作表编译的做法）。
///
/// 为什么必须有这段：说明书原本只列 55 个动作（切驱动 / 查环境 / 装工具），
/// 技能包只在 `skillpack.install` 的描述里被顺带提了一句 —— 于是**别家 AI 读完根本不知道
/// 这台机器能做 PPT / CAD / 邮件 / 读文档**。能力存在但不可发现，等于没有。
///
/// 解析只认最简单的 `--- ... name: / description: ... ---` 头，抽不到就跳过该包
/// （宁可少一条，也不要把正文的某一行当成描述塞进说明书）。
pub fn skill_catalog() -> Vec<(String, String)> {
    PACKS
        .iter()
        .filter_map(|p| {
            let md = p.files.iter().find(|(rel, _)| *rel == "SKILL.md")?.1;
            let mut name = None;
            let mut desc = None;
            // frontmatter 只在文件开头那一段；正文里出现的 `description:` 不算。
            for line in md.lines().skip(1).take_while(|l| l.trim() != "---") {
                if let Some(v) = line.strip_prefix("name:") {
                    name = Some(v.trim().to_string());
                } else if let Some(v) = line.strip_prefix("description:") {
                    desc = Some(v.trim().to_string());
                }
            }
            Some((name.unwrap_or_else(|| p.name.to_string()), desc?))
        })
        .collect()
}

/// 全部包的 `(文件夹名, 包内相对路径)` 清单。给无头验证（`--skillpack-test`）逐个断言用 ——
/// **加一个包就自动多一组断言**，不必再去 lib.rs 手改文件名列表（那份手抄清单停在 AIGC 那 5 个
/// 文件上很久了，后加的 PPT/DOCX/XLSX/office-read 一个都没被盖住）。
pub fn pack_manifest() -> Vec<(&'static str, &'static str)> {
    PACKS
        .iter()
        .flat_map(|p| p.files.iter().map(move |(rel, _)| (p.name, *rel)))
        .collect()
}

/// 用户家目录。
///
/// 🔴 **必须复用公共层那一份**（`installer::user_home_dir()`，它认 `UKING_TEST_HOME`）。
/// 这里原本自己读 `USERPROFILE` —— 只读时没人发觉，2026-08-18 加了 [`uninstall_pack`]
/// （**真删目录**）之后当场出事：一条本该跑在沙箱里的单测，把开发机上真实的
/// `~/.claude|.codex|.agents/skills/uking-workbench` 三份全删了。
///
/// 教训不是「测试写错了」，是**一个不认沙箱的家目录实现，在模块只读时是潜伏的，
/// 加第一个写操作时才引爆**。identity.rs:50 记着一模一样的一笔。
fn home_dir() -> PathBuf {
    crate::installer::user_home_dir()
}

fn uking_home() -> PathBuf {
    home_dir().join(".uking")
}

/// 同步账本文件名。放在包根目录下，记「上一次我们写进去的每个文件长什么样」。
/// 用点号开头：AI 工具认的是 `SKILL.md`，不会把它当技能。
const SYNC_LEDGER: &str = ".uking-sync";

/// 一次同步的结果。`preserved` 不为 0 就意味着**动了客户改过的文件**（已留底），
/// 必须进日志 —— 静默覆盖别人的修改正是本模块此前的 bug。
#[derive(Default, Debug, PartialEq, Eq)]
struct SyncStat {
    /// 新建，或我们上次写的版本升级了
    written: usize,
    /// 磁盘上内容与要写的**完全一致** → 一个字节都不动（连 mtime 都不刷）
    skipped: usize,
    /// 客户改过（或没有账本可对） → 先留底 `*.uking-bak` 再覆盖
    preserved: usize,
}

/// FNV-1a 64。只用来回答「这个文件跟上次一样吗」，**不是密码学用途**，
/// 所以不引 sha256（那在 device.rs，import 它会破坏本模块「不依赖其它模块」的可插拔性）。
fn fnv1a(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

fn write_verified(path: &Path, data: &[u8], new_only: bool) -> Result<(), String> {
    let parent = path.parent().ok_or("缺少技能目录")?;
    let name = path.file_name().ok_or("缺少技能文件名")?;
    crate::fs::confined::Directory::root(parent)
        .and_then(|dir| dir.write_file(name, data, new_only, || Ok(())))
        .map_err(|e| format!("写入 {} 失败。{e}", path.display()))?;
    if std::fs::read(path).is_ok_and(|saved| saved == data) {
        Ok(())
    } else {
        Err(format!("技能文件写入后校验失败。{}", path.display()))
    }
}

/// 读同步账本：`相对路径<TAB>十六进制哈希` 每行一条。读不到就当空（首次同步）。
fn read_ledger(root: &Path) -> std::collections::HashMap<String, u64> {
    let mut m = std::collections::HashMap::new();
    if let Ok(s) = std::fs::read_to_string(root.join(SYNC_LEDGER)) {
        for line in s.lines() {
            if let Some((rel, hex)) = line.split_once('\t') {
                if let Ok(h) = u64::from_str_radix(hex.trim(), 16) {
                    m.insert(rel.to_string(), h);
                }
            }
        }
    }
    m
}

/// 把单个包写到 `<parent>/<pack.name>/`（自动建子目录），返回该包根目录绝对路径 + 同步统计。
///
/// 🔴 **绝不静默覆盖客户改过的文件**（宪法第 10 条）。此前这里是无条件 `fs::write`，
/// 于是开机同步会把用户（或我们自己在开发机上）对技能的修改**整个吃掉，且毫无痕迹**。
/// 现在按三档处理：
///   1. 磁盘内容 == 要写的内容 → **跳过**，连 mtime 都不刷（免得每次开机都把全部技能文件改一遍时间戳）；
///   2. 磁盘内容 == 账本里「上次我们写的」 → 是我们自己的旧版本，直接覆盖升级；
///   3. 其它（客户改过，或首次同步没有账本可对） → 先留底 `<文件>.uking-bak` 再覆盖。
/// 已有备份保留，后续备份使用 .2、.3 等编号。
fn write_pack(pack: &Pack, parent: &Path) -> Result<(String, SyncStat), String> {
    let root = parent.join(pack.name);
    if root.is_symlink() || root.join("scripts").is_symlink() || root.join(SYNC_LEDGER).is_symlink() {
        return Err(format!("技能目录存在链接，已跳过 {}", pack.name));
    }
    std::fs::create_dir_all(&root).map_err(|e| format!("创建技能包目录失败: {e}"))?;
    let ledger = read_ledger(&root);
    let mut stat = SyncStat::default();
    let mut lines = String::new();

    for (rel, content) in pack.files {
        let p = root.join(rel);
        if let Some(par) = p.parent() {
            std::fs::create_dir_all(par).map_err(|e| format!("创建技能目录失败: {e}"))?;
        }
        if p.is_symlink() {
            return Err(format!("技能文件 {rel} 是链接，已跳过"));
        }
        let new_h = fnv1a(content.as_bytes());
        match std::fs::read(&p) {
            Ok(cur) => {
                let cur_h = fnv1a(&cur);
                if cur_h == new_h {
                    stat.skipped += 1;
                } else {
                    if ledger.get(*rel) == Some(&cur_h) {
                        stat.written += 1; // 我们上次写的，客户没动过
                    } else {
                        // 客户改过 / 无账本可对：先留底，再覆盖
                        let file = p.file_name().and_then(|s| s.to_str()).unwrap_or("file");
                        let mut bak = p.with_file_name(format!("{file}.uking-bak"));
                        for n in 2..=1000 {
                            if !bak.is_symlink() && !bak.try_exists().map_err(|e| e.to_string())? {
                                break;
                            }
                            bak = p.with_file_name(format!("{file}.uking-bak.{n}"));
                        }
                        if bak.is_symlink() || bak.try_exists().map_err(|e| e.to_string())? {
                            return Err(format!("无法为 {rel} 保留新备份，已停止更新。"));
                        }
                        write_verified(&bak, &cur, true)?;
                        stat.preserved += 1;
                    }
                    write_verified(&p, content.as_bytes(), false)?;
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                write_verified(&p, content.as_bytes(), false)?;
                stat.written += 1;
            }
            Err(e) => return Err(format!("读取 {rel} 失败: {e}")),
        }
        lines.push_str(&format!("{rel}\t{new_h:016x}\n"));
    }

    // 账本写在最后：中途失败就不更新，下次仍按「客户可能改过」保守处理
    let ledger_path = root.join(SYNC_LEDGER);
    if std::fs::read(&ledger_path).ok().as_deref() != Some(lines.as_bytes()) {
        write_verified(&ledger_path, lines.as_bytes(), false)?;
    }
    Ok((root.display().to_string(), stat))
}

/// 把**全部**技能包（AIGC + 多 AI 协同）释放到 `<dest>/`（`dest=None` 用 `~/.uking/skills/`）。
/// 返回 **AIGC 包**根目录绝对路径——前端 blob 依赖它拼 `scripts/` 路径，必须是 aigc 那个，别改。
/// 纯函数，不弹对话框（对话框/reveal 由 lib.rs 转调）。
pub fn export_to(dest: Option<&Path>) -> Result<String, String> {
    let _guard = PACK_WRITES.lock().unwrap_or_else(|e| e.into_inner());
    let parent = match dest {
        Some(d) => d.to_path_buf(),
        None => uking_home().join("skills"),
    };
    let mut aigc_root = String::new();
    let mut total = SyncStat::default();
    for pack in PACKS {
        let (r, stat) = write_pack(pack, &parent)?;
        if stat.preserved > 0 {
            // 动了客户改过的文件，必须留痕：不写日志的话，客户回头问「我改的东西哪去了」查无对证
            crate::ulog::write(
                "skillpack",
                &format!("{} 有 {} 个文件被改过，已留底 *.uking-bak 再覆盖", pack.name, stat.preserved),
            );
        }
        total.written += stat.written;
        total.skipped += stat.skipped;
        total.preserved += stat.preserved;
        if pack.name == AIGC.name {
            aigc_root = r;
        }
    }
    crate::ulog::write(
        "skillpack",
        &format!(
            "同步完成：新写 {} · 未变跳过 {} · 客户改过已留底 {}",
            total.written, total.skipped, total.preserved
        ),
    );
    Ok(aigc_root)
}

/// 一个投放点：技能包该拷到哪个工具的哪个目录。
pub struct SkillTarget {
    /// 展示给客户看的工具名。
    pub label: &'static str,
    /// skills 父目录 —— 包会落在 `<parent>/<包名>/`。
    pub parent: PathBuf,
    /// 该工具在本机装了没。装的时候据此跳过（不给没装的工具留垃圾目录）；
    /// **卸载扫描不看这个字段**。
    pub installed: bool,
}

/// 各 AI 工具的 skills 父目录 —— **装（`install_into_tools`）与卸（`cleanup::skill_dirs`）
/// 共用的唯一一张表**。要加/改落点**只许改这里**。
///
/// 🔴 **它为什么长这样**：此前装和卸各自硬编码一份，早就漂了 —— 卸载那份只认
/// `~/.claude` + `~/.openclaw`，装进 `~/.codex/skills`、`~/.agents/skills` 的包**扫不到也删不掉**；
/// Hermes 那条扫的还是 `%LOCALAPPDATA%\hermes\skills\aigc`，而下面 Hermes 那段早写明那是**错落点**，
/// 于是「安全卸载」永远扫的是个空目录，真那份原封不动留在盘上。宪法第 8 条：
/// **同一事实存在几份就会漂移几份。**
///
/// `installed` 用「工具装没装」而不是「skills 父目录存不存在」：那个目录本来就该由第一个
/// 往里放东西的人建，等它自己出现 = 永远不装。
/// 某个技能包**当前装在哪几个工具里**（返回工具展示名）。
///
/// 🔴 **建立在 `skill_targets()` 这张唯一的落点表上**，不另起一份路径解析。
/// 这里原本是分支上的 `installed_in()`，它调的是重构前的 `skill_dirs()`；
/// main 后来把装/卸统一到 `skill_targets()`（理由见那个函数的注释：
/// 装和卸各自硬编码一份，早就漂了）。合并时把它按新形状重写，
/// **而不是把老函数塞回来** —— 塞回来就等于又造了第二张落点表。
///
/// ★ 不看 `installed`（那说的是「工具装没装」）：这里问的是
/// 「**包在不在盘上**」，卸载扫描同理，见 `pack_dirs_on_disk`。
pub fn installed_in(pack: &str) -> Vec<String> {
    skill_targets()
        .into_iter()
        .filter(|t| t.parent.join(pack).join("SKILL.md").is_file())
        .map(|t| t.label.to_string())
        .collect()
}

pub fn skill_targets() -> Vec<SkillTarget> {
    let home = home_dir();
    // Codex：`~/.codex/skills/<name>`（扁平，同 Claude）。依据不是我们猜的 —— Codex 自带的
    // 系统技能 `.system/skill-installer/SKILL.md` 里白纸黑字写着「Installs into
    // `$CODEX_HOME/skills/<skill-name>` (defaults to `~/.codex/skills`)」，且 `.system/` 下有
    // 它自己放的 `.codex-system-skills.marker`。所以认 `CODEX_HOME`，没设才回落 `~/.codex`。
    let sandboxed = std::env::var_os("UKING_TEST_HOME").is_some_and(|p| !p.is_empty());
    let codex = std::env::var("CODEX_HOME")
        .ok()
        .filter(|s| !sandboxed && !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".codex"));
    // Hermes：认 `skills/<分类>/<名字>/` 的嵌套约定，`hermes skills list` 能把我们释放进去的包
    // 全列出来（`enabled`、分类 `aigc`），**不需要补 `metadata.hermes.tags`**
    // （对照组：Hermes 自带的 hyperframes 也没有该字段，同样被认）。
    //
    // Hermes 读取 HERMES_HOME，未设置时会探测实际配置目录，最后按平台回退。
    // Windows 的默认家目录可能与旧版 U-King 的安装目录重合，不能另拼一个投放路径。
    // 全部包落在 `skills/aigc/` 这一个分类下。分类名对 uking-ppt / uking-cad 这些其实不贴切，
    // 但**别顺手改** —— 改了等于把客户机上已释放的那份变成孤儿副本，收益只是分类好看一点。
    let hermes = crate::installer::hermes_config_dir();
    let dsh = crate::installer::dsh_home_dir();
    let agy = home.join(".gemini").join("config");
    vec![
        // Claude Code：~/.claude/skills/uking-aigc（官方 skills 目录，已验证）
        SkillTarget {
            label: "Claude Code",
            parent: home.join(".claude").join("skills"),
            installed: home.join(".claude").is_dir(),
        },
        SkillTarget {
            label: "Codex",
            installed: codex.is_dir(),
            parent: codex.join("skills"),
        },
        // OpenClaw / ClawX：agent 从 ~/.openclaw/skills 自动发现（已验证）
        SkillTarget {
            label: "OpenClaw/ClawX",
            parent: home.join(".openclaw").join("skills"),
            installed: home.join(".openclaw").is_dir(),
        },
        // ★ `~/.agents/skills/` —— **跨 harness 的 Agent Skills 标准目录**（agentskills.io/specification），
        // 不是某一家的私有路径。pi 明确实现了这个标准并从这里加载（包内 docs/skills.md 写着，
        // 2026-08-03 本机实测过：往里放一个带虚构税号的技能，`pi -p` 问报销问题，它一字不差答出来了）。
        // 其它遵循同一标准的 agent 顺带受益，一份多投，不用我们逐家适配。
        SkillTarget {
            label: "pi（Agent Skills 标准目录）",
            parent: home.join(".agents").join("skills"),
            installed: home.join(".pi").is_dir() || (!sandboxed && crate::installer::tool_installed("pi")),
        },
        // DSH loads its own skills before the shared Agent Skills directory.
        SkillTarget {
            label: "DSH",
            installed: dsh.is_dir() || (!sandboxed && crate::installer::tool_installed("dsh")),
            parent: dsh.join("skills"),
        },
        // Google Antigravity shares this global directory between the app and agy.
        SkillTarget {
            label: "Antigravity (agy)",
            installed: agy.is_dir() || home.join(".gemini/antigravity-cli").is_dir()
                || (!sandboxed && crate::installer::tool_installed("agy")),
            parent: agy.join("skills"),
        },
        SkillTarget {
            label: "Hermes",
            installed: hermes.is_dir(),
            parent: hermes.join("skills").join("aigc"),
        },
    ]
}

/// 旧版曾在 Windows 的本地应用数据目录投放技能。若 Hermes 的当前配置
/// 指向别处，这里只参与清理。若恰好相同，扫描时合并成一个目录。
fn legacy_skill_parents() -> Vec<PathBuf> {
    let mut v = Vec::new();
    #[cfg(windows)]
    {
        // 🔴 **沙箱优先**。这里原本直接读 `LOCALAPPDATA` —— 而 `UKING_TEST_HOME` 不重定向它，
        // 于是一次「沙箱内」的卸载测试真删掉了开发机上 `%LOCALAPPDATA%\hermes\skills\aigc\uking-ppt`
        // （2026-08-18 实测，本文件同一天已经因为 `home_dir()` 犯过一次同样的错）。
        //
        // 教训升级版：**认沙箱不能只认一个 env**。一个函数改对了不代表这个文件安全 ——
        // 只要还有第二处直接读环境变量拼路径，删除操作就还能逃出去。
        let local = match std::env::var("UKING_TEST_HOME") {
            Ok(t) if !t.trim().is_empty() => PathBuf::from(t).join("AppData").join("Local"),
            _ => match std::env::var("LOCALAPPDATA") {
                Ok(la) => PathBuf::from(la),
                Err(_) => return v,
            },
        };
        v.push(local.join("hermes").join("skills").join("aigc"));
    }
    v
}

/// 纯组合：投放点 + 历史错落点 → 卸载要扫的父目录。
/// 🔴 **不许按 `installed` 过滤** —— 工具被卸了、我们的包还躺在盘上，正是最需要扫到的情况。
///
/// 之所以把它拆成一个吃参数的纯函数，是为了能**脱离本机环境**测：开发机上多个工具全装着，
/// `installed` 恒为 true，直接测 `scan_parents()` 时「加个 `.filter(|t| t.installed)`」
/// 这个改法一点不变红（2026-08-11 变异验证实测过，确实不红）。
fn combine_scan_parents(targets: Vec<SkillTarget>, legacy: Vec<PathBuf>) -> Vec<PathBuf> {
    // 保留工具顺序，同一个实体路径只列出、备份或删除一次。
    let mut parents = Vec::new();
    for dir in targets.into_iter().map(|t| t.parent).chain(legacy) {
        if !parents.contains(&dir) {
            parents.push(dir);
        }
    }
    parents
}

/// 卸载扫描要覆盖的**全部**父目录。由 `uninstall_scan_covers_every_install_target` 用例守着。
fn scan_parents() -> Vec<PathBuf> {
    combine_scan_parents(skill_targets(), legacy_skill_parents())
}

/// 本 app 在本机**可能留下过**技能包的全部目录（当前落点 + 历史错落点），供卸载扫描。
pub fn all_skill_dirs_on_disk() -> Vec<PathBuf> {
    let mut v = Vec::new();
    for parent in scan_parents() {
        for name in pack_names() {
            let d = parent.join(name);
            if d.is_dir() {
                v.push(d);
            }
        }
    }
    v
}

/// **某一个**技能包当前在磁盘上的全部副本（各工具落点 + 历史错落点）。
///
/// 口径跟 [`all_skill_dirs_on_disk`] 完全一样，只是筛一个名字 —— 不另写一套扫描
/// （宪法第 8 条：同一事实存在几份就会漂移几份，这个模块为此已经翻过一次车）。
pub fn pack_dirs_on_disk(name: &str) -> Vec<PathBuf> {
    if !pack_names().contains(&name) {
        return Vec::new();
    }
    scan_parents()
        .into_iter()
        .map(|p| p.join(name))
        .filter(|d| d.is_dir())
        .collect()
}

/// 卸载**某一个**技能包：删掉它在各工具下的全部副本。
///
/// 🔴 为什么需要按包卸载（2026-08-18 客户反馈：「安装了太多预制 skill，还无法删除」）：
/// 在此之前本模块**只有装、没有拆** —— 16 个包一次性铺进客户的 `~/.claude/skills` 等落点，
/// 影核动作表里跟 skill 相关的只有 `runtime.skillpack.install` 一条。
/// 「安全卸载」页那条 `skills-in-tools` 是**全删**，粒度太粗：客户想删掉一个包，
/// 不该被迫把所有技能一起清掉。
///
/// **只删我们自己铺的包**（`pack_names()` 白名单，未知名字直接返回 0），
/// 绝不按 `uking-*` 泛匹配 —— 客户或第三方自己放的同前缀目录不归我们删。
pub fn uninstall_pack(name: &str) -> Result<(Vec<String>, Vec<String>), String> {
    let _guard = PACK_WRITES.lock().unwrap_or_else(|e| e.into_inner());
    if !pack_names().contains(&name) {
        return Err(format!("不认识这个技能包：{name}（只能卸载 U-King 自带的那几个）"));
    }
    let mut user = user_installed()?;
    let mut removed = Vec::new();
    let mut backups = Vec::new();
    for d in pack_dirs_on_disk(name) {
        if pristine_tree(&d) {
            std::fs::remove_dir_all(&d).map_err(|e| format!("无法移除 {}，请重试。{e}", d.display()))?;
        } else {
            // Preserve custom scripts, prior backups and any user output outside skill search paths.
            let parent = uking_home().join("skill-backups");
            std::fs::create_dir_all(&parent).map_err(|e| format!("创建技能备份目录失败。{e}"))?;
            let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
                .map_err(|e| e.to_string())?.as_nanos();
            let dest = parent.join(format!("{name}-{stamp}-{}", backups.len()));
            if dest.is_symlink() || dest.try_exists().map_err(|e| e.to_string())? {
                return Err("技能备份路径被占用，请重试。".to_string());
            }
            std::fs::rename(&d, &dest).map_err(|e| format!("无法备份 {}，已保留原目录。{e}", d.display()))?;
            backups.push(dest.display().to_string());
        }
        removed.push(d.display().to_string());
    }
    if user.iter().any(|u| u == name) {
        user.retain(|u| u != name);
        set_user_installed(&user)?;
    }
    Ok((removed, backups))
}

/// 2026-10-21 做减法：这 6 个技能包已下线（客户口径「不要那些 skill，作减法」）。
///
/// 它们不再编进新版本、也不再铺进任何工具；但**老客户机上已经铺出去的副本必须清掉** ——
/// 每个包的 SKILL.md 都会进 AI 的上下文，留着就是每轮多花钱。所以升级后由
/// [`prune_retired`] 从各落点精确删除（只认这几个名字，绝不 `uking-*` 泛匹配）。
pub const RETIRED_PACKS: &[&str] = &[
    "uking-vision",
    "uking-teamwork",
    "uking-web",
    "uking-mail",
    "uking-browse",
    "uking-pdf",
];

/// 自动清理只处理能逐项证明仍是发行原样的目录。用户添加的作品、备份和链接均保留。
fn pristine_tree(root: &Path) -> bool {
    fn check(dir: &Path, prefix: &str, ledger: &std::collections::HashMap<String, u64>) -> bool {
        let Ok(mut entries) = std::fs::read_dir(dir) else { return false };
        entries.all(|entry| {
            let Ok(entry) = entry else { return false };
            let Ok(kind) = entry.file_type() else { return false };
            let rel = format!("{prefix}{}", entry.file_name().to_string_lossy());
            if kind.is_dir() {
                let child = format!("{rel}/");
                return ledger.keys().any(|k| k.starts_with(&child)) && check(&entry.path(), &child, ledger);
            }
            kind.is_file() && (rel == SYNC_LEDGER || ledger.get(&rel).is_some_and(|h|
                std::fs::read(entry.path()).is_ok_and(|data| fnv1a(&data) == *h)))
        })
    }
    if root.is_symlink() || root.join(SYNC_LEDGER).is_symlink() { return false; }
    let ledger = read_ledger(root);
    ledger.contains_key("SKILL.md") && check(root, "", &ledger)
}

/// 启动仅升级用户已经装过、仍有同步记录的副本。整包跳过手改版本，避免半新半旧。
fn can_refresh(root: &Path, pack: &Pack) -> bool {
    if !root.join("SKILL.md").is_file() || root.is_symlink() || root.join("scripts").is_symlink()
        || root.join(SYNC_LEDGER).is_symlink() { return false; }
    let ledger = read_ledger(root);
    ledger.contains_key("SKILL.md") && pack.files.iter().all(|(rel, content)| {
        let file = root.join(rel);
        if file.is_symlink() { return false; }
        match std::fs::read(&file) {
            Ok(data) => data == content.as_bytes() || ledger.get(*rel) == Some(&fnv1a(&data)),
            Err(e) => e.kind() == std::io::ErrorKind::NotFound && !ledger.contains_key(*rel),
        }
    })
}

/// 把已下线技能包从本机各落点清掉，返回删掉的目录数。幂等，失败只记日志不拦启动。
pub fn prune_retired() -> usize {
    let mut removed = 0usize;
    for parent in scan_parents() {
        for name in RETIRED_PACKS {
            let d = parent.join(name);
            if !d.is_dir() || !pristine_tree(&d) {
                continue;
            }
            match std::fs::remove_dir_all(&d) {
                Ok(()) => {
                    removed += 1;
                    crate::ulog::write("skillpack", &format!("已下线技能包已清理: {}", d.display()));
                }
                Err(e) => crate::ulog::write("skillpack", &format!("清理已下线包 {} 失败: {e}", d.display())),
            }
        }
    }
    removed
}
/// **开箱默认铺的技能包 —— 现在是空的（2026-10-22 用户口径：「把费 token 的地方删了」）。**
///
/// 历史：16 → 4 → 3（1.4.9）→ **0**。每一次减的依据都一样：这些包的 `SKILL.md` 会进
/// AI 每一个会话的上下文，是客户看不见的固定开销；而它们提供的产出能力（PPT / Word /
/// Excel / CAD…）软件自己的动作本来就直接调 `~/.uking/skills` 里的脚本，**不经过 AI、不花 token**。
///
/// [`prune_non_default`] 会照这张表把**以前铺过、客户没手装过**的包从各工具目录里清掉；
/// 想用的客户仍可在「技能包」页按需装（[`install_pack`]，会记进 `skills-user.json`，
/// 启动清理时跳过）。
const DEFAULT_PACKS: &[&str] = &[];

/// 用户手动装过的包（「技能包」页点装）。启动同步时**不能把它们删掉** ——
/// 客户自己装的东西被我们每次启动清掉，比多装坏得多。
const USER_PACKS_FILE: &str = "skills-user.json";

fn user_installed() -> Result<Vec<String>, String> {
    let p = uking_home().join(USER_PACKS_FILE);
    // Only a missing ledger means "no previous choices". Never prune on corrupt/unreadable data.
    if p.is_symlink() {
        return Err("技能安装记录是链接，已保留原文件。".to_string());
    }
    match std::fs::read(&p) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|_| format!("技能安装记录损坏，已暂停修改。请检查 {}", p.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(format!("读取技能安装记录失败，已暂停修改。{e}")),
    }
}

fn set_user_installed(list: &[String]) -> Result<(), String> {
    let dir = uking_home();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let bytes = serde_json::to_vec(list).map_err(|e| e.to_string())?;
    write_verified(&dir.join(USER_PACKS_FILE), &bytes, false)
}

/// 1.4.7–1.4.9 期间**开箱默认铺过**的包 —— 升级时必须从 AI 工具目录里清掉
/// （客户从没点名要它们；每个包的 SKILL.md 都会进每轮上下文）。
///
/// 🔴 这是**历史事实清单**，不是「我们想删谁」；要动先想清楚后果。
const LEGACY_DEFAULT_PACKS: &[&str] = &["uking-aigc", "uking-office-read", "uking-workbench"];

/// 启动清理（2026-10-21 起）。
///
/// 🔴 2026-10-22 修正了 1.4.9 的两个坑（客户会踩）：
///  ① **1.4.9 之前手装的包没有账本记录**（`skills-user.json` 是 1.4.9 才有的）——原来
///     「非默认就删」会把它们当成我们铺的删掉，而 1.4.9 更新说明写的是「你自己手动装过的
///     技能包不会被清理」。现在：**盘上有、账本没有、又不是历史默认包**的，先记进账本当
///     客户自己装的保护起来（宁可不删，不可误删）。
///  ② 只清 [`LEGACY_DEFAULT_PACKS`]（1.4.7–1.4.9 默认铺过的那 3 个）；其余一律保留。
///
/// 只删精确包名，绝不 `uking-*` 泛匹配（同 uninstall_pack 的纪律）。
fn prune_non_default(user: &mut Vec<String>, parents: &[PathBuf]) -> usize {
    // ① 先「认领」：1.4.9 之前手装的包没有账本，按磁盘存在与否认作客户自己装的。
    let mut adopted = 0usize;
    for name in pack_names() {
        if user.iter().any(|u| u == name) || LEGACY_DEFAULT_PACKS.contains(&name) {
            continue;
        }
        if !parents.iter().any(|p| p.join(name).join("SKILL.md").is_file()) {
            continue;
        }
        user.push(name.to_string());
        adopted += 1;
    }
    if adopted > 0 {
        if let Err(e) = set_user_installed(user) {
            crate::ulog::write("skillpack", &format!("无法记录已装技能，已跳过清理。{e}"));
            return 0;
        }
        crate::ulog::write("skillpack", &format!("认领 {adopted} 个客户自装技能包（保护，不参与清理）"));
    }

    // ② 只清历史默认包（客户后来自己手装回来的跳过）。
    let mut removed = 0usize;
    for parent in parents {
        for name in LEGACY_DEFAULT_PACKS {
            if user.iter().any(|u| u == *name) {
                continue;
            }
            let d = parent.join(name);
            if !d.is_dir() || !pristine_tree(&d) {
                continue;
            }
            match std::fs::remove_dir_all(&d) {
                Ok(()) => {
                    removed += 1;
                    crate::ulog::write("skillpack", &format!("历史默认技能包已从 AI 目录清掉: {}", d.display()));
                }
                Err(e) => crate::ulog::write("skillpack", &format!("清理历史默认包 {} 失败: {e}", d.display())),
            }
        }
    }
    removed
}
/// 把技能包拷进**已装**的 AI 工具各自的 skills 目录。
/// 这样客户「只点了复制说明、没手动拷文件夹」也能让 AI 直接发现脚本（治路径发现痛点）。
/// best-effort：某个失败不影响其它。目录表见 [`skill_targets`]。
/// 返回 (工具名, 安装路径, experimental) 成功列表。`experimental=true` 表示「文件拷进去了，
/// 但尚未真机验证该工具是否认这个 skills 目录/SKILL.md 机制」——前端据此如实标注，不对客户假承诺。
pub fn install_into_tools() -> Vec<(String, String, bool)> {
    let _guard = PACK_WRITES.lock().unwrap_or_else(|e| e.into_inner());
    let mut done = Vec::new();
    let mut user = match user_installed() {
        Ok(user) => user,
        Err(e) => {
            crate::ulog::write("skillpack", &e);
            return done;
        }
    };
    let pruned = prune_retired();
    if pruned > 0 {
        crate::ulog::write("skillpack", &format!("启动同步：清掉 {pruned} 个已下线技能包目录"));
    }
    let slimmed = prune_non_default(&mut user, &scan_parents());
    if slimmed > 0 {
        crate::ulog::write(
            "skillpack",
            &format!("启动同步：清掉 {slimmed} 个历史默认技能包目录（客户自装的已认领，不动）"),
        );
    }
    for target in skill_targets().into_iter().filter(|t| t.installed) {
        for pack in PACKS {
            let root = target.parent.join(pack.name);
            if !DEFAULT_PACKS.contains(&pack.name) {
                if !user.iter().any(|name| name == pack.name) || !root.is_dir() { continue; }
                if !can_refresh(&root, pack) {
                    crate::ulog::write("skillpack", &format!("{} · {} 保留本地版本", target.label, pack.name));
                    continue;
                }
            }
            match write_pack(pack, &target.parent) {
                Ok((path, stat)) if stat.written > 0 => done.push((target.label.to_string(), path, false)),
                Ok(_) => {}
                Err(e) => crate::ulog::write("skillpack", &format!("{} · {} 更新失败: {e}", target.label, pack.name)),
            }
        }
    }
    done
}

/// 装**某一个**技能包进各已装工具（`uninstall_pack` 的反面）。
///
/// 🔴 有了按包卸载就必须有按包安装，否则删完想装回来只能把 16 个全铺一遍 ——
/// 那等于「用户自己定」只定得了一半（用户 2026-08-18：「能删能装就行，用户自己定」）。
///
/// 复用 `write_pack` / `skill_targets`：落点口径只此一份，别再写第二套。
pub fn install_pack(name: &str) -> Result<Vec<String>, String> {
    let _guard = PACK_WRITES.lock().unwrap_or_else(|e| e.into_inner());
    let pack = PACKS
        .iter()
        .find(|p| p.name == name)
        .ok_or_else(|| format!("不认识这个技能包：{name}"))?;
    let mut user = user_installed()?;
    let targets: Vec<_> = skill_targets().into_iter().filter(|t| t.installed).collect();
    let (default_dir, _) = write_pack(pack, &uking_home().join("skills"))?;
    // Persist the choice before writing tool copies. Startup never installs absent folders.
    if !targets.is_empty() && !user.iter().any(|u| u == name) {
        user.push(name.to_string());
        set_user_installed(&user)?;
    }
    let mut done = vec![default_dir];
    let mut failures = Vec::new();
    for target in targets {
        match write_pack(pack, &target.parent) {
            Ok((path, _)) => done.push(path),
            Err(e) => failures.push(format!("{} · {e}", target.label)),
        }
    }
    if !failures.is_empty() {
        return Err(format!("已装入 {} 个工具，以下位置未完成。{}", done.len() - 1, failures.join(" / ")));
    }
    Ok(done)
}

/// 每个自带技能包当前的状态 —— 给「用户自己定装哪些」的界面用。
///
/// `installed` 的判据是**磁盘上真有那个目录**（`pack_dirs_on_disk` 非空），
/// 不是「我们调过 install」：调过不等于装成了（`install_into_tools` 是 best-effort，
/// 单个失败只记日志不报错），而客户看的是「现在到底有没有」。
pub fn pack_status() -> Vec<(String, String, bool, usize)> {
    let cat: std::collections::HashMap<String, String> = skill_catalog().into_iter().collect();
    let parents = scan_parents();
    PACKS
        .iter()
        .map(|p| {
            let dirs = parents.iter().filter(|d| d.join(p.name).join("SKILL.md").is_file()).count();
            (
                p.name.to_string(),
                cat.get(p.name).cloned().unwrap_or_default(),
                dirs > 0,
                dirs,
            )
        })
        .collect()
}

/// 在资源管理器(Windows)/Finder(macOS) 里打开目录。**自带极小实现，不抽 install.rs、不复用**
/// —— 保持本模块整块可插拔（对齐 video.rs 自带 base64/HTTP 包装的「叶子工具自包含」）。
/// explorer/open 是 GUI 进程、不弹黑窗，无需 CREATE_NO_WINDOW。best-effort，失败静默。
pub fn reveal_dir(path: &str) {
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("explorer").arg(path).spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg(path).spawn();
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = std::process::Command::new("xdg-open").arg(path).spawn();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn udrama_catalog_install_and_reinstall() {
        let sb = crate::testsandbox::enter("skillpack-udrama", &[".claude"]);
        let root = sb.root().join(".claude/skills/udrama");
        std::fs::create_dir_all(root.parent().unwrap()).unwrap();
        assert!(skill_catalog().iter().any(|(name, desc)| name == "udrama" && desc.contains("MV")));
        assert!(!DEFAULT_PACKS.contains(&"udrama"));
        install_pack("udrama").unwrap();
        install_pack("udrama").unwrap();
        for (file, content) in UDRAMA.files {
            assert_eq!(std::fs::read_to_string(root.join(file)).unwrap(), *content);
        }
        assert!(pack_status().iter().any(|(name, _, installed, _)| name == "udrama" && *installed));
        uninstall_pack("udrama").unwrap();
        assert!(!root.join("SKILL.md").exists());
    }

    #[test]
    fn every_pack_exports_its_complete_script_directory() {
        for pack in PACKS {
            let folder = pack.name.trim_start_matches("uking-").replace('-', "");
            let scripts = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("skills").join(folder).join("scripts");
            let mut source = vec![];
            if scripts.exists() {
                for entry in std::fs::read_dir(&scripts).unwrap().flatten() {
                    let name = entry.file_name().to_string_lossy().into_owned();
                    if name.ends_with(".mjs") || name.ends_with(".py") || name.ends_with(".js") {
                        source.push(format!("scripts/{name}"));
                    }
                }
            }
            let mut bundled: Vec<_> = pack.files.iter().map(|(name, _)| name.to_string())
                .filter(|name| name.starts_with("scripts/")).collect();
            source.sort();
            bundled.sort();
            assert_eq!(source, bundled, "{} scripts", pack.name);
        }
    }

    /// 落点必须**问目标工具自己要**，不许自己拼。
    ///
    /// 🔴 守的是 pc-*** 那次回归（2026-08-05 才查出来）：13 个包全释放进了
    /// `%LOCALAPPDATA%\hermes\skills\aigc` —— Hermes 的**安装目录**，它运行时从不读。
    /// 更坏的是当初「实测全被认」是在开发机 shell 的 `HERMES_HOME` 残留下验的，
    /// 两个错误互相抵消了一次，于是错误结论被当成验证通过写进了注释。
    ///
    /// 客户侧的表现是**静默失效**：包确实躺在盘上、卸载也扫得到，但
    /// `hermes skills list` 里一个 `uking-*` 都没有 —— 功能等于没装，没有任何报错。
    /// 这类 bug 只有断言「落点 == 目标工具自己的解析结果」才拦得住。
    ///
    /// 🔴 **必须进 `with_sandbox`，哪怕它不需要沙箱目录。** 这条用例读的 `HERMES_HOME` /
    /// `USERPROFILE` 都是**进程级** env，而 `cargo test` 默认多线程 —— 它自己不拿锁，
    /// 就会在别的模块正把 env 指向各自沙箱的那一瞬间读到别人的值，于是「单独跑全绿、
    /// 一起跑偶尔红」。2026-08-24 实测：连跑两次，第一次这条红、第二次 398 全绿，
    /// **失败信息里的「实际值」还长得完全合理**（就是另一个沙箱的路径），
    /// 最容易被当成偶发忽略掉。`testsandbox` 模块头的约定写得很清楚：
    /// 凡是碰进程级 env 的用例（**包括只读的**）一律走这把全进程唯一的锁。
    #[test]
    fn hermes_drop_point_follows_hermes_own_resolution() {
        crate::testsandbox::with_sandbox("skillpack-hermes-drop-point", &[], |_| {
            let targets = skill_targets();
            let h = targets.iter().find(|t| t.label == "Hermes").expect("必须有 Hermes 落点");
            assert_eq!(
                h.parent,
                crate::installer::hermes_config_dir().join("skills").join("aigc"),
                "Hermes 落点必须跟着 hermes_config_dir()（HERMES_HOME → ~/.hermes）走，别自己拼路径"
            );
        });
    }

    #[cfg(windows)]
    #[test]
    fn legacy_localappdata_is_uninstall_only_when_hermes_uses_another_home() {
        crate::testsandbox::with_sandbox("hermes-other-home", &[".hermes"], |home| {
            let old = home.join("AppData/Local/hermes/skills/aigc");
            assert_eq!(legacy_skill_parents(), vec![old.clone()]);
            let targets = skill_targets();
            let hermes = targets.iter().find(|t| t.label == "Hermes").unwrap();
            assert_eq!(hermes.parent, home.join(".hermes/skills/aigc"));
            assert!(hermes.installed);
            assert!(!targets.iter().any(|t| t.parent == old));
            assert!(scan_parents().contains(&old));
        });
    }

    // 合成小包，别用真包：真包内容会随发版变，测试就跟着漂。
    const V1: Pack = Pack {
        name: "t-vision",
        files: &[("SKILL.md", "v1\n"), ("scripts/a.mjs", "aaa\n")],
    };
    // 只有 SKILL.md 变了 —— 模拟一次「我们发了新版」
    const V2: Pack = Pack {
        name: "t-vision",
        files: &[("SKILL.md", "v2\n"), ("scripts/a.mjs", "aaa\n")],
    };

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!(
            "uking-skillpack-test-{tag}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// 这条测试守的是本模块最贵的那个 bug：开机同步**静默吃掉**客户（或我们自己）
    /// 对技能的修改。2026-08-08 它真的发生过一次 —— 改好的看图技能被同步整个覆盖回旧版，
    /// 现场没有任何提示、没有留底。所以四种情形一次全断言，别拆散。
    #[test]
    fn sync_never_silently_clobbers_user_edits() {
        let parent = tmp("clobber");

        // ① 首次写入：两个文件都是新建
        let (root, s) = write_pack(&V1, &parent).unwrap();
        let root = PathBuf::from(root);
        assert_eq!(s, SyncStat { written: 2, skipped: 0, preserved: 0 }, "首次应全部新写");

        // ② 原样再同步一次：内容一致 → 一个字节都不该动
        let (_, s) = write_pack(&V1, &parent).unwrap();
        assert_eq!(s, SyncStat { written: 0, skipped: 2, preserved: 0 }, "没变就不该重写");

        // ③ 我们自己发新版：SKILL.md 升级、a.mjs 没变 → 直接覆盖，**不留底**
        let (_, s) = write_pack(&V2, &parent).unwrap();
        assert_eq!(s, SyncStat { written: 1, skipped: 1, preserved: 0 }, "我们写的旧版可直接升级");
        assert_eq!(std::fs::read_to_string(root.join("SKILL.md")).unwrap(), "v2\n");
        assert!(!root.join("SKILL.md.uking-bak").exists(), "我们自己的旧版不该产生留底");

        // ④ 客户动手改了 → 必须留底再覆盖，且留底里是**客户那份**
        std::fs::write(root.join("SKILL.md"), "客户自己加的一段\n").unwrap();
        let (_, s) = write_pack(&V2, &parent).unwrap();
        assert_eq!(s, SyncStat { written: 0, skipped: 1, preserved: 1 }, "客户改过的要计入 preserved");
        assert_eq!(
            std::fs::read_to_string(root.join("SKILL.md.uking-bak")).unwrap(),
            "客户自己加的一段\n",
            "留底必须是客户那份，不是我们的版本"
        );
        assert_eq!(std::fs::read_to_string(root.join("SKILL.md")).unwrap(), "v2\n");

        let _ = std::fs::remove_dir_all(&parent);
    }

    /// 老客户机上早就有技能文件、但没有账本 —— 这时**不能假设是我们写的**，
    /// 必须当客户改过来处理（保守留底）。首次升级会多出一批 .uking-bak，这是故意的。
    #[test]
    fn preexisting_files_without_ledger_are_treated_as_user_owned() {
        let parent = tmp("noledger");
        let root = parent.join(V1.name);
        std::fs::create_dir_all(root.join("scripts")).unwrap();
        std::fs::write(root.join("SKILL.md"), "来路不明的旧内容\n").unwrap();

        let (_, s) = write_pack(&V1, &parent).unwrap();
        assert_eq!(s.preserved, 1, "没有账本可对 → 保守当作客户的文件");
        assert_eq!(
            std::fs::read_to_string(root.join("SKILL.md.uking-bak")).unwrap(),
            "来路不明的旧内容\n"
        );
        let _ = std::fs::remove_dir_all(&parent);
    }

    /// 装和卸必须共用同一张目录表 —— 这条守的是「**卸载扫不到自己装的东西**」。
    ///
    /// 2026-08-11 之前 `cleanup.rs` 自己硬编码了一份，只认 `.claude` / `.openclaw` + 一个
    /// 已知的 Hermes 错落点。开发机实测：`~/.codex/skills` 14 个包、`~/.agents/skills` 14 个包
    /// **一个都扫不到**，「安全卸载」报干净而盘上留着 28 个目录。
    #[test]
    fn hermes_current_and_legacy_home_may_be_the_same_directory() {
        let parent = PathBuf::from("demo").join("hermes").join("skills").join("aigc");
        let current = SkillTarget { label: "Hermes", parent: parent.clone(), installed: true };
        let scanned = combine_scan_parents(vec![current], vec![parent.clone()]);
        assert_eq!(scanned, vec![parent], "同一个目录只能备份或删除一次");
    }

    #[test]
    fn uninstall_scan_covers_every_install_target() {
        // ① 合成输入，故意让工具「没装」—— 这一段才是真正守住「按 installed 过滤」那个改法的。
        //    拿本机真实那张表测不出来：开发机上多个工具全装着，过滤掉的是空集。
        let scanned = combine_scan_parents(
            vec![
                SkillTarget { label: "装了的", parent: PathBuf::from("/x/a"), installed: true },
                SkillTarget { label: "没装的", parent: PathBuf::from("/x/b"), installed: false },
            ],
            vec![PathBuf::from("/x/legacy")],
        );
        assert!(scanned.contains(&PathBuf::from("/x/a")));
        assert!(
            scanned.contains(&PathBuf::from("/x/b")),
            "工具没装 ≠ 盘上没残留 —— 卸载扫描不许按 installed 过滤"
        );
        assert!(scanned.contains(&PathBuf::from("/x/legacy")), "历史错落点必须扫得到");

        // ② 真实那张表也过一遍：每个投放点都在卸载扫描范围内。
        //
        // 🔴 **必须进沙箱**（2026-08-11 修）：`scan_parents()` 和 `skill_targets()` 各自
        // 读一次环境（HOME / HERMES_HOME）来解析路径。裸跑时另一个测试会在这两次调用之间
        // 把 `UKING_TEST_HOME` 指到它自己的沙箱，于是两份快照来自不同的 home，断言当场炸：
        //
        //     投放点「Hermes」不在卸载扫描表里：
        //     …\Temp\uking-test-provider-list-per-tool-order\.hermes\skills\aigc
        //                    ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^ 别的测试的沙箱名，铁证
        //
        // 实测 4 跑 2 红。**这不是「本机装了什么」的问题，是并行测试串了 env** ——
        // 走 `testsandbox` 这把全进程唯一的锁（模块头写着「一律走 with_sandbox，
        // 不要自己 set_var，也不要再起第二把锁」），env 在这一段里独占且稳定。
        //
        // 进沙箱不削弱这条断言：它守的是「装的每个点都在卸载扫描范围内」这个**不变量**，
        // 跟 home 具体指向哪儿无关；反倒因为不再受宿主环境影响而变得确定。
        crate::testsandbox::with_sandbox("skillpack-uninstall-scan", &[], |_| {
            let scanned = scan_parents();
            for t in skill_targets() {
                assert!(
                    scanned.contains(&t.parent),
                    "投放点「{}」不在卸载扫描表里：{}",
                    t.label,
                    t.parent.display()
                );
            }
            // ③ 当前沙箱里的 Hermes 目录与历史路径不同，旧目录只参加卸载。
            for legacy in legacy_skill_parents() {
                assert!(
                    scanned.contains(&legacy),
                    "历史错落点 {} 必须仍被扫到，否则老客户机上的孤儿副本清不掉",
                    legacy.display()
                );
                assert!(
                    !skill_targets().iter().any(|t| t.parent == legacy),
                    "沙箱中另有 Hermes 家目录，不应投放到 {}",
                    legacy.display()
                );
            }
            // ④ 表不能悄悄缩水 —— 返回 0 条也算绿是这类扫描的老盲区
            assert!(skill_targets().len() >= 5, "投放点数量不该缩水");
        });
    }

    #[test]
    fn ledger_roundtrips_and_ignores_garbage_lines() {
        let parent = tmp("ledger");
        let (root, _) = write_pack(&V1, &parent).unwrap();
        let root = PathBuf::from(root);
        let m = read_ledger(&root);
        assert_eq!(m.get("SKILL.md"), Some(&fnv1a(b"v1\n")));
        // 账本被写坏一行不该让整份作废（否则一个坏字节就把全部文件判成「客户改过」）
        std::fs::write(root.join(SYNC_LEDGER), "SKILL.md\tzzzz\n垃圾行\nscripts/a.mjs\t0000000000000001\n").unwrap();
        let m = read_ledger(&root);
        assert!(m.get("SKILL.md").is_none(), "坏哈希该被丢掉");
        assert_eq!(m.get("scripts/a.mjs"), Some(&1u64));
        let _ = std::fs::remove_dir_all(&parent);
    }


    /// 按包卸载：能真删、只删自己的、幂等。
    ///
    /// 🔴 这条守的是客户 2026-08-18 的原话「安装了太多预制 skill，还无法删除……要能删，真删」。
    /// 在此之前本模块**只有装、没有拆**，影核动作表里跟 skill 相关的只有 install 一条。
    ///
    /// 三件事一次断言，别拆散 —— 它们互为对方的安全网：
    ///  1. **真删**：磁盘上那个目录没了（不是标记成隐藏、不是只删 SKILL.md）
    ///  2. **只删自己的**：白名单之外的名字一律 Err，绝不按 `uking-*` 泛匹配 ——
    ///     客户或第三方自己放的同前缀目录不归我们删（这台开发机上 `~/.claude/skills`
    ///     58 个目录里就有 39 个不是我们的）
    ///  3. **幂等**：已经没了再调一次照样 Ok、removed 为空。契约里声明了幂等就得兑现，
    ///     否则重试会变成报错（`actions.rs` 那条「只登记 idempotent 的写」）
    #[test]
    fn uninstall_pack_removes_only_our_own_and_is_idempotent() {
        let sb = crate::testsandbox::enter("skillpack-uninstall", &[".claude/skills"]);
        let skills = sb.root().join(".claude").join("skills");

        // 拿一个真包名（白名单里的）建目录，外加一个**同前缀但不是我们的**
        let ours = pack_names()[0];
        let theirs = "uking-someone-elses";
        for n in [ours, theirs] {
            std::fs::create_dir_all(skills.join(n)).unwrap();
            std::fs::write(skills.join(n).join("SKILL.md"), "x").unwrap();
        }

        // ② 只删自己的：白名单外的名字必须被拒，且**目录原封不动**
        assert!(uninstall_pack(theirs).is_err(), "把不是我们的包也当自己的删了");
        assert!(skills.join(theirs).is_dir(), "拒绝了却还是把人家的目录删了");

        // ① 真删
        let (removed, backups) = uninstall_pack(ours).expect("卸载自家包不该失败");
        assert!(!removed.is_empty(), "说卸载成功却一个目录都没删：{removed:?}");
        assert!(!skills.join(ours).exists(), "目录还在 —— 「删除」是假的");

        // ③ 幂等
        assert_eq!(backups.len(), 1);
        assert_eq!(std::fs::read_to_string(PathBuf::from(&backups[0]).join("SKILL.md")).unwrap(), "x");
        let (again, _) = uninstall_pack(ours).expect("重复卸载必须成功（契约声明了幂等）");
        assert!(again.is_empty(), "第二次卸载不该报删了东西：{again:?}");

        // 人家的还在
        assert!(skills.join(theirs).is_dir(), "顺手把不是我们的删了");
    }

    /// 开箱**一个技能包都不铺**（2026-10-22 用户口径：「把费 token 的地方删了」）。
    ///
    /// 守三件事：
    /// ① 真跑一遍 `install_into_tools` 之后，AI 工具目录里**不出现我们新铺的包**；
    /// ② **历史默认包被清掉**（1.4.7–1.4.9 铺过的那 3 个），但**客户 1.4.9 之前手装的包
    ///    不能被误删** —— 1.4.9 的「非默认就删」把没有账本的手装包一起删了，这里守着别复现；
    /// ③ `pack_names()` 仍是全量、任意一个包仍装得回来。
    #[test]
    fn default_install_deploys_nothing_but_all_packs_stay_available() {
        let sb = crate::testsandbox::enter("skillpack-default", &[".claude"]);
        // 让 skill_targets 认为 Claude 装了：造出它的 skills 父目录的上级
        let claude = sb.root().join(".claude");
        std::fs::create_dir_all(claude.join("skills")).unwrap();

        assert!(DEFAULT_PACKS.is_empty(), "开箱默认包必须是空的（省每轮上下文）");
        assert!(!pack_names().is_empty(), "技能包总表不能空 —— 装不回来才是真退步");

        // 造两个「旧版本留下的」目录：一个历史默认包（应清掉）、一个客户手装的包（应保留并记账）。
        let legacy = claude.join("skills").join("uking-aigc");
        write_pack(&AIGC, legacy.parent().unwrap()).unwrap();
        let manual = claude.join("skills").join("uking-ppt");
        std::fs::create_dir_all(&manual).unwrap();
        std::fs::write(manual.join("SKILL.md"), "客户手装").unwrap();

        let _ = install_into_tools();
        assert!(pack_dirs_on_disk("uking-aigc").is_empty(), "历史默认包没清掉 —— 每轮白背一份 SKILL.md");
        assert_eq!(pack_dirs_on_disk("uking-ppt").len(), 1, "1.4.9 之前手装的包被误删了（1.4.9 的坑）");
        assert!(
            user_installed().unwrap().iter().any(|u| u == "uking-ppt"),
            "手装包应被认领进账本，下次启动才不会又删"
        );

        // 再启动一次也不能把它删掉（账本生效）
        let _ = install_into_tools();
        assert!(!pack_dirs_on_disk("uking-ppt").is_empty(), "第二次启动把客户手装的包删了");

        // 想用的仍装得回来（这半边不能丢）
        let optional = pack_names()[0];
        assert!(!install_pack(optional).unwrap().is_empty(), "技能包装不回来了：{optional}");
        assert!(!pack_dirs_on_disk(optional).is_empty(), "说装上了但磁盘上没有：{optional}");
    }

    #[test]
    fn startup_updates_only_existing_unmodified_opted_in_tool_copies() {
        let sb = crate::testsandbox::enter("skillpack-refresh", &[".claude", ".dsh", ".gemini", ".pi"]);
        let home = sb.root();
        let claude = home.join(".claude/skills");
        let dsh = home.join(".dsh/skills");
        let agy = home.join(".gemini/config/skills");
        let pi = home.join(".agents/skills");
        let old = Pack { name: "uking-aigc", files: &[("SKILL.md", "old"), ("scripts/gen-music.mjs", "v1")] };
        for parent in [&claude, &dsh, &agy, &pi] { write_pack(&old, parent).unwrap(); }
        set_user_installed(&["uking-aigc".into()]).unwrap();
        let edited = dsh.join(old.name);
        std::fs::write(edited.join("SKILL.md"), "custom").unwrap();
        std::fs::write(claude.join(old.name).join("demo.mp3"), "user data").unwrap();
        std::fs::remove_dir_all(pi.join(old.name)).unwrap();
        let synced = install_into_tools();
        assert_eq!(synced.len(), 2);
        for parent in [&claude, &agy] {
            let dir = parent.join(old.name);
            assert!(dir.join("scripts/music-job.mjs").is_file());
            assert_eq!(std::fs::read_to_string(dir.join("scripts/gen-music.mjs")).unwrap(),
                include_str!("../skills/aigc/scripts/gen-music.mjs"));
        }
        assert_eq!(std::fs::read_to_string(claude.join(old.name).join("demo.mp3")).unwrap(), "user data");
        assert_eq!(std::fs::read_to_string(edited.join("SKILL.md")).unwrap(), "custom");
        assert!(!edited.join("scripts/music-job.mjs").exists());
        assert!(!pi.join(old.name).exists());
        assert!(install_into_tools().is_empty());
        let dirs = install_pack(old.name).unwrap();
        // Compare path components. Windows can display the same path with mixed separators.
        let actual: Vec<_> = dirs.iter().map(PathBuf::from).collect();
        assert!(actual.contains(&edited));
        assert!(actual.contains(&agy.join(old.name)));
        assert!(edited.join("scripts/music-job.mjs").is_file());
        assert_eq!(std::fs::read_to_string(edited.join("SKILL.md.uking-bak")).unwrap(), "custom");
    }

    #[test]
    fn damaged_install_ledger_never_counts_as_an_empty_selection() {
        let sb = crate::testsandbox::enter("skillpack-invalid-ledger", &[".claude", ".uking"]);
        let parent = sb.root().join(".claude/skills");
        let (managed, _) = write_pack(&AIGC, &parent).unwrap();
        let record = uking_home().join(USER_PACKS_FILE);
        std::fs::write(&record, "[").unwrap();
        assert!(install_into_tools().is_empty());
        assert!(install_pack(AIGC.name).is_err());
        assert!(uninstall_pack(AIGC.name).is_err());
        assert!(PathBuf::from(managed).join("SKILL.md").is_file());
        assert_eq!(std::fs::read_to_string(record).unwrap(), "[");
    }

    #[test]
    fn removal_preserves_user_files_and_does_not_restore_the_pack_on_restart() {
        let sb = crate::testsandbox::enter("skillpack-preserve", &[".claude", ".dsh"]);
        install_pack(AIGC.name).unwrap();
        let root = sb.root().join(".claude/skills/uking-aigc");
        for version in ["first edit", "second edit"] {
            std::fs::write(root.join("SKILL.md"), version).unwrap();
            install_pack(AIGC.name).unwrap();
        }
        std::fs::write(root.join("demo.mp3"), "demo output").unwrap();
        let (removed, backups) = uninstall_pack(AIGC.name).unwrap();
        assert_eq!(removed.len(), 2);
        assert_eq!(backups.len(), 1);
        let saved = PathBuf::from(&backups[0]);
        assert_eq!(std::fs::read_to_string(saved.join("demo.mp3")).unwrap(), "demo output");
        assert_eq!(std::fs::read_to_string(saved.join("SKILL.md.uking-bak")).unwrap(), "first edit");
        assert_eq!(std::fs::read_to_string(saved.join("SKILL.md.uking-bak.2")).unwrap(), "second edit");
        assert!(install_into_tools().is_empty());
        assert!(pack_dirs_on_disk(AIGC.name).is_empty());
    }

    #[test]
    fn partial_install_reports_the_tool_that_could_not_be_written() {
        let sb = crate::testsandbox::enter("skillpack-partial", &[".claude", ".dsh"]);
        std::fs::write(sb.root().join(".dsh/skills"), "user file").unwrap();
        let e = install_pack(AIGC.name).unwrap_err();
        assert!(e.contains("DSH"));
        assert!(sb.root().join(".claude/skills/uking-aigc/SKILL.md").is_file());
        assert_eq!(std::fs::read_to_string(sb.root().join(".dsh/skills")).unwrap(), "user file");
        install_into_tools();
        assert!(sb.root().join(".claude/skills/uking-aigc/SKILL.md").is_file());
    }

    #[test]
    fn cleanup_keeps_unknown_skill_copies_and_extra_artifacts() {
        let sb = crate::testsandbox::enter("skillpack-foreign", &[".claude", ".dsh"]);
        let unmanaged = sb.root().join(".claude/skills/uking-aigc");
        std::fs::create_dir_all(&unmanaged).unwrap();
        std::fs::write(unmanaged.join("SKILL.md"), "my copy").unwrap();
        let (managed, _) = write_pack(&AIGC, &sb.root().join(".dsh/skills")).unwrap();
        let output = PathBuf::from(managed).join("scripts/output.mp3");
        std::fs::write(&output, "demo audio").unwrap();
        install_into_tools();
        assert_eq!(std::fs::read_to_string(unmanaged.join("SKILL.md")).unwrap(), "my copy");
        assert_eq!(std::fs::read_to_string(output).unwrap(), "demo audio");
    }

}
