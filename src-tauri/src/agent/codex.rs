//! Codex CLI exec --json 驱动 —— 把 codex 的 JSONL 事件流解析成和 claude.rs 同一套统一事件，
//! 复用 ChatPanel 渲染成结构化卡片（Codex 大脑不再只是裸终端 TUI）。
//!
//! ## 为什么能这样
//! `codex exec --json` 每行吐一个 JSON 事件（thread.started / turn.* / item.*），和 Claude Code 的
//! `--output-format stream-json` 是一个套路。这里逐行解析 → 映射成 {kind: session/text/text_done/
//! tool_start/tool_input/tool_end/usage/done}（与 protocol.rs 输出同形），前端 ChatPanel 无需改。
//!
//! ## 多轮
//! codex `exec` 一次一进程；多轮靠 `exec resume <thread_id>` 续接（首轮拿 thread.started 的 id 记下）。
//!
//! ## 零依赖 + 免配置
//! 纯 std Command + serde_json。注入虾盘云 env（delegation_env）让 Codex 大脑免客户单独配置直连同一套计费。

use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::ipc::Channel;

use crate::installer::{portable_node_dir, search_paths};

use super::cmdline;
use super::launcher::{self, Launcher};
use super::{TurnLog, Watchdog, STALL_SECS};

/// 这个大脑在 `threads` 那份落盘表里的名字。
const AGENT: &str = "codex";


/// 起一条命令。解析交给 `launcher`（和 claude.rs 同一份）：Windows 上 npm 装的 `codex` 是
/// `.cmd` 批处理壳，直接 spawn 它会让所有含换行的参数被 std 拒掉。codex 这条路更要命 ——
/// 专家 persona 是**prepend 进提示词**的，也就是说召唤专家后连提示词本身都必然多行。
fn base_command(l: &Launcher) -> std::process::Command {
    #[allow(unused_mut)]
    let mut c = std::process::Command::new(&l.program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    c.args(&l.prefix);
    c
}

fn inject_path(c: &mut std::process::Command, delegated: bool) {
    let sep = if cfg!(windows) { ";" } else { ":" };
    let dirs = search_paths(portable_node_dir().as_deref());
    if !dirs.is_empty() {
        let prefix = dirs.iter().map(|d| d.display().to_string()).collect::<Vec<_>>().join(sep);
        let old = std::env::var("PATH").unwrap_or_default();
        c.env("PATH", format!("{prefix}{sep}{old}"));
    }
    // 代理策略与 agent/claude.rs 同一道分岔（根因见 installer.rs 的系统代理段，2026-08-24）：
    // 委托轮连虾盘云国内镜像 → 清代理（历史行为保留）；自持凭据直连官方 → 补系统代理。
    if delegated {
        for v in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "NO_PROXY", "no_proxy"] {
            c.env_remove(v);
        }
        return;
    }
    for (k, v) in crate::installer::proxy_env_for(false) {
        if std::env::var_os(&k).is_none() {
            c.env(k, v);
        }
    }
}

/// Codex 的会话记录根目录：`~/.codex/sessions/年/月/日/rollout-…-<thread_id>.jsonl`。
/// 与 `claude_projects_root()`（claude.rs）同级的「盘上真相」入口。
fn codex_sessions_root() -> std::path::PathBuf {
    crate::installer::user_home_dir().join(".codex").join("sessions")
}

/// 这个 thread id 在盘上还有没有记录？**扫文件名，不递归、不解析内容**。
///
/// 🔴 **按文件名后缀找，不按目录转义算**（负例教训见 `claude.rs::claude_session_dir_of`
/// 头上那段）：rollout 文件名形如 `rollout-<时间戳>-<tid>.jsonl`（本机实测），tid 在
/// **末尾**、前面带时间戳前缀 —— 所以判「在不在」用「文件名以 `<tid>.jsonl` 结尾」。
/// tid 是定长 UUID（36 字符），后缀匹配不会误配到别的 thread；判错方向也保守
/// （误判「没有」= 丢一轮上下文，误判「有」= 拿坏 tid 去撞墙）。
/// 目录只有三层固定结构，walk 代价可忽略。
fn codex_thread_on_disk(tid: &str) -> bool {
    let want = format!("{tid}.jsonl");
    let root = codex_sessions_root();
    let Ok(years) = std::fs::read_dir(&root) else {
        return false;
    };
    for y in years.flatten() {
        let Ok(months) = std::fs::read_dir(y.path()) else { continue };
        for m in months.flatten() {
            let Ok(days) = std::fs::read_dir(m.path()) else { continue };
            for d in days.flatten() {
                let Ok(files) = std::fs::read_dir(d.path()) else { continue };
                for f in files.flatten() {
                    if f.file_name().to_string_lossy().ends_with(&want) {
                        return true;
                    }
                }
            }
        }
    }
    false
}

