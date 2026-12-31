//! Claude stream-json 事件解析 —— 精读 OpenCovibe claude_protocol.rs 提炼的最小规格。
//!
//! 输入：claude `--output-format stream-json` 逐行吐的原始 JSON Value。
//! 输出：统一事件 `{kind, ...}`，前端 ChatPanel 渲染成卡片。
//!
//! ## 为什么有状态（不能无状态逐行 map）
//! - 工具调用的参数（input）是 `input_json_delta` 分片到达的，要按 tool_use_id 累积拼接。
//! - tool_result 只带 tool_use_id 不带工具名，要查 `id->name` 映射还原。
//! - 多轮会话里 system/init 会重复出现，只首个发「会话开始」。
//!
//! ## 输出事件 kind
//! - session：会话 init（session_id / model / cwd / tools）
//! - text：流式文本片段（delta）
//! - thinking：流式思考片段（delta，扩展思考块；只展示、不计入正文）
//! - thinking_done：完整思考块（assistant 的 thinking content block）
//! - tool_start：工具开始（id / name）
//! - tool_input：工具参数就绪（id / name / input；含 Edit/Write 时前端渲染内联 diff）
//! - tool_end：工具结果（id / name / output / is_error）
//! - usage：turn 结束用量（input/output/cache tokens / cost / duration）

use std::collections::HashMap;
use serde_json::{json, Value};

pub struct ProtocolState {
    /// tool_use_id -> 工具名（tool_result 还原名字用）
    emitted_tool_ids: HashMap<String, String>,
    /// tool_use_id -> 累积的 input partial_json
    input_json_accum: HashMap<String, String>,
    /// 最近启动的 tool_use_id（HashMap 无序，记最近的）
    last_tool_use_id: Option<String>,
    /// 已收 result（防重复收尾）
    got_result_event: bool,
    pub(super) failed: bool,
    /// 本轮是 --resume 续接（首个 init 不算「新会话」）
    is_resume: bool,
    /// 已见首个 system/init
    seen_first_init: bool,
    /// 🔴 CLI **打在 stdout 上**的失败正文（`type:"result"` + `is_error:true` 的 `result` 字段）。
    ///
    /// 收尾事件的 `message` 原来只取 stderr，而 claude 的上游报错（403/余额/限流）全在
    /// stdout 的 stream-json 里 —— stderr 是空的。于是界面拿到的只有「claude 退出码 1」，
    /// 分类器一条规则都匹配不上，落到「我没认出这是哪种问题，多半是没装好/驱动没配对」，
    /// 把余额不足的客户支去重配驱动。**原因就明写在同一个屏幕上**（正文已经渲染出来了），
    /// 只是从没喂给自己的分类器。客户 2026-08-18 报的「老用户不能用了」就是这条。
    result_error: Option<String>,
}

impl ProtocolState {
    pub fn new(is_resume: bool) -> Self {
        Self {
            emitted_tool_ids: HashMap::new(),
            input_json_accum: HashMap::new(),
            last_tool_use_id: None,
            got_result_event: false,
            failed: false,
            is_resume,
            seen_first_init: false,
            result_error: None,
        }
    }

    /// CLI 在 stdout 上报的失败正文。收尾时 stderr 为空就用它 —— 见 `result_error` 的注释。
    pub fn result_error(&self) -> Option<&str> {
        self.result_error.as_deref()
    }

    pub(super) fn completed(&self) -> bool {
        self.got_result_event && !self.failed
    }

    /// 把一行原始 JSON 映射成 0..n 个统一事件。
    pub fn map_event(&mut self, v: &Value) -> Vec<Value> {
        // stream_event 是嵌套 wrapper，解包一层
        if v.get("type").and_then(|t| t.as_str()) == Some("stream_event") {
            if let Some(inner) = v.get("event") {
                return self.map_event(inner);
            }
            return vec![];
        }

        match v.get("type").and_then(|t| t.as_str()) {
            Some("system") => self.on_system(v),
            Some("content_block_start") => self.on_block_start(v),
            Some("content_block_delta") => self.on_block_delta(v),
            Some("assistant") => self.on_assistant(v),
            Some("user") => self.on_user(v),
            Some("result") => self.on_result(v),
            _ => vec![],
        }
    }

