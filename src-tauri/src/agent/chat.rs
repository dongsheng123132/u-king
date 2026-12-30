//! U-King 原生对话 —— Rust curl 流式调虾盘云 + **工具循环 + 审批模式**（copy Codex）。
//!
//! ## 审批模式（对齐 Codex：自动 / 全授权）
//! - `smart` 只自动新建隔离目录内的常用文档，其他写入和命令需要批准。
//! - `ask`  每步确认：写文件 / 跑命令都要用户点批准。
//! - `auto` 自动模式：写文件自动、跑命令仍要批准（Codex 的 Auto Edit）。
//! - `full` 全授权：写文件 + 跑命令都自动（Codex 的 Full Auto）。
//! **危险命令（格盘/关机/删系统盘等）无论哪个模式一律 Rust 端硬拦**——全授权也不放行。
//!
//! ## 安全（全在 Rust）
//! 文件/命令只在用户选的「工作文件夹」内动；`..`/绝对路径越界拒；命令走硬黑名单 + 超时 + 输出封顶。
//! 绝不信模型或前端传来的路径/命令。
//!
//! ## 工具
//! create_document（工作区内新成果）· uking_action（管理 U-King）·
//! list_dir/read_file（读，自动）· write_file（写，按模式审批）·
//! run_command（跑命令，按模式审批 + 硬黑名单；可用它跑 `claude -p`/`codex exec` 委派复杂编程给专业 agent）。

mod documents;

use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::ipc::Channel;

// 系统 ANSI 代码页解码是全仓公共能力，实现在 installer（装机侧也要解 cmd 的 GBK 输出）；这里只借用不复制。
use crate::installer::ansi_to_string;

/// 缺省端点 —— 虾盘云。**这是「默认」，不是「唯一」**（2026-08-21）。
///
/// 以前这里是个写死的 const，工作台对话就只能走虾盘云：客户自己有小米 TokenPlan / DeepSeek
/// 官方套餐，在「AI 设置」里配好了、四个 CLI 都切过去了，唯独工作台那个对话框还在拿
/// 设备钱包的 Key 打我们的端点。**我们把自己写进了别人的必经之路上。**
///
/// 现在端点由调用方给（`base_url`），不给才回落到这里。虾盘云仍是开箱默认 ——
/// 推荐可以，挡路不行。
const DEFAULT_ENDPOINT: &str = "https://api.u-claw.org.cn/v1/chat/completions";

/// 把供应商的 OpenAI base（`https://x/v1`）补成 chat completions 端点。
///
/// 已经指到 `/chat/completions` 的原样返回 —— 客户在「AI 设置」里填的可能是任一种，
/// 我们不该因为他多写/少写一截就把请求打到 404 上。空的一律回落默认端点：
/// **拿不准就走已知能用的那条**，别自己拼一个畸形 URL 再让客户去猜为什么不通。
fn chat_endpoint(base_url: Option<&str>) -> String {
    let b = base_url.unwrap_or("").trim().trim_end_matches('/').to_string();
    if b.is_empty() {
        return DEFAULT_ENDPOINT.to_string();
    }
    if b.ends_with("/chat/completions") {
        b
    } else {
        format!("{b}/chat/completions")
    }
}
const MAX_STEPS: usize = 8;
const MAX_READ_BYTES: usize = 200_000;
const MAX_CMD_OUTPUT: usize = 20_000;
const CMD_OUTPUT_HARD_CAP: usize = 200_000; // 缓冲上限（>MAX_CMD_OUTPUT，好留尾部给 head_tail 首尾截断）
const CMD_TIMEOUT_SECS: u64 = 60;
/// 子进程退出后留给 reader 线程的收尾窗口。
///
/// **不能无限等。** 管道读到 EOF 才结束，而常驻孙进程（`npm run dev`、守护进程、被
/// `claude -p` 拉起的子 CLI）继承着同一个写端 —— 命令本身退出了，EOF 也不会来。
/// 以前这里是裸 `join()`，于是整个工具轮卡死在「收尾」，`chat_interrupt` 也救不回来
/// （它只能杀 PID，杀不掉「等 EOF」这件事）。到点就撒手：`JoinHandle` 被 drop 即 detach，
/// 线程会随管道关闭自然结束，进程退出时一并回收。
const CMD_DRAIN_GRACE_MS: u64 = 2_000;

/// 等 reader 线程收尾，但**有截止时间**（见 `CMD_DRAIN_GRACE_MS`）。
/// 抽成独立函数是为了能直接测「卡住的句柄不会把调用方一起卡死」。
fn drain_readers(handles: Vec<std::thread::JoinHandle<()>>, grace: std::time::Duration) {
    let deadline = std::time::Instant::now() + grace;
    for handle in handles {
        while !handle.is_finished() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        if handle.is_finished() {
            let _ = handle.join();
        }
    }
}

const MAX_PRE_CANCELLED_TURNS: usize = 64;

#[derive(Default)]
struct ActiveRun {
    id: u64,
    turn_id: Option<String>,
    cancelled: bool,
    curl: Option<Child>,
    shell_stop: Option<super::process::Stop>,
}

#[derive(Default)]
struct RunRegistry {
    active: HashMap<String, ActiveRun>,
    /// Interrupts that arrived for a specific (task_id, turn_id) before chat_send registered.
    pre_cancelled: VecDeque<(String, String)>,
}

fn runs() -> &'static Mutex<RunRegistry> {
    static RUNS: OnceLock<Mutex<RunRegistry>> = OnceLock::new();
    RUNS.get_or_init(|| Mutex::new(RunRegistry::default()))
}

// 升级冻结链由 Windows 和 macOS 的自更新入口调用，Linux 没有自更新入口。
#[cfg_attr(target_os = "linux", allow(dead_code))]
pub(super) fn has_active_runs() -> bool {
    runs().lock().map_or(true, |reg| !reg.active.is_empty())
}

enum BeginRun {
    Started(ChatRun),
    PreCancelled,
}

struct ChatRun {
    task_id: String,
    id: u64,
}

impl ChatRun {
    fn begin(task_id: &str, turn_id: Option<String>) -> Result<BeginRun, String> {
        let mut reg = runs().lock().unwrap_or_else(|e| e.into_inner());
        crate::installer::allow_turn()?;
        if let Some(ref tid) = turn_id {
            if let Some(pos) = reg.pre_cancelled.iter().position(|(t, k)| t == task_id && k == tid) {
                reg.pre_cancelled.remove(pos);
                return Ok(BeginRun::PreCancelled);
            }
        }
        if reg.active.contains_key(task_id) {
            return Err("这个任务的上一轮还在收尾，请稍后重试。".into());
        }
        let id = next_id();
        reg.active.insert(task_id.to_string(), ActiveRun { id, turn_id, ..Default::default() });
        Ok(BeginRun::Started(Self { task_id: task_id.to_string(), id }))
    }

    fn update<T>(&self, f: impl FnOnce(&mut ActiveRun) -> T) -> Option<T> {
        let mut reg = runs().lock().unwrap_or_else(|e| e.into_inner());
        reg.active.get_mut(&self.task_id).filter(|run| run.id == self.id).map(f)
    }
}

impl Drop for ChatRun {
    fn drop(&mut self) {
        let mut reg = runs().lock().unwrap_or_else(|e| e.into_inner());
        if reg.active.get(&self.task_id).is_some_and(|run| run.id == self.id) {
            reg.active.remove(&self.task_id);
        }
    }
}

fn is_cancelled(task_id: &str) -> bool {
    runs().lock().unwrap_or_else(|e| e.into_inner())
        .active.get(task_id).is_some_and(|run| run.cancelled)
}

type PendingApproval = (String, Sender<bool>);

fn approvals() -> &'static Mutex<HashMap<String, PendingApproval>> {
    static A: OnceLock<Mutex<HashMap<String, PendingApproval>>> = OnceLock::new();
    A.get_or_init(|| Mutex::new(HashMap::new()))
}

fn next_id() -> u64 {
    static N: AtomicU64 = AtomicU64::new(1);
    N.fetch_add(1, Ordering::Relaxed)
}

#[cfg(windows)]
fn curl_command() -> std::process::Command {
    use std::os::windows::process::CommandExt;
    let mut c = std::process::Command::new(crate::installer::system_tool("curl"));
    c.creation_flags(0x0800_0000);
    c
}
#[cfg(not(windows))]
fn curl_command() -> std::process::Command {
    std::process::Command::new("curl")
}

fn curl_header_config(api_key: &str) -> Result<Vec<u8>, String> {
    if api_key.bytes().any(|byte| byte.is_ascii_control()) {
        return Err("API Key 含有不支持的控制字符".into());
    }
    let mut escaped = String::with_capacity(api_key.len());
    for ch in api_key.chars() {
        match ch {
            '\\' => escaped.push_str("\\\\"),
            '"' => escaped.push_str("\\\""),
            _ => escaped.push(ch),
        }
    }
    Ok(format!("header = \"Authorization: Bearer {escaped}\"\n").into_bytes())
}

struct RequestBodyFile(PathBuf);

impl Drop for RequestBodyFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn write_request_body(body: &[u8]) -> Result<RequestBodyFile, String> {
    use std::fs::OpenOptions;
    use std::io::Write as _;

    let dir = std::env::temp_dir();
    for _ in 0..8 {
        let path = dir.join(format!("uking-chat-{}-{}.json", std::process::id(), next_id()));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        match options.open(&path) {
            Ok(mut file) => {
                if let Err(error) = file.write_all(body).and_then(|_| file.flush()) {
                    let _ = std::fs::remove_file(&path);
                    return Err(format!("写入对话请求失败：{error}"));
                }
                return Ok(RequestBodyFile(path));
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(format!("创建对话请求文件失败：{error}")),
        }
    }
    Err("创建对话请求文件失败：临时名称冲突".into())
}

fn request_args(endpoint: &str, body_path: &Path) -> Vec<String> {
    vec![
        "-q".into(), // 不读取用户 curlrc（可能带 verbose/trace，导致 header 落日志）
        "-sS".into(),
        "-N".into(),
        "--proxy".into(),
        "".into(),
        "--connect-timeout".into(),
        "20".into(),
        "-m".into(),
        "300".into(),
        "-X".into(),
        "POST".into(),
        endpoint.into(),
        "--config".into(),
        "-".into(),
        "-H".into(),
        "Content-Type: application/json".into(),
        "--data-binary".into(),
        format!("@{}", body_path.display()),
    ]
}

fn redact_secret(text: &str, secret: &str) -> String {
    if secret.is_empty() { text.to_string() } else { text.replace(secret, "[已隐藏]") }
}

fn redact_json(value: &mut Value, secret: &str) {
    match value {
        Value::String(text) => {
            if !secret.is_empty() && text.contains(secret) {
                *text = text.replace(secret, "[已隐藏]");
            }
        }
        Value::Array(items) => items.iter_mut().for_each(|item| redact_json(item, secret)),
        Value::Object(fields) => fields.values_mut().for_each(|item| redact_json(item, secret)),
        _ => {}
    }
}

/// PATH 注入（复用 installer::search_paths，让 claude/codex/python/node 等在命令里能找到）。
fn path_env() -> String {
    let mut dirs: Vec<String> = crate::installer::search_paths(crate::installer::portable_node_dir().as_deref())
        .into_iter()
        .map(|p| p.display().to_string())
        .collect();
    if let Ok(sys) = std::env::var("PATH") {
        dirs.push(sys);
    }
    let sep = if cfg!(windows) { ";" } else { ":" };
    dirs.join(sep)
}

/// 危险命令硬黑名单（任何模式都拦，含全授权）。宁可误拦也不误放。
/// 先把空白归一（多空格/Tab → 单空格）——让 `rm  -rf   /`、`rm\t-rf /` 这种也命中子串规则，
/// 挡住"多加空格"绕过。子串匹配天然对 `timeout 30 rm -rf /` 这类外壳包裹也生效（内层仍是子串）。
fn is_dangerous(cmd: &str) -> bool {
    let c = cmd.to_lowercase().split_whitespace().collect::<Vec<_>>().join(" ");
    const BAD: &[&str] = &[
        // 格盘 / 分区 / 关机重启 / 系统修复
        "format ", "diskpart", "mkfs", "fdisk", "shutdown", "reboot", "chkdsk /f", "sfc /scannow",
        // 递归删根 / 删系统盘
        "rm -rf /", "rm -fr /", "rm -rf ~", "rm -rf .", "del /f /s /q c:", "rd /s /q c:",
        "rmdir /s /q c:", ":\\windows", "reg delete hklm", "cipher /w", "vol ",
        // 覆写块设备
        "> /dev/sd", "of=/dev/sd", "dd if=",
        // 下载即执行（管道进 shell / IEX）—— 一键中招最常见
        "| sh", "|sh", "| bash", "|bash", "| iex", "|iex", "iex(", "iex ", "invoke-expression",
        "certutil -urlcache", "bitsadmin /transfer",
        // 影卷/备份/启动项破坏 + fork 炸弹 + 全球可写
        "vssadmin delete", "wbadmin delete", "bcdedit /set", ":(){", "chmod -r 777", "chmod 777 /",
    ];
    BAD.iter().any(|b| c.contains(b))
}

/// 杀整棵进程树（不漏子/孙进程）。Windows 用 `taskkill /F /T /PID`——`cmd /C claude -p` 会派生
/// node 等孙进程，裸 `child.kill()` 只杀 cmd 会留孤儿；`/T` 连整棵树一起收。Unix 杀进程组兜底杀单进程。
/// 这个 pid 现在还在不在。给 `chat_inspect` 判「那份在跑记录是活的还是尸体」用。
///
/// **必须真的去问系统**，不能拿别的事实推：一开始我用「会话心跳里的 pid 是不是它」来判，
/// 结果任何一次 `action run` 自己也会刷新那份心跳 —— 于是一个**正在跑**的轮次被判成
/// `owner_alive:false`，进而被踢出 `stalled_now`，客户正卡着而动作回答「没有卡住的」。
/// 一个会说反话的诊断比没有诊断更坏。
///
/// 探不到就返回 `false`（保守：宁可说「那是残留」也不谎报「正在跑」）。
pub(crate) fn pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let out = std::process::Command::new(crate::installer::system_tool("tasklist"))
            .args(["/FI", &format!("PID eq {pid}"), "/NH"])
            .creation_flags(0x0800_0000)
            .output();
        // 没匹配到时 tasklist 打的是「信息: 没有运行的任务…」，里面不会有这个 pid
        return out
            .map(|o| String::from_utf8_lossy(&o.stdout).contains(&pid.to_string()))
            .unwrap_or(false);
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("/bin/kill").stdout(Stdio::null()).stderr(Stdio::null())
            .args(["-0", &pid.to_string()])
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
}