/// 把一行 codex JSONL 事件映射成 ChatPanel 认的统一事件（与 protocol.rs 同形）。
/// 单条事件的无状态入口（每条事件独立成块）；跨事件累计文本见 [`map_codex_event_tracked`]。
#[cfg(test)]
fn map_codex_event(v: &Value, threads_key: &str) -> Vec<Value> {
    let mut seen = HashMap::new();
    map_codex_event_tracked(v, threads_key, &mut seen)
}

/// codex 的 `item.updated` 给的是**累计全文**（不是增量），而前端统一事件是增量语义。
/// 这里按 item id 记住上次发到哪，只发新增后缀；改写（非前缀）时用 *_done 落定旧块。
fn cumulative_delta(seen: &mut HashMap<String, String>, key: &str, text: &str) -> Option<String> {
    let last = seen.get(key).cloned().unwrap_or_default();
    if text.starts_with(&last) {
        let delta = text[last.len()..].to_string();
        seen.insert(key.to_string(), text.to_string());
        (!delta.is_empty()).then_some(delta)
    } else {
        None
    }
}

/// 带累计文本游标的映射入口：一次 `codex exec` 期间共用同一份 `seen`。
fn map_codex_event_tracked(v: &Value, _threads_key: &str, seen: &mut HashMap<String, String>) -> Vec<Value> {
    let ty = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
    match ty {
        "thread.started" => {
            if let Some(tid) = v.get("thread_id").and_then(|s| s.as_str()) {
                return vec![json!({ "kind": "session", "session_id": tid })];
            }
            vec![]
        }
        "item.started" | "item.updated" | "item.completed" => {
            let item = v.get("item").cloned().unwrap_or(Value::Null);
            let it_type = item.get("type").and_then(|t| t.as_str()).unwrap_or("");
            let id = item.get("id").and_then(|i| i.as_str()).unwrap_or("").to_string();
            let completed = ty == "item.completed";
            match it_type {
                "agent_message" => {
                    let text = item.get("text").and_then(|t| t.as_str()).unwrap_or("");
                    if text.is_empty() {
                        return vec![];
                    }
                    if completed {
                        // completed 给全文 → text_done（ChatPanel 会整体替换本轮 assistant 文本）
                        seen.remove(&format!("text\0{id}"));
                        return vec![json!({ "kind": "text_done", "text": text })];
                    }
                    let key = format!("text\0{id}");
                    if let Some(delta) = cumulative_delta(seen, &key, text) {
                        return vec![json!({ "kind": "text", "text": delta })];
                    }
                    // 累计文本被改写（非前缀）：旧块用 text_done 落定，后续增量另起新块。
                    if seen.get(&key).map(String::as_str) == Some(text) {
                        return vec![];
                    }
                    seen.insert(key, text.to_string());
                    vec![json!({ "kind": "text_done", "text": text })]
                }
                "command_execution" => {
                    let cmd = item.get("command").and_then(|c| c.as_str()).unwrap_or("");
                    if ty == "item.started" {
                        return vec![
                            json!({ "kind": "tool_start", "id": id, "name": "Bash" }),
                            json!({ "kind": "tool_input", "id": id, "name": "Bash", "input": { "command": cmd } }),
                        ];
                    }
                    if completed {
                        let out = item.get("aggregated_output").or_else(|| item.get("output")).and_then(|o| o.as_str()).unwrap_or("");
                        let err = item.get("exit_code").and_then(|c| c.as_i64()).map(|c| c != 0).unwrap_or(false);
                        return vec![json!({ "kind": "tool_end", "id": id, "name": "Bash", "output": out, "is_error": err })];
                    }
                    vec![]
                }
                "file_change" => {
                    if ty == "item.started" {
                        return vec![json!({ "kind": "tool_start", "id": id, "name": "Edit" })];
                    }
                    if completed {
                        let path = item.get("path").and_then(|p| p.as_str()).unwrap_or("");
                        return vec![json!({ "kind": "tool_end", "id": id, "name": "Edit", "output": path, "is_error": false })];
                    }
                    vec![]
                }
                "mcp_tool_call" | "web_search" => {
                    let name = if it_type == "web_search" { "WebSearch" } else { "Wrench" };
                    if ty == "item.started" {
                        return vec![json!({ "kind": "tool_start", "id": id, "name": name })];
                    }
                    if completed {
                        return vec![json!({ "kind": "tool_end", "id": id, "name": name, "output": "", "is_error": false })];
                    }
                    vec![]
                }
                "reasoning" => {
                    // 思考块：兼容 text 与 summary/content 字符串数组两种载荷；没有正文就不渲染。
                    let text = item
                        .get("text")
                        .and_then(|t| t.as_str())
                        .map(str::to_string)
                        .or_else(|| {
                            ["summary", "content"].iter().find_map(|key| {
                                let parts: Vec<&str> = item
                                    .get(*key)?
                                    .as_array()?
                                    .iter()
                                    .filter_map(|x| x.as_str())
                                    .collect();
                                (!parts.is_empty()).then(|| parts.join("\n"))
                            })
                        })
                        .unwrap_or_default();
                    if text.is_empty() {
                        return vec![];
                    }
                    if completed {
                        seen.remove(&format!("thinking\0{id}"));
                        return vec![json!({ "kind": "thinking_done", "text": text })];
                    }
                    let key = format!("thinking\0{id}");
                    if let Some(delta) = cumulative_delta(seen, &key, &text) {
                        return vec![json!({ "kind": "thinking", "text": delta })];
                    }
                    if seen.get(&key).map(String::as_str) == Some(text.as_str()) {
                        return vec![];
                    }
                    seen.insert(key, text.to_string());
                    vec![json!({ "kind": "thinking_done", "text": text })]
                }
                _ => vec![], // todo_list 等暂不渲染，避免噪声
            }
        }
        "turn.completed" => {
            let usage = v.get("usage");
            let get = |k: &str| usage.and_then(|u| u.get(k)).and_then(|x| x.as_i64()).unwrap_or(0);
            vec![json!({ "kind": "usage", "input_tokens": get("input_tokens"), "output_tokens": get("output_tokens"), "cache_read_tokens": get("cached_input_tokens") })]
        }
        "turn.failed" => {
            let msg = v.pointer("/error/message").and_then(|m| m.as_str()).unwrap_or("Codex 回合失败");
            vec![json!({ "kind": "done", "status": "error", "message": msg })]
        }
        "error" => {
            let msg = v.get("message").and_then(|m| m.as_str()).unwrap_or("");
            // 重连提示（"Reconnecting... 2/5"）非致命，但**不能吞**。
            //
            // 这正是客户嘴里那个「5 次重连」：Codex 的 `stream_max_retries` 默认就是 5
            // （上游 model-provider-info：`DEFAULT_STREAM_MAX_RETRIES = 5`），流断一次重发一次，
            // 连断 5 次这一轮就失败。上游特意把它 surface 给前端，源码注释写得很直白：
            // 「让用户明白发生了什么，而不是盯着一个看似冻住的屏幕」。
            // 我们以前 `return vec![]` 吞掉，等于亲手把客户送回那块冻住的屏幕 —— 于是
            // 「Codex 卡住不动」成了反馈里的常客，而真相只是网络在重试。
            //
            // 走 `notice`：**不进对话流**（它不是对话内容），前端当瞬时状态显示、done 时清掉。
            if msg.contains("Reconnect") {
                return vec![json!({ "kind": "notice", "text": msg })];
            }
            vec![json!({ "kind": "done", "status": "error", "message": msg })]
        }
        _ => vec![],
    }
}

