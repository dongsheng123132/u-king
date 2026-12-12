//! 可选 AI 工具清单 —— 管理界面里的「工具市场」。
//!
//! 简化版定位：管家本体是个轻壳，AI 工具按需再装。这里维护一张静态目录，
//! 每个工具知道：
//! - 怎么判断「已装」（探测一个标志路径）
//! - 怎么「安装」（v0.1 先用打开官方安装指引 / 已有脚本的方式，避免在管家里重造下载器）
//!
//! 真正的重型下载（Node 运行时 + OpenClaw ~400MB）留给各工具自己的安装脚本，
//! 与复杂版 toolkit 的 install-windows.bat 一脉相承，这里只做「入口聚合 + 状态展示」。

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// 一个可安装工具的元信息（回前端渲染卡片）。
#[derive(Debug, Clone, Serialize)]
pub struct ToolInfo {
    /// 稳定 id
    pub id: String,
    /// 展示名
    pub name: String,
    /// 一句话简介
    pub summary: String,
    /// 接入深度：deep（深度接入）/ standalone（装机即走）
    pub kind: String,
    /// 是否已在本机检测到
    pub installed: bool,
    /// 安装动作类型：script（跑脚本）/ url（打开网页指引）
    pub action: String,
    /// 安装目标（script 时是脚本路径占位，url 时是网址）
    pub target: String,
    /// 已装后的启动命令（CLI 工具，如 "claude"）。空 = 无独立启动命令。
    /// 前端「打开终端」按钮会打开终端并把这个命令显示/预填给用户。
    pub launch_cmd: String,
    /// GUI 应用启动标识（如 "codex-app" / "clawx"）。非空 = 这是图形程序，
    /// 前端「打开应用」按钮调 `launch_app` 直接启动程序，不进终端。
    pub launch_app: String,
    /// 隐藏入口：true = 不在工具市场/Dock 露出（产品收窄到 4 个核心工具），
    /// 但后端检测/切驱动/启动能力全保留（存量已装用户照常切换/启动）。
    /// 当前隐藏：Codex CLI（走桌面版）、OpenClaw 官方 CLI（走 ClawX 桌面版）。
    #[serde(default)]
    pub hidden: bool,
    /// 这个工具归哪个驱动配置目标（`apply_provider` / `runtime.provider.effective` 认的
    /// `target` 字符串，如 `"claude"` / `"dsh"` / `"pi"`）。`None` = 不接驱动切换体系。
    ///
    /// 🔴 **真相源是 [`TOOL_SPECS`]`.config_target`，不是这里**：[`list_tools`] 末尾按 `id`
    /// 从 `TOOL_SPECS` 统一覆盖，上面各个 `ToolInfo { .. }` 构造处一律写 `None` 占位——
    /// 在构造处直接填 `Some(..)` 会被覆盖掉（`list_tools_config_target_mirrors_tool_specs`
    /// 单测会红）。前端 `toolTargets()`（App.tsx）据此决定「我的 AI」详情条换模型写哪个
    /// 工具的配置，不再手写一份 id→target 的 switch（宪法第 8 条）。
    #[serde(default)]
    pub config_target: Option<String>,
    pub version: Option<String>,
    /// Static launch behavior from TOOL_SPECS; reading it never runs a health probe.
    pub launch_mode: LaunchMode,
}

/// 工具注册表的单一真相源（Phase C，2026-09-04）。
///
/// 在这之前「某工具是否存在/怎么探测/怎么显示」分散在四份互相独立的清单里（本文件的
/// `list_tools()`、`providers.rs` 的 `LIST_TOOLS`/`discover_tools_from`、`toolprobe.rs` 的
/// `PROBES`、`lib.rs` 的 `collect_ai_checkup_items`），上新工具（cline）时漏了后两处——
/// 体检和无头探测都不认识它。这张表把「一个工具有哪些身份」收成一行数据，其余三处
/// 从它派生，不再各自维护一份平行清单。
///
/// `id` 必须与 [`list_tools()`] 构造出的每个 `ToolInfo.id` 一一对应（`tool_specs_tests`
/// 单测锁住这条，任何一边加/删工具忘了同步另一边，`cargo test` 就会红）。
#[derive(Clone, Copy)]
pub struct ToolSpec {
    /// 稳定 id，等于 `list_tools()` 里同一工具的 `ToolInfo.id`（如 `"claude-code"`）。
    pub id: &'static str,
    /// 探测/搜索用的可执行文件名。**不一定等于 `id`**——例如 `clawx`（ClawX 桌面版）
    /// 复用的 CLI 可执行文件叫 `openclaw`，不叫 `clawx`；`claude-code` 这个
    /// id 是产品页文案，可执行文件其实是 `claude`。纯 GUI、没有独立 CLI 概念的工具
    /// （UU远程…）留空串，不承担探测语义。
    pub cmd: &'static str,
    /// 归属哪个驱动配置目标（`providers.rs` 里 `apply_provider`/`effective_config` 认的
    /// `target` 字符串）。`None` = 不接驱动切换体系（体检类/纯下载类工具）。
    pub config_target: Option<&'static str>,
    /// 是否进 `providers::LIST_TOOLS`（= 前端「AI 设置」页有没有它独立的 Tab）。
    pub in_list_tools: bool,
    /// 是否进「一键体检」清单；`Some(展示 label)` 时才进，label 就是体检卡片上显示的名字。
    pub in_checkup: Option<&'static str>,
    /// 无头探测参数（`toolprobe.rs` 用）：
    /// - `None` —— 不在探测范围内（不是 CLI，或压根没接入这条跑道，如 `dsh`/UU远程）。
    /// - `Some(&[])` —— **在探测范围内，但没有可靠的一次性无头入口**（如 `openclaw`：
    ///   它的正常用法是 `gateway run` + 面板，不是一次性推理；硬测会把「我们没测对」
    ///   报成「它坏了」）。`toolprobe.rs` 见到空切片会如实标注「无头入口，测不了」，
    ///   而不是把这个工具从探测结果里彻底抹掉——「没测」和「不存在」是两件事。
    /// - `Some(非空)` —— 真的会拿这组参数去跑一次。
    pub probe_args: Option<&'static [&'static str]>,
    /// 启动判定核心（Phase D，2026-09-04）用：这个工具「该怎么起」。派生依据见各条目内联注释
    /// （引用了 `App.tsx::launchTool` / `ToolAppView.tsx` / `apps.ts::TUI_APPS` 里实际读到的现状，
    /// 不是凭空指定）。`LaunchMode::None` = 没有可执行入口（从开始菜单/桌面图标打开）。
    pub launch_mode: LaunchMode,
    /// `launch_mode == RouteTab` 时，前端要切去哪个 tab（对应 `App.tsx::setTab` 的参数）。
    /// 其余模式下为 `None`。
    pub route_tab: Option<&'static str>,
}

impl ToolSpec {
    /// 注册表描述基础入口。桌面版 DSH 不依赖 Node、PATH 或终端体检。
    pub fn for_host(mut self) -> Self {
        if self.id == "dsh" && crate::dshdesk::desktop_supported() {
            self.launch_mode = LaunchMode::GuiApp;
            self.route_tab = None;
            self.in_checkup = None;
        }
        self
    }
}

/// 一个工具「该怎么起」——`runtime.tool.inspect`/`runtime.tool.launch` 判定核心的分派方式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LaunchMode {
    /// 独立 GUI 应用（如 ClawX 桌面版）：Rust 直接 `launch_app` 拉起。
    GuiApp,
    /// 一次性/诊断类 CLI，没有专属内嵌终端 tab：Rust 走 `term_open_external` 开系统终端窗口。
    /// Harness Doctor 使用这条路径运行只读检查。
    ExternalTerm,
    /// 普通 CLI，有专属内嵌终端 tab：前端拿 `launch_cmd` 自己去内嵌 xterm 跑。
    EmbeddedPty,
    /// 有自己一整套专属页面/时序逻辑的工具（openclaw/hermes/dsh）：前端只需切到那个 tab，
    /// 该 tab 自己的启动逻辑（ToolAppView::handleStart）继续负责，Rust 判定核心不重复实现。
    RouteTab,
    /// 纯打开网址（当前 `TOOL_SPECS` 里没有工具落这一档；`ToolInfo.action=="url"` 的下载类
    /// 走 `openTool`，不经过这条启动判定核心，保留这个变体只是对齐设计文档的分类，防止
    /// 以后真出现「点了就该打开一个网址」的启动需求时要再加一次这套判定逻辑）。
    Url,
    /// 没有可执行入口（GUI 得从开始菜单/桌面图标自己开，我们帮不了）。
    None,
}

/// 一个工具「能不能起」的状态——顺序即语义，`plan()` 按这个顺序判定，见该函数文档。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LaunchStatus {
    Ready,
    NotInstalled,
    NotFoundInPath,
    /// 终端里会跑到的那份可执行文件在，但跑 `--version` 就失败（平台二进制没装上、
    /// shebang 指向的 node 不在了……）。不由 `plan()` 判，由 [`apply_health`] 在 `Ready`
    /// 之上追加——`plan()` 保持纯函数，健康探测要真 spawn 进程，放在生产路径 `plan_for` 里。
    /// macOS 在启动计划里探测，Windows 对恢复识别的旧 Cline 安装按单项请求探测。
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    Broken,
    RejectedCmd,
    NoLauncher,
}

/// `plan()` 的可注入依赖：把「这个工具在 TOOL_SPECS 里能查到的静态形状」和「运行时判据」
/// 分开——`plan()` 本身不碰 TOOL_SPECS/磁盘/PATH，全部由调用方（生产路径 `plan_for`，
/// 或测试）算好传进来。`None` = 在生产路径里表示「这个 tool_id 在 TOOL_SPECS 里找不到」。
#[derive(Debug, Clone)]
pub struct LaunchSpec {
    pub cmd: String,
    pub launch_cmd: String,
    pub mode: LaunchMode,
    pub route: Option<String>,
}

/// 一次启动判定的完整结果——`runtime.tool.inspect`/`runtime.tool.launch` 的核心产物，
/// 序列化后直接是这两个动作的（部分）输出。
#[derive(Debug, Clone, Serialize)]
pub struct LaunchPlan {
    pub tool_id: String,
    pub cmd: String,
    pub installed: bool,
    pub resolved_path: Option<String>,
    pub source: String,
    /// `term.rs::build_path()` 展开的 PATH 上能不能解析到 `cmd`——这是「显示已装、点了没
    /// 反应」的真正判据（工具装在 `search_paths` 之外的某处，`installed` 判 true，但终端
    /// 起的子进程用的是注入过的 PATH，那条 PATH 上未必找得到它）。
    pub on_terminal_path: bool,
    pub mode: LaunchMode,
    pub route: Option<String>,
    pub launch_cmd: String,
    pub cmd_allowed: bool,
    pub status: LaunchStatus,
    pub blockers: Vec<String>,
}

/// 判定核心：给定一个工具的静态形状（`spec`）和运行时判据（其余参数），算出它现在到底
/// 「能不能起、该怎么起」。**纯函数**——不碰 `TOOL_SPECS`、不碰磁盘、不碰 PATH，全部依赖
/// 由调用方注入，因此可以在不碰真实文件系统的前提下用假数据覆盖全部 5 种 [`LaunchStatus`]。
/// 生产路径 [`plan_for`] 负责把真实判据算好再调用这里。
///
/// status 判定顺序**即语义**，不能调换：
/// 1. `spec` 是 `None`（这个 `tool_id` 不在 `TOOL_SPECS` 里）→ `Err`；
/// 2. `!installed` → `NotInstalled`；
/// 3. 这个 `mode` 需要走终端（`EmbeddedPty`/`ExternalTerm`/`RouteTab`——`GuiApp`/`Url`/`None`
///    不需要，`GuiApp` 靠 `launch_app` 直接拉起，不查 PATH）且 `!on_terminal_path` →
///    `NotFoundInPath`；
/// 4. `launch_cmd` 非空且 `!cmd_allowed`（`term::validate_cmd` 的结果）→ `RejectedCmd`；
/// 5. `mode == LaunchMode::None` → `NoLauncher`；
/// 6. 否则 → `Ready`。
pub fn plan(
    tool_id: &str,
    spec: Option<LaunchSpec>,
    installed: bool,
    on_terminal_path: bool,
    cmd_allowed: bool,
    resolved_path: Option<String>,
    source: &str,
) -> Result<LaunchPlan, String> {
    let Some(spec) = spec else {
        return Err(format!("invalid_input: 未知的 tool_id '{tool_id}'（不在 TOOL_SPECS 里）"));
    };
    let needs_terminal_path = matches!(
        spec.mode,
        LaunchMode::EmbeddedPty | LaunchMode::ExternalTerm | LaunchMode::RouteTab
    );
    let mut blockers: Vec<String> = Vec::new();
    let status = if !installed {
        blockers.push(format!("还没检测到「{tool_id}」已安装，请先安装。"));
        LaunchStatus::NotInstalled
    } else if needs_terminal_path && !on_terminal_path {
        blockers.push(format!(
            "检测到「{tool_id}」已安装，但终端环境的 PATH 里找不到它，需要重新装到默认位置或修复 PATH。"
        ));
        LaunchStatus::NotFoundInPath
    } else if !spec.launch_cmd.is_empty() && !cmd_allowed {
        blockers.push(format!("启动命令「{}」被安全校验拒绝，这是我们的 bug，请反馈。", spec.launch_cmd));
        LaunchStatus::RejectedCmd
    } else if spec.mode == LaunchMode::None {
        blockers.push(format!("「{tool_id}」没有可执行入口，请从开始菜单/桌面图标打开。"));
        LaunchStatus::NoLauncher
    } else {
        LaunchStatus::Ready
    };
    Ok(LaunchPlan {
        tool_id: tool_id.to_string(),
        cmd: spec.cmd.clone(),
        installed,
        resolved_path,
        source: source.to_string(),
        on_terminal_path,
        mode: spec.mode,
        route: spec.route.clone(),
        launch_cmd: spec.launch_cmd.clone(),
        cmd_allowed,
        status,
        blockers,
    })
}

/// [`plan`] 的生产路径包装：真的去查 `TOOL_SPECS`/`list_tools()`/PATH/`validate_cmd`。
/// 单个工具版本，`plan_all` 遍历 `TOOL_SPECS` 复用它。
pub fn plan_for(tool_id: &str) -> Result<LaunchPlan, String> {
    let info = list_tools_matching(Some(tool_id));
    let p = plan_with_info(tool_id, info.first(), &crate::term::terminal_path_snapshot())?;
    Ok(p)
}

fn plan_with_info(tool_id: &str, info: Option<&ToolInfo>, terminal_path: &str) -> Result<LaunchPlan, String> {
    let spec = TOOL_SPECS.iter().find(|s| s.id == tool_id).map(|s| {
        let s = s.for_host();
        let (launch_cmd, cmd_installed) = match &info {
            Some(t) => (t.launch_cmd.clone(), t.installed),
            None => (String::new(), false),
        };
        (
            LaunchSpec {
                cmd: s.cmd.to_string(),
                launch_cmd,
                mode: s.launch_mode,
                route: s.route_tab.map(|r| r.to_string()),
            },
            cmd_installed,
        )
    });
    let (spec, installed) = match spec {
        Some((s, i)) => (Some(s), i),
        None => (None, false),
    };
    let launch_cmd = spec.as_ref().map(|s| s.launch_cmd.clone()).unwrap_or_default();
    let resolved_path = if launch_cmd.is_empty() {
        None
    } else {
        let prog = launch_cmd.split_whitespace().next().unwrap_or("");
        crate::term::resolve_on_path(prog, terminal_path)
    };
    let on_terminal_path = resolved_path.is_some();
    let source = if on_terminal_path { "terminal_path".to_string() } else { String::new() };
    let cmd_allowed = launch_cmd.is_empty() || crate::term::validate_cmd(&launch_cmd);
    // 非 macOS 平台下面的健康探测整块被 cfg 掉，`p` 就不会再被改——允许这里的 `mut` 在那些
    // 平台上看起来多余，避免 unused_mut 警告随 cfg 平台切换而时有时无。
    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut p = plan(tool_id, spec, installed, on_terminal_path, cmd_allowed, resolved_path, &source)?;
    // 健康探测（真跑一次 `--version`）只在 macOS 上做：Windows 上一次全量 `runtime.tool.inspect`
    // 会把 TOOL_SPECS 里每个 Ready 工具都探一遍、串行执行，实测 hermes 5.1s + gemini 6.1s +
    // opencode 2.3s……单次面板切页就能拖到 15s。这个坏壳问题是 Mac 上 npm optionalDependency
    // 被镜像静默跳过导致的（见下面 `probe_health` 的注释），Windows 没这个成因，别陪它扛超时。
    #[cfg(target_os = "macos")]
    if p.status == LaunchStatus::Ready {
        if let Some(path) = p.resolved_path.clone() {
            let prog = launch_cmd.split_whitespace().next().unwrap_or("");
            apply_health(&mut p, probe_health(&path), || healthy_alternative(prog, &path));
        }
    }
    Ok(p)
}