/// 命令输出截断：超长时保留「首一半 + 尾一半」，中间省略——只留头会把结尾的报错吞掉（借鉴 grok）。
pub(crate) fn head_tail(s: &str, cap: usize) -> String {
    if s.len() <= cap {
        return s.to_string();
    }
    let half = cap / 2;
    let mut h = half;
    while h > 0 && !s.is_char_boundary(h) {
        h -= 1;
    }
    let mut t = s.len() - half;
    while t < s.len() && !s.is_char_boundary(t) {
        t += 1;
    }
    let omitted = t.saturating_sub(h);
    format!("{}\n…（中间省略约 {} 字符，只保留首尾）…\n{}", &s[..h], omitted, &s[t..])
}

/// 识别不到的模式按严格模式处理。普通命令是任意代码，不能按首个单词自动授权。
fn auto_write(mode: &str) -> bool {
    matches!(mode, "auto" | "full")
}

/// diff 预览发给前端时给内容封顶（太大不塞满事件 / 卡 WebView）。按字符边界安全截断。
fn diff_cap(s: &str) -> String {
    const CAP: usize = 60_000;
    if s.len() <= CAP {
        return s.to_string();
    }
    let mut end = CAP;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n…（内容过长，diff 预览已截断）", &s[..end])
}

/// 🔴 **每个工具的 `parameters` 必须带 `required` 数组，全可选就写 `[]`。**
///
/// 虾盘云上游对缺 `required` 的函数定义直接回 400 invalid_argument，而且是**整轮请求**被拒 ——
/// 一个工具写漏，挂着它的那轮对话一个字也出不来。0.9.99 预发时实测：`uking_action` 和
/// `list_dir` 两个漏了，于是 GUI 对话（永远挂 uking_action）每一轮必 400，选了工作文件夹
/// 更是连普通聊天都进不去；而 `--chat-test`（不挂工具）全绿 —— 这就是它躲过所有跑道的原因。
///
/// 双向变异验证过（curl 直打 api.u-claw.org.cn，deepseek-v4-flash / v4-pro 同）：
/// 给 `uking_action` 补上 `required` → 200；把 `generate_image` 的 `required` 删掉 → 400。
/// 空数组 `"required": []` 上游接受，所以「全可选」的语义不必为此改成必填。
///
/// 落地保险：`tools_schema_lint()` 把这条变成门禁，`--brain-actions-test` 进网络之前先跑它。
fn tools_spec(has_workspace: bool, allow_actions: bool) -> Value {
    let mut arr = Vec::new();
    if has_workspace {
        arr.push(json!({ "type": "function", "function": {
            "name": "create_document",
            "description": "直接在工作文件夹的「助手成果」中新建 Word、Excel、Markdown 或纯文本文件，自动重名避让。优先用它交付文件，不需要命令行、脚本或安装软件。一次生成一个，多个文件可以同轮并列调用。",
            "parameters": { "type": "object", "properties": {
                "name": { "type": "string", "description": "只给文件名（含 .docx/.xlsx/.md/.txt），不含路径" },
                "text": { "type": "string", "description": "Word、Markdown 或纯文本的正文，Word 支持行首 # 标题和 ## 小标题" },
                "rows": { "type": "array", "description": "Excel 专用，首行表头，每行相同列数，编号用字符串，数字用数值。不会执行公式。", "items": { "type": "array", "items": { "type": ["string", "number", "boolean", "null"] } } }
            }, "required": ["name"] }
        }}));
        arr.push(json!({ "type": "function", "function": { "name": "list_dir", "description": "列出工作文件夹里某目录下的文件和子目录。", "parameters": { "type": "object", "properties": { "path": { "type": "string", "description": "相对工作文件夹的路径，空或 \".\" 表示根" } }, "required": [] } } }));
        arr.push(json!({ "type": "function", "function": { "name": "read_file", "description": "读取工作文件夹里一个文本文件的内容。", "parameters": { "type": "object", "properties": { "path": { "type": "string", "description": "相对工作文件夹的文件路径" } }, "required": ["path"] } } }));
        arr.push(json!({ "type": "function", "function": { "name": "write_file", "description": "在工作文件夹里新建文件、或整体覆盖一个文件的全部内容。新建文件或大改时用；只改已有文件的一小段请优先用 edit_file（更省、更安全，不会冲掉别处）。", "parameters": { "type": "object", "properties": { "path": { "type": "string" }, "content": { "type": "string" } }, "required": ["path", "content"] } } }));
        arr.push(json!({ "type": "function", "function": { "name": "edit_file", "description": "对已有文本文件做精确的查找替换（外科式改写，只动匹配到的那段，其余不变）。改代码/文档的局部时首选。old_string 必须在文件里唯一命中（否则会报错让你补足上下文）；要替换所有出现处设 replace_all=true。", "parameters": { "type": "object", "properties": { "path": { "type": "string", "description": "相对工作文件夹的文件路径" }, "old_string": { "type": "string", "description": "要被替换的原文（带足够上下文以唯一定位）" }, "new_string": { "type": "string", "description": "替换成的新内容" }, "replace_all": { "type": "boolean", "description": "是否替换所有出现处，默认 false（要求唯一命中）" } }, "required": ["path", "old_string", "new_string"] } } }));
        arr.push(json!({ "type": "function", "function": { "name": "run_command", "description": "仅在内置工具无法完成时使用系统命令，需要授权。使用本机适用的 shell。用户明确要求委派编程时可运行 `claude -p \"任务\"`（首选，Claude Code），其次 `codex exec \"任务\"` 或 `hermes`，委派给专业 agent，结果会回流。", "parameters": { "type": "object", "properties": { "command": { "type": "string", "description": "要执行的完整命令" } }, "required": ["command"] } } }));
    }
    // 对话大脑能操作 U-King 自己（影核动作核心）。只挂给 GUI 对话；无头/自动化不挂，
    // 因为写动作要人确认，无人值守下 full 模式会自动放行，不能让它也够得着。
    if allow_actions {
        arr.push(json!({
            "type": "function",
            "function": {
                "name": "uking_action",
                "description": "操作/查询 U-King 自己（这台机器上装的管家）：体检、硬件、Ollama 本地大模型、Token 压缩机、用量花费、优化报告、驱动、定时任务、网站体检、远程协助、AI 作图/视频历史，以及改配置、装工具、清理等管理操作。不知道有哪些可用动作时，把 action_id 传空字符串（\"\"）会返回全部动作清单和用途。写操作（改配置/删除/安装/卸载/清理）会自动弹确认框，用户点了同意才执行，被拒绝就停下。",
                "parameters": { "type": "object", "properties": {
                    "action_id": { "type": "string", "description": "动作 ID，例如 runtime.tool.inspect、runtime.usage_local.inspect、runtime.aitool.install。传空字符串可列出可用动作。" },
                    "input": { "type": "object", "description": "该动作的入参对象（可选）。绝大多数查询动作不需要；写动作按需传。写动作不需要自己带 confirm，确认由用户点击完成" }
                }, "required": [] }
            }
        }));
    }
    Value::Array(arr)
}

/// 工具 schema 门禁：返回所有「参数缺 `required` 数组」的工具名，空 = 合格。
///
/// 不联网、不花钱，所以可以放在任何一条跑道前面白跑。**故意把两种组合都摊开查**
/// （有/无工作文件夹 × 挂/不挂动作核心）—— 漏掉的那两个正好只在其中一种组合里出现。
pub fn tools_schema_lint() -> Vec<String> {
    let mut bad = Vec::new();
    for (ws, act) in [(false, false), (false, true), (true, false), (true, true)] {
        for t in tools_spec(ws, act).as_array().cloned().unwrap_or_default() {
            let name = t.pointer("/function/name").and_then(|n| n.as_str()).unwrap_or("?").to_string();
            let ok = t.pointer("/function/parameters/required").map(|r| r.is_array()).unwrap_or(false);
            if !ok && !bad.contains(&name) {
                bad.push(name);
            }
        }
    }
    bad
}

#[derive(Default, Clone)]
struct ToolCallAcc { id: String, name: String, args: String }

#[tauri::command]
pub async fn chat_send(
    task_id: String,
    messages: Value,
    model: String,
    api_key: String,
    // base_url：供应商的 OpenAI base（`https://x/v1`）。**不传 = 虾盘云**（开箱默认）。
    // 前端从「AI 设置」那份供应商库里取，所以工作台能跟着客户自己配的那家走。
    base_url: Option<String>,
    workspace: Option<String>,
    approval_mode: Option<String>,
    turn_id: Option<String>,
    on_event: Channel<Value>,
) -> Result<Value, String> {
    let delivery = super::delivery::TurnDelivery::tracked(on_event, "chat", &task_id, turn_id.as_deref());
    // Register the turn synchronously before spawn_blocking so an immediate chat_interrupt
    // can never slip ahead of registration and be dropped.
    let run = match ChatRun::begin(&task_id, turn_id)? {
        BeginRun::Started(run) => run,
        BeginRun::PreCancelled => {
            delivery.send(json!({"kind": "done", "status": "cancelled"}));
            return Ok(delivery.receipt());
        }
    };
    tauri::async_runtime::spawn_blocking(move || {
        let emit = |v: Value| delivery.send(v);
        run_chat_with_run(
            run,
            ChatCall {
                task_id,
                messages,
                model,
                api_key,
                base_url,
                workspace,
                approval_mode,
                allow_actions: true,
                headless: false,
                emit: &emit,
            },
        )?;
        Ok(delivery.receipt())
    })
    .await
    .map_err(|e| format!("对话调度失败: {e}"))?
}

/// emit：事件出口。GUI 走 Tauri Channel；无头 `--chat-test` 走 println。
fn run_chat(
    task_id: String,
    messages: Value,
    model: String,
    api_key: String,
    base_url: Option<String>,
    workspace: Option<String>,
    approval_mode: Option<String>,
    allow_actions: bool,
    headless: bool,
    emit: &dyn Fn(Value),
) -> Result<(), String> {
    let run = match ChatRun::begin(&task_id, None)? {
        BeginRun::Started(run) => run,
        BeginRun::PreCancelled => {
            emit(json!({"kind": "done", "status": "cancelled"}));
            return Ok(());
        }
    };
    run_chat_with_run(
        run,
        ChatCall {
            task_id,
            messages,
            model,
            api_key,
            base_url,
            workspace,
            approval_mode,
            allow_actions,
            headless,
            emit,
        },
    )
}

/// `run_chat_with_run` 的入参。
///
/// 这十个值原先是一个个平铺的位置参数，调用点上长这样：
/// `…, base_url, workspace, approval_mode, true, false, &emit` ——
/// `true`/`false` 分别是 `allow_actions`/`headless`，读代码的人得回头数签名。
/// 打包成结构体后字段名就写在调用点上，也不再有 11 个参数的签名。
struct ChatCall<'a> {
    task_id: String,
    messages: Value,
    model: String,
    api_key: String,
    base_url: Option<String>,
    workspace: Option<String>,
    approval_mode: Option<String>,
    allow_actions: bool,
    headless: bool,
    emit: &'a dyn Fn(Value),
}

fn run_chat_with_run(run: ChatRun, call: ChatCall<'_>) -> Result<(), String> {
    let ChatCall {
        task_id,
        messages,
        model,
        api_key,
        base_url,
        workspace,
        approval_mode,
        allow_actions,
        headless,
        emit,
    } = call;
    let endpoint = chat_endpoint(base_url.as_deref());
    let mut msgs: Vec<Value> = messages.as_array().cloned().unwrap_or_default();
    // ★ **北桥：把任务本象编译进系统消息**（2Origin「状态 → Context」总线在轻助手这一侧的落点）。
    //
    // 挂成**独立的一条 system**，插在最前面 —— 不去改前端传来的那条：
    // 那条是「你是谁、你能用哪些工具」，这条是「这个任务干到哪了」，两件事分开，
    // 前端将来改它的措辞也不会把状态一起改没。
    //
    // 没有本象就一个字都不加。绝大多数会话没有状态，不该为它们付一份空模板的 token。
    if let Some(o) = crate::origin::load(&task_id) {
        msgs.insert(0, json!({ "role": "system", "content": o.compile_context() }));
    }
    let ws = workspace.filter(|w| Path::new(w).is_dir());
    let mode = approval_mode.unwrap_or_else(|| "ask".into());
    let tools = tools_spec(ws.is_some(), allow_actions);
    // 静默账本 —— 和 claude / codex 共用一份（`agent/mod.rs::TurnLog`）。轻助手没有 stream-json
    // 事件流，阶段靠 `enter` 手工切；阶段名必须和那两条路一致，否则同一份 chat.log 没法横着比。
    let mut tlog = super::TurnLog::start("chat", "uking", &task_id, Some(&model), false);

    // ── 行为时间轴：**只在这一处接** ────────────────────────────────────────────
    // 不去 `exec_tool` 里逐个 arm 插桩（11 处，漏一个时间轴就开始说谎），而是搭在
    // **已有的事件流**上：每个 arm 本来就在一致地 emit `phase:"result"`（成）/ `"error"`（败），
    // 那是被维护着的成败信号，比我另起一套判断可靠。事件里现成带 `path` / `command`，
    // 连入参都不用再解析一遍。
    let tap = |mut v: Value| {
        redact_json(&mut v, &api_key);
        if v["kind"] == json!("tool") {
            let phase = v["phase"].as_str().unwrap_or("");
            // 只认终态：start / output 是过程，记进去会把一次调用变成三条。
            if phase == "result" || phase == "error" {
                let name = v["name"].as_str().unwrap_or("?");
                // 目标一律脱敏后再落盘：路径带用户名、命令行带 Key，而这份记录客户会导出转发。
                // uking_action 没有 path/command，落的是动作 id（v["action"]）。
                let target = match (v["path"].as_str(), v["command"].as_str(), v["action"].as_str()) {
                    (Some(p), _, _) => crate::journal::redact_path(p, ws.as_deref()),
                    (_, Some(c), _) => crate::journal::redact_cmd(c),
                    (_, _, Some(a)) => a.to_string(),
                    _ => String::new(),
                };
                crate::journal::record_tool(
                    "uking",
                    name,
                    &target,
                    phase == "result",
                    0, // 单个工具的耗时这条路上没有，宁可留 0 也不编一个
                    v["message"].as_str().filter(|_| phase == "error"),
                );
            }
        }
        emit(v);
    };
    // 从这里往下，`emit` 一律指向带记录的那个 —— shadow 掉，免得后面有人漏用原始的。
    let emit: &dyn Fn(Value) = &tap;

    for _step in 0..MAX_STEPS {
        if is_cancelled(&task_id) { break; }
        tlog.enter("等模型回话");
        let result = stream_once(&Value::Array(msgs.clone()), &tools, &model, &api_key, &endpoint, &run, emit);
        if is_cancelled(&task_id) { break; }
        let tool_calls = match result {
            Ok((calls, None)) => calls,
            Err(e) | Ok((_, Some(e))) => {
                let done = json!({ "kind": "done", "status": "error", "message": e });
                tlog.finish_done(&done, None);
                emit(done);
                return Ok(());
            }
        };
        if tool_calls.is_empty() { tlog.finish("ok", None); emit(json!({ "kind": "done", "status": "ok" })); return Ok(()); }
        let tc_json: Vec<Value> = tool_calls.iter().map(|t| json!({ "id": t.id, "type": "function", "function": { "name": t.name, "arguments": t.args } })).collect();
        msgs.push(json!({ "role": "assistant", "content": Value::Null, "tool_calls": tc_json }));
        for t in &tool_calls {
            if is_cancelled(&task_id) { break; }
            // 走 `on_event` 而不是 `enter`：顺带把工具计数记对。汇总行里 tools=0 而实际跑了工具，
            // 比不记更坏 —— 一份会少报的日志，下次没人敢信。
            tlog.on_event("tool_start", Some(&t.name));
            let result = exec_tool(&t.name, &t.args, &task_id, ws.as_deref(), &mode, &api_key, headless, emit);
            tlog.on_event("tool_end", None);
            msgs.push(json!({ "role": "tool", "tool_call_id": t.id, "content": result }));
        }
    }
    if is_cancelled(&task_id) {
        tlog.finish("interrupted", None);
        emit(json!({ "kind": "done", "status": "interrupted" }));
    } else {
        tlog.finish("incomplete", None);
        emit(json!({ "kind": "done", "status": "incomplete", "message": "本轮已达到工具调用上限，任务可能还没完成。已生成的文件会保留。" }));
    }
    Ok(())
}