/// 给一个任务发一条消息，跑一轮 codex exec，结构化事件经 `on_event` Channel 流回前端。
#[tauri::command]
pub async fn codex_send(
    task_id: String,
    turn_id: Option<String>,
    prompt: String,
    cwd: Option<String>,
    model: Option<String>,
    system: Option<String>,
    on_event: Channel<Value>,
) -> Result<Value, String> {
    let delivery = super::delivery::TurnDelivery::tracked(on_event, AGENT, &task_id, turn_id.as_deref());
    let slot = super::try_begin_turn(AGENT, &task_id, turn_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        run_turn(slot, task_id, prompt, cwd, model, system, &delivery)?;
        Ok(delivery.receipt())
    })
        .await
        .map_err(|e| format!("codex 任务调度失败: {e}"))?
}

fn run_turn(slot: super::TurnSlotGuard, task_id: String, prompt: String, cwd: Option<String>, model: Option<String>, system: Option<String>, on_event: &super::delivery::TurnDelivery) -> Result<(), String> {
    // 取上一轮 thread_id（有则 resume 续接）。**从盘上取** —— 关掉 U-King 再打开、
    // 甚至重启电脑，这个会话依旧接着上文说。以前记在进程内存里，界面上会话和聊天记录
    // 都还在、只有模型不知道「刚才」是什么，看起来像 AI 变笨了。见 `threads.rs`。
    let epoch = super::threads::reset_epoch(&task_id);
    let resume = super::threads::recall(AGENT, &task_id);

    // 🔴 **续接前先看盘上还有没有这份记录**（补齐到 claude 侧同等待遇；2026-08-18 那次
    // 治的是 claude，codex 同病：thread 记录被清理 / 换机器恢复了 threads.json 后，
    // `exec resume <tid>` 回 `no rollout found`（实测），每一轮都炸在同一条客户看不懂的
    // 英文报错上。事前判一下，最差也只是「这一轮不接上文」—— 而且**会明说**，不闷着。
    // 注：codex 的 resume 不像 claude 那样按目录隔离（本机实测：A 目录建的 thread 换到
    // B 目录照常续上），所以这里只判「在不在」，不判「在哪个目录」。
    // sessions 根目录整个读不了（新机器/权限异常）就别猜，保持原行为 —— 同 claude 的保守分支。
    let (resume, thread_note) = match resume {
        Some(tid) if codex_sessions_root().is_dir() && !codex_thread_on_disk(&tid) => {
            // 记录已不在盘上 = 这个 tid 永远续不回来了，忘掉它（claude 侧不 forget，
            // 因为那边的 sid「换回原目录还能接上」；这边不 forget 的话每一轮都重复报）。
            super::threads::discard_missing(AGENT, &task_id, &tid);
            (
                None,
                Some("上一轮的会话记录找不到了（多半是清理过 Codex 的历史）—— 这一轮从头开始。".to_string()),
            )
        }
        other => (other, None),
    };
    if let Some(n) = &thread_note {
        on_event.send(serde_json::json!({ "kind": "text_done", "text": n }));
    }
    // 静默账本 —— 和 claude 那条路共用一份实现（理由见 `agent/mod.rs::TurnLog`）。
    let mut tlog = TurnLog::start("chat", "codex", &task_id, model.as_deref(), resume.is_some());
    // 用户原话 —— teach（教人在终端敲的那条）只该带这一句。下面 `prompt` 会被前置一大段
    // 运行环境约束/persona，拿它去判 `inlineable` 会永远是 false，客户复制到的命令就没了提示词。
    let user_text = prompt.clone();
    // codex exec 无 system flag：只能把运行环境约束 + 专家 persona 前置到 prompt 里。
    // 只在首轮（无 resume）加：续接轮的上下文里已经有了，每轮重发一遍纯属烧 token。
    let prompt = match &resume {
        Some(_) => prompt,
        None => match system.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(s) => format!("{}\n\n---\n\n{s}\n\n---\n\n{prompt}", super::GUARD_PROMPT),
            None => format!("{}\n\n---\n\n{prompt}", super::GUARD_PROMPT),
        },
    };

    let l = launcher::resolve("codex");
    let mut c = base_command(&l);
    // 注入虾盘云端点 + 设备 Key：让 Codex 大脑免客户单独配置直连同一套计费（同 claude.rs / 委派）。
    let mut reply = super::replies::Reply::start(AGENT, model.as_deref());
    let device_key = crate::device::device_key_offline().ok();
    let delegation_env: Vec<(String, String)> = match device_key.as_deref() {
        Some(key) => crate::providers::delegation_env(key),
        None => Vec::new(),
    };
    let billing = crate::providers::turn_billing_source("codex", &delegation_env, device_key.as_deref());
    for (k, v) in &delegation_env {
        c.env(k, v);
    }
    // argv 先攒 Vec 再一次性交给 Command，「看命令」才能摆出一字不差的真实命令（同 claude.rs）。
    let mut args: Vec<String> = vec!["exec".into()];
    if let Some(tid) = &resume {
        args.push("resume".into());
        args.push(tid.clone());
    }
    args.push("--json".into());
    args.push("--skip-git-repo-check".into());
    if let Some(m) = model.as_deref().filter(|m| !m.trim().is_empty()) {
        args.push("-m".into());
        args.push(m.to_string());
    }
    args.push(prompt.clone());
    c.args(&args);

    // 「看命令」：真实命令 + 终端交互式等价写法。teach 不带 exec/--json（那是无头出 JSONL 用的），
    // 也不带 resume —— codex 交互模式的续接写法各版本不一，宁可教一条一定能跑的，不教半对的。
    {
        let mut teach: Vec<String> = Vec::new();
        if let Some(m) = model.as_deref().filter(|m| !m.trim().is_empty()) {
            teach.push("-m".into());
            teach.push(m.to_string());
        }
        let inlined = cmdline::inlineable(&user_text);
        if inlined {
            teach.push(user_text.clone());
        }
        let mut cmd_ev = cmdline::event(&l.program, &l.full_args(&args), "codex", &teach, inlined);
        if let Some(obj) = cmd_ev.as_object_mut() {
            obj.insert("billing".into(), json!(billing));
        }
        on_event.send(cmd_ev);
    }

    if let Some(d) = cwd.as_deref().filter(|p| std::path::Path::new(p).is_dir()) {
        c.current_dir(d);
    }
    inject_path(&mut c, crate::providers::codex_delegated());
    c.stdout(Stdio::piped()).stderr(Stdio::piped()).stdin(Stdio::null());

    let Some((mut child, stop)) = slot.spawn(&mut c).map_err(|e| {
        tlog.finish("spawn_failed", None);
        format!("启动 codex 失败（是否已安装？）: {e}")
    })? else {
        tlog.finish("interrupted", None);
        on_event.send(serde_json::json!({"kind":"done","status":"interrupted"}));
        return Ok(());
    };
    let pid = child.id();
    tlog.spawned(pid);
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let wd = Watchdog::spawn(stop.clone(), Duration::from_secs(STALL_SECS));

    let err_buf = Arc::new(Mutex::new(String::new()));
    let err_store = err_buf.clone();
    let err_h = stderr.map(|se| {
        std::thread::spawn(move || {
            for line in BufReader::new(se).lines().map_while(Result::ok) {
                if let Ok(mut g) = err_store.lock() {
                    g.push_str(&line);
                    g.push('\n');
                }
            }
        })
    });

    let mut turn = CodexTurn::default();
    let mut text_seen = HashMap::new();
    if let Some(so) = stdout {
        for line in BufReader::new(so).lines().map_while(Result::ok) {
            wd.beat(); // 有一行就算「还活着」——空行/非 JSON 行也算
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            for ev in map_codex_event_tracked(&v, &task_id, &mut text_seen) {
                if !turn.accept(&ev) { continue; }
                reply.observe(&ev);
                tlog.on_event(
                    ev.get("kind").and_then(|k| k.as_str()).unwrap_or(""),
                    ev.get("name").and_then(|n| n.as_str()),
                );
                on_event.send(ev);
            }
        }
    }
    if let Some(h) = err_h {
        let _ = h.join();
    }
    // CLI 可能先关掉 stdout/stderr，稍后才真正退出。等待期间停止和超时仍须有效。
    let status = child.wait();
    wd.finish();
    let cancelled = stop.finish(status.as_ref().is_ok_and(|s| s.success()));
    let status = status.map_err(|e| {
        tlog.finish("wait_failed", None);
        format!("等待 codex 失败: {e}")
    })?;
    let code = status.code();
    let interrupted = cancelled || (!status.success() && code.is_none());

    let err_text = err_buf.lock().map(|g| g.trim().to_string()).unwrap_or_default();
    // 卡死判定排在 interrupted 前面：看门狗靠杀进程收场，进程状态跟「人按了停止」一模一样，
    // 顺序摆错就会把「它挂了」报成「你停了它」（同 claude.rs）。
    let mut done = turn.settle(wd.stalled(), interrupted, code, &err_text);
    if done["status"] == "ok" && turn.completed {
        if let Some(id) = turn.thread.as_deref() {
            super::threads::remember_with_model_at_epoch(AGENT, &task_id, id, None, Some(epoch));
        }
    }
    reply.finish(&done, turn.completed);
    if let Some(obj) = done.as_object_mut() {
        obj.insert("billing".into(), json!(billing));
    }
    // 定性读同一个 done 事件，不另起一套判断（同 claude.rs）。
    tlog.finish_done(&done, code);
    on_event.send(done);
    Ok(())
}

