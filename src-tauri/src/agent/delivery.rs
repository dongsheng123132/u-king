//! The command result is a second delivery path for the terminal event.
//! Count earlier events so a missing reply cannot look like a successful turn.
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use tauri::ipc::Channel;

pub(super) struct TurnDelivery {
    channel: Channel<Value>,
    events: Cell<usize>,
    failed: Cell<bool>,
    done: RefCell<Option<Value>>,
    final_text: RefCell<Option<String>>,
    key: Option<super::turn_store::Key>,
    /// (engine, task, turn)：把每条事件追加进任务级 JSONL 日志并回填 seq。
    journal: Option<(String, String, Option<String>)>,
    /// 开轮时该会话的「显式清空」计数；中途被清空后，在途轮次不再写任务日志。
    epoch: Option<u64>,
}

impl TurnDelivery {
    pub(super) fn new(channel: Channel<Value>) -> Self {
        Self {
            channel,
            events: Cell::new(0),
            failed: Cell::new(false),
            done: RefCell::new(None),
            final_text: RefCell::new(None),
            key: None,
            journal: None,
            epoch: None,
        }
    }

    pub(super) fn tracked(channel: Channel<Value>, engine: &str, task: &str, turn: Option<&str>) -> Self {
        let mut delivery = Self::new(channel);
        delivery.key = turn.and_then(|id| super::turn_store::Key::new(engine, task, id));
        delivery.journal = Some((engine.to_string(), task.to_string(), turn.map(str::to_string)));
        delivery.epoch = Some(super::threads::reset_epoch(task));
        delivery
    }

    pub(super) fn send(&self, event: Value) {
        if self.done.borrow().is_some() {
            return;
        }
        // 事件先落任务日志（带单调 seq、工具大输出按字节预算截断），再转发给前端。
        let event = match &self.journal {
            Some((engine, task, turn))
                if self
                    .epoch
                    .map_or(true, |e| super::threads::reset_epoch(task) == e) =>
            {
                super::turn_journal::record(engine, task, turn.as_deref(), event)
            }
            _ => event,
        };
        if event["kind"] == "done" {
            // 先提交本机回执，再让界面收到 done。即使窗口此时关闭也能核对同一轮。
            if let Some(key) = &self.key {
                key.persist(self.events.get(), &event, self.final_text.borrow().as_deref());
            }
            self.done.replace(Some(event.clone()));
        } else {
            self.events.set(self.events.get() + 1);
        }
        if self.channel.send(event).is_err() && !self.failed.replace(true) {
            // Never log the event payload, session id or IPC error string.
            crate::ulog::write("chat", "turn channel delivery failed");
        }
    }

    // Only the CLI's explicit success result can backfill the final text. Never log or report it.
    pub(super) fn capture_result(&self, v: &Value) {
        if v["type"] == "result" && v["subtype"] == "success" && v["is_error"] == false {
            if let Some(s) = v["result"].as_str().filter(|s| s.len() <= 512 * 1024 && !s.trim().is_empty()) {
                self.final_text.replace(Some(s.to_owned()));
            }
        }
    }

    pub(super) fn receipt(self) -> Value {
        let mut receipt = json!({ "events": self.events.get(), "done": self.done.into_inner() });
        if receipt["done"]["status"] == "ok" {
            if let Some(text) = self.final_text.into_inner() {
                receipt["finalText"] = Value::String(text);
            }
        }
        receipt
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn final_text_requires_explicit_cli_success_and_clean_exit() {
        for (status, failed, expected) in [("ok",false,true),("error",false,false),("ok",true,false)] {
            let delivery = TurnDelivery::new(Channel::new(|_| Ok(())));
            delivery.capture_result(&json!({"type":"result","subtype":"success","is_error":failed,"result":"demo"}));
            delivery.send(json!({"kind":"done","status":status}));
            assert_eq!(delivery.receipt()["finalText"].as_str(), expected.then_some("demo"));
        }
    }

    #[test]
    fn reset_mid_turn_stops_journal_writes() {
        use std::sync::{Arc, Mutex};
        let _sb = crate::testsandbox::enter("delivery-epoch", &[".uking"]);
        let sent: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let sink = sent.clone();
        let delivery = TurnDelivery::tracked(
            Channel::new(move |body| {
                if let Ok(v) = body.deserialize::<Value>() {
                    sink.lock().unwrap().push(v);
                }
                Ok(())
            }),
            "claude",
            "demo-epoch-task",
            Some("t1"),
        );
        delivery.send(json!({"kind":"text","text":"a"}));
        // 中途清空对话：epoch 递增，在途旧轮次不许再写任务日志。
        super::super::threads::forget("claude", "demo-epoch-task");
        delivery.send(json!({"kind":"text","text":"b"}));
        let sent = sent.lock().unwrap();
        assert_eq!(sent.len(), 2);
        assert_eq!(sent[0]["seq"], 1);
        assert!(sent[1].get("seq").is_none(), "清空后的在途事件不再落日志");
    }

    #[test]
    fn receipt_contains_only_the_first_end_and_the_number_of_prior_events() {
        let delivery = TurnDelivery::new(Channel::new(|_| Ok(())));
        delivery.send(json!({"kind":"text", "text":"demo private"}));
        delivery.send(json!({"kind":"tool_start"}));
        let done = json!({"kind":"done", "status":"timeout", "stall_secs":300});
        delivery.send(done.clone());
        delivery.send(json!({"kind":"done", "status":"ok"}));
        assert_eq!(delivery.receipt(), json!({"events":2, "done":done}));
        let empty = TurnDelivery::new(Channel::new(|_| Ok(())));
        assert_eq!(empty.receipt(), json!({"events":0, "done":null}));
    }
}