fn stream_once(msgs: &Value, tools: &Value, model: &str, api_key: &str, endpoint: &str, run: &ChatRun, emit: &dyn Fn(Value)) -> Result<(Vec<ToolCallAcc>, Option<String>), String> {
    let body = json!({ "model": model, "messages": msgs, "tools": tools, "stream": true });
    let body_str = serde_json::to_vec(&body).map_err(|e| format!("请求体序列化失败: {e}"))?;
    let body_file = write_request_body(&body_str)?;
    let header_config = curl_header_config(api_key)?;
    let mut c = curl_command();
    c.args(request_args(endpoint, &body_file.0));
    c.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = c.spawn().map_err(|e| format!("启动 curl 失败: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        if let Err(error) = stdin.write_all(&header_config) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("传递对话请求配置失败：{error}"));
        }
    }
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let mut child = Some(child);
    run.update(|state| {
        if !state.cancelled { state.curl = child.take(); }
    });
    if let Some(mut child) = child {
        let _ = child.kill();
        std::thread::spawn(move || { let _ = child.wait(); });
        return Ok((Vec::new(), None));
    }
    let err_buf = Arc::new(Mutex::new(String::new()));
    let err_store = err_buf.clone();
    let err_h = stderr.map(|se| std::thread::spawn(move || { for line in BufReader::new(se).lines().map_while(Result::ok) { if let Ok(mut g) = err_store.lock() { g.push_str(&line); g.push('\n'); } } }));
    let mut api_err: Option<String> = None;
    let mut ended = false;
    let mut finish = None;
    let mut has_text = false;
    let mut tools_acc: Vec<ToolCallAcc> = Vec::new();
    let mut tool_bytes = 0usize;
    if let Some(so) = stdout {
        for line in BufReader::new(so).lines() {
            let Ok(line) = line else {
                api_err = Some("回复数据读取失败，请先核对已收到的内容。".into());
                break;
            };
            let line = line.trim();
            let Some(data) = line.strip_prefix("data:") else {
                if line.contains("\"error\"") { if let Ok(v) = serde_json::from_str::<Value>(line) { if let Some(m) = v.pointer("/error/message").and_then(|m| m.as_str()) { api_err = Some(redact_secret(m, api_key)); } } }
                continue;
            };
            let data = data.trim();
            if data == "[DONE]" { ended = true; break; }
            if data.is_empty() {continue;}
            let Ok(v) = serde_json::from_str::<Value>(data) else {
                api_err = Some("回复数据不完整，请先核对已收到的内容。".into());
                continue;
            };
            if let Some(m) = v.pointer("/error/message").and_then(|m| m.as_str()) { api_err = Some(redact_secret(m, api_key)); continue; }
            if !v["error"].is_null() { api_err = Some("模型服务返回错误。".into()); continue; }
            if let Some(reason) = v.pointer("/choices/0/finish_reason").filter(|r| !r.is_null()) {
                let reason = reason.as_str().unwrap_or("");
                if finish.as_deref().is_some_and(|prev| prev != reason) {
                    api_err = Some("模型返回的结束状态互相冲突。".into());
                }
                finish = Some(reason.to_owned());
            }
            let delta = v.pointer("/choices/0/delta");
            if let Some(txt) = delta.and_then(|d| d.pointer("/content")).and_then(|c| c.as_str()) {
                has_text |= !txt.trim().is_empty();
                if !txt.is_empty() { emit(json!({ "kind": "delta", "text": txt })); }
            }
            if let Some(batch) = delta.and_then(|d| d.get("tool_calls")).filter(|v| !v.is_null()) {
                let Some(tcs) = batch.as_array() else {
                    api_err = Some("工具请求格式有误，已暂停执行。".into());
                    continue;
                };
                tool_bytes = tool_bytes.saturating_add(data.len());
                if tool_bytes > 8 * 1024 * 1024 {
                    api_err = Some("本轮工具数据过大，请分批处理。".into());
                    continue;
                }
                for tc in tcs {
                    // 供应商可能返回异常索引或无界的分片，整组读完并确认可用后才允许落盘。
                    let idx = tc.get("index").map_or(Some(0), Value::as_u64);
                    let Some(idx @ 0..=31) = idx else {
                        api_err = Some("本轮工具请求过多或编号有误，请分批处理。".into());
                        break;
                    };
                    let idx = idx as usize;
                    while tools_acc.len() <= idx { tools_acc.push(ToolCallAcc::default()); }
                    let slot = &mut tools_acc[idx];
                    let id = tc["id"].as_str().unwrap_or("");
                    let name = tc["function"]["name"].as_str().unwrap_or("");
                    if (!id.is_empty() && !slot.id.is_empty() && id != slot.id)
                        || (!name.is_empty() && !slot.name.is_empty() && name != slot.name)
                        || !tc.is_object() || tc.pointer("/function/arguments").is_some_and(|a| !a.is_null() && !a.is_string()) {
                        api_err = Some("工具请求分段不一致，已暂停执行。".into());
                        break;
                    }
                    if !id.is_empty() { slot.id = id.to_string(); }
                    if !name.is_empty() { slot.name = name.to_string(); }
                    if let Some(a) = tc.pointer("/function/arguments").and_then(|a| a.as_str()) { slot.args.push_str(a); }
                }
            }
        }
    }
    if let Some(h) = err_h { let _ = h.join(); }
    let transport_ok = run.update(|state| state.curl.take()).flatten()
        .and_then(|mut ch| ch.wait().ok()).is_some_and(|s| s.success());
    if api_err.is_none() {
        let error = err_buf.lock().map(|g| g.trim().to_string()).unwrap_or_default();
        if !error.is_empty() {
            api_err = Some(redact_secret(&error, api_key));
        }
    }
    let finished = match finish.as_deref() {
        Some("stop") => tools_acc.is_empty(),
        Some("tool_calls") => !tools_acc.is_empty(),
        None => ended,
        _ => false,
    };
    // A clean EOF can still be a truncated SSE response. Never execute a partial batch.
    if !transport_ok || !finished || (!has_text && tools_acc.is_empty()) {
        api_err.get_or_insert_with(|| "未收到完整回复，请先核对已有内容和文件。".into());
    }
    let mut ids = std::collections::HashSet::new();
    if tools_acc.iter().any(|t| t.id.trim().is_empty() || !ids.insert(&t.id) || t.name.trim().is_empty()
        || !serde_json::from_str::<Value>(&t.args).is_ok_and(|v| v.is_object())) {
        api_err.get_or_insert_with(|| "工具请求不完整，已暂停执行，请先核对已有结果。".into());
    }
    if api_err.is_some() { tools_acc.clear(); }
    Ok((tools_acc, api_err))
}

// Keep the selected root open while a tool runs, including while it waits for approval.
use crate::fs::confined as workspace_fs;

struct Workspace(workspace_fs::Directory);

impl Workspace {
    fn open(path: &str) -> Result<Self, String> {
        workspace_fs::Directory::root(Path::new(path)).map(Self)
            .map_err(|e| format!("工作文件夹无效：{e}"))
    }

    fn components(rel: &str) -> Result<Vec<&std::ffi::OsStr>, String> {
        Path::new(rel.trim()).components().filter_map(|part| match part {
            std::path::Component::Normal(name) if workspace_fs::valid_name(name) => Some(Ok(name)),
            std::path::Component::CurDir => None,
            _ => Some(Err("路径越界（不允许 ..、绝对路径或特殊路径段）".into())),
        }).collect()
    }

    fn traverse(&self, parts: &[&std::ffi::OsStr], create: bool) -> std::io::Result<workspace_fs::Directory> {
        let mut dir = self.0.duplicate()?;
        for part in parts {
            dir = dir.child(part, create)?;
        }
        Ok(dir)
    }

    fn file(&self, rel: &str, create_parents: bool) -> Result<(workspace_fs::Directory, std::ffi::OsString), String> {
        let parts = Self::components(rel)?;
        let (leaf, parents) = parts.split_last().ok_or("需要工作区内的文件名")?;
        let dir = self.traverse(parents, create_parents).map_err(Self::path_error)?;
        Ok((dir, leaf.to_os_string()))
    }

    fn path_error(e: std::io::Error) -> String {
        format!("路径越界或工作区路径无法访问：{e}")
    }

    fn open_file(&self, rel: &str) -> Result<std::fs::File, String> {
        let (dir, leaf) = self.file(rel, false)?;
        dir.open_file(&leaf).map_err(Self::path_error)
    }

    fn prepare_write(&self, rel: &str, allow_new: bool) -> Result<(PreparedWrite, Vec<u8>), String> {
        let parts = Self::components(rel)?;
        let (leaf, parents) = parts.split_last().ok_or("需要工作区内的文件名")?;
        let mut dir = self.0.duplicate().map_err(Self::path_error)?;
        for (index, part) in parents.iter().enumerate() {
            match dir.child(part, false) {
                Ok(child) => dir = child,
                Err(e) if allow_new && e.kind() == std::io::ErrorKind::NotFound => {
                    // Defer creating missing directories until approval. Pin the nearest
                    // existing ancestor and require the missing components to stay absent.
                    let missing_parents = parents[index..].iter().map(|p| p.to_os_string()).collect();
                    return Ok((PreparedWrite {
                        dir, missing_parents, leaf: leaf.to_os_string(), snapshot: FileSnapshot::Absent,
                    }, Vec::new()));
                }
                Err(e) => return Err(Self::path_error(e)),
            }
        }
        let (snapshot, bytes) = match dir.open_file(leaf) {
            Ok(mut file) => {
                let identity = workspace_fs::Directory::identity(&file).map_err(Self::path_error)?;
                let mut bytes = Vec::new();
                file.read_to_end(&mut bytes).map_err(Self::path_error)?;
                let digest = sha2::Sha256::digest(&bytes).into();
                (
                    FileSnapshot::Present {
                        #[cfg(not(windows))]
                        _file: file,
                        identity,
                        digest,
                    },
                    bytes,
                )
            }
            Err(e) if allow_new && e.kind() == std::io::ErrorKind::NotFound => (FileSnapshot::Absent, Vec::new()),
            Err(e) => return Err(Self::path_error(e)),
        };
        Ok((PreparedWrite { dir, missing_parents: Vec::new(), leaf: leaf.to_os_string(), snapshot }, bytes))
    }

    /// 专用成果目录 + 文件名。已存在时只探测存在性，不读取原件、不覆盖。
    fn new_document(&self, name: &str) -> Result<(String, PreparedWrite), String> {
        let (stem, ext) = name.rsplit_once('.').ok_or("需要文件名和扩展名")?;
        let folder = std::ffi::OsStr::new("助手成果");
        let dir = match self.0.child(folder, false) {
            Ok(dir) => dir,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let rel = format!("助手成果/{name}");
                let (prepared, _) = self.prepare_write(&rel, true)?;
                if !prepared.is_new() { return Err(WORKSPACE_WRITE_CONFLICT.into()); }
                return Ok((rel, prepared));
            }
            Err(e) => return Err(Self::path_error(e)),
        };
        for n in 1..=100 {
            let leaf = if n == 1 { name.to_owned() } else { format!("{stem} ({n}).{ext}") };
            match dir.open_file(leaf.as_ref()) {
                Ok(_) => continue,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    return Ok((format!("助手成果/{leaf}"), PreparedWrite {
                        dir, missing_parents: vec![], leaf: leaf.into(), snapshot: FileSnapshot::Absent,
                    }));
                }
                Err(e) => return Err(Self::path_error(e)),
            }
        }
        Err("同名成品过多，请换一个文件名。".into())
    }

    fn list(&self, rel: &str) -> Result<Vec<String>, String> {
        self.traverse(&Self::components(rel)?, false)
            .and_then(|dir| dir.entries()).map_err(Self::path_error)
    }
}

use sha2::Digest;

const WORKSPACE_WRITE_CONFLICT: &str = "文件在审批期间被外部改动，请重新检查并审批。";