/// CLI 的 turn.failed 先于进程结束。只在进程收尾时发送一次 done，
/// 失败、超时或清空后的迟到事件不能覆盖上一次能续上的 thread。
#[derive(Default)]
struct CodexTurn {
    thread: Option<String>,
    error: Option<String>,
    completed: bool,
}

impl CodexTurn {
    fn accept(&mut self, event: &Value) -> bool {
        match event["kind"].as_str() {
            Some("session") => self.thread = event["session_id"].as_str().map(String::from),
            // 只有 turn.completed 映射到 usage。
            Some("usage") => self.completed = true,
            Some("done") => {
                self.error = Some(event["message"].as_str().unwrap_or_default().to_string());
                return false;
            }
            _ => {}
        }
        true
    }

    fn settle(&self, stalled: bool, stopped: bool, code: Option<i32>, stderr: &str) -> Value {
        if stalled {
            json!({ "kind": "done", "status": "timeout", "stall_secs": STALL_SECS })
        } else if stopped {
            json!({ "kind": "done", "status": "interrupted" })
        } else if code == Some(0) && self.error.is_none() && self.completed {
            json!({ "kind": "done", "status": "ok" })
        } else {
            let msg = self.error.as_deref().filter(|s| !s.trim().is_empty()).unwrap_or(stderr);
            json!({ "kind": "done", "status": "error", "code": code, "message": msg })
        }
    }
}