    fn on_system(&mut self, v: &Value) -> Vec<Value> {
        let subtype = v.get("subtype").and_then(|s| s.as_str()).unwrap_or("");
        // 🔴 上游重试（`api_retry`）以前被这里整条丢掉 —— 而它是**唯一**能解释
        // 「界面一动不动好几分钟」的事件：claude 在内部退避重试，stdout 除了这一行
        // 什么都不吐。丢掉它的后果全都落在客户身上：
        //   1. 界面从第一分钟到第 N 分钟没有任何反馈，客户以为软件死了 —— 2026-11-02
        //      客户实拍「咋老跳出这个 多开了几个窗口」，干等期间他去点了一堆窗口；
        //   2. 这一行仍然会给看门狗打卡（见 `claude.rs` 的 `wd.beat()`），
        //      于是「5 分钟静默即挂」的保护被重试日志骗过去，一直等到上游自己放弃
        //      （实测 `max_retries:10`，15 分钟仍无 result 事件）。
        // 现在把它翻成 `notice`：前端 ChatPanel 早有这种瞬时提示（不进消息流、轮末自动清），
        // 客户至少能看到「它在重试，不是我卡了」。
        if subtype == "api_retry" {
            // 🔴 只报「在重试」，**不报第几次**（2026-11-02 会审）：`3/10` 是我们的内部计数，
            // 小白看到只会多一个「为什么是 10？谁定的？」的疑问 —— 一句他不知道怎么处理的信息
            // 就是负担。真要排查，`chat.log` 里有全量原文和 attempt 计数。
            return vec![json!({ "kind": "notice", "text": "上游没接住，正在自动重试…" })];
        }
        if subtype == "status" && v["status"] == "compacting" {
            return vec![json!({"kind":"notice","compact":"begin"})];
        }
        if subtype == "compact_boundary" {
            return vec![json!({"kind":"notice","compact":"end"})];
        }
        if subtype != "init" {
            return vec![];
        }
        let first = !self.seen_first_init;
        self.seen_first_init = true;
        // 续接轮的首个 init 不当「新会话开始」，但 session_id 仍要透传给上层记忆
        let mut ev = json!({
            "kind": "session",
            "session_id": v.get("session_id").and_then(|s| s.as_str()).unwrap_or(""),
            "model": v.get("model").and_then(|s| s.as_str()).unwrap_or(""),
            "cwd": v.get("cwd").and_then(|s| s.as_str()).unwrap_or(""),
            "fresh": first && !self.is_resume,
        });
        if let Some(tools) = v.get("tools") {
            ev["tools"] = tools.clone();
        }
        vec![ev]
    }

    fn on_block_start(&mut self, v: &Value) -> Vec<Value> {
        let block = v.get("content_block");
        if block.and_then(|b| b.get("type")).and_then(|t| t.as_str()) != Some("tool_use") {
            return vec![];
        }
        let id = block
            .and_then(|b| b.get("id"))
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_string();
        let name = block
            .and_then(|b| b.get("name"))
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_string();
        if !id.is_empty() {
            self.emitted_tool_ids.insert(id.clone(), name.clone());
            self.input_json_accum.insert(id.clone(), String::new());
            self.last_tool_use_id = Some(id.clone());
        }
        vec![json!({ "kind": "tool_start", "id": id, "name": name })]
    }