enum FileSnapshot {
    Absent,
    Present {
        // Keep the open inode pinned on Unix so inode numbers cannot be reused during approval.
        // On Windows, NTFS MoveFileExW(MOVEFILE_REPLACE_EXISTING) fails with ERROR_ACCESS_DENIED
        // if any handle to the target file stays open; GetFileInformationByHandle already includes
        // the MFT reuse sequence number and we re-verify SHA-256 inside the target lock.
        #[cfg(not(windows))]
        _file: std::fs::File,
        identity: (u64, u64),
        digest: [u8; 32],
    },
}

struct PreparedWrite {
    dir: workspace_fs::Directory,
    missing_parents: Vec<std::ffi::OsString>,
    leaf: std::ffi::OsString,
    snapshot: FileSnapshot,
}

impl PreparedWrite {
    fn is_new(&self) -> bool {
        matches!(self.snapshot, FileSnapshot::Absent)
    }

    fn write(mut self, data: &[u8]) -> Result<(), String> {
        let changed = || std::io::Error::new(std::io::ErrorKind::AlreadyExists, WORKSPACE_WRITE_CONFLICT);
        for part in &self.missing_parents {
            self.dir = self.dir.create_child(part).map_err(|e| {
                if e.kind() == std::io::ErrorKind::AlreadyExists {
                    WORKSPACE_WRITE_CONFLICT.to_string()
                } else {
                    Workspace::path_error(e)
                }
            })?;
        }
        // Serialize verify + commit for the same directory inside this process so two
        // concurrent approved turns cannot both pass the snapshot check and clobber each other.
        let _target_lock = self.dir.lock_write_target(&self.leaf).map_err(Workspace::path_error)?;
        let check = || {
            match (&self.snapshot, self.dir.open_file(&self.leaf)) {
                (FileSnapshot::Absent, Err(e)) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                (FileSnapshot::Present { identity, digest, .. }, Ok(mut file)) => {
                    if workspace_fs::Directory::identity(&file)? != *identity {
                        return Err(changed());
                    }
                    let mut current = sha2::Sha256::new();
                    let mut buffer = [0; 32 * 1024];
                    loop {
                        let read = file.read(&mut buffer)?;
                        if read == 0 { break; }
                        current.update(&buffer[..read]);
                    }
                    if <[u8; 32]>::from(current.finalize()) == *digest { Ok(()) } else { Err(changed()) }
                }
                _ => Err(changed()),
            }
        };
        self.dir.write_file(&self.leaf, data, self.is_new(), check).map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                WORKSPACE_WRITE_CONFLICT.to_string()
            } else {
                Workspace::path_error(e)
            }
        })
    }
}

/// 弹审批 → 阻塞等前端 chat_approve（180s 超时默认拒）。
fn ask_approval(task_id: &str, detail: Value, emit: &dyn Fn(Value)) ->bool {
    if is_cancelled(task_id) { return false; }
    let approval_id = format!("{task_id}-{}", next_id());
    let (tx, rx) = std::sync::mpsc::channel::<bool>();
    if let Ok(mut m) = approvals().lock() { m.insert(approval_id.clone(), (task_id.to_string(), tx)); }
    let mut ev = detail;
    ev["kind"] = json!("approval");
    ev["id"] = json!(approval_id);
    emit(ev);
    let ok = !is_cancelled(task_id) && rx.recv_timeout(Duration::from_secs(180)).unwrap_or(false) && !is_cancelled(task_id);
    if let Ok(mut m) = approvals().lock() { m.remove(&approval_id); }
    ok
}

/// 委派编程命令（首 token 是 claude/codex/hermes）→ 给长超时，因为写代码可能跑几分钟。
fn is_delegation(cmd: &str) -> bool {
    matches!(cmd.trim_start().split_whitespace().next(), Some("claude") | Some("codex") | Some("hermes"))
}

/// 在工作区跑命令：注入 PATH + 委派编程用的虾盘云 env、cwd=工作区、超时 kill、输出封顶。
/// 去掉命令输出里的 ANSI 转义序列（颜色/光标控制）+ 其它 C0 控制字符 —— 前端是 <pre> 不是终端，
/// 这些原样显示成「←[32m」「[?25l」之类的乱码/异常字符（客户反馈「执行日志英文乱码」的真因）。
/// 纯 std，不引依赖。保留 \n \r \t 与所有可见（含中文）字符。GBK 中文乱码是另一码事（需编码库），不在此。
fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            match chars.peek() {
                Some('[') => {
                    // CSI：ESC [ 参数… 结束字节(@-~)
                    chars.next();
                    while let Some(&n) = chars.peek() {
                        chars.next();
                        if ('@'..='~').contains(&n) { break; }
                    }
                }
                Some(']') => {
                    // OSC：ESC ] … BEL 或 ESC \
                    chars.next();
                    while let Some(&n) = chars.peek() {
                        chars.next();
                        if n == '\x07' { break; }
                        if n == '\x1b' { if chars.peek() == Some(&'\\') { chars.next(); } break; }
                    }
                }
                _ => { chars.next(); } // 其它 ESC x 双字符序列，跳掉下一个
            }
            continue;
        }
        if c == '\n' || c == '\r' || c == '\t' || c >= ' ' { out.push(c); }
    }
    out
}

/// 委派 `claude -p`/`codex exec`/`hermes` 时子进程继承虾盘云端点 + 对话 Key（免客户单独配置）+ 长超时。
/// 输出**边跑边流**给前端（phase:"output" 增量 chunk），长命令(claude -p 写几分钟)不再干瞪眼。
/// 命令输出流的增量解码：每读到一段字节调一次，返回这一轮可以推走的文本（可能为空）。
///
/// 三种情况（测试报告 #002 的乱码就是老代码不分这三种、逐块 lossy 造成的）：
/// - 到目前为止是完整 UTF-8 → 全部解出；
/// - 结尾是没到齐的 UTF-8 多字节字符（读取按 4096 切块，正切在中文中间）→ 推完整前缀，
///   剩 ≤3 字节留 `pending` 等下一轮；
/// - 中段真有非法字节 = 这条流压根不是 UTF-8（cmd 内建命令的管道输出永远走系统 ANSI
///   代码页，chcp 65001 只管外部程序）→ 置 `acp_mode`，整条流此后固定按 ACP 解，
///   别一半 UTF-8 一半 GBK 来回猜。
fn drain_decoded(pending: &mut Vec<u8>, acp_mode: &mut bool) -> String {
    if !*acp_mode {
        match std::str::from_utf8(pending) {
            Ok(s) => {
                let out = s.to_string();
                pending.clear();
                return out;
            }
            Err(e) if e.error_len().is_none() => {
                let cut = e.valid_up_to();
                let bytes: Vec<u8> = pending.drain(..cut).collect();
                return String::from_utf8_lossy(&bytes).into_owned();
            }
            Err(_) => *acp_mode = true,
        }
    }
    // ACP（GBK 类双字节）同样会被 4096 切断：结尾悬着半个字就留 1 字节到下一轮
    let keep = trailing_dbcs_lead(pending);
    let flush: Vec<u8> = pending.drain(..pending.len() - keep).collect();
    ansi_to_string(&flush)
}

/// GBK 类双字节流的结尾是不是悬着半个字：从头扫（首字节 0x81-0xFE 吃两个字节），
/// 尾巴正好剩一个首字节就留 1 个到下一轮 —— 双字节字符被 4096 切断时不出坏字。
fn trailing_dbcs_lead(bytes: &[u8]) -> usize {
    let mut i = 0;
    while i < bytes.len() {
        if (0x81..=0xFE).contains(&bytes[i]) {
            if i + 1 == bytes.len() { return 1; }
            i += 2;
        } else {
            i += 1;
        }
    }
    0
}

fn run_shell(command: &str, cwd: &str, task_id: &str, api_key: &str, emit: &dyn Fn(Value)) -> (String, Option<String>) {
    #[cfg(windows)]
    let mut c = {
        use std::os::windows::process::CommandExt;
        let mut c = std::process::Command::new("cmd");
        // 中文 Windows 的 cmd 默认 GBK 输出，from_utf8_lossy 一解全是 �（测试报告 #002 的乱码）。
        // 先把本条 cmd 的代码页切到 UTF-8 再跑真命令；>nul 吞掉 chcp 自己那行「Active code page」。
        // ⚠ `65001` 和 `>` 之间的空格**不能省**：数字紧贴 `>` 会被 cmd 解析成句柄重定向
        // （`chcp 65001>nul` 实际执行 `chcp 6500 1>nul`，代码页根本没切）——
        // run_shell_chinese_output_not_mojibake 用例逮的就是它。
        //
        // /C 的载荷用 raw_arg 原样透传：std 的自动引号转义（\"）和 cmd 的引号解析规则对不上，
        // 命令里一带引号就被吃/被拆（装机侧 skill 执行器踩过同一坑，根治也是 raw_arg）。
        c.arg("/C");
        c.raw_arg(format!("chcp 65001 >nul & {command}"));
        c.creation_flags(0x0800_0000);
        c
    };
    #[cfg(not(windows))]
    let mut c = {
        let mut c = std::process::Command::new("sh");
        c.args(["-c", command]);
        c
    };
    c.current_dir(cwd).env("PATH", path_env()).stdout(Stdio::piped()).stderr(Stdio::piped()).stdin(Stdio::null());
    // 抑制分页器/交互提示：否则 agent 跑 git log / git commit / 要凭据的命令会卡在 less 或输入上，干等到超时。
    for (k, v) in [("PAGER", "cat"), ("GIT_PAGER", "cat"), ("GIT_TERMINAL_PROMPT", "0"), ("GIT_EDITOR", "true"), ("NO_COLOR", "1"), ("TERM", "dumb")] {
        c.env(k, v);
    }
    // 委派编程的 CLI（claude/codex）继承虾盘云端点 + 对话 Key：客户没配过也能直接用同一套计费。
    // 仅注入到子进程环境，不碰用户的 ~/.claude / ~/.codex 配置文件。
    if !api_key.is_empty() {
        for (k, v) in crate::providers::delegation_env(api_key) { c.env(k, v); }
    }
    let timeout_secs = if is_delegation(command) { 600 } else { CMD_TIMEOUT_SECS };
    if is_cancelled(task_id) { return (String::new(), Some("命令已取消".into())); }
    let (mut child, stop) = match super::process::spawn(&mut c) {
        Ok(c) => c,
        Err(e) => return (String::new(), Some(format!("启动命令失败：{e}"))),
    };
    // 登记中断句柄：chat_interrupt 能停正在跑的命令（含 claude -p 派生的整棵进程树）
    let cancelled = {
        let mut reg = runs().lock().unwrap_or_else(|e| e.into_inner());
        match reg.active.get_mut(task_id) {
            Some(run) if !run.cancelled => {
                run.shell_stop = Some(stop.clone());
                false
            }
            _ => true,
        }
    };
    if cancelled {
        stop.cancel();
        let _ = child.kill();
        std::thread::spawn(move || { let _ = child.wait(); });
        return (String::new(), Some("命令已取消".into()));
    }
    let buf = Arc::new(Mutex::new(String::new()));
    let mut hs = Vec::new();
    for pipe in [child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>), child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>)] {
        if let Some(mut p) = pipe {
            let b = buf.clone();
            hs.push(std::thread::spawn(move || {
                let mut tmp = [0u8; 4096];
                // 4096 一刀常常正切在多字节字符中间 —— 逐块 lossy 会把切点那个中文变成 �
                // （测试报告 #002 乱码来源之一，跟代码页无关、UTF-8 输出也中招）。
                // 所以攒字节：每轮只推「边界完整」的前缀，结尾没凑齐的留给下一轮。
                let mut pending: Vec<u8> = Vec::new();
                // 一旦断定这条流不是 UTF-8（cmd 内建命令的管道输出永远走系统 ANSI 代码页，
                // chcp 65001 只管外部程序），整条流固定按 ACP 解 —— 别一半 UTF-8 一半 GBK 来回猜。
                let mut acp_mode = false;
                let push = |b: &Arc<Mutex<String>>, s: &str| {
                    if let Ok(mut g) = b.lock() {
                        if g.len() < CMD_OUTPUT_HARD_CAP { g.push_str(&strip_ansi(s)); }
                    }
                };
                loop {
                    match p.read(&mut tmp) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            pending.extend_from_slice(&tmp[..n]);
                            let s = drain_decoded(&mut pending, &mut acp_mode);
                            if !s.is_empty() { push(&b, &s); }
                        }
                    }
                }
                // EOF：进程半途被杀确实可能停在半个字符上，剩多少推多少
                if !pending.is_empty() {
                    let s = if acp_mode { ansi_to_string(&pending) } else { String::from_utf8_lossy(&pending).into_owned() };
                    push(&b, &s);
                }
            }));
        }
    }
    let start = Instant::now();
    let mut timed_out = false;
    let mut streamed = 0usize; // 已 emit 给前端的字节数，只推增量
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {}
            Err(_) => break,
        }
        // 增量流：把缓冲里还没推过的新输出发给前端（emit 只在本主线程调，无 Send 问题）
        if let Ok(g) = buf.lock() {
            if g.len() > streamed {
                let chunk: String = g[streamed..].to_string();
                streamed = g.len();
                emit(json!({ "kind": "tool", "name": "run_command", "phase": "output", "command": command, "chunk": chunk }));
            }
        }
        if start.elapsed() > Duration::from_secs(timeout_secs) { stop.cancel(); let _ = child.kill(); timed_out = true; break; }
        std::thread::sleep(Duration::from_millis(150));
    }
    let status = child.wait();
    let stopped = stop.finish(status.as_ref().is_ok_and(|s| s.success()));
    drain_readers(hs, Duration::from_millis(CMD_DRAIN_GRACE_MS));
    if let Some(run) = runs().lock().unwrap_or_else(|e| e.into_inner()).active.get_mut(task_id) {
        run.shell_stop = None;
    }
    // 收尾：进程退出后 reader 线程可能又写了最后一段，补推
    if let Ok(g) = buf.lock() {
        if g.len() > streamed {
            emit(json!({ "kind": "tool", "name": "run_command", "phase": "output", "command": command, "chunk": g[streamed..].to_string() }));
        }
    }
    // 首+尾截断：只留头会把结尾报错吞掉，模型看不到错在哪
    let mut out = head_tail(&buf.lock().map(|g| g.clone()).unwrap_or_default(), MAX_CMD_OUTPUT);
    let error = if timed_out {
        Some(format!("超时 {timeout_secs}s，已终止"))
    } else if stopped || is_cancelled(task_id) {
        Some("命令已取消".into())
    } else {
        match status {
            Ok(s) if s.success() => None,
            Ok(s) => Some(format!("命令执行失败（{s}）")),
            Err(e) => Some(format!("等待命令失败：{e}")),
        }
    };
    if out.trim().is_empty() && error.is_none() { out = "（命令已执行，无输出）".into(); }
    (out, error)
}