/// 中断某任务正在跑的 codex。**杀整棵树**（理由见 `claude.rs::claude_interrupt`：
/// 只 kill 自己会把它派生的 shell/node 留成孤儿，界面停了机器没停 = 骗人）。
#[tauri::command]
pub fn codex_interrupt(task_id: String, turn_id: Option<String>) -> Result<(), String> {
    super::interrupt_turn(AGENT, &task_id, turn_id)
}

/// 重置某任务的 codex 多轮上下文（忘掉 thread_id，下轮从头开始）。
/// 落盘那份也得清 —— 只清内存的话，重启后「新对话」会自己撤销。
#[tauri::command]
pub fn codex_reset(task_id: String) -> Result<(), String> {
    super::threads::forget(AGENT, &task_id);
    super::turn_store::clear(AGENT, &task_id);
    super::turn_journal::clear(AGENT, &task_id);
    Ok(())
}

#[cfg(test)]
mod resume_guard_tests {
    use super::super::try_begin_turn;
    use super::*;
    use std::fs;

    /// 合成一份「某天某目录下有这个 thread 的 rollout」的沙箱，
    /// 断言能被 [`codex_thread_on_disk`] 找到 —— 这条一旦漂了，
    /// 「记录还在却误判成丢了」会造成每一轮都放弃续接。
    /// 沙箱锁/还原/清理走全进程唯一入口（见 lib.rs::testsandbox）。
    #[test]
    fn finds_rollout_by_filename_in_sandbox() {
        crate::testsandbox::with_sandbox("codex-resume-hit", &[], |root| {
            let tid = "019d380c-b51f-7570-9251-9ae779bd9ab3";
            let day = root.join(".codex/sessions/2026/03/29");
            fs::create_dir_all(&day).unwrap();
            fs::write(day.join(format!("rollout-2026-03-29T13-24-10-{tid}.jsonl")), "{}\n").unwrap();
            assert!(codex_thread_on_disk(tid));
            // 没有的 id 不能撞上有的：文件名必须**整段**对上，不是子串包含
            assert!(!codex_thread_on_disk("ffffffff-ffff-ffff-ffff-ffffffffffff"));
        });
    }

