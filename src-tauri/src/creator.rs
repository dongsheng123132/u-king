//! The action layer owns approval. The embedded skill owns planning, pricing and delivery.
use crate::{actions::*, creator_runtime, installer};
use serde_json::{json, Value};
use std::{
    path::Path,
    sync::Mutex,
    time::{Duration, Instant},
};

static ACTIVE: Mutex<()> = Mutex::new(());
const UNKNOWN: &str = "未收到完整回执，请核对钱包记录，勿重复提交。";

fn kind_for(id: &str) -> Option<&'static str> {
    match id {
        CREATOR_SCRIPT => Some("script"),
        CREATOR_TTS => Some("tts"),
        CREATOR_REEL => Some("reel"),
        _ => None,
    }
}

fn fields(id: &str) -> Value {
    let mut obj = json!({"text":{"type":"string","description":"Script idea, narration, or one comic shot per line. Use scene | narration or scene | speaker: line | speaker: reply. Named roles receive consistent voices."}});
    if id != CREATOR_SCRIPT {
        obj["speech_model"] = json!({"type":"string","enum":["minimax-speech-2.8-turbo","minimax-speech-2.8-hd"],"description":"Standard (default) or higher-priced HD narration."});
        obj["voice"] = json!({"type":"string","enum":["Cherry","Marcus","Gentleman","LittleGirl"],"description":"Voice for narration or standalone speech. Dialogue roles are cast separately."});
    }
    if id == CREATOR_PLAN || id == CREATOR_REEL {
        obj["mode"] = json!({"type":"string","enum":["still","video"],"description":"Local motion (default) or paid video per shot."});
        obj["ambience"] = json!({"type":"string","enum":["auto","off"],"description":"Automatic local sound effects (default) or off."});
        obj["ratio"] = json!({"type":"string","enum":["9:16","16:9"]});
    }
    obj["kind"] = match kind_for(id) {
        Some(kind) => json!({"type":"string","enum":[kind]}),
        None => json!({"type":"string","enum":["reel","tts","script"]}),
    };
    obj
}

pub fn plan_action() -> Action {
    readonly_req(CREATOR_PLAN,"Preview a comic or voice-over",
        "虾盘云支持漫剧、配音和 AI 分镜。只在本机预览，kind 用 reel、tts 或 script。每行一镜，可写 画面 | 旁白 或 画面 | 角色：台词 | 角色：回应。预览自动分配的音色和费用。实际生成请进入 AI 创作。", 45000,
        fields(CREATOR_PLAN), &["kind","text"], &["kind","ready"], run)
}

pub fn submit_action(id: &str, title: &str, description: &str) -> Action {
    write(
        id,
        title,
        description,
        limit(id) * 1000 + 15000,
        "required",
        fields(id),
        &["text"],
        if id == CREATOR_SCRIPT {
            &["text"]
        } else {
            &["file"]
        },
        run,
        None,
    )
}

fn limit(id: &str) -> u64 {
    match id {
        CREATOR_REEL => 7300,
        CREATOR_PLAN => 35,
        _ => 250,
    }
}

fn run(id: &str, mut input: Value, _: &ProgressSink) -> Result<Value, String> {
    let preview = id == CREATOR_PLAN;
    let _lock = if preview {
        None
    } else {
        Some(
            ACTIVE
                .try_lock()
                .map_err(|_| "已有创作任务正在处理，请勿重复提交。")?,
        )
    };
    if !preview {
        let kind = kind_for(id).ok_or("unknown_action")?;
        if input.get("kind").is_some_and(|v| v != kind) {
            return Err("invalid_input: 请使用与预览一致的创作类型。".into());
        }
        input["kind"] = json!(kind);
        input
            .as_object_mut()
            .ok_or("invalid_input")?
            .remove("confirm");
    }
    let home = installer::user_home_dir();
    if !home.is_absolute()
        || input["text"]
            .as_str()
            .is_none_or(|s| s.trim().is_empty() || s.len() > 24000 || s.contains('\0'))
    {
        return Err("invalid_input: 请检查创作文字。".into());
    }
    let node = creator_runtime::node_path()
        .ok_or("需要 Node.js 20 或更高版本，请在 AI 创作中准备运行环境。")?;
    let scripts = creator_runtime::Scripts::prepare(&std::env::temp_dir())
        .map_err(|_| "无法准备创作脚本。")?;
    let file = scripts.0.join("request.json");
    std::fs::write(&file, input.to_string()).map_err(|_| "无法准备创作请求。")?;
    let mut cmd = installer::base_command(node.to_str().ok_or("Node.js 路径无效。")?);
    cmd.current_dir(&scripts.0)
        .env("HOME", &home)
        .env("USERPROFILE", &home)
        .env_remove("NODE_OPTIONS")
        .env_remove("XIAPAN_API_KEY")
        .arg(scripts.0.join("creator.mjs"))
        .arg("--file")
        .arg(file)
        .arg(if preview { "--dry-run" } else { "--yes" })
        .arg("--json");
    #[cfg(windows)]
    creator_runtime::configure_media_path(&mut cmd)?;
    let out =
        installer::command_output_before(cmd, Instant::now() + Duration::from_secs(limit(id)))
            .ok_or(UNKNOWN)?;
    let value: Value = serde_json::from_slice(&out.stdout).map_err(|_| UNKNOWN)?;
    if !out.status.success() || value["ok"] != true {
        let err = value["error"]
            .as_str()
            .filter(|s| s.len() < 1000 && !s.contains("sk-") && !s.contains("://"))
            .unwrap_or(UNKNOWN);
        return Err(if value["invalid"] == true {
            format!("invalid_input: {err}")
        } else {
            err.into()
        });
    }
    if value["kind"] != input["kind"] || preview != (value["dry_run"] == true) {
        return Err(UNKNOWN.into());
    }
    if !preview && id != CREATOR_SCRIPT {
        let path = Path::new(value["file"].as_str().ok_or(UNKNOWN)?);
        let extension = if id == CREATOR_TTS { "mp3" } else { "mp4" };
        if path.parent() != Some(home.join(".uking/creator").as_path())
            || path.extension().and_then(|s| s.to_str()) != Some(extension)
            || !path
                .symlink_metadata()
                .is_ok_and(|m| m.is_file() && m.len() >= 1024)
        {
            return Err(UNKNOWN.into());
        }
    }
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paid_creator_actions_are_gated_before_execution() {
        for id in [CREATOR_REEL, CREATOR_SCRIPT, CREATOR_TTS] {
            assert!(crate::actions::run(id, json!({"text":"demo"}))
                .unwrap_err()
                .starts_with("confirmation_required"));
            assert!(crate::actions::run(
                id,
                json!({"text":"demo","confirm":true,"out":"untrusted"})
            )
            .unwrap_err()
            .starts_with("invalid_input"));
        }
        assert!(
            crate::actions::run(CREATOR_PLAN, json!({"kind":"tts","text":"demo","yes":true}))
                .unwrap_err()
                .starts_with("invalid_input")
        );
    }
}