    fn on_block_delta(&mut self, v: &Value) -> Vec<Value> {
        let delta = v.get("delta");
        match delta.and_then(|d| d.get("type")).and_then(|t| t.as_str()) {
            Some("text_delta") => {
                let text = delta
                    .and_then(|d| d.get("text"))
                    .and_then(|s| s.as_str())
                    .unwrap_or("");
                if text.is_empty() {
                    vec![]
                } else {
                    vec![json!({ "kind": "text", "text": text })]
                }
            }
            // 扩展思考块：字段名是 thinking（不是 text）。只发流式片段，
            // 完整块由 assistant 事件里的 thinking content block 发 thinking_done 收口。
            Some("thinking_delta") => {
                let text = delta
                    .and_then(|d| d.get("thinking"))
                    .and_then(|s| s.as_str())
                    .unwrap_or("");
                if text.is_empty() {
                    vec![]
                } else {
                    vec![json!({ "kind": "thinking", "text": text })]
                }
            }
            Some("input_json_delta") => {
                // 累积工具参数分片到最近的 tool_use_id
                if let Some(id) = self.last_tool_use_id.clone() {
                    let frag = delta
                        .and_then(|d| d.get("partial_json"))
                        .and_then(|s| s.as_str())
                        .unwrap_or("");
                    if let Some(buf) = self.input_json_accum.get_mut(&id) {
                        buf.push_str(frag);
                    }
                }
                vec![]
            }
            _ => vec![],
        }
    }

    fn on_assistant(&mut self, v: &Value) -> Vec<Value> {
        let content = v
            .get("message")
            .and_then(|m| m.get("content"))
            .and_then(|c| c.as_array());
        let Some(blocks) = content else {
            return vec![];
        };
        let mut out = Vec::new();
        for b in blocks {
            match b.get("type").and_then(|t| t.as_str()) {
                Some("text") => {
                    let text = b.get("text").and_then(|s| s.as_str()).unwrap_or("");
                    if !text.is_empty() {
                        out.push(json!({ "kind": "text_done", "text": text }));
                    }
                }
                Some("thinking") => {
                    let text = b.get("thinking").and_then(|s| s.as_str()).unwrap_or("");
                    if !text.is_empty() {
                        out.push(json!({ "kind": "thinking_done", "text": text }));
                    }
                }
                Some("tool_use") => {
                    // 完整工具块：参数就绪 → 发 tool_input（前端据此渲染卡片/内联 diff）
                    let id = b.get("id").and_then(|s| s.as_str()).unwrap_or("").to_string();
                    let name = b.get("name").and_then(|s| s.as_str()).unwrap_or("").to_string();
                    if !id.is_empty() {
                        self.emitted_tool_ids.insert(id.clone(), name.clone());
                    }
                    let input = b.get("input").cloned().unwrap_or(Value::Null);
                    out.push(json!({
                        "kind": "tool_input",
                        "id": id, "name": name, "input": input,
                    }));
                }
                _ => {}
            }
        }
        out
    }

    fn on_user(&mut self, v: &Value) -> Vec<Value> {
        let content = v
            .get("message")
            .and_then(|m| m.get("content"))
            .and_then(|c| c.as_array());
        let Some(blocks) = content else {
            return vec![];
        };
        let mut out = Vec::new();
        for b in blocks {
            if b.get("type").and_then(|t| t.as_str()) != Some("tool_result") {
                continue;
            }
            let id = b
                .get("tool_use_id")
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .to_string();
            let name = self
                .emitted_tool_ids
                .get(&id)
                .cloned()
                .unwrap_or_default();
            // content 可能是字符串或数组（多模态），取字符串部分
            let output = match b.get("content") {
                Some(Value::String(s)) => s.clone(),
                Some(Value::Array(arr)) => arr
                    .iter()
                    .filter_map(|x| x.get("text").and_then(|t| t.as_str()))
                    .collect::<Vec<_>>()
                    .join("\n"),
                _ => String::new(),
            };
            let is_error = b.get("is_error").and_then(|x| x.as_bool()).unwrap_or(false);
            out.push(json!({
                "kind": "tool_end",
                "id": id, "name": name,
                "output": output, "is_error": is_error,
            }));
        }
        out
    }