    /// 空机器（没有 ~/.codex/sessions）：判「不在盘上」，不崩、不猜。
    #[test]
    fn missing_sessions_root_reports_absent() {
        crate::testsandbox::with_sandbox("codex-resume-miss", &[], |_root| {
            assert!(!codex_thread_on_disk("0199d674-3f13-73b2-8819-e7a0ae623aa0"));
        });
    }

    /// TurnSlot 语义：同任务第二个进入者被拒；持有人掉落后槽位释放（可再进）；
    /// 不同 agent 同 task_id 互不干扰。**并发闸是进程级真值** —— 锁泄漏 = 任务永久发不出消息，
    /// 所以释放路径必须有测试盯着。
    #[test]
    fn turn_slot_blocks_then_releases() {
        let g1 = try_begin_turn("codex", "slot-task-a", None).expect("首轮应拿到槽位");
        assert!(
            try_begin_turn("codex", "slot-task-a", None).is_err(),
            "同任务第二重入必须被拒"
        );
        // 另一个大脑、另一个任务：不受牵连
        assert!(try_begin_turn("claude", "slot-task-a", None).is_ok());
        assert!(try_begin_turn("codex", "slot-task-b", None).is_ok());
        drop(g1);
        assert!(
            try_begin_turn("codex", "slot-task-a", None).is_ok(),
            "持有人掉落后必须释放"
        );
    }