/// 「PATH 里找得到」≠「跑得起来」。实锤：Mac 上 `/opt/homebrew/bin/claude` 是 npm 装的空壳
/// （平台二进制那个 optionalDependency 被镜像静默跳过），`--version` 直接报
/// 「claude native binary not installed」——而这里此前只查文件在不在，照报 `ready`，
/// 客户点开是一个立刻退出的终端。
///
/// 所以对走终端的工具真跑一次 `--version`（安装清单 `install-windows.json` 里所有 CLI 的
/// `verify_cmd` 都是这个形状，已逐个实测过；耗时都在 1s 内）。
/// 返回 `Some(原因)` = 确定坏了；`None` = 正常，**或者超时/无法判断**——
/// 宁可漏报也不能把一个慢启动的好工具判成坏的挡住客户。
// 非 macOS 平台上，`plan_for` 不再调用这个函数（见上面调用点的 cfg 注释）；它仍被
// `installer.rs::warn_if_shadowed` 在 macOS 分支下调用——在别的平台上确实没人用，别报死代码。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn probe_health(path: &str) -> Option<String> {
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};
    const TIMEOUT: Duration = Duration::from_secs(10);

    let mut c = Command::new(path);
    c.arg("--version")
        .env("PATH", crate::term::terminal_path())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = match c.spawn() {
        Ok(ch) => ch,
        Err(e) => return Some(format!("无法启动：{e}")),
    };
    let mut stderr = child.stderr.take();
    let reader = std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(e) = stderr.as_mut() {
            use std::io::Read;
            let _ = e.take(64 * 1024).read_to_string(&mut s);
        }
        s
    });
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) if start.elapsed() < TIMEOUT => std::thread::sleep(Duration::from_millis(30)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    };
    if status.success() {
        return None;
    }
    let err = reader.join().unwrap_or_default();
    let first = err
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .chars()
        .take(160)
        .collect::<String>();
    Some(match status.code() {
        Some(code) if first.is_empty() => format!("退出码 {code}"),
        Some(code) => format!("退出码 {code}：{first}"),
        None => "被信号终止".to_string(),
    })
}

/// PATH 上排在后面的同名副本里，有没有一份是好的（常见：U-King 装在 `~/.local/bin` 的是好的，
/// 用户 rc 把坏掉的 `/opt/homebrew/bin` 顶到了前面）。有就告诉客户，比「坏了」多给一条出路。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn healthy_alternative(prog: &str, broken: &str) -> Option<String> {
    crate::term::terminal_path_candidates(prog)
        .into_iter()
        .filter(|c| c != broken)
        .find(|c| probe_health(c).is_none())
}

/// 纯函数：把健康探测结果叠到一个已判 `Ready` 的计划上。`alternative` 只在确实坏了时才调用
/// （它要再 spawn 进程）。生产路径 `plan_for` 只在 macOS 上调用它；非 macOS 平台仅单元测试
/// 直接调用；Windows 的旧 Cline 也在单项启动计划中使用。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn apply_health(
    p: &mut LaunchPlan,
    health: Option<String>,
    alternative: impl FnOnce() -> Option<String>,
) {
    let Some(reason) = health else { return };
    if p.status != LaunchStatus::Ready {
        return;
    }
    let path = p.resolved_path.clone().unwrap_or_default();
    let prog = p.launch_cmd.split_whitespace().next().unwrap_or(&p.cmd).to_string();
    let mut msg = format!(
        "终端里的「{prog}」实际指向 {path}，但它运行 `{prog} --version` 就失败（{reason}），这份安装已损坏。"
    );
    match alternative() {
        Some(good) => msg.push_str(&format!(
            "同名的 {good} 是好的——删掉或重装坏的那份，或把 {good} 所在目录在 PATH 里排到前面即可。"
        )),
        None => msg.push_str("请重新安装这个工具。"),
    }
    p.status = LaunchStatus::Broken;
    p.blockers = vec![msg];
}

/// [`plan_for`] 遍历全部 `TOOL_SPECS`——`runtime.tool.inspect` 用。已知 id 一定命中
/// （来自 `TOOL_SPECS` 本身），这里的 `Result` 只是复用同一个签名，不会真的走 `Err` 分支。
pub fn plan_all() -> Vec<LaunchPlan> {
    let infos = list_tools();
    let terminal_path = crate::term::terminal_path_snapshot();
    TOOL_SPECS
        .iter()
        .filter_map(|s| plan_with_info(s.id, infos.iter().find(|t| t.id == s.id), &terminal_path).ok())
        .collect()
}

pub const TOOL_SPECS: &[ToolSpec] = &[
    ToolSpec {
        id: "claude-code",
        cmd: "claude",
        config_target: Some("claude"),
        in_list_tools: true,
        in_checkup: Some("Claude Code"),
        probe_args: Some(&["-p", crate::toolprobe::PROMPT]),
        // apps.ts::TUI_APPS 里有专属 tab（id "claude"），Dock 点它走 ToolAppView 内嵌终端；
        // launch_mode 与该现状对齐。
        launch_mode: LaunchMode::EmbeddedPty,
        route_tab: None,
    },
    ToolSpec {
        id: "codex",
        cmd: "codex",
        config_target: Some("codex"),
        in_list_tools: true,
        in_checkup: Some("Codex"),
        probe_args: Some(&["exec", crate::toolprobe::PROMPT]),
        // apps.ts::TUI_APPS 专属 tab id 是 "codex-cli"（toolId: "codex"）—— 有内嵌终端。
        launch_mode: LaunchMode::EmbeddedPty,
        route_tab: None,
    },
    ToolSpec {
        // ClawX 桌面版：GUI，装没装走 `providers::clawx_app_installed()`（不是 `cmd` 探测），
        // 但它复用的 CLI 可执行文件确实叫 `openclaw`——`discover_tools_from` 找「clawx 这个
        // 驱动 target 在 PATH 上对应哪个文件」时要用这个 `cmd`，不能拿 id 直接当文件名猜。
        id: "clawx",
        cmd: "openclaw",
        config_target: Some("clawx"),
        in_list_tools: true,
        in_checkup: Some("ClawX"),
        // GUI，没有 CLI 一次性无头入口，从来没进过 `PROBES`。
        probe_args: None,
        // list_tools() 里 launch_app="clawx"（GUI 应用，doLaunchApp 直接 invoke launch_app）。
        launch_mode: LaunchMode::GuiApp,
        route_tab: None,
    },
    ToolSpec {
        id: "hermes",
        cmd: "hermes",
        config_target: Some("hermes"),
        in_list_tools: true,
        in_checkup: Some("Hermes"),
        probe_args: Some(&["-z", crate::toolprobe::PROMPT]),
        // 2026-10-02 起与 claude 同类：双击 / 点「启动」= 选文件夹 → 开终端跑 `hermes`，不再
        // 先切到 Hermes 专属页让用户再点一次「启动 Hermes 终端」（用户视角走查：多一步还容易
        // 以为没反应）。「启动前按需配虾盘云」（原 ToolAppView::ensureWebToolConfigured）已抽成
        // 前端 `lib/ensureDriver.ts`，启动链路（App.tsx::runLaunchAction）与专属页共用同一份。
        // Hermes 专属页（网页版 / 浏览器接管 / 重新初始化）保留，tab id 仍是 "hermes"，
        // 从「我的 AI」详情条的次要入口进入，不再由启动判定核心路由过去。
        launch_mode: LaunchMode::EmbeddedPty,
        route_tab: None,
    },
    ToolSpec {
        // 兼容入口。桌面版由 for_host 按本机系统和芯片选择。
        id: "dsh",
        cmd: "dsh",
        config_target: Some("dsh"),
        in_list_tools: true,
        in_checkup: Some("DeepSeek Harness"),
        probe_args: None,
        launch_mode: LaunchMode::RouteTab,
        route_tab: Some("dsh"),
    },
    // 🔴 下面 pi 在 `TOOL_SPECS` 里的相对顺序不是随意的：
    // `providers::list_tools_targets()` 按本表原有顺序过滤派生 `LIST_TOOLS`，而
    // `apply_everywhere_contract_lists_every_target_the_backend_configures` 用例要求
    // 派生结果的**顺序**严格等于历史上手写的 `["claude","codex","clawx","hermes","dsh",
    // "pi"]`（跟 `APPLY_ALL_TARGETS` 字面量顺序对齐）。这里的顺序
    // 就是照那份历史顺序摆的，挪动会让那条用例返工——不是巧合，动之前先看那条用例。
    ToolSpec {
        id: "pi",
        cmd: "pi",
        config_target: Some("pi"),
        in_list_tools: true,
        in_checkup: Some("pi"),
        probe_args: Some(&["-p", crate::toolprobe::PROMPT]),
        // apps.ts::TUI_APPS 专属 tab id 是 "pi" —— 有内嵌终端。
        launch_mode: LaunchMode::EmbeddedPty,
        route_tab: None,
    },
    ToolSpec {
        // Antigravity CLI（agy）：账号归客户自己，U-King 不接驱动切换。
        // config_target=None 是有意的：一旦有 target，providers.rs 就会写它的配置；
        // 而客户可能用自己的订阅登录，我们绝不覆盖。
        // 体检只跑 `agy --version`（本机 0.09s），不进 toolprobe（那要真发一轮，花客户额度）。
        id: "antigravity-cli",
        cmd: "agy",
        config_target: None,
        in_list_tools: false,
        in_checkup: Some("Antigravity"),
        probe_args: None,
        launch_mode: LaunchMode::EmbeddedPty,
        route_tab: None,
    },
    ToolSpec {
        id: "uu-remote",
        cmd: "",
        config_target: None,
        in_list_tools: false,
        in_checkup: None,
        probe_args: None,
        // list_tools() 里 launch_cmd=""、launch_app="uu-remote"（`launch_app` 先交给
        // `installer::launch_managed_desktop` 拉起），未装时 action=url 跳官网下载页。
        launch_mode: LaunchMode::GuiApp,
        route_tab: None,
    },
    ToolSpec {
        // WorkBuddy：闭源桌面应用，装没装走 desktop_app 注册表规则，不是 cmd 探测；
        // action=url 跳官网下载页，launch_app="workbuddy" 交给 launch_managed_desktop 拉起。
        id: "workbuddy",
        cmd: "",
        config_target: None,
        in_list_tools: false,
        in_checkup: None,
        probe_args: None,
        launch_mode: LaunchMode::GuiApp,
        route_tab: None,
    },
    ToolSpec {
        // Codex 桌面版：config.toml 跟 Codex CLI 共用同一份，`config_target` 复用 "codex"，
        // 但没有独立的「AI 设置」Tab（跟 CLI 共用），体检/探测也都挂在 CLI 那条 id 下。
        id: "codex-app",
        cmd: "",
        config_target: Some("codex"),
        in_list_tools: false,
        in_checkup: None,
        probe_args: None,
        // list_tools() 里 launch_app="codex-app"（GUI，doLaunchApp 直接 invoke launch_app）。
        launch_mode: LaunchMode::GuiApp,
        route_tab: None,
    },
];

#[cfg(test)]
mod tool_specs_tests {
    use super::*;
    use std::collections::BTreeSet;

    /// `TOOL_SPECS` 的 id 集合必须和 `list_tools()` 实际构造出的 `ToolInfo.id` 集合完全一致
    /// ——加/删一个工具，两边有一边忘了同步，这条测试就会红，而不是等到运行时才发现
    /// 体检/探测清单里少了一个工具。
    ///
    /// 注：`list_tools()` 里 codex-app 这一项挂在
    /// `#[cfg(windows)]`/`#[cfg(any(windows, target_os = "macos"))]` 后面，`TOOL_SPECS`
    /// 目前没有对应套 cfg（const 数组内按元素条件编译不方便）。这条测试只在实际跑它的平台
    /// 上生效——本仓库 `cargo test` 目前只在 Windows 机器上跑，跟这一项的 cfg 覆盖一致；
    /// 如果以后要在纯 Linux CI 上跑这条测试，需要把 `TOOL_SPECS` 也拆成按平台 cfg 的子表。
    #[test]
    fn tool_specs_ids_match_list_tools_ids() {
        let list_ids: BTreeSet<String> = list_tools().into_iter().map(|t| t.id).collect();
        let spec_ids: BTreeSet<String> =
            TOOL_SPECS.iter().map(|s| s.id.to_string()).collect();
        assert_eq!(
            list_ids, spec_ids,
            "TOOL_SPECS 的 id 集合必须和 list_tools() 构造出的 ToolInfo id 集合完全一致"
        );
    }

    /// `list_tools()` 下发给前端的 `ToolInfo.config_target` 必须逐项等于 `TOOL_SPECS` 同 id 条目的
    /// `config_target`——前端「我的 AI」换模型靠它决定往哪个工具写配置，这里漂了就是写错工具。
    /// 另外锁 JSON 形状：前端读的是序列化后的 `config_target` 键（有 target 给字符串、没有给 null）。
    #[test]
    fn list_tools_config_target_mirrors_tool_specs() {
        let tools = list_tools();
        for t in &tools {
            let spec = TOOL_SPECS
                .iter()
                .find(|s| s.id == t.id)
                .unwrap_or_else(|| panic!("list_tools() 里的 {} 在 TOOL_SPECS 里查不到", t.id));
            assert_eq!(
                t.config_target.as_deref(),
                spec.config_target,
                "{} 的 ToolInfo.config_target 必须等于 TOOL_SPECS.config_target",
                t.id
            );
        }
        // 防空对空：上面的循环在「全部 None」时也会绿，所以再钉几个一定要带 target 的/一定不带的。
        let target_of = |id: &str| {
            tools
                .iter()
                .find(|t| t.id == id)
                .unwrap_or_else(|| panic!("list_tools() 里没有 {id}"))
                .config_target
                .clone()
        };
        assert_eq!(target_of("claude-code").as_deref(), Some("claude"));
        assert_eq!(target_of("dsh").as_deref(), Some("dsh"));
        assert_eq!(target_of("pi").as_deref(), Some("pi"));
        assert_eq!(target_of("hermes").as_deref(), Some("hermes"));
        assert_eq!(target_of("uu-remote"), None);

        let dsh = tools.iter().find(|t| t.id == "dsh").expect("list_tools() 里没有 dsh");
        let json = serde_json::to_value(dsh).expect("ToolInfo 应可序列化");
        assert_eq!(json["config_target"], serde_json::json!("dsh"));
        let uu_remote = tools.iter().find(|t| t.id == "uu-remote").expect("list_tools() 里没有 uu-remote");
        let json = serde_json::to_value(uu_remote).expect("ToolInfo 应可序列化");
        assert!(json.get("config_target").is_some_and(|v| v.is_null()), "没有 target 时应序列化成 null 而不是缺键");
    }

    /// 前端把 `config_target` 原样当 `apply_provider` 的 target 用——TOOL_SPECS 里任何一个
    /// `Some(target)` 都必须是后端 `apply_provider` 真会分派的（`APPLY_ALL_TARGETS`），
    /// 否则「我的 AI」会露出一个点了只会报「未知目标」的换模型入口。
    #[test]
    fn every_spec_config_target_is_an_applicable_provider_target() {
        for s in TOOL_SPECS {
            if let Some(target) = s.config_target {
                assert!(
                    crate::providers::APPLY_ALL_TARGETS.contains(&target),
                    "{} 的 config_target {:?} 不在 providers::APPLY_ALL_TARGETS 里，apply_provider 会报「未知目标」",
                    s.id,
                    target
                );
            }
        }
    }
}