fn exec_tool(name: &str, args_json: &str, task_id: &str, workspace: Option<&str>, mode: &str, api_key: &str, headless: bool, emit: &dyn Fn(Value)) ->String {
    // 空参数当 {}；非空但不是合法 JSON 时，把原始参数回显给模型让它改（别静默变 Null 导致工具莫名失败）
    let args: Value = {
        let t = args_json.trim();
        if t.is_empty() {
            json!({})
        } else {
            match serde_json::from_str(t) {
                Ok(v) => v,
                Err(e) => {
                    let mut end = t.len().min(1500);
                    while end > 0 && !t.is_char_boundary(end) {
                        end -= 1;
                    }
                    return format!("工具参数不是合法 JSON（{e}）。你发来的原始参数是：\n{}\n请修正成合法 JSON 后重试。", &t[..end]);
                }
            }
        }
    };
    match name {
        "create_document" => {
            let result = (|| -> Result<(String, usize), String> {
                let ws = workspace.ok_or("请先选择工作文件夹。")?;
                let doc = documents::render(&args)?;
                let (rel, prepared) = Workspace::open(ws)?.new_document(&doc.name)?;
                if mode != "smart" && !auto_write(mode) && (headless || !ask_approval(task_id,
                    json!({ "tool": name, "path": rel, "is_new": true, "bytes": doc.bytes.len(), "new": doc.preview }), emit)) {
                    return Err("没有获得新建文件的授权。".into());
                }
                if is_cancelled(task_id) { return Err("任务已停止。".into()); }
                prepared.write(&doc.bytes)?;
                Ok((rel, doc.bytes.len()))
            })();
            match result {
                Ok((path, bytes)) => {
                    emit(json!({ "kind": "tool", "name": name, "phase": "result", "path": path, "bytes": bytes, "is_new": true }));
                    format!("已保存：{path}（{bytes} 字节）。告诉用户可以直接打开，不要重复创建。")
                }
                Err(message) => {
                    emit(json!({ "kind": "tool", "name": name, "phase": "error", "message": message }));
                    message
                }
            }
        }
        "list_dir" | "read_file" | "write_file" | "edit_file" | "run_command" => {
            let Some(ws) = workspace else { return "请用户先在对话页选一个「工作文件夹」，才能操作文件 / 跑命令。".into(); };
            match name {
                "list_dir" | "read_file" => {
                    let rel = args.get("path").and_then(|p| p.as_str()).unwrap_or("");
                    let result = Workspace::open(ws).and_then(|workspace| {
                        if name == "list_dir" {
                            let mut names = workspace.list(rel)?;
                            names.sort();
                            return Ok(if names.is_empty() { "（空目录）".into() } else { names.join("\n") });
                        }
                        let mut bytes = Vec::new();
                        workspace.open_file(rel)?.take(MAX_READ_BYTES as u64 + 1)
                            .read_to_end(&mut bytes).map_err(|e| e.to_string())?;
                        if bytes.contains(&0) || bytes.starts_with(b"PK\x03\x04") || bytes.starts_with(b"%PDF-") {
                            return Err("这份文件不能直接按文本读取。请使用合适的文档工具，或让用户提供文字内容。".into());
                        }
                        let mut text = String::from_utf8_lossy(&bytes[..bytes.len().min(MAX_READ_BYTES)]).into_owned();
                        if bytes.len() > MAX_READ_BYTES { text.push_str("\n…（文件过大，已截断）"); }
                        Ok(text)
                    });
                    match result {
                        Ok(text) => {
                            emit(json!({ "kind": "tool", "name": name, "phase": "result", "path": rel }));
                            text
                        }
                        Err(message) => {
                            emit(json!({ "kind": "tool", "name": name, "phase": "error", "path": rel, "message": message }));
                            let label = if name == "list_dir" { "列目录" } else { "读文件" };
                            format!("{label}失败：{message}")
                        }
                    }
                }
                "write_file" => {
                    let rel = args.get("path").and_then(|p| p.as_str()).unwrap_or("");
                    let content = args.get("content").and_then(|c| c.as_str()).unwrap_or("").to_string();
                    let workspace = match Workspace::open(ws) { Ok(workspace) => workspace, Err(e) => return e };
                    let (prepared, old) = match workspace.prepare_write(rel, true) {
                        Ok(result) => result,
                        Err(e) => return e,
                    };
                    let is_new = prepared.is_new();
                    let old = String::from_utf8_lossy(&old[..old.len().min(MAX_READ_BYTES)]);
                    // 普通路径在 smart 和 ask 下都需要批准。
                    if !auto_write(mode) && !ask_approval(task_id, json!({ "tool": "write_file", "path": rel, "is_new": is_new, "old": diff_cap(&old), "new": diff_cap(&content) }), emit) {
                        emit(json!({ "kind": "tool", "name": "write_file", "phase": "error", "path": rel, "message": "用户拒绝或超时" }));
                        return "用户拒绝了这次写入。".into();
                    }
                    match prepared.write(content.as_bytes()) {
                        Ok(_) => { emit(json!({ "kind": "tool", "name": "write_file", "phase": "result", "path": rel, "bytes": content.len(), "is_new": is_new, "old": diff_cap(&old), "new": diff_cap(&content) })); format!("已写入 {rel}（{} 字节）", content.len()) }
                        Err(e) => { emit(json!({ "kind": "tool", "name": "write_file", "phase": "error", "path": rel, "message": e.to_string() })); format!("写文件失败：{e}") }
                    }
                }
                "edit_file" => {
                    let rel = args.get("path").and_then(|p| p.as_str()).unwrap_or("");
                    let old_string = args.get("old_string").and_then(|s| s.as_str()).unwrap_or("");
                    let new_string = args.get("new_string").and_then(|s| s.as_str()).unwrap_or("");
                    let replace_all = args.get("replace_all").and_then(|b| b.as_bool()).unwrap_or(false);
                    let workspace = match Workspace::open(ws) { Ok(workspace) => workspace, Err(e) => return e };
                    let (prepared, old_content) = match workspace.prepare_write(rel, false)
                        .and_then(|(prepared, bytes)| String::from_utf8(bytes)
                            .map(|text| (prepared, text)).map_err(|e| e.to_string()))
                    {
                        Ok(result) => result,
                        Err(e) => return format!("读文件失败（edit_file 只能改已有文本文件，新建请用 write_file）：{e}"),
                    };
                    if old_string.is_empty() { return "edit_file 需要 old_string（要被替换的原文），不能为空。".into(); }
                    // 唯一性契约（对齐 Codex/grok search_replace）：命中 0 或多都拒，逼模型带准上下文
                    let count = old_content.matches(old_string).count();
                    if count == 0 { return format!("在 {rel} 里没找到要替换的原文。请先 read_file 看准确内容，old_string 需与文件里一字不差（含缩进/换行）。"); }
                    if count > 1 && !replace_all { return format!("old_string 在 {rel} 里匹配到 {count} 处，定位不唯一。请在 old_string 里多带上下文使其唯一，或设 replace_all=true 全部替换。"); }
                    let new_content = if replace_all { old_content.replace(old_string, new_string) } else { old_content.replacen(old_string, new_string, 1) };
                    let replaced = if replace_all { count } else { 1 };
                    // 只让用户核对将要替换的片段。
                    if !auto_write(mode) && !ask_approval(task_id, json!({ "tool": "edit_file", "path": rel, "old": diff_cap(old_string), "new": diff_cap(new_string) }), emit) {
                        emit(json!({ "kind": "tool", "name": "edit_file", "phase": "error", "path": rel, "message": "用户拒绝或超时" }));
                        return "用户拒绝了这次改动。".into();
                    }
                    match prepared.write(new_content.as_bytes()) {
                        Ok(_) => { emit(json!({ "kind": "tool", "name": "edit_file", "phase": "result", "path": rel, "replaced": replaced, "old": diff_cap(old_string), "new": diff_cap(new_string) })); format!("已改 {rel}（替换 {replaced} 处）") }
                        Err(e) => { emit(json!({ "kind": "tool", "name": "edit_file", "phase": "error", "path": rel, "message": e.to_string() })); format!("写文件失败：{e}") }
                    }
                }
                "run_command" => {
                    let command = args.get("command").and_then(|c| c.as_str()).unwrap_or("").trim().to_string();
                    if command.is_empty() { return "没有拿到命令".into(); }
                    if is_dangerous(&command) {
                        emit(json!({ "kind": "tool", "name": "run_command", "phase": "error", "command": command, "message": "危险命令已被安全策略拦截" }));
                        return "该命令涉及格盘/关机/删系统等危险操作，已被 U-King 安全策略拦截，拒绝执行。".into();
                    }
                    // 除用户主动开启的全授权外，执行系统命令一律询问。
                    let auto_ok = mode == "full";
                    if !auto_ok && !ask_approval(task_id, json!({ "tool": "run_command", "command": command }), emit) {
                        emit(json!({ "kind": "tool", "name": "run_command", "phase": "error", "command": command, "message": "用户拒绝或超时" }));
                        return "用户拒绝了这条命令。".into();
                    }
                    emit(json!({ "kind": "tool", "name": "run_command", "phase": "start", "command": command }));
                    let (out, error) = run_shell(&command, ws, task_id, api_key, emit);
                    // 手动停止保留未确认的卡片，统一由本轮结束事件标注「结果待核对」。
                    if is_cancelled(task_id) { return "命令已取消".into(); }
                    if let Some(message) = error {
                        emit(json!({ "kind": "tool", "name": "run_command", "phase": "error", "command": command, "message": message }));
                        return format!("{message}\n{out}");
                    }
                    // 输出已在 run_shell 里边跑边流（phase:"output"），result 只收尾标记完成，不再重复整段
                    emit(json!({ "kind": "tool", "name": "run_command", "phase": "result", "command": command }));
                    format!("命令输出：\n{out}")
                }
                _ => unreachable!(),
            }
        }
        "uking_action" => exec_uking_action(task_id, &args, mode, headless, emit),
        other => format!("未知工具：{other}"),
    }
}

// “全授权”不能自动替用户确认媒体消费。只在聊天里开放本地制作预览。
fn paid_creation(id: &str) -> bool {
    use crate::actions::*;
    matches!(id, CREATOR_VIDEO_SUBMIT | CREATOR_MUSIC_SUBMIT | CREATOR_SCRIPT | CREATOR_REEL | CREATOR_TTS)
}