    #[test]
    fn event_mapping_matrix_covers_text_tools_usage_and_safe_ignores() {
        let cases = [
            (serde_json::json!({"type":"item.completed","item":{"type":"agent_message","text":"done"}}), "text_done", Some("done")),
            (serde_json::json!({"type":"item.updated","item":{"type":"agent_message","text":"part"}}), "text", Some("part")),
            (serde_json::json!({"type":"item.started","item":{"type":"file_change","id":"edit-1"}}), "tool_start", None),
            (serde_json::json!({"type":"item.completed","item":{"type":"file_change","id":"edit-1","path":"src/main.rs"}}), "tool_end", Some("src/main.rs")),
        ];
        for (input, kind, payload) in cases {
            let evs = map_codex_event(&input, "t");
            assert_eq!(evs.len(), 1, "{input}");
            assert_eq!(evs[0]["kind"], kind, "{input}");
            // sol 建议：不只守事件分类，载荷字段也钉住（text 原文 / Edit 的 output=path）
            if let Some(p) = payload {
                assert_eq!(evs[0][if kind == "text_done" || kind == "text" { "text" } else { "output" }], p, "{input}");
            }
            if kind == "tool_start" || kind == "tool_end" {
                assert_eq!(evs[0]["name"], "Edit", "{input}");
            }
        }
        assert_eq!(map_codex_event(&serde_json::json!({"type":"item.completed","item":{"type":"agent_message","text":""}}), "t").len(), 0);
        for input in [
            serde_json::json!({"type":"unknown"}),
            serde_json::json!({"type":"item.completed","item":null}),
            serde_json::json!({"type":"item.completed","item":{"type":"reasoning"}}),
            serde_json::json!({"type":"item.completed","item":{"type":"todo_list"}}),
        ] {
            assert!(map_codex_event(&input, "t").is_empty(), "{input}");
        }
        let thinking = map_codex_event(&serde_json::json!({
            "type":"item.updated","item":{"type":"reasoning","text":"先核对"}
        }), "t");
        assert_eq!(thinking[0]["kind"], "thinking");
        assert_eq!(thinking[0]["text"], "先核对");
        let thinking_done = map_codex_event(&serde_json::json!({
            "type":"item.completed","item":{"type":"reasoning","summary":["先核对","再动手"]}
        }), "t");
        assert_eq!(thinking_done[0]["kind"], "thinking_done");
        assert_eq!(thinking_done[0]["text"], "先核对\n再动手");

        let started = serde_json::json!({"type":"item.started","item":{"type":"command_execution","id":"cmd-1","command":"git status --short"}});
        let evs = map_codex_event(&started, "t");
        assert_eq!(evs.len(), 2);
        assert_eq!(evs[0]["kind"], "tool_start");
        assert_eq!(evs[1]["kind"], "tool_input");
        assert_eq!(evs[1]["input"]["command"], "git status --short");

        for (input, output, is_error) in [
            (serde_json::json!({"type":"item.completed","item":{"type":"command_execution","id":"cmd-2","output":"fallback","aggregated_output":"preferred","exit_code":1}}), "preferred", true),
            (serde_json::json!({"type":"item.completed","item":{"type":"command_execution","id":"cmd-3","output":"ok","exit_code":0}}), "ok", false),
            (serde_json::json!({"type":"item.completed","item":{"type":"command_execution","id":"cmd-4"}}), "", false),
        ] {
            let evs = map_codex_event(&input, "t");
            assert_eq!(evs.len(), 1);
            assert_eq!(evs[0]["output"], output);
            assert_eq!(evs[0]["is_error"].as_bool(), Some(is_error));
        }

        let usage = map_codex_event(&serde_json::json!({"type":"turn.completed","usage":{"input_tokens":11,"output_tokens":7,"cached_input_tokens":5}}), "t");
        assert_eq!(usage[0]["input_tokens"], 11);
        assert_eq!(usage[0]["output_tokens"], 7);
        assert_eq!(usage[0]["cache_read_tokens"], 5);
        let absent_usage = map_codex_event(&serde_json::json!({"type":"turn.completed"}), "t");
        assert_eq!(absent_usage[0], serde_json::json!({"kind":"usage","input_tokens":0,"output_tokens":0,"cache_read_tokens":0}));

        let failed = map_codex_event(&serde_json::json!({"type":"turn.failed","error":{"message":"no quota"}}), "t");
        assert_eq!(failed[0]["status"], "error");
        assert_eq!(failed[0]["message"], "no quota");
        let failed_fallback = map_codex_event(&serde_json::json!({"type":"turn.failed"}), "t");
        assert_eq!(failed_fallback[0]["message"], "Codex 回合失败");
    }

    #[test]
    fn reconnect_error_is_a_notice_not_a_silent_or_fatal_event() {
        let reconnect = map_codex_event(&serde_json::json!({"type":"error","message":"Reconnecting... 2/5"}), "t");
        assert_eq!(reconnect.len(), 1);
        assert_eq!(reconnect[0]["kind"], "notice");
        for message in ["401 unauthorized", "Connection reset"] {
            let evs = map_codex_event(&serde_json::json!({"type":"error","message":message}), "t");
            assert_eq!(evs.len(), 1);
            assert_eq!(evs[0]["kind"], "done");
            assert_eq!(evs[0]["status"], "error");
            // sol 建议：普通错误原文透传（类别对但文案丢了，客户看到的报错就空了）
            assert_eq!(evs[0]["message"], message);
        }
    }