#[cfg(test)]
mod launch_plan_tests {
    use super::*;

    fn spec(mode: LaunchMode, route: Option<&str>, launch_cmd: &str) -> LaunchSpec {
        LaunchSpec {
            cmd: "some-cmd".to_string(),
            launch_cmd: launch_cmd.to_string(),
            mode,
            route: route.map(|r| r.to_string()),
        }
    }

    /// 状态判定第 1 条：tool_id 不在 TOOL_SPECS 里（这里用 `spec = None` 模拟）→ Err。
    #[test]
    fn unknown_tool_id_is_err() {
        let result = plan("no-such-tool", None, false, false, true, None, "");
        assert!(result.is_err());
        let msg = result.unwrap_err();
        assert!(msg.contains("invalid_input"), "错误信息应带 invalid_input 前缀：{msg}");
    }

    /// 状态判定第 2 条：未安装 → NotInstalled，即便其余判据都是"通过"的。
    #[test]
    fn not_installed_wins_even_if_everything_else_ok() {
        let s = spec(LaunchMode::EmbeddedPty, None, "claude");
        let p = plan("claude-code", Some(s), false, true, true, None, "").unwrap();
        assert_eq!(p.status, LaunchStatus::NotInstalled);
        assert!(!p.blockers.is_empty());
    }

    /// 状态判定第 3 条：已安装，但需要终端环境的模式（EmbeddedPty/ExternalTerm/RouteTab）
    /// 在 PATH 上找不到 → NotFoundInPath。这是要重点锁的场景：装在非默认位置，
    /// installed=true（比如别的探测方式认出来了），但 on_terminal_path=false。
    #[test]
    fn installed_but_not_on_terminal_path_is_not_found_in_path() {
        let s = spec(LaunchMode::EmbeddedPty, None, "claude");
        let p = plan(
            "claude-code",
            Some(s),
            true,
            false,
            true,
            Some("C:/some/weird/place/claude.exe".to_string()),
            "custom_probe",
        )
        .unwrap();
        assert_eq!(p.status, LaunchStatus::NotFoundInPath);
    }

    /// GuiApp 模式不需要终端 PATH——即便 on_terminal_path=false，也不该被判成 NotFoundInPath。
    #[test]
    fn gui_app_mode_does_not_require_terminal_path() {
        let s = spec(LaunchMode::GuiApp, None, "");
        let p = plan("clawx", Some(s), true, false, true, None, "").unwrap();
        assert_eq!(p.status, LaunchStatus::Ready);
    }

    /// 状态判定第 4 条：launch_cmd 非空但被 validate_cmd 拒绝 → RejectedCmd。
    #[test]
    fn rejected_cmd_when_validate_cmd_fails() {
        let s = spec(LaunchMode::EmbeddedPty, None, "rm -rf /");
        let p = plan("claude-code", Some(s), true, true, false, None, "").unwrap();
        assert_eq!(p.status, LaunchStatus::RejectedCmd);
    }

    /// launch_cmd 为空时不校验 cmd_allowed（空字符串不该被当成"被拒绝的命令"）。
    #[test]
    fn empty_launch_cmd_skips_cmd_allowed_check() {
        let s = spec(LaunchMode::GuiApp, None, "");
        let p = plan("clawx", Some(s), true, true, false, None, "").unwrap();
        assert_ne!(p.status, LaunchStatus::RejectedCmd);
    }

    /// 状态判定第 5 条：mode == None（没有任何启动方式）→ NoLauncher。
    #[test]
    fn no_launcher_when_mode_is_none() {
        let s = spec(LaunchMode::None, None, "");
        let p = plan("uu-remote", Some(s), true, true, true, None, "").unwrap();
        assert_eq!(p.status, LaunchStatus::NoLauncher);
    }

    /// 全部判据通过 → Ready，且 route/launch_cmd 原样透传。
    #[test]
    fn all_checks_pass_is_ready() {
        let s = spec(LaunchMode::RouteTab, Some("hermes"), "hermes");
        let p = plan(
            "hermes",
            Some(s),
            true,
            true,
            true,
            Some("C:/tools/hermes.cmd".to_string()),
            "terminal_path",
        )
        .unwrap();
        assert_eq!(p.status, LaunchStatus::Ready);
        assert_eq!(p.route, Some("hermes".to_string()));
        assert_eq!(p.launch_cmd, "hermes");
        assert_eq!(p.mode, LaunchMode::RouteTab);
    }

    /// RouteTab 模式也需要终端 PATH（hermes/dsh 底层还是要能在终端里解析到命令）。
    #[test]
    fn route_tab_mode_requires_terminal_path() {
        let s = spec(LaunchMode::RouteTab, Some("dsh"), "dsh");
        let p = plan("dsh", Some(s), true, false, true, None, "").unwrap();
        assert_eq!(p.status, LaunchStatus::NotFoundInPath);
    }

    fn ready_claude() -> LaunchPlan {
        let s = spec(LaunchMode::EmbeddedPty, None, "claude");
        plan("claude-code", Some(s), true, true, true, Some("/opt/demo/bin/claude".into()), "terminal_path")
            .unwrap()
    }

    /// 健康探测通过 → 原样 Ready，且不去找替代品（找替代品要 spawn 进程，不能白跑）。
    #[test]
    fn healthy_stays_ready_and_skips_alternative_lookup() {
        let mut p = ready_claude();
        apply_health(&mut p, None, || panic!("健康时不该查替代品"));
        assert_eq!(p.status, LaunchStatus::Ready);
        assert!(p.blockers.is_empty());
    }

    /// 在 PATH 上但 `--version` 失败 → Broken，提示里带上坏的路径和原因。
    #[test]
    fn failing_version_is_broken() {
        let mut p = ready_claude();
        apply_health(&mut p, Some("退出码 1：claude native binary not installed.".into()), || None);
        assert_eq!(p.status, LaunchStatus::Broken);
        assert!(p.blockers[0].contains("/opt/demo/bin/claude"));
        assert!(p.blockers[0].contains("native binary"));
        assert!(p.blockers[0].contains("重新安装"));
    }

    /// 后面有好的同名副本 → 提示里给出它，而不是只说「重装」。
    #[test]
    fn broken_points_to_healthy_alternative() {
        let mut p = ready_claude();
        apply_health(&mut p, Some("退出码 1".into()), || Some("/home/user1/.local/bin/claude".into()));
        assert_eq!(p.status, LaunchStatus::Broken);
        assert!(p.blockers[0].contains("/home/user1/.local/bin/claude"));
    }

    /// 已经因为别的原因不能起（没装/不在 PATH）→ 健康结果不覆盖原判定。
    #[test]
    fn health_does_not_override_earlier_blockers() {
        let s = spec(LaunchMode::EmbeddedPty, None, "claude");
        let mut p = plan("claude-code", Some(s), false, true, true, None, "").unwrap();
        apply_health(&mut p, Some("退出码 1".into()), || None);
        assert_eq!(p.status, LaunchStatus::NotInstalled);
    }
}

fn uking_home() -> PathBuf {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".into());
    Path::new(&home).join(".uking")
}

/// ClawX 官方国内下载源（阿里云 OSS）。版本会变，**不能硬编码版本号文件名**
/// —— 官方发新版会删旧文件（实测 0.4.10 → 0.4.11 → 0.7.1 后旧链 NoSuchKey/404，客户装不上）。
/// 这里拉 `release-info.json` 动态取当前平台直链，并配合同目录 `latest.yml` 拿精确字节数与
/// SHA-512；拉不到才回退到兜底版本。
const CLAWX_RELEASE_MANIFEST: &str = "https://oss.intelli-spectrum.com/latest/release-info.json";
#[cfg_attr(not(windows), allow(dead_code))]
const CLAWX_LATEST_YML: &str = "https://oss.intelli-spectrum.com/latest/latest.yml";
/// 兜底直链：网络/解析失败时用。**发现客户报 404 就把这里更到 release-info.json 的当前版本**。
const CLAWX_FALLBACK_URL: &str = "https://oss.intelli-spectrum.com/latest/ClawX-0.7.1-win-x64.exe";
const CLAWX_OSS_PREFIX: &str = "https://oss.intelli-spectrum.com/";
const CLAWX_GH_PREFIX: &str = "https://github.com/ValueCell-ai/ClawX/releases/download/";
/// ClawX 0.7.x 实测 ~408 MB（389 MiB）；在拿不到精确字节数时用于估算进度与最低体积下限。
#[cfg_attr(not(windows), allow(dead_code))]
const CLAWX_EST_MB: u64 = 390;
#[cfg_attr(not(windows), allow(dead_code))]
const CLAWX_MIN_BYTES: u64 = 150_000_000;

/// ClawX 兜底直链（单一真相源，lib.rs 复用，避免两处版本号漂移）。
pub fn clawx_fallback_url() -> &'static str {
    CLAWX_FALLBACK_URL
}

/// UU远程（原网易 GameViewer 远程，网易官方出品）下载页。手机/平板/另一台电脑远控这台机器 ——
/// 定位「出门在外用手机盯着 AI 在电脑上干活、随时接管」。官方站 uuyc.163.com，全平台客户端都在这。
/// action=url 跳官网下载页（不在 app 内装，装法各平台不同，官网自己选平台最稳）。
const UU_REMOTE_DOWNLOAD_PAGE: &str = "https://uuyc.163.com/download/";

/// UU远程安装包的**稳定**下载入口（网易官方 release API，302 到当次直链）。
///
/// 🔴 别硬编码 302 之后那条直链：实测形如
/// `a56.gdl.netease.com/UURemote_Setup_4.34.0.8979_0723104500_gwqd.exe?key1=…&key2=…`，
/// **既带版本号又带签名参数**，官方升个版或签名过期就 404 —— 只能存这个 API 端点，让 curl -L 自己跟。
/// `dl/1` = Windows、`dl/4` = macOS（从官网下载页里的 `pc_link` 变量实测取得，2026-07-29 核对）。
///
/// ⚠️ **UU远程没有绿色版 / 免安装版**（官网下载页逐项核对过，只有各平台安装包），所以「点一下就能用」
/// 做不到，能做到的极限是「帮你下好 + 尽量静默装上」—— 别在文案上吹成绿色版。
const UU_REMOTE_DL_WIN: &str = "https://api.nrd.nie.163.com/api/v1/release/dl/1?channel=gwqd";

/// Windows 安装包实测大小（2026-07-29：89,696,744 字节 / v4.34.0）。只用来算下载进度百分比
/// 和「下太小 = 下到错误页了」的下限，官方升版体积浮动不影响正确性。
const UU_REMOTE_WIN_MB: u64 = 86;

/// UU远程 Windows 端是否已装。
///
/// 🔴 **这个函数错一次，用户就装两遍。** 2026-07-29 干净 Windows 云机实测：`/S` 静默安装
/// 明明成功了（服务在跑、文件已落地），但当时只认扁平的 `%ProgramFiles%\GameViewer`，
/// 而官方**实际**装在 `%ProgramFiles%\Netease\GameViewer\`（**厂商名多一层**）——
/// 于是 `install_uu_remote` 轮询 60 秒探不到 → 误判静默失败 → 又拉起一个可视安装器
/// 挂在那等人点。反馈页也会永远显示「帮我下载安装」、永远不显示「已安装」。
/// 同一类坑 macOS 上踩过一次（只认中文 app 名，见下方 `#[cfg(not(windows))]` 分支）。
///
/// 所以现在两条口径，任一命中即算已装：
/// ① 目录 —— 带 `Netease\` 厂商层的真实落点，外加老版本/其它渠道的扁平名兜底；
/// ② **卸载表** —— Windows 认定「装没装」的权威处，也是 `cleanup.rs` 卸载时找的同一处。
///    装到非系统盘 / 自定义目录时 ① 会漏，② 兜得住。
#[cfg(windows)]
fn uu_remote_installed() -> bool {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let pf = std::env::var("ProgramFiles").unwrap_or_else(|_| "C:\\Program Files".into());
    let pf86 = std::env::var("ProgramFiles(x86)").unwrap_or_else(|_| "C:\\Program Files (x86)".into());
    // 实测落点在前，扁平名在后（老版本 / 非官方渠道兜底）。
    let dirs = [
        "Netease\\GameViewer",
        "Netease\\UURemote",
        "网易UU远程",
        "UU远程",
        "GameViewer",
        "UURemote",
    ];
    let roots = [
        Path::new(&local).join("Programs"),
        PathBuf::from(&pf),
        PathBuf::from(&pf86),
    ];
    for root in &roots {
        for d in &dirs {
            if root.join(d).is_dir() {
                return true;
            }
        }
    }

    // ② 卸载表兜底。实测键名是 `GameViewer`（DisplayName = 「UU远程」）。
    for hive in [
        "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
        "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
        "HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    ] {
        for key in ["GameViewer", "UURemote"] {
            let hit = std::process::Command::new(crate::installer::system_tool("reg"))
                .args(["query", &format!("{hive}\\{key}"), "/v", "DisplayName"])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false);
            if hit {
                return true;
            }
        }
    }
    false
}

#[cfg(not(windows))]
fn uu_remote_installed() -> bool {
    #[cfg(target_os = "macos")]
    {
        // macOS 端官方 app 包名实测是英文 `UURemote.app`（一台 Mac 客户机实锤，
        // 装了却被 U-King 报「没安装成功」）。中文名 `网易UU远程.app`/`UU远程.app` 是照搬
        // Windows 目录名，Mac 上根本不存在 → 只认中文名会把「明明装了」误判成没装。
        // 旧名 GameViewer 一并认；`UUBooster.app` 是网易 UU 加速器（另一款），不算。
        for app in ["UURemote.app", "网易UU远程.app", "UU远程.app", "GameViewer.app"] {
            if Path::new("/Applications").join(app).exists() {
                return true;
            }
        }
        return false;
    }
    #[allow(unreachable_code)]
    false
}

#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone, PartialEq, Eq)]
struct ClawxRelease {
    version: String,
    primary_url: String,
    fallback_url: Option<String>,
    integrity: ClawxIntegrity,
}

#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone, PartialEq, Eq)]
enum ClawxIntegrity {
    Sha512 { size: Option<u64>, sha512: String },
    LengthAndHeaderOnly,
}