    fn on_result(&mut self, v: &Value) -> Vec<Value> {
        // Older CLI builds omit one of the two fields. An unknown or contradictory
        // outcome must never turn into success just because the process exited 0.
        let success = match (v.get("subtype"), v.get("is_error")) {
            (Some(s), flag) if s == "success" => flag.is_none_or(|f| f == false),
            (None, Some(flag)) => flag == false,
            _ => false,
        };
        if self.got_result_event {
            self.failed |= !success;
            return vec![];
        }
        self.got_result_event = true;
        if !success {
            self.failed = true;
            if v["is_error"] != true && !v["subtype"].as_str().is_some_and(|s| s.contains("error")) {
                self.result_error = Some("无法确认本轮结束状态，请先核对已有内容。".into());
            } else {
                let text = v
                    .get("result")
                    .and_then(|x| x.as_str())
                    .or_else(|| v.get("error").and_then(|x| x.as_str()))
                    .unwrap_or("")
                    .trim();
                if !text.is_empty() {
                    self.result_error = Some(text.to_string());
                }
            }
        }
        let usage = v.get("usage");
        let get = |k: &str| -> i64 {
            usage
                .and_then(|u| u.get(k))
                .and_then(|x| x.as_i64())
                .unwrap_or(0)
        };
        vec![json!({
            "kind": "usage",
            "input_tokens": get("input_tokens"),
            "output_tokens": get("output_tokens"),
            "cache_read_tokens": get("cache_read_input_tokens"),
            "cache_creation_tokens": get("cache_creation_input_tokens"),
            // 真实字段名是 total_cost_usd（兼容 cost_usd 兜底）
            "cost_usd": v.get("total_cost_usd")
                .or_else(|| v.get("cost_usd"))
                .and_then(|x| x.as_f64()).unwrap_or(0.0),
            "duration_ms": v.get("duration_ms").and_then(|x| x.as_i64()).unwrap_or(0),
            "subtype": v.get("subtype").and_then(|s| s.as_str()).unwrap_or(""),
        })]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compaction_notices_do_not_complete_a_turn() {
        let mut stream = ProtocolState::new(true);
        let start = stream.map_event(&serde_json::json!({"type":"system","subtype":"status","status":"compacting"}));
        assert_eq!(start[0]["compact"], "begin");
        assert!(!stream.completed());
        let end = stream.map_event(&serde_json::json!({"type":"system","subtype":"compact_boundary"}));
        assert_eq!(end[0]["compact"], "end");
        assert!(!stream.completed());
    }

    #[test]
    fn parses_init_text_tool_result() {
        let mut st = ProtocolState::new(false);
        // init
        let init = serde_json::json!({
            "type":"system","subtype":"init","session_id":"ses-1","model":"claude","cwd":"/tmp"
        });
        let evs = st.map_event(&init);
        assert_eq!(evs[0]["kind"], "session");
        assert_eq!(evs[0]["session_id"], "ses-1");
        assert_eq!(evs[0]["fresh"], true);

        // tool start + result name 还原
        let ts = serde_json::json!({
            "type":"content_block_start",
            "content_block":{"type":"tool_use","id":"t1","name":"Bash"}
        });
        let evs = st.map_event(&ts);
        assert_eq!(evs[0]["kind"], "tool_start");
        assert_eq!(evs[0]["name"], "Bash");

        let ur = serde_json::json!({
            "type":"user",
            "message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"ok","is_error":false}]}
        });
        let evs = st.map_event(&ur);
        assert_eq!(evs[0]["kind"], "tool_end");
        assert_eq!(evs[0]["name"], "Bash"); // 从 id 还原
        assert_eq!(evs[0]["output"], "ok");
    }

    #[test]
    fn text_delta_and_result() {
        let mut st = ProtocolState::new(false);
        let d = serde_json::json!({
            "type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}
        });
        assert_eq!(st.map_event(&d)[0]["kind"], "text");

        let r = serde_json::json!({
            "type":"result","subtype":"success",
            "usage":{"input_tokens":10,"output_tokens":5},"cost_usd":0.001,"duration_ms":200
        });
        let evs = st.map_event(&r);
        assert_eq!(evs[0]["kind"], "usage");
        assert_eq!(evs[0]["input_tokens"], 10);
        // 重复 result 不再发
        assert!(st.map_event(&r).is_empty());
    }

    #[test]
    fn missing_or_conflicting_results_do_not_confirm_completion() {
        for event in [json!({"type":"result"}), json!({"type":"result","subtype":"unknown","is_error":false}),
            json!({"type":"result","subtype":"success","is_error":true})] {
            for prior in [true, false] {
                let mut state = ProtocolState::new(false);
                if prior { state.map_event(&json!({"type":"result","subtype":"success"})); }
                state.map_event(&event);
                assert!(!state.completed());
            }
        }
    }

    #[test]
    fn thinking_deltas_and_full_block() {
        let mut st = ProtocolState::new(false);
        // 非 thinking 的 content_block_start（如 thinking/text）不产事件
        let bs = serde_json::json!({
            "type":"content_block_start","content_block":{"type":"thinking","thinking":""}
        });
        assert!(st.map_event(&bs).is_empty());
        let d = serde_json::json!({
            "type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"先看文件"}
        });
        let evs = st.map_event(&d);
        assert_eq!(evs[0]["kind"], "thinking");
        assert_eq!(evs[0]["text"], "先看文件");
        // 空 thinking_delta 与 signature_delta 不产事件
        let sig = serde_json::json!({
            "type":"content_block_delta","delta":{"type":"signature_delta","signature":"x"}
        });
        assert!(st.map_event(&sig).is_empty());
        let empty = serde_json::json!({
            "type":"content_block_delta","delta":{"type":"thinking_delta","thinking":""}
        });
        assert!(st.map_event(&empty).is_empty());
        // assistant 整块：text 与 thinking 各发各的，互不吞
        let a = serde_json::json!({
            "type":"assistant",
            "message":{"content":[
                {"type":"thinking","thinking":"先看文件再改","signature":"x"},
                {"type":"text","text":"好了"}
            ]}
        });
        let evs = st.map_event(&a);
        assert_eq!(evs.len(), 2);
        assert_eq!(evs[0]["kind"], "thinking_done");
        assert_eq!(evs[0]["text"], "先看文件再改");
        assert_eq!(evs[1]["kind"], "text_done");
        assert_eq!(evs[1]["text"], "好了");
        // 无正文的 thinking 块不发空事件
        let a2 = serde_json::json!({
            "type":"assistant","message":{"content":[{"type":"thinking","thinking":""}]}
        });
        assert!(st.map_event(&a2).is_empty());
    }

    #[test]
    fn unwraps_stream_event() {
        let mut st = ProtocolState::new(false);
        let wrapped = serde_json::json!({
            "type":"stream_event",
            "event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"x"}}
        });
        assert_eq!(st.map_event(&wrapped)[0]["kind"], "text");
    }

    /// 金样回放：录下的真实形状 stdout 信封（demo 占位）→ 统一事件序列逐条比对。
    /// 上游 CLI 改字段/顺序时这里先红，不用等客户现场才炸。
    #[test]
    fn golden_claude_stream_envelope_replays_to_expected_events() {
        let mut st = ProtocolState::new(false);
        let raw = include_str!("fixtures/claude_stream.jsonl");
        let mut events = Vec::new();
        for line in raw.lines().map(str::trim).filter(|l| !l.is_empty()) {
            let v: Value = serde_json::from_str(line).expect("fixture line is JSON");
            events.extend(st.map_event(&v));
        }
        let expected: Value =
            serde_json::from_str(include_str!("fixtures/claude_stream.expected.json")).unwrap();
        assert_eq!(Value::Array(events), expected);
        assert!(st.completed());
    }
}