    #[test]
    fn thread_started_defers_persistence_until_success() {
        struct ResetReadonly;
        impl Drop for ResetReadonly {
            fn drop(&mut self) {
                super::super::threads::set_readonly(false);
            }
        }

        let sb = crate::testsandbox::enter_raw("codex-thread-start-persist");
        std::env::set_var("USERPROFILE", sb.root());
        std::env::set_var("HOME", sb.root());
        let _reset = ResetReadonly;
        super::super::threads::set_readonly(false);
        let tid = "019d380c-t5-thread-start";
        let task = "test-codex-thread-start-t5";
        let evs = map_codex_event(&serde_json::json!({"type":"thread.started","thread_id":tid}), task);
        assert_eq!(evs.len(), 1);
        assert_eq!(evs[0]["kind"], "session");
        assert_eq!(evs[0]["session_id"], tid);
        let mut turn = CodexTurn::default();
        assert!(turn.accept(&evs[0]));
        assert_eq!(turn.thread.as_deref(), Some(tid));
        assert!(super::super::threads::recall("codex", task).is_none());
        assert_eq!(turn.settle(false, false, Some(0), "")["status"], "error");
        let fatal = map_codex_event(&json!({"type":"turn.failed","error":{"message":"demo failed"}}), task);
        assert!(!turn.accept(&fatal[0]));
        assert_eq!(turn.settle(false, false, Some(0), "")["message"], "demo failed");
        assert_eq!(turn.settle(true, true, None, "")["status"], "timeout");
        assert_eq!(turn.settle(false, true, None, "")["status"], "interrupted");
        let mut ok = CodexTurn::default();
        assert!(ok.accept(&map_codex_event(&json!({"type":"turn.completed"}), task)[0]));
        assert_eq!(ok.settle(false, false, Some(0), "")["status"], "ok");

        assert!(map_codex_event(&serde_json::json!({"type":"thread.started"}), "test-codex-thread-start-missing").is_empty());
        assert_eq!(super::super::threads::recall("codex", "test-codex-thread-start-missing"), None);
    }

    /// 金样回放：录下的 codex exec --json 信封（demo 占位）→ 统一事件逐条比对。
    #[test]
    fn golden_codex_exec_envelope_replays_to_expected_events() {
        let raw = include_str!("fixtures/codex_exec.jsonl");
        let mut events = Vec::new();
        let mut seen = HashMap::new();
        for line in raw.lines().map(str::trim).filter(|l| !l.is_empty()) {
            let v: Value = serde_json::from_str(line).expect("fixture line is JSON");
            events.extend(map_codex_event_tracked(&v, "demo-codex", &mut seen));
        }
        let expected: Value =
            serde_json::from_str(include_str!("fixtures/codex_exec.expected.json")).unwrap();
        assert_eq!(Value::Array(events), expected);
    }

    #[test]
    fn cumulative_reasoning_and_message_updates_emit_only_new_suffix() {
        let mut seen = HashMap::new();
        let map = |v: Value, seen: &mut HashMap<String, String>| map_codex_event_tracked(&v, "t", seen);
        let a = map(json!({"type":"item.started","item":{"id":"r1","type":"reasoning","text":"先"}}), &mut seen);
        let b = map(json!({"type":"item.updated","item":{"id":"r1","type":"reasoning","text":"先看"}}), &mut seen);
        let dup = map(json!({"type":"item.updated","item":{"id":"r1","type":"reasoning","text":"先看"}}), &mut seen);
        let done = map(json!({"type":"item.completed","item":{"id":"r1","type":"reasoning","text":"先看文件"}}), &mut seen);
        let joined: String = [a, b].concat().iter().map(|e| e["text"].as_str().unwrap().to_string()).collect();
        assert_eq!(joined, "先看");
        assert!(dup.is_empty(), "重复的累计快照不再重复发出");
        assert_eq!(done[0]["kind"], "thinking_done");
        assert_eq!(done[0]["text"], "先看文件");

        let m1 = map(json!({"type":"item.updated","item":{"id":"m1","type":"agent_message","text":"好的"}}), &mut seen);
        let m2 = map(json!({"type":"item.updated","item":{"id":"m1","type":"agent_message","text":"好的，已改"}}), &mut seen);
        assert_eq!(m1[0]["text"], "好的");
        assert_eq!(m2[0]["text"], "，已改");
        // 非前缀改写：用 *_done 落定，不把整段重复拼在后面
        let m3 = map(json!({"type":"item.updated","item":{"id":"m1","type":"agent_message","text":"换一句"}}), &mut seen);
        assert_eq!(m3[0]["kind"], "text_done");
        assert_eq!(m3[0]["text"], "换一句");
    }

    #[test]
    fn codex_thread_on_disk_rejects_near_misses_and_shallow_layouts() {
        crate::testsandbox::with_sandbox("codex-resume-near-miss", &[], |root| {
            let tid = "019d380c-negative-thread";
            let day = root.join(".codex/sessions/2026/03/29");
            fs::create_dir_all(&day).unwrap();
            for name in [format!("{tid}.json"), format!("{tid}.jsonl.bak"), format!("{tid}x.jsonl")] {
                fs::write(day.join(name), "{}\n").unwrap();
            }
            let shallow = root.join(".codex/sessions/2027/04");
            fs::create_dir_all(&shallow).unwrap();
            fs::write(shallow.join(format!("{tid}.jsonl")), "{}\n").unwrap();
            assert!(!codex_thread_on_disk(tid));
        });
    }
}