#[derive(Debug, Clone, Deserialize)]
struct ClawxLatestFile {
    url: Option<String>,
    sha512: Option<String>,
    size: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
struct ClawxLatestYml {
    files: Option<Vec<ClawxLatestFile>>,
    path: Option<String>,
    sha512: Option<String>,
    size: Option<u64>,
}

fn url_basename(url: &str) -> Option<&str> {
    let clean = url.split(['?', '#']).next().unwrap_or(url);
    let name = clean.rsplit('/').next()?.trim();
    if name.is_empty() || name.contains("..") || name.contains('\\') {
        return None;
    }
    Some(name)
}

fn is_trusted_clawx_url(url: &str) -> bool {
    let Ok(parsed) = tauri::Url::parse(url) else {
        return false;
    };
    [CLAWX_OSS_PREFIX, CLAWX_GH_PREFIX].iter().any(|prefix| {
        let Some(tail) = url.strip_prefix(prefix) else {
            return false;
        };
        let path = tail.split(['?', '#']).next().unwrap_or_default();
        // URL 解析会消去点路径，原始路径也要拒绝明文和百分号编码的父目录。
        parsed.as_str().starts_with(prefix)
            && !path.contains('\\')
            && !path.split('/').any(|segment| {
                segment.to_ascii_lowercase().replace("%2e", ".") == ".."
            })
    })
}

#[cfg_attr(not(windows), allow(dead_code))]
fn clawx_github_fallback_url(version: &str, primary_url: &str) -> Option<String> {
    let ver = version.trim().trim_start_matches('v');
    if ver.is_empty()
        || !ver
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
    {
        return None;
    }
    let filename = url_basename(primary_url)?;
    if !(filename.ends_with(".exe") || filename.ends_with(".dmg")) {
        return None;
    }
    let url = format!("{CLAWX_GH_PREFIX}v{ver}/{filename}");
    is_trusted_clawx_url(&url).then_some(url)
}

fn parse_clawx_release_manifest(raw: &str, os: &str, arch: &str) -> Option<(String, String)> {
    let v: serde_json::Value = serde_json::from_str(raw).ok()?;
    let version = v
        .get("version")
        .and_then(|x| x.as_str())
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    let dl = v.get("downloads")?;
    let url = if os == "macos" {
        let a = if arch == "aarch64" { "arm64" } else { "x64" };
        dl.get("mac").and_then(|m| m.get(a)).and_then(|u| u.as_str())
    } else {
        let preferred = if arch == "aarch64" { "arm64" } else { "x64" };
        dl.get("win")
            .and_then(|w| w.get(preferred).or_else(|| w.get("x64")))
            .and_then(|u| u.as_str())
    }?;
    let url = url.trim().to_string();
    if !is_trusted_clawx_url(&url) {
        return None;
    }
    Some((version, url))
}

/// 从 electron-builder 的 `latest.yml` 提取精确 `size` 与 `sha512`（base64）。
/// 只有文件名与当前待下载安装包一致时才采信（避免 win-arm64 或发布瞬间版本漂移误拒）。
#[cfg_attr(not(windows), allow(dead_code))]
fn parse_clawx_latest_yml(raw: &str, expected_filename: &str) -> Option<ClawxIntegrity> {
    let yml: ClawxLatestYml = serde_yaml::from_str(raw).ok()?;
    if let Some(files) = yml.files {
        for f in files {
            let name_match = f
                .url
                .as_deref()
                .and_then(url_basename)
                .is_some_and(|n| n.eq_ignore_ascii_case(expected_filename));
            if name_match {
                if let Some(sha) = f.sha512.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    return Some(ClawxIntegrity::Sha512 {
                        size: f.size.filter(|&sz| sz > 0),
                        sha512: sha.into(),
                    });
                }
            }
        }
    }
    let top_match = yml
        .path
        .as_deref()
        .and_then(url_basename)
        .is_some_and(|n| n.eq_ignore_ascii_case(expected_filename));
    if top_match {
        if let Some(sha) = yml.sha512.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            return Some(ClawxIntegrity::Sha512 {
                size: yml.size.filter(|&sz| sz > 0),
                sha512: sha.into(),
            });
        }
    }
    None
}

#[cfg_attr(not(windows), allow(dead_code))]
fn resolve_clawx_integrity(
    primary_url: &str,
    mut fetch_latest: impl FnMut(&str) -> Option<String>,
) -> ClawxIntegrity {
    let Some(filename) = url_basename(primary_url) else {
        return ClawxIntegrity::LengthAndHeaderOnly;
    };
    let mut fetch_matching = |url: &str| {
        fetch_latest(url).and_then(|raw| parse_clawx_latest_yml(&raw, filename))
    };
    if let Some(integrity) = fetch_matching(CLAWX_LATEST_YML) {
        return integrity;
    }
    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let retry_url = format!("{CLAWX_LATEST_YML}?t={timestamp}");
    fetch_matching(&retry_url).unwrap_or(ClawxIntegrity::LengthAndHeaderOnly)
}

/// 从 `curl -sSIL` 输出的多跳响应头里提取最终 2xx 响应的 `Content-Length`。
#[cfg_attr(not(windows), allow(dead_code))]
fn parse_content_length(headers: &str) -> Option<u64> {
    let mut last_status: u16 = 0;
    let mut last_len: Option<u64> = None;
    for raw_line in headers.lines() {
        let line = raw_line.trim();
        if line.to_ascii_uppercase().starts_with("HTTP/") {
            last_status = line
                .split_whitespace()
                .nth(1)
                .and_then(|c| c.parse::<u16>().ok())
                .unwrap_or(0);
            last_len = None;
            continue;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                if let Ok(n) = v.trim().parse::<u64>() {
                    if n > 0 {
                        last_len = Some(n);
                    }
                }
            }
        }
    }
    if (200..300).contains(&last_status) {
        last_len
    } else {
        None
    }
}