/// 对话大脑调影核动作。写动作的确认**交给核心判**：第一次不带 confirm 调 → 核心按
/// `confirmation=required` 挡回（confirmation_required）→ 弹审批 → 过审才补 confirm=true 重调。
/// 判据在核心，不在这里抄一份「哪些动作要确认」。全授权（full）下直接放行，同 run_command 的 full；
/// **headless（无头/自动化）下写动作一律拒绝** —— 没人能点批准，绝不能自动放行。
fn exec_uking_action(task_id: &str, args: &Value, mode: &str, headless: bool, emit: &dyn Fn(Value)) -> String {
    let action_id = args
        .get("action_id")
        .and_then(|a| a.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if paid_creation(&action_id) {
        return "虾盘云支持生图、配音和漫剧。可先用 runtime.creator.plan 免费预览，付费生成请用户进入「AI 创作」选择对应功能。".into();
    }
    // 空 / list / help → 返回活的动作清单（读动作表，不硬编码，动作表会自己长大）。
    if action_id.is_empty() || action_id == "list" || action_id == "help" {
        return uking_action_manifest();
    }
    let mut input = match args.get("input") {
        None | Some(Value::Null) => json!({}),
        Some(v @ Value::Object(_)) => v.clone(),
        Some(other) => return format!("uking_action 的 input 必须是 JSON 对象（收到 {other}）"),
    };
    normalize_read_input(&action_id, &mut input);
    // 模型生成的参数不代表用户同意。首轮必须交给动作核心判定，不能携带授权。
    if let Some(obj) = input.as_object_mut() { obj.remove("confirm"); }
    emit(json!({ "kind": "tool", "name": "uking_action", "phase": "start", "action": action_id }));
    // 带 AI 上下文：动作的归属由上面的 tap 记，不让 actions.rs 把 AI 干的事写成「人干的」。
    let first = crate::actions::with_ai_context(|| crate::actions::run_checked(&action_id, input.clone()));
    match first {
        Ok(v) => uking_action_result(&action_id, v, emit),
        Err(e) if e.code == "confirmation_required" => {
            // 无人值守（无头测试/自动化）：写动作绝不自动执行 —— 没有前端弹窗可点，放行就是替用户做决定。
            if headless {
                emit(json!({ "kind": "tool", "name": "uking_action", "phase": "error", "action": action_id, "message": "无人值守下写操作不自动执行" }));
                return format!("`{action_id}` 是写操作（会改这台机器），无人值守的对话不允许自动执行。请只调只读动作（清单里标【读】的，如 runtime.stack.inspect / runtime.usage_local.inspect / runtime.rtk.inspect）。");
            }
            let ok = if mode == "full" {
                true
            } else {
                let title = crate::actions::describe(&action_id)
                    .map(|a| a.title)
                    .unwrap_or_else(|_| action_id.clone());
                ask_approval(
                    task_id,
                    json!({
                        "tool": "uking_action",
                        "action": format!("{title}（{action_id}）"),
                        "input_keys": input.as_object().map(|o| o.keys().cloned().collect::<Vec<_>>()).unwrap_or_default(),
                    }),
                    emit,
                )
            };
            if !ok {
                emit(json!({ "kind": "tool", "name": "uking_action", "phase": "error", "action": action_id, "message": "用户拒绝或超时" }));
                return format!("用户拒绝了 {action_id}。");
            }
            input["confirm"] = json!(true);
            match crate::actions::with_ai_context(|| crate::actions::run_checked(&action_id, input)) {
                Ok(v) => uking_action_result(&action_id, v, emit),
                Err(e) => {
                    emit(json!({ "kind": "tool", "name": "uking_action", "phase": "error", "action": action_id, "message": e.message }));
                    format!("{action_id} 失败：{}", e.message)
                }
            }
        }
        Err(e) => {
            emit(json!({ "kind": "tool", "name": "uking_action", "phase": "error", "action": action_id, "message": e.message }));
            format!("{action_id} 失败：{}", e.message)
        }
    }
}

// Only repair unambiguous read calls. All other fields still go through strict validation.
fn normalize_read_input(id: &str, input: &mut Value) {
    let Some(obj) = input.as_object_mut() else { return };
    let Some(name) = obj.get("name").and_then(Value::as_str) else { return };
    match id {
        // This action always returns the complete tool inventory, including the requested tool.
        crate::actions::TOOL_INSPECT if name.eq_ignore_ascii_case("openclaw")
            || name.eq_ignore_ascii_case("clawx") => {
            obj.remove("name");
        }
        crate::actions::CLAWX_INSPECT if name.eq_ignore_ascii_case("clawx") => { obj.remove("name"); }
        crate::actions::PROVIDER_EFFECTIVE if !obj.contains_key("target") => {
            let target = name.to_string();
            obj.remove("name");
            obj.insert("target".into(), Value::String(target));
        }
        _ => {}
    }
}

#[test]
fn read_aliases_preserve_conflicts_and_write_validation() {
    for (id, before, after) in [
        (crate::actions::TOOL_INSPECT, json!({"name":"openclaw"}), json!({})),
        (crate::actions::CLAWX_INSPECT, json!({"name":"ClawX"}), json!({})),
        (crate::actions::PROVIDER_EFFECTIVE, json!({"name":"claude"}), json!({"target":"claude"})),
        (crate::actions::PROVIDER_EFFECTIVE, json!({"name":"a","target":"b"}), json!({"name":"a","target":"b"})),
        ("write", json!({"name":"a"}), json!({"name":"a"})),
    ] {
        let mut input = before;
        normalize_read_input(id, &mut input);
        assert_eq!(input, after);
    }
}

/// 动作清单（活读动作表，不硬编码）——模型不确定有哪些动作时用。
fn uking_action_manifest() -> String {
    let specs = crate::actions::list();
    let mut out = format!("U-King 可调动作（{} 个）：\n", specs.len());
    for a in &specs {
        if paid_creation(&a.id) { continue; }
        let flag = if a.confirmation == "required" { "【写·需确认】" } else { "【读】" };
        out.push_str(&format!("{flag} {} —— {}\n", a.id, a.description));
        if let Some(fields) = a.input_schema.as_ref().and_then(|s| s["properties"].as_object()) {
            let keys = fields.keys().filter(|k| *k != "confirm").cloned().collect::<Vec<_>>();
            out.push_str(&format!("input 仅接受 [{}]，无字段时传 {{}}\n", keys.join(", ")));
        }
    }
    out
}

/// 动作成功结果转成给模型看的文本：字符串直用，JSON 美化，封顶防塞爆模型上下文。
fn uking_action_result(action_id: &str, v: Value, emit: &dyn Fn(Value)) -> String {
    emit(json!({ "kind": "tool", "name": "uking_action", "phase": "result", "action": action_id }));
    let text = match v {
        Value::String(s) => s,
        other => serde_json::to_string_pretty(&other).unwrap_or_else(|_| "（动作成功，但结果无法序列化）".into()),
    };
    const CAP: usize = 30_000;
    if text.len() <= CAP {
        text
    } else {
        let mut end = CAP;
        while end > 0 && !text.is_char_boundary(end) {
            end -= 1;
        }
        format!("{}\n…（结果过长，已截断）", &text[..end])
    }
}

#[tauri::command]
pub fn chat_approve(approval_id: String, approved: bool) -> Result<(), String> {
    let expired = "这次确认已失效，请检查任务状态。";
    let (_, tx) = approvals().lock().map_err(|_| "暂时无法确认，请重试。")?
        .remove(&approval_id).ok_or(expired)?;
    tx.send(approved).map_err(|_| expired.into())
}

#[tauri::command]
pub fn chat_interrupt(task_id: String, turn_id: Option<String>) -> Result<(), String> {
    let (curl, shell_stop) = {
        // Keep cancellation and pending approvals tied to the targeted turn; if the stop
        // arrives before chat_send registers this turn_id, record a bounded pre-cancellation.
        let mut reg = runs().lock().unwrap_or_else(|e| e.into_inner());
        let mut should_cancel_approvals = turn_id.is_none();
        let processes = if let Some(run) = reg.active.get_mut(&task_id) {
            let matches_turn = turn_id.is_none() || run.turn_id.as_deref() == turn_id.as_deref();
            if matches_turn {
                run.cancelled = true;
                should_cancel_approvals = true;
                (run.curl.take(), run.shell_stop.take())
            } else {
                (None, None)
            }
        } else {
            if let Some(tid) = turn_id {
                if !reg.pre_cancelled.iter().any(|(t, k)| t == &task_id && k == &tid) {
                    while reg.pre_cancelled.len() >= MAX_PRE_CANCELLED_TURNS {
                        reg.pre_cancelled.pop_front();
                    }
                    reg.pre_cancelled.push_back((task_id.clone(), tid));
                }
                should_cancel_approvals = true;
            }
            (None, None)
        };
        if should_cancel_approvals {
            if let Ok(mut pending) = approvals().lock() {
                pending.retain(|_, (owner, tx)| {
                    if owner != &task_id { return true; }
                    let _ = tx.send(false);
                    false
                });
            }
        }
        processes
    };
    if let Some(mut child) = curl {
        let _ = child.kill();
        std::thread::spawn(move || { let _ = child.wait(); });
    }
    if let Some(stop) = shell_stop {
        stop.cancel();
    }
    Ok(())
}

/// 无头自测（`U-King.exe --chat-test "<prompt>" [工作文件夹]` / `--brain-actions-test`）：真跑一轮
/// 工具循环，事件精简打印到 stdout。用 full 模式（无 GUI 可审批）。给工作文件夹则放出文件/命令工具。
/// `allow_actions=true` 时挂 uking_action 工具（headless 下只放行读动作，写动作被拒）。
/// 给开发/CI 自己验对话不依赖 GUI。
/// 返回值 = 模型这一轮吐出的正文。
///
/// 🔴 **必须有返回值**：老版本只往 stdout 打印，于是任何"跑一轮看看"的跑道都只能
/// 让人肉眼判读 —— 而肉眼判读的跑道在自动化里恒绿。`--origin-test --live` 正是
/// 靠这个返回值断言「模型确实只凭注入的状态答对了」，注入一坏它就得变红。
pub fn chat_test_headless(prompt: &str, workspace: Option<String>, system: Option<&str>, allow_actions: bool) -> String {
    let key = match crate::device::device_key_offline() {
        Ok(k) => k,
        Err(e) => { println!("[chat-test] 拿不到设备 Key: {e}"); return String::new(); }
    };
    let default_sys = if allow_actions {
        "你是 U-King 助手。要查/操作 U-King 自己（体检/用量/硬件/驱动等）调 uking_action 工具；不确定有哪些动作就把它 action_id 传空字符串列出清单。有工作文件夹时用 list_dir/read_file/write_file/edit_file/run_command。写操作（会改机器的）在本环境不被允许，别尝试。能动手就动手，别只描述。"
    } else {
        "你是 U-King 助手。用户有工作文件夹时：看用 list_dir/read_file，新建/整体覆盖用 write_file，局部改用 edit_file（查找替换、更省更安全），跑命令用 run_command。能动手就动手，别只描述。"
    };
    let sys = system.unwrap_or(default_sys);
    let messages = json!([
        { "role": "system", "content": sys },
        { "role": "user", "content": prompt }
    ]);
    println!("[chat-test] prompt: {prompt}  workspace: {workspace:?}");
    // 累积模型正文，供调用方断言（见函数头）。闭包借用它，所以要 Mutex。
    let said = std::sync::Mutex::new(String::new());
    let emit = |v: Value| {
        match v.get("kind").and_then(|k| k.as_str()).unwrap_or("") {
            "delta" => {
                let t = v.get("text").and_then(|t| t.as_str()).unwrap_or("");
                print!("{t}");
                let _ = std::io::stdout().flush();
                if let Ok(mut b) = said.lock() { b.push_str(t); }
            }
            "tool" => println!(
                "\n[tool:{} {}] {}",
                v.get("name").and_then(|n| n.as_str()).unwrap_or(""),
                v.get("phase").and_then(|p| p.as_str()).unwrap_or(""),
                v.get("command").or_else(|| v.get("path")).or_else(|| v.get("action")).or_else(|| v.get("prompt")).and_then(|x| x.as_str()).unwrap_or("")
            ),
            "done" => println!(
                "\n[done: {} {}]",
                v.get("status").and_then(|s| s.as_str()).unwrap_or(""),
                v.get("message").and_then(|m| m.as_str()).unwrap_or("")
            ),
            _ => {}
        }
    };
    let _ = run_chat("chat-test".into(), messages, "deepseek-v4-flash".into(), key, None, workspace, Some("full".into()), allow_actions, true, &emit);
    said.into_inner().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 复现 Windows 上的「卡在收尾」：reader 线程在等 EOF，而常驻孙进程握着管道写端，
    /// EOF 永远不来。裸 `join()` 会一直等到天荒地老（`chat_interrupt` 也救不回来，它只杀 PID）。
    ///
    /// 判据可证伪：把 `drain_readers` 的 deadline 换回裸 `join()`，这条会跑满 60 秒，
    /// 第一个断言必红。
    #[test]
    fn drain_readers_gives_up_after_grace_instead_of_hanging() {
        let stuck = std::thread::spawn(|| std::thread::sleep(std::time::Duration::from_secs(60)));
        let done = std::thread::spawn(|| {});
        let started = std::time::Instant::now();
        drain_readers(vec![stuck, done], std::time::Duration::from_millis(150));
        let elapsed = started.elapsed();
        assert!(
            elapsed < std::time::Duration::from_secs(5),
            "收尾窗口到点后没有返回（{elapsed:?}）—— 又卡死了"
        );
        assert!(
            elapsed >= std::time::Duration::from_millis(140),
            "窗口还没到就返回了（{elapsed:?}），尾巴会被截断"
        );
    }

    #[cfg(unix)]
    #[test]
    fn file_tools_confine_symlinks_and_nonexistent_descendants() {
        use std::os::unix::fs::symlink;
        crate::testsandbox::with_sandbox("assistant-paths", &["workspace/inside", "outside"], |root| {
            let workspace = root.join("workspace");
            let outside = root.join("outside");
            let ws = workspace.to_str().unwrap();
            std::fs::write(outside.join("demo.txt"), "outside").unwrap();
            symlink(&outside, workspace.join("escape")).unwrap();
            symlink(outside.join("demo.txt"), workspace.join("external.txt")).unwrap();
            symlink(outside.join("absent"), workspace.join("dangling")).unwrap();
            symlink(workspace.join("inside"), workspace.join("kept")).unwrap();
            for (tool, args) in [
                ("read_file", json!({"path":"external.txt"})),
                ("read_file", json!({"path":"../outside/demo.txt"})),
                ("list_dir", json!({"path":"escape"})),
                ("write_file", json!({"path":"external.txt","content":"demo"})),
                ("write_file", json!({"path":"dangling","content":"demo"})),
                ("write_file", json!({"path":"kept/new/demo.txt","content":"demo"})),
                ("write_file", json!({"path":"escape/new/child","content":"demo"})),
                ("edit_file", json!({"path":"escape/demo.txt","old_string":"outside","new_string":"demo"})),
            ] {
                let result = exec_tool(tool, &args.to_string(), "demo", Some(ws), "full", "", true, &|_| {});
                assert!(result.contains("路径越界"), "{result}");
            }
            assert_eq!(std::fs::read_to_string(outside.join("demo.txt")).unwrap(), "outside");
            assert!(!outside.join("new").exists());
            assert!(!outside.join("absent").exists());
            let run = |tool, args: Value| exec_tool(tool, &args.to_string(), "demo", Some(ws), "full", "", true, &|_| {});
            let rel = "inside/new/demo.txt";
            assert!(run("write_file", json!({"path":rel,"content":"inside"})).contains("已写入"));
            assert_eq!(run("read_file", json!({"path":rel})), "inside");
            assert_eq!(run("list_dir", json!({"path":"inside"})), "new/");
            assert!(run("edit_file", json!({"path":rel,"old_string":"inside","new_string":"changed"})).contains("已改"));
            assert_eq!(run("read_file", json!({"path":rel})), "changed");

            let opened = Workspace::open(ws).unwrap();
            let (prepared, _) = opened.prepare_write(rel, false).unwrap();
            std::fs::rename(workspace.join("inside/new"), workspace.join("retained")).unwrap();
            symlink(&outside, workspace.join("inside/new")).unwrap();
            assert!(opened.prepare_write(rel, true).is_err());
            prepared.write(b"anchored").unwrap();
            assert_eq!(std::fs::read(workspace.join("retained/demo.txt")).unwrap(), b"anchored");
            assert_eq!(std::fs::read(outside.join("demo.txt")).unwrap(), b"outside");
        });
    }

    #[test]
    fn workspace_writes_reject_changes_during_approval() {
        crate::testsandbox::with_sandbox("workspace-approval-conflict", &[], |root| {
            let existing = root.join("existing.txt");
            let new = root.join("new.txt");
            std::fs::write(&existing, "original").unwrap();
            let ws = root.to_str().unwrap();
            let attempt = |tool, args: Value, change: &dyn Fn()| {
                exec_tool(tool, &args.to_string(), "demo-approval", Some(ws), "ask", "", false, &|event| {
                    if event["kind"] == "approval" {
                        change();
                        chat_approve(event["id"].as_str().unwrap().into(), true).unwrap();
                    }
                })
            };

            // Replacing the file with identical text must still fail the identity check.
            let result = attempt("write_file", json!({"path":"existing.txt","content":"approved"}), &|| {
                std::fs::rename(&existing, root.join("moved.txt")).unwrap();
                std::fs::write(&existing, "original").unwrap();
            });
            assert!(result.contains(WORKSPACE_WRITE_CONFLICT), "{result}");
            assert_eq!(std::fs::read_to_string(&existing).unwrap(), "original");

            let result = attempt("edit_file", json!({"path":"existing.txt","old_string":"original","new_string":"approved"}), &|| {
                std::fs::write(&existing, "changed").unwrap();
            });
            assert!(result.contains(WORKSPACE_WRITE_CONFLICT), "{result}");
            assert_eq!(std::fs::read_to_string(&existing).unwrap(), "changed");

            let result = attempt("write_file", json!({"path":"new.txt","content":"approved"}), &|| {
                std::fs::write(&new, "created concurrently").unwrap();
            });
            assert!(result.contains(WORKSPACE_WRITE_CONFLICT), "{result}");
            assert_eq!(std::fs::read_to_string(&new).unwrap(), "created concurrently");
        });
    }

    #[test]
    fn concurrent_approved_writes_to_same_file_serialize_and_reject_second() {
        crate::testsandbox::with_sandbox("workspace-concurrent-approval", &[], |root| {
            let target = root.join("shared.txt");
            std::fs::write(&target, "v0").unwrap();
            let ws = root.to_str().unwrap().to_string();
            let barrier = Arc::new(std::sync::Barrier::new(2));
            let opened1 = Workspace::open(&ws).unwrap();
            let opened2 = Workspace::open(&ws).unwrap();
            let (prep1, _) = opened1.prepare_write("shared.txt", false).unwrap();
            let (prep2, _) = opened2.prepare_write("shared.txt", false).unwrap();

            let b1 = barrier.clone();
            let h1 = std::thread::spawn(move || {
                b1.wait();
                prep1.write(b"winner-one")
            });
            let b2 = barrier.clone();
            let h2 = std::thread::spawn(move || {
                b2.wait();
                prep2.write(b"winner-two")
            });
            let r1 = h1.join().unwrap();
            let r2 = h2.join().unwrap();
            assert!(r1.is_ok() ^ r2.is_ok(), "exactly one writer must succeed: r1={r1:?}, r2={r2:?}");
            let err = r1.as_ref().err().or(r2.as_ref().err()).unwrap();
            assert!(err.contains(WORKSPACE_WRITE_CONFLICT), "{err}");
            let final_content = std::fs::read_to_string(&target).unwrap();
            let expected = if r1.is_ok() { "winner-one" } else { "winner-two" };
            assert_eq!(final_content, expected);
        });
    }

    #[test]
    fn failed_and_cancelled_commands_never_report_success() {
        let sb = crate::testsandbox::enter("demo-shell-status", &[]);
        let task = "demo-shell-status";
        let _run = ChatRun::begin(task, None).unwrap();
        let events = std::cell::RefCell::new(Vec::new());
        let execute = |cmd: &str| exec_tool("run_command", &json!({"command":cmd}).to_string(),
            task, sb.root().to_str(), "full", "", false, &|ev| events.borrow_mut().push(ev));
        execute("exit 7");
        assert!(events.borrow().iter().any(|ev| ev["phase"] == "error"));
        chat_interrupt(task.into(), None).unwrap();
        execute("echo demo > demo.txt");
        assert!(!sb.root().join("demo.txt").exists());
        assert!(!events.borrow().iter().any(|ev| ev["phase"] == "result"));
    }

    #[test]
    fn cancelled_run_holds_the_slot_until_its_own_cleanup() {
        let BeginRun::Started(old) = ChatRun::begin("demo-run", Some("turn-1".into())).unwrap() else {
            panic!("expected started run");
        };
        let old_id = old.id;
        // Stale turn_id must not cancel a newer active turn.
        chat_interrupt("demo-run".into(), Some("turn-0".into())).unwrap();
        assert!(!is_cancelled("demo-run"));
        // Matching turn_id cancels the active turn.
        chat_interrupt("demo-run".into(), Some("turn-1".into())).unwrap();
        assert!(is_cancelled("demo-run"));
        assert!(ChatRun::begin("demo-run", Some("turn-2".into())).is_err());
        assert!(ChatRun::begin("demo-other", None).is_ok());
        drop(old);

        let BeginRun::Started(next) = ChatRun::begin("demo-run", Some("turn-2".into())).unwrap() else {
            panic!("expected started run");
        };
        assert!(!is_cancelled("demo-run"));
        assert_ne!(next.id, old_id);
        // A delayed cleanup with an older generation cannot claim the current process slot.
        let stale = ChatRun { task_id: "demo-run".into(), id: old_id };
        assert!(stale.update(|run| run.curl.take()).is_none());
        drop(stale);
        assert!(next.update(|run| run.id).is_some());
    }

    #[test]
    fn interrupt_before_turn_start_pre_cancels_matching_turn_only() {
        chat_interrupt("demo-pre-cancel".into(), Some("turn-early".into())).unwrap();
        // A different turn_id starts normally.
        let BeginRun::Started(other) = ChatRun::begin("demo-pre-cancel", Some("turn-other".into())).unwrap() else {
            panic!("different turn_id should start");
        };
        drop(other);
        // The pre-cancelled turn_id is caught and aborted before execution starts.
        assert!(matches!(
            ChatRun::begin("demo-pre-cancel", Some("turn-early".into())).unwrap(),
            BeginRun::PreCancelled
        ));
        // Token is consumed once; no stale lock remains.
        let BeginRun::Started(again) = ChatRun::begin("demo-pre-cancel", Some("turn-early".into())).unwrap() else {
            panic!("pre-cancel token should be consumed");
        };
        drop(again);
    }

    #[test]
    fn curl_config_keeps_credential_out_of_argv_and_rejects_injection() {
        let key = "demo-key-quote\"slash\\end";
        let config = String::from_utf8(curl_header_config(key).unwrap()).unwrap();
        assert_eq!(config, "header = \"Authorization: Bearer demo-key-quote\\\"slash\\\\end\"\n");
        let args = request_args("http://127.0.0.1/demo", Path::new("C:/demo/body.json"));
        assert!(!args.iter().any(|arg| arg.contains(key) || arg.contains("Authorization")));
        assert!(args.windows(2).any(|pair| pair == ["--config", "-"]));
        for key in ["demo\rheader = evil", "demo\nurl = evil", "demo\0secret", "demo\tsecret"] {
            assert!(curl_header_config(key).is_err());
        }
    }

    use std::net::{TcpListener, TcpStream};

    #[test]
    fn rejects_truncated_empty_or_malformed_streams_before_tool_dispatch() {
        let text = r#"data: {"choices":[{"delta":{"content":"partial"}}]}"#;
        let tool = r#"data: {"choices":[{"delta":{"tool_calls":[{"id":"demo","function":{"name":"demo","arguments":"{}"}}]}}]}"#;
        for (i, data) in [text.to_string(), tool.to_string(), "data: [DONE]".into(),
            format!("{text}\n\ndata: {{\"choices\":[{{\"finish_reason\":\"length\"}}]}}\n\ndata: [DONE]"),
            format!("{tool}\n\ndata: {{\n\ndata: [DONE]"),
            format!("{}\n\ndata: [DONE]",tool.replace("{}","{")),
            format!("{tool}\n\n{}\n\ndata: [DONE]",tool.replace("demo","other").replace("{}","")),
        ].into_iter().enumerate() {
            let listener=TcpListener::bind("127.0.0.1:0").unwrap();
            let endpoint=format!("http://{}/chat",listener.local_addr().unwrap());
            let server=std::thread::spawn(move || {
                let (mut socket,_)=demo_request(&listener).unwrap();
                write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{data}\n\n").unwrap();
            });
            let BeginRun::Started(run)=ChatRun::begin(&format!("demo-truncated-{i}"),None).unwrap() else {panic!()};
            let (calls,error)=stream_once(&json!([]), &json!([]),"demo","demo-secret",&endpoint,&run,&|_|{}).unwrap();
            server.join().unwrap();
            assert!(calls.is_empty() && error.is_some(),"case {i}");
        }
    }

    /// 只认「curl 在 recv 阶段被 RST」这一类：退出码 56 + `Recv failure` + `reset`。
    ///
    /// 三家平台的真 curl 原话不同（Windows `Connection was reset` / macOS、Linux
    /// `Connection reset by peer`），所以按词判而不是整串相等；但**故意收得很窄**：
    /// `curl: (7) Failed to connect`（端口真没起）、`curl: (55) Send failure`（请求发不出去）、
    /// `curl: (52) Empty reply from server`（服务端没回响应）都不匹配 ——
    /// 那些是"该红"的信号，不能靠重试糊过去。
    fn is_transient_loopback_reset(error: &str) -> bool {
        let text = error.to_ascii_lowercase();
        text.contains("curl: (56)") && text.contains("recv failure") && text.contains("reset")
    }

    /// 单次往返的结论：只有 `Transport` 允许重试。
    enum RoundTrip {
        /// 传输层被重置/提前断开 —— 环境噪声，可重试。
        Transport(String),
        /// 断言不符、端口绑不上、curl 起不来 —— 立即失败，一次都不重试。
        Fatal(String),
    }

    /// 等 curl 连进来。阻塞 `accept()` 在"curl 压根没连上"时会一直挂着，
    /// 而那种情况已经注定要重跑，没必要把测试卡死；改用非阻塞轮询 + 5s 上限。
    fn accept_within(listener: &TcpListener, timeout: Duration) -> std::io::Result<TcpStream> {
        listener.set_nonblocking(true)?;
        let deadline = Instant::now() + timeout;
        loop {
            match listener.accept() {
                Ok((socket, _)) => {
                    socket.set_nonblocking(false)?;
                    return Ok(socket);
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    if Instant::now() >= deadline {
                        return Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "5s 内没有 curl 连进来"));
                    }
                    std::thread::sleep(Duration::from_millis(5));
                }
                Err(error) => return Err(error),
            }
        }
    }

    fn demo_request(listener: &TcpListener) -> std::io::Result<(TcpStream, Value)> {
        let socket = accept_within(listener, Duration::from_secs(5))?;
        socket.set_read_timeout(Some(Duration::from_secs(5)))?;
        let mut reader = BufReader::new(socket.try_clone()?);
        let mut headers = String::new();
        let mut content_length = 0;
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line)? == 0 {
                return Err(std::io::ErrorKind::UnexpectedEof.into());
            }
            if line == "\r\n" { break; }
            if line.to_ascii_lowercase().starts_with("content-length:") {
                content_length = line.split(':').nth(1).unwrap().trim().parse::<usize>().unwrap();
            }
            headers.push_str(&line);
        }
        let mut body = vec![0; content_length];
        reader.read_exact(&mut body)?;
        assert!(headers.contains("Authorization: Bearer demo-secret"));
        let body: Value = serde_json::from_slice(&body).unwrap();
        Ok((socket, body))
    }

    /// 用本机测试响应驱动完整工具循环。没有外部调用，也没有真实凭据。
    #[test]
    fn smart_stream_saves_word_and_excel_and_returns_both_results_without_prompts() {
        crate::testsandbox::with_sandbox("demo-smart-stream", &[], |root| {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let base = format!("http://{}", listener.local_addr().unwrap());
            let server = std::thread::spawn(move || -> std::io::Result<()> {
                let (mut first, request) = demo_request(&listener)?;
                assert!(request["tools"].as_array().unwrap().iter()
                    .any(|t| t["function"]["name"] == "create_document"));
                let calls = json!([
                    {"index":0,"id":"demo-1","type":"function","function":{"name":"create_document",
                        "arguments":json!({"name":"纪要.docx","text":"# 周会"}).to_string()}},
                    {"index":1,"id":"demo-2","type":"function","function":{"name":"create_document",
                        "arguments":json!({"name":"跟进表.xlsx","rows":[["事项","数量"],["demo",1]]}).to_string()}}
                ]);
                let delta = json!({"choices":[{"delta":{"tool_calls":calls}}]});
                let header = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n";
                write!(first, "{header}data: {delta}\n\ndata: [DONE]\n\n")?;
                drop(first);
                let (mut second, request) = demo_request(&listener)?;
                let messages = request["messages"].as_array().unwrap();
                let results = &messages[messages.len()-2..];
                for (message, (id, file)) in results.iter().zip([("demo-1", "纪要.docx"), ("demo-2", "跟进表.xlsx")]) {
                    assert_eq!(message["role"], "tool");
                    assert_eq!(message["tool_call_id"], id);
                    assert!(message["content"].as_str().unwrap().contains(file));
                }
                let delta = json!({"choices":[{"delta":{"content":"已生成两份文件"}}]});
                write!(second, "{header}data: {delta}\n\ndata: [DONE]\n\n")
            });
            let events = std::cell::RefCell::new(Vec::new());
            run_chat("demo-smart-stream".into(), json!([{"role":"user","content":"整理周会和跟进表"}]),
                "demo".into(), "demo-secret".into(), Some(base), Some(root.to_string_lossy().into_owned()),
                Some("smart".into()), true, false, &|event| {
                    assert_ne!(event["kind"], "approval", "{event}");
                    events.borrow_mut().push(event);
                }).unwrap();
            server.join().unwrap().unwrap();
            let events = events.into_inner();
            assert_eq!(events.iter().filter(|e| e["phase"] == "result").count(), 2);
            assert_eq!(events.last().unwrap()["status"], "ok");
            for file in ["纪要.docx", "跟进表.xlsx"] {
                let data = std::fs::read(root.join("助手成果").join(file)).unwrap();
                assert!(data.starts_with(b"PK\x03\x04"));
            }
        });
    }

    #[test]
    fn failed_reads_are_not_reported_as_success_or_sent_as_binary_text() {
        crate::testsandbox::with_sandbox("demo-read-results", &[], |root| {
            std::fs::write(root.join("demo.docx"), b"PK\x03\x04demo").unwrap();
            for (tool, path) in [("list_dir", "missing"), ("read_file", "missing.txt"), ("read_file", "demo.docx")] {
                let count = std::cell::Cell::new(0);
                let out = exec_tool(tool, &json!({"path":path}).to_string(), "demo-read",
                    root.to_str(), "smart", "", false, &|ev| {
                        assert_eq!(ev["phase"], "error");
                        count.set(count.get() + 1);
                    });
                assert_eq!(count.get(), 1);
                assert!(out.contains("失败"), "{out}");
                assert!(!out.contains("PK"));
            }
        });
    }

    /// 一次完整的往返：起 loopback 服务端 → 真 curl 走 `stream_once` → 校验。
    ///
    /// 服务端线程里**保留原来那三条断言**（Authorization 头 / body 内容 / SSE 两段 delta）。
    /// 断言失败 = 产品回归：`join` 出来的 panic 原样抛回，不重试。
    /// 只有 accept/read/write 的 `std::io::Error`（连接被 RST、客户端早退）才算 `Transport`。
    fn loopback_curl_round_trip() -> Result<(), RoundTrip> {
        let listener = TcpListener::bind("127.0.0.1:0")
            .map_err(|error| RoundTrip::Fatal(format!("绑定 loopback 端口失败：{error}")))?;
        let endpoint = format!(
            "http://{}/chat",
            listener.local_addr().map_err(|error| RoundTrip::Fatal(format!("读取 loopback 端口失败：{error}")))?,
        );
        let server = std::thread::spawn(move || -> std::io::Result<()> {
            let (mut socket, body) = demo_request(&listener)?;
            assert_eq!(body["messages"][0]["content"], "hello");
            socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"first\"}}]}\n\n")?;
            socket.flush()?;
            std::thread::sleep(Duration::from_millis(40));
            socket.write_all(b"data: {\"choices\":[{\"delta\":{\"content\":\"second\"}}]}\n\ndata: [DONE]\n\n")?;
            Ok(())
        });
        let mut events = Vec::new();
        let output = Mutex::new(&mut events);
        let BeginRun::Started(run) = ChatRun::begin("curl-loopback-demo", None).unwrap() else {
            panic!("expected started run");
        };
        let (tools, error) = stream_once(&json!([{"role":"user","content":"hello"}]), &json!([]), "demo", "demo-secret", &endpoint, &run, &|event| output.lock().unwrap().push(event)).unwrap();
        // 先看服务端：断言 panic 原样冒上去（产品回归），IO 错误才归到环境。
        match server.join() {
            Ok(Ok(())) => {}
            Ok(Err(io_error)) => return Err(RoundTrip::Transport(format!("loopback 服务端 IO 失败：{io_error}"))),
            Err(panicked) => std::panic::resume_unwind(panicked),
        }
        // 这条断言原样保留：非传输层错误（含产品逻辑问题）照旧当场红，不重试。
        if let Some(detail) = &error {
            if is_transient_loopback_reset(detail) {
                return Err(RoundTrip::Transport(detail.clone()));
            }
        }
        assert!(error.is_none(), "{error:?}");
        assert!(tools.is_empty());
        assert_eq!(events.iter().map(|event| event["text"].as_str().unwrap_or("")).collect::<Vec<_>>(), ["first", "second"]);
        Ok(())
    }

    /// 真起 loopback HTTP 服务 + 真 curl 子进程：证明 ① 鉴权头/请求体真的发出去了，
    /// ② SSE 真的被流式读成两段 delta。
    ///
    /// **已知环境性偶发**（2026-11-02 一个下午在共享 Windows runner 上红了 4 次，
    /// 证据与判据见 `docs/ci-gates.md`「已知不稳定用例与处理方式」）：服务端就在测试进程内、
    /// 端点是 `127.0.0.1`，curl 却报 `curl: (56) Recv failure: Connection was reset` ——
    /// 连接在 SYN 之后被 RST。产品侧 `stream_once` 只是把 curl 的 stderr 原样上报（它就该上报），
    /// 请求头/请求体/SSE 的断言又都在服务端线程里先跑，所以这不是产品逻辑。
    ///
    /// 处理：**只重试传输层重置**，最多 3 次；断言失败 / curl 起不来 / 端口连不上一律立即失败。
    /// 重试的是「再跑一次网络往返」，不是「重试断言」——三次都撞上就照样红（循环末尾的 panic）。
    #[test]
    fn curl_config_streams_sse_and_sends_body_over_loopback() {
        const MAX_ATTEMPTS: usize = 3;
        let mut last_environmental = String::new();
        for attempt in 1..=MAX_ATTEMPTS {
            match loopback_curl_round_trip() {
                Ok(()) => return,
                Err(RoundTrip::Fatal(detail)) => panic!("{detail}"),
                Err(RoundTrip::Transport(detail)) => {
                    // 留一行日志：以后再偶发，CI 日志能一眼分清「重试救回来了」和「真的坏了」。
                    eprintln!("[loopback-curl] 第 {attempt}/{MAX_ATTEMPTS} 次尝试遇到环境性传输错误，重试：{detail}");
                    last_environmental = detail;
                }
            }
            if attempt < MAX_ATTEMPTS { std::thread::sleep(Duration::from_millis(100)); }
        }
        panic!("连续 {MAX_ATTEMPTS} 次都因 loopback 传输被重置而失败（环境性问题，不是断言被跳过）：{last_environmental}");
    }

    #[test]
    fn assistant_has_no_media_tools_and_interrupt_rejects_only_own_approval() {
        let tools = tools_spec(true, true).to_string();
        assert!(!tools.contains("generate_image"));
        assert!(!tools.contains("generate_video"));
        assert!(tools.contains("uking_action"));
        assert!(uking_action_manifest().contains(crate::actions::CREATOR_PLAN));
        for id in [crate::actions::CREATOR_SCRIPT, crate::actions::CREATOR_TTS, crate::actions::CREATOR_REEL] {
            assert!(!uking_action_manifest().contains(id));
            let req = json!({"action_id": id, "input":{"confirm":true}});
            assert!(exec_uking_action("demo", &req, "full", false, &|_| {}).contains("AI 创作"));
        }
        assert!(!uking_action_manifest().contains(crate::actions::CREATOR_VIDEO_SUBMIT));
        assert!(!uking_action_manifest().contains(crate::actions::CREATOR_MUSIC_SUBMIT));
        let music = json!({"action_id": crate::actions::CREATOR_MUSIC_SUBMIT, "input": {"confirm": true}});
        assert!(exec_uking_action("demo", &music, "full", false, &|_| {}).contains("AI 创作"));
        let (a_tx, a_rx) = std::sync::mpsc::channel();
        let (b_tx, b_rx) = std::sync::mpsc::channel();
        approvals().lock().unwrap().insert("demo-a-99".into(), ("demo-a".into(), a_tx));
        approvals().lock().unwrap().insert("demo-a-b-99".into(), ("demo-a-b".into(), b_tx));
        chat_interrupt("demo-a".into(), None).unwrap();
        assert!(!a_rx.recv_timeout(Duration::from_secs(1)).unwrap());
        assert!(chat_approve("demo-a-99".into(), true).is_err());
        assert!(b_rx.try_recv().is_err());
        chat_approve("demo-a-b-99".into(), true).unwrap();
        assert!(b_rx.recv_timeout(Duration::from_secs(1)).unwrap());
        assert!(chat_approve("demo-a-b-99".into(), true).is_err());
    }

    /// 工作台解绑虾盘云之后，端点由调用方给 —— 这里是唯一会**静默打到 404** 的地方，
    /// 所以把四种输入形状钉死。客户在「AI 设置」里填 base 时多写/少写一截 `/chat/completions`
    /// 都很常见，我们不该因为这个把请求打歪了再让他猜为什么不通。
    #[test]
    fn chat_endpoint_falls_back_and_never_double_appends() {
        // 不给 / 给空 / 给一串空白 → 一律回落虾盘云（拿不准就走已知能用的那条）
        assert_eq!(chat_endpoint(None), DEFAULT_ENDPOINT);
        assert_eq!(chat_endpoint(Some("")), DEFAULT_ENDPOINT);
        assert_eq!(chat_endpoint(Some("   ")), DEFAULT_ENDPOINT);
        // 常规 base → 补齐
        assert_eq!(
            chat_endpoint(Some("https://token-plan-cn.xiaomimimo.com/v1")),
            "https://token-plan-cn.xiaomimimo.com/v1/chat/completions"
        );
        // 结尾多个斜杠 → 不该拼出 `//chat/completions`
        assert_eq!(
            chat_endpoint(Some("https://api.deepseek.com/v1/")),
            "https://api.deepseek.com/v1/chat/completions"
        );
        // 客户已经把整条路径填进来了 → 原样用，别再补一截
        assert_eq!(
            chat_endpoint(Some("https://api.deepseek.com/v1/chat/completions")),
            "https://api.deepseek.com/v1/chat/completions"
        );
    }

    /// #002 乱码用例之一：UTF-8 流在任意切块位置都不许把多字节字符切成 �。
    /// 模拟 4096 分块：对同一段中英混排，在每个可能的字节位置切成两块，
    /// 走真实的 drain_decoded 增量解码，结果必须逐字节等于原文。
    #[test]
    fn chunked_utf8_never_emits_replacement_char() {
        let text = "编译通过 ✓ done：中文 & emoji 🚀 混排 abc";
        let bytes = text.as_bytes();
        for cut in 0..=bytes.len() {
            let mut out = String::new();
            let mut pending: Vec<u8> = Vec::new();
            let mut acp = false;
            for chunk in [&bytes[..cut], &bytes[cut..]] {
                pending.extend_from_slice(chunk);
                out.push_str(&drain_decoded(&mut pending, &mut acp));
            }
            out.push_str(&String::from_utf8_lossy(&pending));
            assert!(!acp, "合法 UTF-8 不该触发 ACP 模式（切在 {cut}）");
            assert_eq!(out, text, "切在字节 {cut} 处出了乱码");
            assert!(!out.contains('\u{FFFD}'));
        }
    }

    /// GBK（ACP 双字节）流同理：任意切块位置的增量解码，必须和整段一次解出的结果一致
    /// ——对比对象是 ansi_to_string(全量)，所以断言不依赖测试机的具体代码页。
    #[test]
    #[cfg(windows)]
    fn chunked_ansi_matches_whole_decode() {
        // 「中文测试OK」的 GBK 字节（0xD6D0 CEC4 B2E2 CAD4 + ASCII）
        let bytes: &[u8] = &[0xD6, 0xD0, 0xCE, 0xC4, 0xB2, 0xE2, 0xCA, 0xD4, 0x4F, 0x4B];
        let whole = ansi_to_string(bytes);
        for cut in 0..=bytes.len() {
            let mut out = String::new();
            let mut pending: Vec<u8> = Vec::new();
            let mut acp = false;
            for chunk in [&bytes[..cut], &bytes[cut..]] {
                pending.extend_from_slice(chunk);
                out.push_str(&drain_decoded(&mut pending, &mut acp));
            }
            if !pending.is_empty() { out.push_str(&ansi_to_string(&pending)); }
            assert_eq!(out, whole, "切在字节 {cut} 处和整段解码不一致");
        }
    }

    /// #002 乱码用例之二（仅 Windows）：真跑一条会输出中文的命令（echo 是 cmd 内建，
    /// 管道输出走 GBK，chcp 都管不着）—— 这条用例在旧代码上必红。
    #[test]
    #[cfg(windows)]
    fn run_shell_chinese_output_not_mojibake() {
        let _run = ChatRun::begin("utf8-test", None).unwrap();
        let (out, error) = run_shell("echo 中文测试OK", ".", "utf8-test", "", &|_| {});
        assert_eq!(error, None);
        assert!(out.contains("中文测试OK"), "输出被解成了乱码：{out}");
        assert!(!out.contains('\u{FFFD}'), "输出含 �：{out}");
    }

    /// uking_action 空 action_id → 返回活的动作清单（读动作表，不硬编码 —— 动作表自己会长大）。
    #[test]
    fn uking_action_empty_lists_manifest() {
        let out = exec_uking_action("t", &json!({"action_id": ""}), "full", false, &|_| {});
        assert!(out.contains("U-King 可调动作"), "清单头没出来：{out}");
        assert!(out.contains("runtime.command_guard.inspect"), "清单里没有真实动作 id：{out}");
        assert!(out.contains("【读】"), "清单没标读/写：{out}");
    }

    /// uking_action 打错动作 id → 核心返回 unknown_action，原样透传给模型（不静默吞错）。
    #[test]
    fn uking_action_unknown_action_is_loud() {
        let out = exec_uking_action("t", &json!({"action_id": "runtime.nope"}), "full", false, &|_| {});
        assert!(out.contains("unknown_action"), "应把 unknown_action 透传给模型：{out}");
    }

    /// uking_action 调只读动作 → 真跑核心、emit phase=result 事件（时间轴靠它记）、把结果回给模型。
    #[test]
    fn uking_action_read_runs_and_emits_result() {
        let events = std::sync::Mutex::new(Vec::new());
        let emit = |v: Value| { events.lock().unwrap().push(v); };
        let out = exec_uking_action("t", &json!({"action_id": "runtime.command_guard.inspect"}), "full", false, &emit);
        assert!(!out.is_empty(), "读动作应有返回：{out}");
        let has_result = events.lock().unwrap().iter().any(|e| e["phase"] == "result" && e["action"] == "runtime.command_guard.inspect");
        assert!(has_result, "应 emit phase=result 事件");
    }

    /// 写动作的门禁契约：核心不带 confirm 必须挡回 confirmation_required —— 这是
    /// exec_uking_action 里 `e.code == "confirmation_required"` 分支所依赖的判据。
    /// （handler 根本不会执行，所以动态挑一个写动作测也不改机器。）
    #[test]
    fn uking_action_write_gate_rejects_without_confirm() {
        let write = crate::actions::list()
            .into_iter()
            .find(|a| a.confirmation == "required")
            .expect("动作表里应有 confirmation=required 的写动作");
        let e = crate::actions::run_checked(&write.id, json!({})).unwrap_err();
        assert_eq!(e.code, "confirmation_required", "{} 不带 confirm 必须被门禁挡回", write.id);
    }

    /// headless 下写动作绝不自动执行：即使 mode=full 也不放行 —— 没有前端弹窗可点，
    /// 放行就是替用户做决定。core 门禁挡回后直接返回「无人值守」提示，handler 不会执行。
    #[test]
    fn uking_action_write_rejected_headless() {
        let write = crate::actions::list()
            .into_iter()
            .find(|a| a.confirmation == "required")
            .expect("动作表里应有写动作");
        let events = std::sync::Mutex::new(Vec::new());
        let emit = |v: Value| { events.lock().unwrap().push(v); };
        let out = exec_uking_action("t", &json!({"action_id": write.id.clone()}), "full", true, &emit);
        assert!(out.contains("无人值守"), "headless 写动作应被拒：{out}");
        let has_error = events.lock().unwrap().iter().any(|e| e["phase"] == "error");
        assert!(has_error, "应 emit phase=error 事件");
    }
}