/// 极小标准 base64 编码（与 dshdesk.rs 同款，叶子工具不跨模块耦合）。
#[cfg_attr(not(windows), allow(dead_code))]
fn b64_encode(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(T[((n >> 18) & 63) as usize] as char);
        out.push(T[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { T[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { T[(n & 63) as usize] as char } else { '=' });
    }
    out
}

/// 流式计算安装包 SHA-512 并编码为 base64（匹配 electron-builder `latest.yml`）。
#[cfg_attr(not(windows), allow(dead_code))]
fn sha512_base64(path: &Path) -> Result<String, String> {
    use sha2::{Digest, Sha512};
    use std::io::Read;
    let mut f = std::fs::File::open(path).map_err(|e| format!("读取安装包失败: {e}"))?;
    let mut hasher = Sha512::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf).map_err(|e| format!("读取安装包失败: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(b64_encode(&hasher.finalize()))
}

// 此错误专指既无精确字节数又无 SHA-512，调用方据此转到浏览器手动下载。
#[cfg_attr(not(windows), allow(dead_code))]
const UNVERIFIED_INSTALLER: &str = "unverified: 缺少精确文件大小和 SHA-512 校验值";

#[cfg_attr(not(windows), allow(dead_code))]
fn require_installer_integrity(
    size: Option<u64>,
    sha512: Option<&str>,
) -> Result<(), String> {
    if size.is_none() && sha512.is_none() {
        return Err(UNVERIFIED_INSTALLER.into());
    }
    Ok(())
}

/// 校验下载完成的 Windows 安装程序（PE `MZ` 头及至少一种依据：精确字节数或 SHA-512）。
/// 任何一项不通过即拒绝启动 NSIS，杜绝把半截坏包/错误页丢给安装器弹出 `NSIS Error`。
#[cfg_attr(not(windows), allow(dead_code))]
fn verify_downloaded_installer(
    path: &Path,
    expected_size: Option<u64>,
    expected_sha512_b64: Option<&str>,
    min_bytes: u64,
) -> Result<u64, String> {
    use std::io::Read;
    require_installer_integrity(expected_size, expected_sha512_b64)?;
    let sz = std::fs::metadata(path)
        .map_err(|e| format!("读取安装包信息失败: {e}"))?
        .len();
    if let Some(exp) = expected_size {
        if sz != exp {
            return Err(format!(
                "安装包下载不完整（已下 {sz} 字节，应为 {exp} 字节）"
            ));
        }
    } else if sz < min_bytes {
        return Err(format!(
            "安装包不完整（仅 {sz} 字节，低于预期下限 {min_bytes} 字节）"
        ));
    }

    let mut f = std::fs::File::open(path).map_err(|e| format!("打开安装包失败: {e}"))?;
    let mut magic = [0u8; 2];
    f.read_exact(&mut magic)
        .map_err(|e| format!("读取安装包文件头失败: {e}"))?;
    if magic != *b"MZ" {
        return Err("下载到的文件不是有效的 Windows 安装程序（可能被网络/代理拦截）".into());
    }
    drop(f);

    if let Some(exp_sha) = expected_sha512_b64 {
        let actual = sha512_base64(path)?;
        if actual.trim() != exp_sha.trim() {
            return Err("安装包 SHA-512 校验失败（文件已损坏或与官方清单不符）".into());
        }
    }
    Ok(sz)
}

#[cfg(test)]
mod clawx_download_tests {
    use super::*;

    fn demo_integrity(size: Option<u64>) -> ClawxIntegrity {
        ClawxIntegrity::Sha512 { size, sha512: "demo-sha".into() }
    }

    #[test]
    fn release_manifest_selects_platform_and_arch() {
        let win_x64 = format!("{CLAWX_OSS_PREFIX}demo-x64.exe");
        let win_arm64 = format!("{CLAWX_GH_PREFIX}v0.0.0/demo-arm64.exe");
        let mac_arm64 = format!("{CLAWX_OSS_PREFIX}demo-arm64.dmg");
        let raw = serde_json::json!({
            "version": "0.0.0",
            "downloads": {"win": {"x64": win_x64, "arm64": win_arm64}, "mac": {"arm64": mac_arm64}}
        }).to_string();
        for (os, arch, url) in [("windows", "x86_64", win_x64), ("windows", "aarch64", win_arm64), ("macos", "aarch64", mac_arm64)] {
            assert_eq!(parse_clawx_release_manifest(&raw, os, arch), Some(("0.0.0".into(), url)));
        }
    }

    #[test]
    fn release_manifest_rejects_untrusted_url_and_missing_downloads() {
        let raw = r#"{"version":"0.0.0","downloads":{"win":{"x64":"https://evil.example.com/x.exe"}}}"#;
        assert_eq!(parse_clawx_release_manifest(raw, "windows", "x86_64"), None);
        assert_eq!(parse_clawx_release_manifest(r#"{"version":"0.0.0"}"#, "windows", "x86_64"), None);
    }

    #[test]
    fn github_release_urls_reject_parent_path_segments() {
        for path in ["../../demo.exe", "v1/%2e%2E/demo.exe", "v1/../v2/demo.exe"] {
            assert!(!is_trusted_clawx_url(&format!("{CLAWX_GH_PREFIX}{path}")));
        }
        assert!(is_trusted_clawx_url(&format!("{CLAWX_GH_PREFIX}v1/demo.exe")));
        assert!(clawx_github_fallback_url("1", "https://example.com/foo\\demo.exe").is_none());
    }

    #[test]
    fn latest_yml_matches_basename_case_insensitively() {
        let raw = "files:\n  - url: other.exe\n    size: 10\n    sha512: other\n  - url: https://example.com/releases/DEMO.EXE?download=1\n    size: 42\n    sha512: demo-sha\n";
        assert_eq!(parse_clawx_latest_yml(raw, "demo.exe"), Some(demo_integrity(Some(42))));
        assert_eq!(parse_clawx_latest_yml(raw, "missing.exe"), None);
    }

    #[test]
    fn latest_yml_accepts_top_level_fallback() {
        let raw = "files: []\npath: releases/DEMO.EXE\nsize: 42\nsha512: demo-sha\n";
        assert_eq!(parse_clawx_latest_yml(raw, "demo.exe"), Some(demo_integrity(Some(42))));
        assert_eq!(parse_clawx_latest_yml(raw, "other.exe"), None);
    }

    #[test]
    fn latest_yml_requires_sha512_but_size_is_optional() {
        for (fields, expected) in [
            ("size: 42", None),
            ("sha512: demo-sha", Some(demo_integrity(None))),
        ] {
            let top = format!("path: demo.exe\n{fields}\n");
            let file = format!("files:\n  - url: demo.exe\n    {fields}\n");
            assert_eq!(parse_clawx_latest_yml(&top, "demo.exe"), expected);
            assert_eq!(parse_clawx_latest_yml(&file, "demo.exe"), expected);
        }
    }

    #[test]
    fn latest_yml_mismatch_retries_and_reports_integrity() {
        let manifest = format!(
            r#"{{"version":"1","downloads":{{"win":{{"x64":"{CLAWX_OSS_PREFIX}demo-new.exe"}}}}}}"#
        );
        let (_, url) = parse_clawx_release_manifest(&manifest, "windows", "x86_64").unwrap();
        let stale = "path: demo-old.exe\nsize: 41\nsha512: stale-sha\n";
        let current = "path: demo-new.exe\nsize: 42\nsha512: demo-sha\n";
        for (first, second, expected) in [
            (Some(stale), Some(current), demo_integrity(Some(42))),
            (None, Some(current), demo_integrity(Some(42))),
            (Some(stale), Some(stale), ClawxIntegrity::LengthAndHeaderOnly),
        ] {
            let mut requests = Vec::new();
            let integrity = resolve_clawx_integrity(&url, |requested_url| {
                requests.push(requested_url.to_owned());
                match requests.len() {
                    1 => first.map(str::to_owned),
                    2 => second.map(str::to_owned),
                    _ => panic!("只应重试一次"),
                }
            });
            assert_eq!(integrity, expected);
            assert_eq!(requests.len(), 2);
            assert_eq!(requests[0], CLAWX_LATEST_YML);
            assert!(requests[1].starts_with(&format!("{CLAWX_LATEST_YML}?t=")));
        }
    }

    #[test]
    fn content_length_uses_only_final_success_response() {
        let redirect = "HTTP/1.1 302 Found\r\nContent-Length: 10\r\n\r\n";
        assert_eq!(parse_content_length(&format!("{redirect}HTTP/2 200 OK\r\ncontent-length: 42\r\n\r\n")), Some(42));
        assert_eq!(parse_content_length("HTTP/2 200 OK\nContent-Length: 42\n\nHTTP/2 404 Not Found\nContent-Length: 7\n"), None);
        assert_eq!(parse_content_length(&format!("{redirect}HTTP/2 200 OK\r\n\r\n")), None);
    }

    #[test]
    fn base64_matches_rfc4648_vectors() {
        for (raw, encoded) in [("", ""), ("f", "Zg=="), ("fo", "Zm8="), ("foo", "Zm9v"), ("foob", "Zm9vYg==")] {
            assert_eq!(b64_encode(raw.as_bytes()), encoded);
        }
    }

    struct TempInstaller(PathBuf);

    impl Drop for TempInstaller {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }

    fn temp_installer() -> Result<TempInstaller, std::time::SystemTimeError> {
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT: AtomicU64 = AtomicU64::new(0);
        // 独立文件避免并行测试互相覆盖；断言失败时也通过 Drop 清理。
        let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?.as_nanos();
        Ok(TempInstaller(std::env::temp_dir().join(format!(
            "uking-clawx-test-{}-{unique}-{}.exe", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)
        ))))
    }

    #[test]
    fn installer_without_sha_restarts_after_interruption() {
        let tmp = temp_installer().unwrap();
        let args = installer_resume_args(None);
        assert!(!args.contains(&"-C"));
        assert!(installer_resume_args(Some("demo")).contains(&"-C"));
        std::fs::write(&tmp.0, b"MZv1").unwrap();
        assert_eq!(finish_installer_attempt(&tmp.0, 18, Some(8), !args.is_empty()).unwrap(), (false, 0));
        assert!(!tmp.0.exists());
        std::fs::write(&tmp.0, b"MZdemoV2").unwrap();
        assert_eq!(finish_installer_attempt(&tmp.0, 0, Some(8), false).unwrap(), (true, 8));
    }

    #[test]
    fn installer_range_errors_discard_even_exact_size() {
        let tmp = temp_installer().unwrap();
        for code in [33, 36] {
            std::fs::write(&tmp.0, b"MZdemo").unwrap();
            assert_eq!(finish_installer_attempt(&tmp.0, code, Some(6), true).unwrap(), (false, 0));
            assert!(!tmp.0.exists());
        }
    }

    #[test]
    fn clawx_silent_failure_only_launches_hash_verified_installer() {
        let tmp = temp_installer().unwrap();
        std::fs::write(&tmp.0, b"MZdemo").unwrap();
        let err = retry_clawx_visibly(&tmp.0, None, || panic!("无哈希的包不能可视拉起")).unwrap_err();
        assert!(err.contains("已删除"));
        assert!(!tmp.0.exists());
        let mut launched = false;
        retry_clawx_visibly(&tmp.0, Some("demo"), || {
            launched = true;
            Ok(())
        }).unwrap();
        assert!(launched);
    }

    #[test]
    fn concurrent_clawx_calls_get_distinct_installer_paths() {
        let paths: std::collections::HashSet<_> = (0..8)
            .map(|_| std::thread::spawn(|| clawx_installer_path(Path::new("demo"))))
            .collect::<Vec<_>>()
            .into_iter()
            .map(|thread| thread.join().unwrap())
            .collect();
        assert_eq!(paths.len(), 8);
        assert!(paths.iter().all(|path| path.file_name().unwrap().to_string_lossy()
            .starts_with(&format!("ClawX-Setup-uking-{}-", std::process::id()))));
    }

    #[test]
    fn installer_verification_rejects_half_of_400_mb_without_sha512() -> Result<(), Box<dyn std::error::Error>> {
        let tmp = temp_installer()?;
        std::fs::write(&tmp.0, b"MZ")?;
        std::fs::OpenOptions::new().write(true).open(&tmp.0)?.set_len(200_000_000)?;
        let err = verify_downloaded_installer(&tmp.0, Some(400_000_000), None, CLAWX_MIN_BYTES)
            .expect_err("应拒绝只下载一半的安装包");
        assert!(err.contains("应为 400000000"));
        // 同一个半包超过体积下限，网络又未提供精确长度时也必须拒绝。
        assert_eq!(
            verify_downloaded_installer(&tmp.0, None, None, CLAWX_MIN_BYTES),
            Err(UNVERIFIED_INSTALLER.into())
        );
        Ok(())
    }

    #[test]
    fn installer_verification_rejects_corruption_and_accepts_valid_file() -> Result<(), Box<dyn std::error::Error>> {
        let tmp = temp_installer()?;
        std::fs::write(&tmp.0, b"MZdemo")?;
        let sha = "Ac+wjK/6jIH/DEXV/5cBOzezXpM5ssZqL74oKahi50DmtqGRI/S0RJ1MHkCx72gCJYb6Fet4LHD30h7LJzlUIg==";
        assert_eq!(sha512_base64(&tmp.0)?, sha);
        let err = verify_downloaded_installer(&tmp.0, Some(7), None, 2).expect_err("应拒绝半包");
        assert!(err.contains("应为 7"));
        let err = verify_downloaded_installer(&tmp.0, None, Some(sha), 7).expect_err("应检查下限");
        assert!(err.contains("低于预期下限"));
        let err = verify_downloaded_installer(&tmp.0, Some(6), Some("wrong-sha"), 2).expect_err("应拒绝哈希不符");
        assert!(err.contains("SHA-512"));
        assert_eq!(verify_downloaded_installer(&tmp.0, Some(6), Some(sha), 2), Ok(6));
        assert_eq!(verify_downloaded_installer(&tmp.0, None, Some(sha), 2), Ok(6));
        assert_eq!(verify_downloaded_installer(&tmp.0, Some(6), None, 2), Ok(6));
        std::fs::write(&tmp.0, b"NOdemo")?;
        let err = verify_downloaded_installer(&tmp.0, Some(6), None, 2).expect_err("应拒绝非安装包");
        assert!(err.contains("不是有效的 Windows 安装程序"));
        Ok(())
    }
}

#[cfg(windows)]
fn resolve_clawx_release() -> ClawxRelease {
    let manifest_raw = crate::installer::curl(&[
        "-fsSL",
        "-m",
        "20",
        "-A",
        "U-King/1.0",
        CLAWX_RELEASE_MANIFEST,
    ])
    .ok();
    let (version, primary_url) = manifest_raw
        .as_deref()
        .and_then(|s| parse_clawx_release_manifest(s, std::env::consts::OS, std::env::consts::ARCH))
        .unwrap_or_else(|| ("0.7.1".into(), CLAWX_FALLBACK_URL.into()));
    let fallback_url = clawx_github_fallback_url(&version, &primary_url);
    let integrity = resolve_clawx_integrity(&primary_url, |url| {
        crate::installer::curl(&[
            "-fsSL",
            "-m",
            "15",
            "-A",
            "U-King/1.0",
            url,
        ])
        .ok()
    });
    ClawxRelease {
        version,
        primary_url,
        fallback_url,
        integrity,
    }
}

/// 动态取 ClawX 当前平台的官方下载直链。失败兜底到 CLAWX_FALLBACK_URL（绝不返回坏链）。
/// 平台键：Windows→win.x64/arm64、macOS arm→mac.arm64、macOS x86→mac.x64。
pub fn clawx_download_url() -> String {
    // release-info.json 需带 User-Agent，否则 OSS 可能返回空响应（见下载源 memory）。
    let raw = crate::installer::curl(&[
        "-fsSL",
        "-m",
        "20",
        "-A",
        "U-King/1.0",
        CLAWX_RELEASE_MANIFEST,
    ]);
    raw.ok()
        .and_then(|s| parse_clawx_release_manifest(&s, std::env::consts::OS, std::env::consts::ARCH))
        .map(|(_, url)| url)
        .unwrap_or_else(|| CLAWX_FALLBACK_URL.to_string())
}

fn tool_dir_installed(sub: &str) -> bool {
    uking_home().join("tools").join(sub).exists()
}

/// 给 Command 加「不弹黑窗」（Windows CREATE_NO_WINDOW），其他平台原样。
///
/// 🔴 为什么带 `cfg_attr(not(windows), allow(dead_code))`（2026-11-02）：
/// 三处调用点（编辑器启动 / `launch_codex_app` / `launch_clawx_app`）**全部落在
/// `#[cfg(windows)]` 的函数里**，所以非 Windows 构建下这个 trait 一个使用者都没有 ——
/// clippy 报的 dead_code 是真的，但那是平台分支的必然结果，不是代码坏了。
///
/// 用 `cfg_attr` 而不是无条件 `allow`：Windows 构建上仍然照常检查，
/// 哪天真的没人用了会在 Windows 的 clippy 里被抓到，而不是被这里永久掩盖。
#[cfg_attr(not(windows), allow(dead_code))]
trait NoWindow {
    fn no_window(&mut self) -> &mut Self;
}
impl NoWindow for std::process::Command {
    #[cfg(windows)]
    fn no_window(&mut self) -> &mut Self {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        self.creation_flags(CREATE_NO_WINDOW)
    }
    #[cfg(not(windows))]
    fn no_window(&mut self) -> &mut Self {
        self
    }
}

/// 返回工具目录（带「已装」状态）。
/// action = "install"：走对话式安装向导（skill 驱动，可真装）；"url"：打开官网指引。
pub fn list_tools() -> Vec<ToolInfo> {
    list_tools_matching(None)
}

// Build catalog metadata before probing: a launch must never inspect unrelated apps.
fn list_tools_matching(only: Option<&str>) -> Vec<ToolInfo> {
    catalog_with_probes(only, tool_is_installed, |id| {
        if id == "dsh" && crate::dshdesk::desktop_supported() {
            crate::dshdesk::display_version()
        } else {
            crate::installer::managed_desktop_version(id)
        }
    })
}

fn catalog_with_probes(
    only: Option<&str>,
    installed: impl Fn(&str) -> bool,
    version: impl Fn(&str) -> Option<String>,
) -> Vec<ToolInfo> {
    let dsh_desktop = only.is_none_or(|id| id == "dsh") && crate::dshdesk::desktop_supported();
    let mut v = vec![
        ToolInfo {
            id: "claude-code".into(),
            name: "Claude Code CLI".into(),
            summary: "Anthropic 官方命令行编程助手。一键安装 + 国内驱动直连。".into(),
            kind: "standalone".into(),
            installed: false,
            action: "install".into(),
            target: "".into(),
            launch_cmd: "claude".into(),
            launch_app: "".into(),
            hidden: false,
            config_target: None, version: None, launch_mode: LaunchMode::None,
        },
        ToolInfo {
            // Codex CLI 上首页（2026-07-13 产品决策）：Codex CLI + Codex 桌面版两个都露出、都可装。
            // U-Workspace 委派编程首选 claude -p，codex exec 次之，两个 Codex 入口都要能装上。
            id: "codex".into(),
            name: "Codex CLI".into(),
            summary: "OpenAI 的本地编程 agent（命令行）。一键安装 + 国内驱动直连；U-Workspace 可委派调用。".into(),
            kind: "standalone".into(),
            installed: false,
            action: "install".into(),
            target: "".into(),
            launch_cmd: "codex".into(),
            launch_app: "".into(),
            hidden: false,
            config_target: None, version: None, launch_mode: LaunchMode::None,
        },
        ToolInfo {
            // ★ 2026-08-03 上架。四条门槛实测全过，且同任务同模型下**上下文只有 Claude Code 的 1/5**
            // （5,000 vs 24,300 token）——这就是它"快"的全部来源，不是更聪明。详见 apps.ts 同名条目。
            id: "pi".into(),
            name: "pi".into(),
            summary: "轻量开源终端 agent。同样的模型，它塞进去的上下文只有别家的 1/5，所以更快更省；工具白名单可控。适合搭 deepseek-v4-flash 跑量。".into(),
            kind: "standalone".into(),
            installed: false,
            action: "install".into(),
            target: "".into(),
            launch_cmd: "pi".into(),
            launch_app: "".into(),
            hidden: false,
            config_target: None, version: None, launch_mode: LaunchMode::None,
        },
        ToolInfo {
            // 2026-12-11 上架。和 claude / codex 一样：客户自己有 Antigravity 订阅就用订阅，
            // 没有就自己解决账号；U-King 只负责装、检测、启动，不接管、不写它的登录态，
            // 也不把它接进驱动切换（config_target=None）。
            // 安装步骤一直留在 install-windows.json（v59 起），此前只是被 RETIRED_TOOL_IDS 过滤。
            id: "antigravity-cli".into(),
            name: "Antigravity CLI（agy）".into(),
            summary: "Google Antigravity 的官方命令行 agent。有自家订阅就直接用，没有就用自己的账号；U-King 只负责安装/检测/启动，不碰登录态，登录、配额与计费以 Google 为准。".into(),
            kind: "standalone".into(),
            installed: false,
            action: "install".into(),
            target: "".into(),
            launch_cmd: "agy".into(),
            launch_app: "".into(),
            hidden: false,
            config_target: None, version: None, launch_mode: LaunchMode::None,
        },
        ToolInfo {
            // OpenClaw 的「桌面版」= ClawX（官方 Electron GUI）。261MB，不在 app 内装，
            // action=url 跳官方国内 OSS 直链下载；装完 U-King 能检测(clawx_app_installed)
            // + 切驱动(providers::apply_clawx 写 ~/.openclaw/openclaw.json) + 一键启动(launch_app=clawx)。
            id: "clawx".into(),
            name: "OpenClaw 桌面版（ClawX）".into(),
            // ★ 2026-08-05 改文案。原文是「同一个脑子，功能完整，**日常用它即可**」——
            // 那是 08-03 降级之前的主推口径，降级后没跟着改，于是「不主推」的定位和
            // 「日常用它即可」的文案在同一个界面上打架，客户照文案理解就是我们在推它。
            // 新文案只说**它有而 Claude Code / Hermes 没有的那两样**（图形界面、微信/IM 接入），
            // 这才是它值得留在备选区的理由；重叠的部分（同一个脑子、功能完整）不再吆喝。
            summary: "OpenClaw 的官方图形版。**备选**：日常干活主推 Claude Code / Hermes（命令行更快更稳），ClawX 的独有价值是图形界面 + 微信等 IM 接入 —— 要用手机上的聊天软件指挥 AI 才装它。点开下载官方国内直链，一键接虾盘云。".into(),
            kind: "deep".into(),
            installed: false,
            action: "url".into(),
            // 列表里先放兜底直链（list_tools 是同步高频调用，不能在这拉网络）；
            // 真正下载时前端调 get_clawx_download_url 拿实时直链（动态读 release-info.json）。
            target: CLAWX_FALLBACK_URL.into(),
            launch_cmd: "".into(),
            launch_app: "clawx".into(),
            // ★ 2026-08-05 放回首页（撤销 08-03 的 hidden=true 降级）。
            //
            // 08-03 降级的理由是「抢工作台的第三方 GUI 一律撤下」，但那一刀把「不主推」
            // 执行成了「找不到」：ClawX 唯一的露出面变成「进阶 / App 版」页，而**有一批
            // 客户就是冲这个图形界面来的**（用户 08-05 明确：「有些人就用这个界面」）。
            // 让他们去翻「进阶」页才找得到自己天天用的东西，是把我们的主线偏好当成了
            // 他们的使用方式。
            //
            // 🔴 **「露出」和「默认装」是两件事，别再把它们绑在一起** —— 这正是 08-03
            // 那刀砍过头的原因。分工是：
            //   · 露不露 = 这里的 `hidden`（首页/工具市场/Dock 都读它）
            //   · 装不装 = `Wizard.tsx::pickTools` 里那份**写死的队列名单**
            // ClawX 不在那份名单里（0.9.85 就移出去了），所以 hidden=false **不会**让它
            // 被「一键全安装」拖进来装 261MB —— 它是 action:"url" 的卡片，客户自己点了
            // 才下载。0.9.85 定的「主推 Claude Code / Hermes，ClawX 备选」口径一字未变，
            // 它体现在 summary 文案和装机队列里，不靠藏入口。
            //
            // 检测/切驱动/托管式配置能力从头到尾一个都没动过。
            hidden: false,
            config_target: None, version: None, launch_mode: LaunchMode::None,
        },
        ToolInfo {
            id: "hermes".into(),
            name: "Hermes Agent（Nous 官方）".into(),
            summary: "Nous Research 自进化 AI 智能体，打开就是终端对话界面（默认已接虾盘云）。官网安装器在国内 git 必败，U-King 用 pip 国内源直装。".into(),
            kind: "deep".into(),
            installed: false,
            action: "install".into(),
            target: "".into(),
            launch_cmd: "hermes".into(),
            launch_app: "".into(),
            hidden: false,
            config_target: None, version: None, launch_mode: LaunchMode::None,
        },
        ToolInfo {
            id: "dsh".into(),
            name: if dsh_desktop { "DeepSeek Harness（官方桌面版）" } else { "DeepSeek Harness（网页兼容版）" }.into(),
            summary: if dsh_desktop {
                "使用 DeepSeek 官方桌面应用，独立窗口，无需安装 Node.js。".into()
            } else if only.is_none_or(|id| id == "dsh") {
                crate::dshdesk::compatibility_reason()
            } else {
                String::new()
            },
            kind: "deep".into(),
            installed: false,
            action: "install".into(),
            target: "".into(),
            launch_cmd: if dsh_desktop { "" } else { "dsh web" }.into(),
            launch_app: if dsh_desktop { "dsh-desktop" } else { "" }.into(),
            hidden: false,
            config_target: None, version: None, launch_mode: LaunchMode::None,
        },
        ToolInfo {
            // UU远程（网易官方）：手机/平板/另一台电脑远控这台机器。定位「让 AI 在电脑上干活时，
            // 人在外面也能用手机随时盯着、随时接管」—— 培养「手机遥控电脑用 AI」的习惯 + 顺带做安装推荐。
            // action=url 跳官网下载页（全平台客户端都在那，官网选平台最稳）。
            id: "uu-remote".into(),
            name: "UU远程（手机控电脑）".into(),
            summary: "网易官方远控：手机/平板/另一台电脑随时连回这台机器。出门在外也能看 AI 在电脑上干活、随时接管操作。两端登同一账号即连，点开下载官网客户端。".into(),
            kind: "standalone".into(),
            installed: false,
            action: "url".into(),
            target: UU_REMOTE_DOWNLOAD_PAGE.into(),
            launch_cmd: "".into(),
            launch_app: "uu-remote".into(),
            hidden: false,
            config_target: None, version: None, launch_mode: LaunchMode::None,
        },
        ToolInfo {
            // WorkBuddy（腾讯云职场 AI 助手）：闭源桌面应用，U-King 只检测 + 启动，
            // 不装不配（用自家模型）。2026-10-04 零用量删减下架，本轮按用户要求
            // 重新进目录，但**不进推荐名单**（主推仍是 claude/codex/hermes/pi/dsh）。
            //
            // 🔴 2026-11-03 用户要求：跳转目标从官网下载页 `codebuddy.cn/work/` 换成
            // **本人 WorkBuddy 邀请链接**（邀请活动页）。这不是随手改的推广位，是平台
            // 发的分享链接：
            //   - 页面本身带「下载 WorkBuddy」入口，所以「点开下载官网客户端」的语义不变；
            //   - 新用户经此链接注册即绑邀请关系：好友得 2,000 积分新人礼包，邀请人得
            //     50 积分（好友完成一次对话/任务）+ 100 积分（7 天内活跃满 3 天）；
            //   - 2026-12-09 用户换了新的邀请码，`target` 同步更新为当前分享链接；
            //     邀请码失效时回退成不带 code 的 `https://www.workbuddy.cn/`
            //     （官网首页同样能下载，只是不绑邀请关系）。
            id: "workbuddy".into(),
            name: "WorkBuddy".into(),
            summary: "腾讯云职场 AI 助手，订阅制付费。用自家模型，不走 U-King 的模型配置。点开下载官网客户端（从本入口注册含新人积分礼包）。".into(),
            kind: "standalone".into(),
            installed: false,
            action: "url".into(),
            target: "https://www.workbuddy.cn/events/invite?inviteCode=xtsw6d84jpv".into(),
            launch_cmd: "".into(),
            launch_app: "workbuddy".into(),
            hidden: false,
            config_target: None, version: None, launch_mode: LaunchMode::None,
        },
        // 核心工具：Claude Code CLI / Codex CLI / Hermes CLI（命令行）
        // + Codex 桌面版 / ClawX 桌面版（图形）。
    ];
    // Codex 桌面版：Windows 一键装（微软商店渠道 + 国内镜像 MSIX 兜底）；
    // macOS 露出检测/启动/手动教程入口，安装走官方 DMG（不做假静默）。
    #[cfg(any(windows, target_os = "macos"))]
    v.insert(
        1,
        ToolInfo {
            id: "codex-app".into(),
            name: "Codex 桌面版".into(),
            summary: "OpenAI Codex 图形界面版，与 CLI 共用驱动。Windows 可一键装；Mac 走官方 DMG 手动安装。中文需在 Settings → Language 设，部分账号暂只能英文。".into(),
            kind: "standalone".into(),
            installed: false,
            action: if cfg!(windows) { "install" } else { "url" }.into(),
            target: if cfg!(target_os = "macos") {
                "https://developers.openai.com/codex/app".into()
            } else {
                "".into()
            },
            // 桌面版图形程序：点「打开应用」直接启动
            launch_cmd: "".into(),
            launch_app: "codex-app".into(),
            hidden: false,
            config_target: None, version: None, launch_mode: LaunchMode::None,
        },
    );
    // `config_target` 的唯一来源：按 id 从 TOOL_SPECS 取（见字段文档）。TOOL_SPECS 里查不到的
    // id（理论上不会有，`tool_specs_ids_match_list_tools_ids` 单测守着）保持 None，
    // 也就是「不接驱动切换」，宁可少露一个换模型入口，也不编一个 target。
    v.retain(|t| only.map_or(true, |id| t.id == id));
    for t in v.iter_mut() {
        t.launch_mode = TOOL_SPECS.iter().find(|s| s.id == t.id).map_or(LaunchMode::None, |s| s.for_host().launch_mode);
        t.installed = installed(&t.id);
        t.version = version(&t.id);
        t.config_target = TOOL_SPECS
            .iter()
            .find(|s| s.id == t.id)
            .and_then(|s| s.config_target)
            .map(str::to_string);
    }
    v
}

/// 每个工具 id 的「已装」判定分支；`None` = 当前平台没有这个 id 的分支。
///
/// ★ 为什么拆成独立一层：`catalog_with_probes` 里的 `installed:` 字面量已经全部是 `false`，
/// 「装没装」只由这里决定。新增工具时忘了补一行**不会编译报错、也不会 panic** —— 表现是
/// 「工具中心永远显示未安装、重装也还是不装」，静默且极难查。因此由
/// `catalog_probe_tests::tool_probe_branches_cover_every_spec` 单测盯着这张表不漏 id。
fn probe_tool(id: &str) -> Option<bool> {
    Some(match id {
        "claude-code" => crate::installer::tool_installed("claude"),
        "codex" => crate::installer::tool_installed("codex"),
        "pi" => crate::installer::tool_installed("pi"),
        // agy 自带账号：`--version` 只证明壳在，不证明已登录；登录态由客户自己负责。
        "antigravity-cli" => crate::installer::tool_installed("agy"),
        "clawx" => crate::providers::clawx_app_installed(),
        "hermes" => crate::installer::tool_installed("hermes") || tool_dir_installed("hermes"),
        "dsh" => crate::dshdesk::selected_installed(),
        "uu-remote" => crate::installer::managed_desktop_installed("uu-remote"),
        "codex-app" => crate::installer::codex_app_installed(),
        "workbuddy" => crate::installer::managed_desktop_installed("workbuddy"),
        // 没写分支的 id 一律到这里。编译期不报错，所以靠下面那条单测盯。
        _ => return None,
    })
}

/// `catalog_with_probes` 的探测入口：没有分支的 id 按「未装」处理（对外表现与改造前一致），
/// 但「有没有分支」这件事由单测盯着，不靠人记得。
fn tool_is_installed(id: &str) -> bool {
    probe_tool(id).unwrap_or(false)
}

#[cfg(test)]
mod catalog_probe_tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn dsh_catalog_and_launch_plan_agree_without_a_cli_on_path() {
        let tools = catalog_with_probes(Some("dsh"), |_| true, |_| None);
        let dsh = &tools[0];
        let plan = plan_with_info("dsh", Some(dsh), "").unwrap();
        assert_eq!(dsh.launch_mode, plan.mode);
        if crate::dshdesk::desktop_supported() {
            assert_eq!(dsh.launch_app, "dsh-desktop");
            assert_eq!(plan.mode, LaunchMode::GuiApp);
            assert_eq!(plan.status, LaunchStatus::Ready);
            assert!(plan.route.is_none());
            assert!(plan.launch_cmd.is_empty());
        } else {
            assert!(dsh.launch_app.is_empty());
            assert_eq!(plan.mode, LaunchMode::RouteTab);
            assert_eq!(plan.route.as_deref(), Some("dsh"));
            assert_eq!(plan.launch_cmd, "dsh web");
            assert_eq!(plan.status, LaunchStatus::NotFoundInPath);
        }
    }

    #[test]
    fn single_tool_does_not_probe_unrelated_apps() {
        let calls = RefCell::new(Vec::new());
        let tools = catalog_with_probes(Some("pi"), |id| {
            calls.borrow_mut().push(id.to_string());
            true
        }, |_| None);
        assert_eq!(*calls.borrow(), vec!["pi"]);
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].launch_cmd, "pi");
        assert_eq!(tools[0].launch_mode, LaunchMode::EmbeddedPty);
        assert!(tools[0].installed);
    }

    #[test]
    fn catalog_probes_each_tool_once_and_preserves_results() {
        let calls = RefCell::new(Vec::new());
        let tools = catalog_with_probes(None, |id| {
            calls.borrow_mut().push(id.to_string());
            id == "pi"
        }, |_| None);
        let mut ids = calls.into_inner();
        let count = ids.len();
        ids.sort();
        ids.dedup();
        assert_eq!(count, ids.len());
        assert_eq!(count, tools.len());
        for tool in &tools {
            let spec = TOOL_SPECS.iter().find(|s| s.id == tool.id).unwrap();
            assert_eq!(tool.launch_mode, spec.for_host().launch_mode);
        }
        assert_eq!(tools.iter().filter(|t| t.installed).map(|t| t.id.as_str()).collect::<Vec<_>>(), vec!["pi"]);
    }

    #[test]
    fn installed_agents_remain_visible_and_allowed_to_launch() {
        let catalog = catalog_with_probes(None, |_| true, |_| None);
        for id in ["claude-code", "codex", "pi"] {
            let tool = catalog.iter().find(|tool| tool.id == id).expect("registered agent missing from catalog");
            assert!(tool.installed && !tool.hidden, "{id} must be visible after detection");
            assert_eq!(tool.launch_mode, LaunchMode::EmbeddedPty, "{id} needs a terminal launcher");
            assert!(crate::term::validate_cmd(&tool.launch_cmd), "{id} launcher is rejected by the terminal command guard");
        }
        let clawx = catalog.iter().find(|tool| tool.id == "clawx").unwrap();
        assert_eq!(clawx.action, "url", "ClawX installer is not verified; offer the official download");
        assert_eq!(clawx.config_target.as_deref(), Some("clawx"), "ClawX keeps its provider target");
    }

    #[cfg(windows)]
    #[test]
    fn legacy_cli_health_distinguishes_working_and_broken_cmd_shims() {
        let root = std::env::temp_dir().join(format!("uking-cmd-health-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let healthy = root.join("healthy.cmd");
        let broken = root.join("broken.cmd");
        std::fs::write(&healthy, "@echo off\r\necho 1.2.3\r\nexit /b 0\r\n").unwrap();
        std::fs::write(&broken, "@echo off\r\necho missing native binary 1>&2\r\nexit /b 1\r\n").unwrap();
        assert!(probe_health(&healthy.to_string_lossy()).is_none());
        let error = probe_health(&broken.to_string_lossy()).expect("broken shim must fail health check");
        assert!(error.contains("missing native binary"), "{error}");
        std::fs::remove_dir_all(root).unwrap();
    }

    /// 「装了没」的判据表（`probe_tool`）必须覆盖 `TOOL_SPECS` 的每一个 id。
    ///
    /// 这条守的是**静默失效**：漏一个分支不会编译报错、不会 panic，只会在界面上表现为
    /// 「这个工具永远显示未安装、点安装装完还是未安装」。2026-10-03 把 `installed:` 字面量
    /// 全部改成查表（`catalog_with_probes`）之后，这个坑才第一次真的存在，所以补上守卫。
    #[test]
    fn tool_probe_branches_cover_every_spec() {
        let missing: Vec<&str> = TOOL_SPECS
            .iter()
            .map(|s| s.id)
            .filter(|id| probe_tool(id).is_none())
            .collect();
        assert!(
            missing.is_empty(),
            "这些 id 在 probe_tool 里没有分支，界面会永远显示「未安装」：{missing:?}"
        );
    }
}

#[cfg(any(windows, test))]
fn installer_resume_args(sha512: Option<&str>) -> &'static [&'static str] {
    // 无哈希时 CDN 换版可能拼出等长坏包。慢网重下会多耗流量，但每轮必须从零开始。
    if sha512.is_some() {
        &["-C", "-", "--retry", "3", "--retry-delay", "3"]
    } else {
        &[]
    }
}

#[cfg(any(windows, test))]
fn finish_installer_attempt(
    path: &Path,
    code: i32,
    total: Option<u64>,
    can_resume: bool,
) -> std::io::Result<(bool, u64)> {
    let size = std::fs::metadata(path).map_or(0, |m| m.len());
    if total.is_some_and(|t| size > t) || matches!(code, 33 | 36) || (!can_resume && code != 0) {
        match std::fs::remove_file(path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
        // 33/36 = 服务器不接受断点。清理后旧大小不能再用于判断本轮是否成功。
        return Ok((false, 0));
    }
    Ok((code == 0 || (can_resume && total == Some(size)), size))
}

#[cfg(any(windows, test))]
fn clawx_installer_path(temp: &Path) -> PathBuf {
    use std::hash::{BuildHasher, RandomState};
    let suffix = RandomState::new().hash_one(());
    temp.join(format!("ClawX-Setup-uking-{}-{suffix:016x}.exe", std::process::id()))
}

#[cfg(any(windows, test))]
fn retry_clawx_visibly(
    path: &Path,
    sha512: Option<&str>,
    launch: impl FnOnce() -> std::io::Result<()>,
) -> Result<(), String> {
    if sha512.is_none() {
        return match std::fs::remove_file(path) {
            Ok(()) => Err("安装包未能通过静默安装，已删除。请重试或从官网手动下载。".into()),
            Err(e) => Err(format!("ClawX 静默安装失败，清理安装包也失败（{e}）。请从官网手动下载。")),
        };
    }
    launch().map_err(|e| format!("启动 ClawX 安装程序失败: {e}"))
}

/// 大安装包断点续传下载（ClawX ~408MB / UU远程 ~86MB 共用）。
///
/// 🔴 2026-11-29 客户截图实锤 `NSIS Error: Installer integrity check has failed`：旧实现
/// `curl -sSL -m 600` 一把梭，**丢掉 curl 退出码**、只卡「≥50MB」。ClawX 0.7.x 涨到 408MB 后，
/// 慢网 600s 超时 / 中途断流留下的 50~407MB 半包被当成「下载完成」直接 `/S` 执行，NSIS 自校验
/// 失败后又把同一个坏包可视拉起 → 客户看到那个红叉弹窗。现在的硬约束：
///  ① curl 带 `-f`（4xx/5xx 不落错误页），每源最多 4 轮，有 SHA-512 才允许断点续传；
///  ② 换源前清半包（跨源字节不可续）；
///  ③ 至少有精确字节数或 SHA-512 才下载，收尾必须过 [`verify_downloaded_installer`]，
///     任何一项不过就删包、绝不交给安装器。
/// 当前 curl 跟随重定向，HEAD 和下载均未检查最终 origin。
#[cfg(windows)]
#[allow(clippy::too_many_arguments)]
fn download_installer_resumable(
    label: &str,
    urls: &[String],
    tmp: &Path,
    expected_size: Option<u64>,
    expected_sha512_b64: Option<&str>,
    min_bytes: u64,
    est_mb: u64,
    on_progress: &(dyn Fn(&str) + Send + Sync),
) -> Result<u64, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let tmp_s = tmp.to_string_lossy().to_string();
    let resume_args = installer_resume_args(expected_sha512_b64);
    let can_resume = !resume_args.is_empty();
    let retry = if can_resume { "断点续传" } else { "重新下载" };
    // 多源都失败时目前只返回最后一次失败，可能掩盖更早的失败原因。
    let mut last_err = String::from("没有可用的下载地址");
    for (idx, url) in urls.iter().enumerate() {
        let _ = std::fs::remove_file(tmp); // 换源：半包不可跨源续传
        if idx > 0 {
            on_progress(&format!("主下载源不稳定，已切换备用源继续下载 {label}…"));
        }
        // 精确总字节：优先官方清单；拿不到就 HEAD 取最终 2xx 的 Content-Length（只用于进度与比对）。
        // 已知限制：installer::curl 回退到 .NET 时可能把 HEAD 当成 GET，拉取整个安装包。
        let total = expected_size.or_else(|| {
            crate::installer::curl(&["-sSIL", "-A", "Mozilla/5.0 U-King", "-m", "15", url])
                .ok()
                .and_then(|h| parse_content_length(&h))
        });
        if let Err(e) = require_installer_integrity(total, expected_sha512_b64) {
            last_err = e;
            continue;
        }
        let total_mb = total.map(|b| b / 1_000_000).filter(|m| *m > 0).unwrap_or(est_mb);
        let mut downloaded = false;
        for attempt in 1..=4u32 {
            let spawned = std::process::Command::new(crate::installer::system_tool("curl"))
                .arg("-q") // Ignore curlrc so a user default cannot enable resume without SHA-512.
                .args(resume_args)
                .args([
                    "--ssl-no-revoke",
                    "-fL",
                    "-sS",
                    "--connect-timeout",
                    "20",
                    "-m",
                    "1800",
                    "-A",
                    "Mozilla/5.0 U-King",
                    "-o",
                    &tmp_s,
                    url.as_str(),
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn();
            let mut child = match spawned {
                Ok(c) => c,
                Err(e) => {
                    let _ = std::fs::remove_file(tmp);
                    return Err(format!("启动下载失败: {e}"));
                }

            };
            let code = loop {
                match child.try_wait() {
                    Ok(Some(st)) => break st.code().unwrap_or(-1),
                    Ok(None) => {}
                    Err(_) => {
                        let _ = child.kill();
                        let _ = child.wait();
                        break -1;
                    }
                }
                std::thread::sleep(std::time::Duration::from_millis(700));
                let mb = std::fs::metadata(tmp).map(|m| m.len()).unwrap_or(0) / 1_000_000;
                if mb > 0 {
                    let pct = ((mb * 100) / total_mb.max(1)).min(99);
                    on_progress(&format!(
                        "正在下载 {label}… {mb} / {total_mb} MB（{pct}%，中断后会{retry}，请耐心等）"
                    ));
                }
            };
            let (complete, sz) = finish_installer_attempt(tmp, code, total, can_resume)
                .map_err(|e| format!("清理安装包失败：{e}"))?;
            if complete {
                downloaded = true;
                break;
            }
            last_err = format!("curl 退出码 {code}（已下 {} MB）", sz / 1_000_000);
            on_progress(&format!(
                "{label} 下载中断，第 {attempt}/4 轮失败后将尝试{retry}（已下 {} MB）…",
                sz / 1_000_000
            ));
            std::thread::sleep(std::time::Duration::from_secs(2));
        }
        if !downloaded {
            continue;
        }
        on_progress(&format!("{label} 下载完成，正在校验安装包完整性…"));
        match verify_downloaded_installer(tmp, total, expected_sha512_b64, min_bytes) {
            Ok(sz) => return Ok(sz),
            Err(e) => {
                let _ = std::fs::remove_file(tmp);
                last_err = e;
            }
        }
    }
    let _ = std::fs::remove_file(tmp);
    Err(last_err)
}

#[cfg(windows)]
fn open_manual_installer_download(label: &str, url: &str) -> Result<String, String> {
    tauri_plugin_opener::open_url(url, None::<&str>).map_err(|e| {
        format!("{UNVERIFIED_INSTALLER}。打开浏览器失败：{e}。请手动访问 {url} 下载 {label}。")
    })?;
    Ok(format!("{label} 缺少完整性校验依据，已打开浏览器，请手动下载安装。"))
}

/// 帮用户下载并**静默安装** ClawX（NSIS `/S`）。小白主路径：点一下全自动，不用手点下一步。
/// 流程：release-info.json 取直链 + latest.yml 取精确 size/SHA-512 → 断点续传下载（OSS 主源 →
/// GitHub 同名资产兜底）→ 完整性校验通过才跑 `<exe> /S` → 轮询 clawx_app_installed。
/// 静默安装失败时，仅 SHA-512 验证过的安装包可以回退到可视安装。
/// 返回人话进度给前端 toast。仅 Windows（ClawX 只有 Windows/Mac/Linux 各自包，这里管 Win）。
#[cfg(windows)]
pub fn install_clawx(force: bool, on_progress: &(dyn Fn(&str) + Send + Sync)) -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    // 前置去重（幂等）：已装就别再下 ~400MB 重装 —— 修「装了没检测到 / Wizard『一键全安装』无条件重装 → 又装一次」。
    // 后端兜底，不管前端哪条路调进来都安全（App.tsx openTool 有 fresh 去重，但 Wizard 的『一键全安装』没有）。
    // 口径 = clawx_app_installed()，与「已装」徽标和装完轮询完全一致，不引入第三套判据。
    if !force && crate::providers::clawx_app_installed() {
        on_progress("检测到 ClawX 已安装，跳过重复安装。");
        return Ok("ClawX 已安装（跳过重复安装）。".into());
    }

    if force {
        on_progress("正在关闭 ClawX，准备重新安装…");
        // 旧程序占用文件会妨碍覆盖安装；未运行或无法关闭时仍允许安装器自行处理。
        if let Ok(mut child) = std::process::Command::new("taskkill")
            .args(["/IM", "ClawX.exe", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
        {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
            while matches!(child.try_wait(), Ok(None)) {
                if std::time::Instant::now() >= deadline {
                    let _ = child.kill();
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
        }
    }

    on_progress("正在获取 ClawX 最新版本信息…");
    let rel = resolve_clawx_release();
    let (expected_size, expected_sha512_b64) = match &rel.integrity {
        ClawxIntegrity::Sha512 { size, sha512 } => (*size, Some(sha512.as_str())),
        ClawxIntegrity::LengthAndHeaderOnly => {
            on_progress("ClawX 最新清单未提供匹配的 SHA-512，将核对下载源的精确文件大小与文件头。");
            (None, None)
        }
    };
    let tmp = clawx_installer_path(&std::env::temp_dir());
    let mut urls = vec![rel.primary_url.clone()];
    if let Some(f) = rel.fallback_url.clone().filter(|f| *f != rel.primary_url) {
        urls.push(f);
    }
    let est_mb = expected_size.map(|b| b / 1_000_000).unwrap_or(CLAWX_EST_MB);
    on_progress(&format!(
        "开始下载 ClawX {}（约 {est_mb} MB，网络慢时可能要十几分钟）…",
        rel.version
    ));
    if let Err(e) = download_installer_resumable(
        "ClawX",
        &urls,
        &tmp,
        expected_size,
        expected_sha512_b64,
        CLAWX_MIN_BYTES,
        CLAWX_EST_MB,
        on_progress,
    ) {
        if e == UNVERIFIED_INSTALLER {
            return open_manual_installer_download("ClawX", &rel.primary_url);
        }
        return Err(format!(
            "ClawX 下载失败：{e}。不完整的安装包已自动清理，可稍后重试，或在工具卡点「打开下载页」手动下载。"
        ));
    }
    on_progress(if expected_sha512_b64.is_some() {
        "SHA-512 校验通过，正在安装 ClawX…"
    } else {
        "已核对文件大小与文件头，正在安装 ClawX…"
    });

    let silent = std::process::Command::new(&tmp)
        .arg("/S")
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
    if let Ok(mut child) = silent {
        for attempt in 0..=60 {
            match child.try_wait().map_err(|e| format!("无法确认 ClawX 安装进程状态：{e}"))? {
                Some(status) if !status.success() => break,
                Some(_) if crate::providers::clawx_app_installed() => {
                    let _ = std::fs::remove_file(&tmp);
                    on_progress("安装完成，正在放行网络 + 接入虾盘云…");
                    add_clawx_firewall_rule();
                    return Ok("ClawX 已静默安装完成，正在自动接入虾盘云…".into());
                }
                None if attempt == 60 => {
                    // 安装器仍在运行，等它退出后再清理本轮独占的文件。
                    std::thread::spawn(move || {
                        let _ = child.wait();
                        let _ = std::fs::remove_file(tmp);
                    });
                    on_progress("ClawX 仍在后台安装，请稍候。");
                    return Ok("ClawX 正在后台安装，稍候会自动完成并接入虾盘云。".into());
                }
                _ if attempt < 60 => std::thread::sleep(std::time::Duration::from_secs(2)),
                _ => break,
            }
        }
    }
    retry_clawx_visibly(&tmp, expected_sha512_b64, || {
        let mut child = std::process::Command::new(&tmp).spawn()?;
        let path = tmp.clone();
        std::thread::spawn(move || {
            let _ = child.wait();
            let _ = std::fs::remove_file(path);
        });
        Ok(())
    })?;
    on_progress("已打开 ClawX 安装程序，请按提示完成安装。");
    Ok("已打开 ClawX 安装程序，按提示安装即可。".into())
}

#[cfg(not(windows))]
pub fn install_clawx(_force: bool, _on_progress: &(dyn Fn(&str) + Send + Sync)) -> Result<String, String> {
    Err("当前平台请到工具卡点「打开下载页」安装 ClawX".into())
}

/// UU远程官网下载页（前端「自己去官网下」兜底 / 非 Windows 平台走这条）。
pub fn uu_remote_download_page() -> String {
    UU_REMOTE_DOWNLOAD_PAGE.to_string()
}

/// UU远程是否已装（给前端按钮换文案用；口径与工具市场的「已装」徽标同一个函数，不另起一套）。
pub fn uu_remote_is_installed() -> bool {
    uu_remote_installed()
}

/// 帮客户下载 + 安装 UU远程（网易官方远控）。给「技术支持 → 远程协助」用。
///
/// ## 为什么要有它
/// 命令诊断看不到屏幕；遇到「按钮点了没反应」
/// 「弹窗看不懂」这类问题必须看现场，得靠真远控。而客户自己去装的失败率很高：找官网、
/// 挑平台、在一堆「高速下载器」里挑真包 —— 这一段正是我们该替他走完的。
///
/// ## 诚实边界（别在文案里越过）
/// - **没有绿色版**：官方只发安装包（~86MB），所以最好的结果也是「装上」，不是「免安装打开就用」。
/// - **连接不归我们管**：装完要客户自己在 UU远程 里开「远程协助」，把 ID + 验证码发过来。
///   我们不碰他的账号，也不代他授权。
///
/// ## `/S` 有据可依（2026-07-29 实测）
/// 拉安装包前 3MB 里能 grep 到 `Nullsoft` / `NSIS` 标记 → **确实是 NSIS 打的包**，`/S` 是它的
/// 标准静默旗标，不是瞎试。但 NSIS 脚本可以自定义页面绕过静默，所以仍然**只认「探测到装上了」**
/// 才算成功，探不到就回退可视安装界面 —— 判据是机器状态，不是「我发了 /S 所以应该装上了」。
#[cfg(windows)]
pub fn install_uu_remote(on_progress: &(dyn Fn(&str) + Send + Sync)) -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    // 幂等：已装就别再下 86MB（同 install_clawx 的前置去重，口径复用 uu_remote_installed）。
    if uu_remote_installed() {
        on_progress("检测到 UU远程 已安装，跳过下载。");
        return Ok("UU远程 已安装。打开它 →「远程协助」，把 ID 和验证码发给作者即可。".into());
    }

    let tmp = std::env::temp_dir().join("UURemote-Setup-uking.exe");
    let _ = std::fs::remove_file(&tmp);

    on_progress(&format!(
        "开始下载 UU远程（网易官方，约 {UU_REMOTE_WIN_MB} MB，网络好约 1-2 分钟）…"
    ));
    // UU远程的下载入口没有可用的官方哈希。仅在 HEAD 能给出精确长度时才允许自动安装，
    // 否则交给浏览器手动下载。curl 需要跟随官网到带签名直链的 302。
    if let Err(e) = download_installer_resumable(
        "UU远程",
        &[UU_REMOTE_DL_WIN.to_string()],
        &tmp,
        None,
        None,
        40_000_000,
        UU_REMOTE_WIN_MB,
        on_progress,
    ) {
        if e == UNVERIFIED_INSTALLER {
            return open_manual_installer_download("UU远程", UU_REMOTE_DOWNLOAD_PAGE);
        }
        return Err(format!(
            "UU远程下载失败（{e}，多半是网络被拦）。可以点「打开官网下载页」自己下。"
        ));
    }
    on_progress("下载完成，正在安装 UU远程…");

    // 先试静默（NSIS 惯例 /S）。**没验证过这个包认不认**，所以下面严格按「探测到装上了」才算成功。
    match std::process::Command::new(&tmp).arg("/S").creation_flags(CREATE_NO_WINDOW).spawn() {
        Ok(mut installer) => {
            for _ in 0..30 {
                std::thread::sleep(std::time::Duration::from_secs(2));
                if uu_remote_installed() {
                    let _ = std::fs::remove_file(&tmp);
                    return Ok("UU远程已装好。打开它 →「远程协助」，把 ID 和验证码发给作者即可。".into());
                }
            }
            // 轮询到点还没探到。**绝不能在前一个安装进程还活着时再拉一个** —— 那就是客户见过的
            // 「装着装着又弹出一个安装窗」（install_clawx 修过同一个坑，这里照抄结论）。
            if matches!(installer.try_wait(), Ok(None)) {
                on_progress("UU远程仍在后台安装（慢盘/杀软扫描会拖慢），装完在开始菜单能找到它。");
                return Ok("UU远程正在后台安装，稍等一会儿即可在开始菜单找到。".into());
            }
            if uu_remote_installed() {
                let _ = std::fs::remove_file(&tmp);
                return Ok("UU远程已装好。打开它 →「远程协助」，把 ID 和验证码发给作者即可。".into());
            }
            // 静默确实没成（多半这包不吃 /S）→ 才拉可视界面让用户点下一步。
            on_progress("自动安装没成功，已打开官方安装界面，按提示点「下一步」即可。");
            let _ = std::process::Command::new(&tmp).spawn();
            Ok("已为你打开 UU远程安装程序，按提示点「下一步」装完即可。".into())
        }
        Err(_) => {
            std::process::Command::new(&tmp)
                .spawn()
                .map_err(|e| format!("启动 UU远程安装程序失败: {e}"))?;
            Ok("已打开 UU远程安装程序，按提示安装即可。".into())
        }
    }
}

/// 非 Windows：不做「假静默」。Mac 的 dmg 要挂载 + 拖进 Applications，没在真机验证过的自动化
/// 不如老老实实把官网打开 —— 前端会把按钮换成「打开官网下载页」。
#[cfg(not(windows))]
pub fn install_uu_remote(_on_progress: &(dyn Fn(&str) + Send + Sync)) -> Result<String, String> {
    Err("当前平台请点「打开官网下载页」安装 UU远程".into())
}

/// 启动一个 GUI 应用（codex-app / clawx）。CLI 工具走终端，这里只管图形程序。
pub fn launch_app(app: &str) -> Result<(), String> {
    // 「点了没反应」是最难远程排的一类投诉 —— 客户看不到任何报错，我们也看不到。
    // 记下点的是哪个应用、找没找到 exe、报了什么，一条就能分清是没装、路径没探到、还是起崩了。
    let r = launch_app_inner(app);
    match &r {
        Ok(_) => crate::ulog::write("launch", &format!("启动 {app} ✓")),
        Err(e) => crate::ulog::write("launch", &format!("启动 {app} ✗ {e}")),
    }
    r
}

fn launch_app_inner(app: &str) -> Result<(), String> {
    if let Some(result) = crate::installer::launch_managed_desktop(app) { return result; }
    match app {
        "codex-app" => launch_codex_app(),
        "clawx" => launch_clawx_app(),
        // 兼容旧版 launch_app 的应用名和 runtime.tool.launch 使用的工具 ID。
        "dsh-desktop" | "dsh" => crate::dshdesk::launch(),
        // openclaw 网页版不在这里启动（要 AppHandle 开内嵌网页窗）；前端按 id 拦截切到 openclaw 页。
        // 万一漏拦走到这里，给条清楚指引而不是「未知应用」。
        "openclaw-webui" => Err("请在「我的 AI」点 OpenClaw 网页版打开".into()),
        "opencodex" => crate::opencodex_bundle::launch_opencodex(),
        other => Err(format!("未知应用 {other}")),
    }
}

/// 「打开方式」把文件 / 文件夹在外部应用里打开（对齐 Codex 工作台的文件夹管理）。
/// app：
/// - `explorer`  资源管理器/Finder 打开该目录（传文件时改为「显示并选中」）
/// - `reveal`    在资源管理器/Finder 中显示并选中该文件/文件夹
/// - `vscode` / `cursor`  用编辑器打开（文件或目录都行）
/// - `terminal`  系统终端，cwd = 该目录（传文件时取其父目录）
/// - `gitbash`   Git Bash，cwd = 该目录（仅 Windows；找不到 git-bash.exe 给指引）
/// - `openas`    系统「打开方式」选择框（仅 Windows；让客户自己挑用哪个软件开）
///
/// 编辑器/Git Bash 没装时给出可读错误——前端按需只列用户常用的。
pub fn open_dir_external(path: &str, app: &str) -> Result<(), String> {
    let path = path.trim();
    if path.is_empty() { return Err("还没选文件/文件夹".into()); }
    let p = Path::new(path);
    let is_file = p.is_file();
    // 终端/Git Bash 以「所在目录」为工作目录：传文件时取其父目录
    let dir = if is_file {
        p.parent().map(|d| d.to_string_lossy().to_string()).unwrap_or_else(|| path.to_string())
    } else {
        path.to_string()
    };
    match app {
        "explorer" => {
            // 文件 → 在资源管理器中选中它；目录 → 直接打开
            if is_file { return reveal_in_file_manager(path); }
            #[cfg(windows)]
            std::process::Command::new("explorer.exe").arg(path).spawn().map_err(|e| format!("打开资源管理器失败：{e}"))?;
            #[cfg(target_os = "macos")]
            std::process::Command::new("open").arg(path).spawn().map_err(|e| format!("打开 Finder 失败：{e}"))?;
            #[cfg(all(not(windows), not(target_os = "macos")))]
            std::process::Command::new("xdg-open").arg(path).spawn().map_err(|e| e.to_string())?;
            Ok(())
        }
        "reveal" => reveal_in_file_manager(path),
        "vscode" | "cursor" => {
            let bin = if app == "cursor" { "cursor" } else { "code" };
            #[cfg(windows)]
            {
                // code/cursor 在 Windows 是 .cmd，须走 cmd /C；PATH 复用 installer::search_paths 补全
                let mut c = std::process::Command::new("cmd");
                c.args(["/C", bin, path]).no_window().env("PATH", editor_path_env());
                c.spawn().map_err(|e| format!("启动编辑器失败：{e}"))?;
            }
            #[cfg(not(windows))]
            std::process::Command::new(bin).arg(path).spawn().map_err(|_| format!("没找到 {bin}，请确认已安装并加入 PATH"))?;
            Ok(())
        }
        "terminal" => crate::term::term_open_external(None, Some(dir)),
        "gitbash" => open_git_bash(&dir),
        // 「用其他程序打开…」= 系统自带的**打开方式**选择框。
        //
        // 为什么值得单列：`openPath` 只会用**已注册的默认程序**打开，而客户手上常见的是
        // 「这个 .zip 我想用 7-Zip 而不是资源管理器」「这个 .md 我想用 Typora」——
        // 以前只能自己去资源管理器里右键。菜单里已经有 VS Code 一个硬编码入口，
        // 但硬编码永远只覆盖我们想到的那几个；把系统的选择框调出来，客户装了什么就有什么。
        //
        // 只有 Windows 有这个对话框（`OpenAs_RunDLL`）。macOS 没有等价的命令行入口
        // （Finder 的「打开方式」只能在 Finder 里点），所以老实说不支持并指路，不假装能干。
        "openas" => open_with_dialog(path),
        other => Err(format!("不支持的打开方式：{other}")),
    }
}

/// 系统自带的「打开方式」选择框。**两份定义按平台切**，不在函数体里塞 `#[cfg]` 块 ——
/// 那种写法（`#[cfg(windows)] { … } #[cfg(not(windows))] Err(…)` 当尾表达式）在本机
/// cargo check 是过的，但 Mac 侧我编不了、赌不起；仓库里 `ensure_git` 等已有的做法就是两份定义。
///
/// 为什么值得有：`openPath` 只会用**已注册的默认程序**开，而客户想的是「这个 zip 用 7-Zip、
/// 这个 md 用 Typora」。硬编码一个 VS Code 永远只覆盖我们想到的那几个。
#[cfg(windows)]
fn open_with_dialog(path: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    // raw_arg 精确控制引号：走普通 .arg() 时 std 会把整串再包一层，rundll32 解析不了
    // （同 reveal_in_file_manager 那个坑）。
    std::process::Command::new("rundll32.exe")
        .raw_arg(format!("shell32.dll,OpenAs_RunDLL \"{path}\""))
        .spawn()
        .map_err(|e| format!("打开「打开方式」失败：{e}"))?;
    Ok(())
}

/// 非 Windows：没有等价的命令行入口（访达的「打开方式」只能在访达里点）。老实说不支持并指路，
/// 不假装能干。前端也按平台把这个菜单项藏了（`lib/platform.ts`），这里是第二道。
#[cfg(not(windows))]
fn open_with_dialog(_path: &str) -> Result<(), String> {
    Err("这个系统没有「打开方式」对话框，请在访达/文件管理器里右键该文件选择程序".into())
}

/// 在系统文件管理器里「显示并选中」某项（对齐 Codex 的「在文件夹管理工具打开」）。
fn reveal_in_file_manager(path: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        // explorer 的选中语法是 `/select,"<全路径>"`。用 raw_arg 精确控制引号——
        // 走普通 .arg() 时 std 见路径含空格会把整个 `/select,...` 连同前缀一起包引号，
        // explorer 无法解析（对齐仓库既有 raw_arg 修引号被吃的教训）。
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer.exe")
            .raw_arg(format!("/select,\"{path}\""))
            .spawn()
            .map_err(|e| format!("在资源管理器中显示失败：{e}"))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .args(["-R", path])
            .spawn()
            .map_err(|e| format!("在 Finder 中显示失败：{e}"))?;
        Ok(())
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        // Linux 无通用「显示并选中」，退回打开父目录
        let parent = Path::new(path)
            .parent()
            .map(|d| d.to_string_lossy().to_string())
            .unwrap_or_else(|| path.to_string());
        std::process::Command::new("xdg-open").arg(parent).spawn().map_err(|e| e.to_string())?;
        Ok(())
    }
}

/// 在指定目录打开 Git Bash（Windows 专属）。找不到 git-bash.exe 时给可读指引。
#[cfg(windows)]
fn open_git_bash(dir: &str) -> Result<(), String> {
    let exe = find_git_bash().ok_or("未找到 Git Bash（请先安装 Git for Windows）")?;
    // git-bash.exe 支持 `--cd=<path>` 指定起始目录；它自带 mintty 窗口，不加 no_window
    std::process::Command::new(&exe)
        .arg(format!("--cd={dir}"))
        .spawn()
        .map_err(|e| format!("启动 Git Bash 失败：{e}"))?;
    Ok(())
}

#[cfg(not(windows))]
fn open_git_bash(_dir: &str) -> Result<(), String> {
    Err("Git Bash 仅 Windows 可用".into())
}

/// 探测 git-bash.exe 常见安装位置（Program Files / 64 位重定向 / 用户级安装）。
#[cfg(windows)]
fn find_git_bash() -> Option<PathBuf> {
    let mut cands: Vec<PathBuf> = Vec::new();
    for var in ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"] {
        if let Ok(base) = std::env::var(var) {
            cands.push(Path::new(&base).join("Git").join("git-bash.exe"));
        }
    }
    if let Ok(la) = std::env::var("LOCALAPPDATA") {
        cands.push(Path::new(&la).join("Programs").join("Git").join("git-bash.exe"));
    }
    cands.into_iter().find(|p| p.exists())
}

/// 编辑器查找用的 PATH（系统 PATH + 便携 Node/npm 全局 bin，防 code/cursor 不在裸 PATH 里）。
#[cfg(windows)]
fn editor_path_env() -> String {
    let mut dirs: Vec<String> = crate::installer::search_paths(crate::installer::portable_node_dir().as_deref())
        .into_iter().map(|p| p.display().to_string()).collect();
    if let Ok(sys) = std::env::var("PATH") { dirs.push(sys); }
    dirs.join(";")
}

/// 启动 Codex 桌面版（MSIX，AppUserModelID = OpenAI.Codex_...!App）。
/// 用 `explorer shell:AppsFolder\<AUMID>` 拉起，跟开始菜单点图标等效。
#[cfg(windows)]
fn launch_codex_app() -> Result<(), String> {
    // 取 Appx 的 PackageFamilyName，拼 AUMID。Codex 的入口 App id 是 "App"。
    let out = std::process::Command::new(crate::installer::system_tool("powershell"))
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "(Get-AppxPackage -Name OpenAI.Codex).PackageFamilyName",
        ])
        .no_window()
        .output()
        .map_err(|e| format!("查 Codex 包失败: {e}"))?;
    let pfn = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if pfn.is_empty() {
        return Err("未找到 Codex 桌面版（请先安装）".into());
    }
    let aumid = format!("{pfn}!App");
    // 用 explorer.exe 拉 shell:AppsFolder（实测可靠：裸 "explorer"/CREATE_NO_WINDOW 会启动失败）。
    // 不加 no_window —— explorer 本身不弹窗，加了反而干扰激活。
    std::process::Command::new("explorer.exe")
        .arg(format!("shell:AppsFolder\\{aumid}"))
        .spawn()
        .map_err(|e| format!("启动 Codex 桌面版失败: {e}"))?;
    Ok(())
}

#[cfg(not(windows))]
fn launch_codex_app() -> Result<(), String> {
    // macOS：open -a Codex
    std::process::Command::new("open")
        .args(["-a", "Codex"])
        .spawn()
        .map_err(|e| format!("启动 Codex 失败: {e}"))?;
    Ok(())
}

/// 在常见安装落点里找到 ClawX.exe（NSIS 安装版）。launch 和防火墙放行共用。
#[cfg(windows)]
pub fn find_clawx_exe() -> Option<PathBuf> {
    let home = std::env::var("USERPROFILE").unwrap_or_default();
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let pf = std::env::var("ProgramFiles").unwrap_or_else(|_| "C:\\Program Files".into());
    let pf86 = std::env::var("ProgramFiles(x86)").unwrap_or_else(|_| "C:\\Program Files (x86)".into());
    let candidates = [
        // 「为所有用户装」→ Program Files（最常见，老代码漏了这条导致识别到也启动不了）
        Path::new(&pf).join("ClawX").join("ClawX.exe"),
        Path::new(&pf86).join("ClawX").join("ClawX.exe"),
        Path::new(&local).join("Programs").join("ClawX").join("ClawX.exe"),
        // 2026-11-29：`clawx_app_installed()` 认这个落点、这里却漏了 → 「显示已装、点打开报找不到」
        Path::new(&local).join("ClawX").join("ClawX.exe"),
        Path::new(&home).join("ClawX").join("ClawX.exe"),
        Path::new(&home).join("Desktop").join("ClawX").join("ClawX.exe"),
    ];
    if let Some(p) = candidates.into_iter().find(|p| p.exists()) {
        return Some(p);
    }
    // 自定义安装目录（升级/重装时客户改过路径）：读卸载表里安装器自己登记的位置。
    if let Some(p) = clawx_exe_from_registry() {
        return Some(p);
    }
    // 绿色版/解压版（与 providers::portable_clawx_found 同口径的子集：桌面/下载下 ClawX*/ClawX.exe）
    for root in [Path::new(&home).join("Desktop"), Path::new(&home).join("Downloads")] {
        let Ok(entries) = std::fs::read_dir(&root) else { continue };
        for e in entries.flatten() {
            let p = e.path();
            let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("").to_lowercase();
            if p.is_dir() && name.contains("clawx") && p.join("ClawX.exe").exists() {
                return Some(p.join("ClawX.exe"));
            }
        }
    }
    None
}

/// 从 `reg query <Uninstall> /s /f ClawX /d` 的输出里抽 ClawX.exe 候选路径（纯函数，可单测）。
/// 认 `InstallLocation`（目录 → 拼 ClawX.exe）和 `DisplayIcon`（`"...\ClawX.exe",0`）。
#[cfg_attr(not(windows), allow(dead_code))]
fn clawx_reg_candidates(text: &str) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for raw in text.lines() {
        let line = raw.trim();
        let name = line.split_whitespace().next().unwrap_or("");
        let data = ["REG_EXPAND_SZ", "REG_SZ"]
            .iter()
            .find_map(|ty| line.find(ty).map(|i| line[i + ty.len()..].trim()));
        let Some(data) = data.filter(|d| !d.is_empty()) else { continue };
        if name.eq_ignore_ascii_case("InstallLocation") {
            let dir = data.trim_matches('"').trim_end_matches(['\\', '/']);
            if !dir.is_empty() {
                out.push(PathBuf::from(format!("{dir}\\ClawX.exe")));
            }
        } else if name.eq_ignore_ascii_case("DisplayIcon") {
            let exe = data.split(',').next().unwrap_or("").trim().trim_matches('"');
            if exe.to_ascii_lowercase().ends_with("clawx.exe") {
                out.push(PathBuf::from(exe));
            }
        }
    }
    out
}

#[cfg(windows)]
fn clawx_exe_from_registry() -> Option<PathBuf> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    for hive in [
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
        "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
        "HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    ] {
        let Ok(out) = std::process::Command::new(crate::installer::system_tool("reg"))
            .args(["query", hive, "/s", "/f", "ClawX", "/d"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        else {
            continue;
        };
        if !out.status.success() {
            continue;
        }
        // 中文 Windows 的 reg 输出是 GBK，中文用户名路径不能按 UTF-8 硬解
        let text = crate::installer::decode_console_by_line(&out.stdout);
        if let Some(p) = clawx_reg_candidates(&text).into_iter().find(|p| p.exists()) {
            return Some(p);
        }
    }
    None
}

/// 在常见 electron-builder 落点里找 Hermes 桌面版的 exe。检测「已装」与「打开应用」共用。
///
/// ★ 实测（2026-06-20，本机真装一遍）：官方桌面版 productName = **"Hermes Studio"**，
/// exe 就叫 **`Hermes Studio.exe`**（带空格），且是 **perMachine** 安装 → 默认落
/// `C:\Program Files\Hermes Studio\Hermes Studio.exe`（不是 `%LOCALAPPDATA%\Programs`，
/// 也不叫 `Hermes.exe`）。证据：安装器内嵌 `app-64.7z` 里就是这个 exe + 同目录
/// `Uninstall Hermes Studio.exe`，更新缓存目录叫 `hermes-studio-updater`。
/// perUser 配置才落 `%LOCALAPPDATA%\Programs`——一并兜底；旧/分叉构建可能叫 Hermes，也试。
#[cfg(windows)]
pub fn find_hermes_app_exe() -> Option<PathBuf> {
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let pf = std::env::var("ProgramFiles").unwrap_or_else(|_| "C:\\Program Files".into());
    let pf86 =
        std::env::var("ProgramFiles(x86)").unwrap_or_else(|_| "C:\\Program Files (x86)".into());
    // 安装根：Program Files（官方 perMachine 默认）优先，再退 perUser 的 %LOCALAPPDATA%\Programs。
    let roots = [
        PathBuf::from(&pf),
        PathBuf::from(&pf86),
        Path::new(&local).join("Programs"),
    ];
    // (安装目录名, exe 名)——实测的 "Hermes Studio" 放第一位，旧名兜底。
    let products: [(&str, &str); 3] = [
        ("Hermes Studio", "Hermes Studio.exe"),
        ("Hermes", "Hermes.exe"),
        ("Hermes Agent", "Hermes Agent.exe"),
    ];
    for root in &roots {
        for (dir, exe) in &products {
            let p = root.join(dir).join(exe);
            if p.exists() {
                return Some(p);
            }
        }
    }
    None
}

/// Hermes 桌面版是否已装（探测 Electron exe）。仅 Windows 有 app 接管；其他平台返回 false。
pub fn hermes_app_installed() -> bool {
    #[cfg(windows)]
    {
        find_hermes_app_exe().is_some()
    }
    #[cfg(not(windows))]
    {
        Path::new("/Applications/Hermes.app").exists()
    }
}

/// 当前进程是否以管理员身份运行（netsh 改防火墙必须管理员，否则白跑还喷错）。
/// 用 `net session`（仅管理员能成功）静默探测，不引第三方 crate。
#[cfg(windows)]
fn is_elevated() -> bool {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    std::process::Command::new("net")
        .args(["session"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// 给 ClawX.exe 预先加防火墙「允许访问」规则（入站 + 出站）。
///
/// 注意：实测 ClawX 只监听 127.0.0.1（本地回环）、对外是出站连接，Windows Defender
/// 默认放行出站、localhost 不过防火墙，**多数机器根本不弹防火墙窗**。所以这条只在
/// 「恰好以管理员运行」时锦上添花；普通权限直接跳过（加不上还会喷错），靠前端
/// 「请点允许访问」浮层兜底即可。规则名带 "U-King ClawX" 便于幂等。仅 Windows。
#[cfg(windows)]
pub fn add_clawx_firewall_rule() -> bool {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    // 非管理员加不上防火墙规则 —— 直接跳过，免得每次启动喷「需要提升」错误。
    if !is_elevated() {
        return false;
    }
    let Some(exe) = find_clawx_exe() else {
        return false;
    };
    let exe = exe.to_string_lossy().to_string();
    // 入站 + 出站各加一条 allow。先按规则名删旧的（幂等，避免重复堆积），再加新的。
    let mut ok = false;
    for (name, dir) in [("U-King ClawX In", "in"), ("U-King ClawX Out", "out")] {
        let _ = std::process::Command::new("netsh")
            .args(["advfirewall", "firewall", "delete", "rule", &format!("name={name}")])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        let status = std::process::Command::new("netsh")
            .args([
                "advfirewall",
                "firewall",
                "add",
                "rule",
                &format!("name={name}"),
                &format!("dir={dir}"),
                "action=allow",
                &format!("program={exe}"),
                "enable=yes",
                "profile=any",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .status();
        if matches!(status, Ok(s) if s.success()) {
            ok = true;
        }
    }
    ok
}

/// 启动 ClawX 桌面版（Electron .exe，找安装位置直接拉起）。
#[cfg(windows)]
fn launch_clawx_app() -> Result<(), String> {
    let exe = find_clawx_exe().ok_or("未找到 ClawX.exe（请先安装 ClawX 桌面版）")?;
    std::process::Command::new(&exe)
        .no_window()
        .spawn()
        .map_err(|e| format!("启动 ClawX 失败: {e}"))?;
    Ok(())
}

#[cfg(not(windows))]
fn launch_clawx_app() -> Result<(), String> {
    std::process::Command::new("open")
        .args(["-a", "ClawX"])
        .spawn()
        .map_err(|e| format!("启动 ClawX 失败: {e}"))?;
    Ok(())
}

// 工具「是否已装」统一走 installer::tool_installed（注入便携 PATH + 真跑 --version），
// 不再用裸 `where`/`which` —— 后者不注入 PATH，会与装机向导的判定打架（漏判已装）。
