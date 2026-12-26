//! 本机余额快照只反映同一钱包、同一自然日内观测到的增量。
//! 跨日区间无法归属到某一天。完整的区间扣费由服务端账单提供。

use crate::util::{local_date_time, local_today, shift_date};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;

/// 一条快照（查余额时记一次）。
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Snapshot {
    /// 本地日期 YYYY-MM-DD
    date: String,
    /// 本地时间戳（HH:MM，仅展示用）
    time: String,
    /// 累计消耗（虾盘云 total_usage，单位为分）
    total_usage: f64,
    /// 旧快照没有钱包标识，保留在原文件中，不与新钱包的用量混算。
    #[serde(default, skip_serializing_if = "String::is_empty")]
    wallet: String,
    /// 当时的剩余余额，不参与消耗计算。
    hard_limit: f64,
}

/// 每日消耗（回前端画柱图）。
#[derive(Debug, Clone, Serialize)]
pub struct DailyUsage {
    pub date: String,
    /// 当日消耗的 token 数（已按 ¥1=50万 token 换算）
    pub tokens: i64,
    /// 至少两个可比较的快照才有可展示的增量。
    pub observed_cny: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct UsageTrend {
    /// 最近 N 天（升序），缺的天补 0
    pub daily: Vec<DailyUsage>,
    /// 今日同日快照增量
    pub today_tokens: i64,
    /// 最近 7 个自然日的同日快照增量合计
    pub week_tokens: i64,
    /// 快照数量（数据是否充足的提示）
    pub samples: usize,
}

fn history_path() -> PathBuf {
    let home = std::env::var("UKING_TEST_HOME")
        .ok()
        .filter(|s| !s.is_empty())
        .or_else(|| std::env::var("USERPROFILE").ok())
        .or_else(|| std::env::var("HOME").ok())
        .unwrap_or_else(|| ".".into());
    PathBuf::from(home)
        .join(".uking")
        .join("usage-history.json")
}

fn load() -> Option<Vec<Snapshot>> {
    // 过滤掉日期非法的坏快照（pc-*** 客户机 1600+ 条 `Get-Date`/`-Format` 假数据）：
    // 坏数据不展示、不参与趋势计算 —— 否则会画出一条假的「持续扣费」曲线。
    let raw = match std::fs::read(history_path()) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Some(Vec::new()),
        Err(_) => return None,
    };
    let mut snaps = serde_json::from_slice::<Vec<Snapshot>>(&raw).ok()?;
    snaps.retain(|s| is_valid_date(&s.date));
    Some(snaps)
}

fn is_valid_date(s: &str) -> bool {
    s.len() == 10 && s.starts_with("20") && s.is_ascii() && shift_date(s, 0) == s
}

fn wallet_tag(key: &str) -> String {
    blake3::hash(key.as_bytes()).to_hex()[..32].to_owned()
}

/// 多个余额查询可能并行结束。串行读改写，避免丢掉同一天的首个快照。
pub fn record(key: &str, total_usage: f64, hard_limit: f64) {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    if key.is_empty() || !total_usage.is_finite() || total_usage < 0.0 || !hard_limit.is_finite() {
        return;
    }
    let Ok(_guard) = LOCK.lock() else { return };
    let (date, time) = local_date_time();
    let Some(mut snaps) = load() else { return };
    snaps.push(Snapshot {
        date,
        time,
        wallet: wallet_tag(key),
        total_usage,
        hard_limit,
    });
    let start = snaps.len().saturating_sub(2000);
    if let Ok(data) = serde_json::to_vec_pretty(&snaps[start..]) {
        let _ = crate::fs::atomic::atomic_write_owner_only(&history_path(), &data);
    }
}

pub fn trend(days: usize, key: &str) -> UsageTrend {
    trend_at(
        &load().unwrap_or_default(),
        days,
        &local_today(),
        &wallet_tag(key),
    )
}

fn trend_at(snaps: &[Snapshot], days: usize, today: &str, wallet: &str) -> UsageTrend {
    let days = days.min(366);
    let mut ranges = BTreeMap::new();
    let mut samples = 0;
    for s in snaps {
        if wallet.is_empty() || s.wallet != wallet || s.date.as_str() > today || s.total_usage < 0.0
        {
            continue;
        }
        samples += 1;
        ranges
            .entry(s.date.as_str())
            .or_insert_with(Vec::new)
            .push(s.total_usage);
    }

    let mut daily = Vec::with_capacity(days);
    let mut today_tokens = 0;
    let mut week_tokens = 0i64;
    for age in (0..days.max(7)).rev() {
        let date = shift_date(today, -(age as i64));
        // 计数器回退或响应乱序时，当天基线不可信，不能把随后反弹算成消费。
        let delta = ranges.get(date.as_str()).and_then(|values| {
            if values.len() < 2 || !values.is_sorted() {
                return None;
            }
            Some(values.last()? - values.first()?)
        });
        // 累计用量单位为分，按 1 元 = 500,000 额度单位换算。
        let tokens = (delta.unwrap_or_default() * 5_000.0).round() as i64;
        if age == 0 {
            today_tokens = tokens;
        }
        if age < 7 {
            week_tokens = week_tokens.saturating_add(tokens);
        }
        if age < days {
            daily.push(DailyUsage {
                date,
                tokens,
                observed_cny: delta.map(|cents| cents / 100.0),
            });
        }
    }
    UsageTrend {
        daily,
        today_tokens,
        week_tokens,
        samples,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(date: &str, total_usage: f64) -> Snapshot {
        Snapshot {
            date: date.into(),
            time: "10:00".into(),
            total_usage,
            hard_limit: 10.0,
            wallet: "demo".into(),
        }
    }

    #[test]
    fn gaps_and_topups_never_become_today_spending() {
        let mut snaps = vec![
            sample("2026-01-20", 100.0),
            sample("2026-01-20", 200.0),
            sample("2026-02-01", 1500.0),
            sample("2026-02-01", 1500.0),
            sample("2026-02-01", 1512.5),
        ];
        snaps[3].hard_limit += 50.0;
        let trend = trend_at(&snaps, 14, "2026-02-01", "demo");
        assert_eq!(trend.daily.len(), 14);
        assert_eq!(trend.daily[0].date, "2026-01-19");
        assert_eq!(trend.daily[12].observed_cny, None);
        assert_eq!(trend.daily[13].observed_cny, Some(0.125));
        assert_eq!(trend.today_tokens, 62_500);
        assert_eq!(trend.week_tokens, 62_500);
    }

    #[test]
    fn calendar_week_is_independent_of_chart_length_and_handles_leap_days() {
        let snaps = ["2024-02-23", "2024-02-24", "2024-02-29", "2024-03-01"]
            .into_iter()
            .flat_map(|d| [sample(d, 1.0), sample(d, 2.0)])
            .collect::<Vec<_>>();
        let t = trend_at(&snaps, 2, "2024-03-01", "demo");
        assert_eq!(t.daily[0].date, "2024-02-29");
        assert_eq!(t.week_tokens, 15_000);
        assert_eq!(t.today_tokens, 5_000);
    }

    #[test]
    fn missing_reset_and_other_wallet_are_distinct_from_observed_zero() {
        let mut snaps = vec![
            sample("2025-12-29", 20.0),
            sample("2025-12-29", 20.0),
            sample("2025-12-30", 10.0),
            sample("2025-12-30", 3.0),
            sample("2025-12-30", 11.0),
            sample("2025-12-31", 11.0),
            sample("2025-12-31", 1100.0),
            sample("2026-01-02", 1200.0),
        ];
        snaps[6].wallet = "other".into();
        let t = trend_at(&snaps, 4, "2026-01-01", "demo");
        assert_eq!(
            t.daily
                .iter()
                .map(|d| d.observed_cny.is_some())
                .collect::<Vec<_>>(),
            [true, false, false, false]
        );
        assert_eq!(t.week_tokens, 0);
        assert_eq!(t.samples, 6);
    }

    #[test]
    fn snapshots_preserve_legacy_data_and_never_store_the_key() {
        let sb = crate::testsandbox::enter("wallet-snapshots", &[".uking"]);
        let file = sb.root().join(".uking/usage-history.json");
        std::fs::write(
            &file,
            r#"[{"date":"2025-12-31","time":"10:00","total_usage":9,"hard_limit":1}]"#,
        )
        .unwrap();
        record("demo-secret", 11.0, 7.0);
        record("demo-secret", f64::NAN, 7.0);
        let snaps = load().unwrap();
        assert_eq!(snaps.len(), 2);
        assert!(snaps[0].wallet.is_empty());
        assert_eq!(snaps[1].wallet, wallet_tag("demo-secret"));
        assert!(!std::fs::read_to_string(&file)
            .unwrap()
            .contains("demo-secret"));
        std::fs::write(&file, "[").unwrap();
        record("demo-secret", 12.0, 6.0);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "[");
    }

    #[test]
    fn date_validation_rejects_garbage() {
        // pc-*** 实锤的坏数据形态：`Get-Date` / `-Format` 被当日期写进了历史文件
        assert!(is_valid_date("2026-08-06"));
        assert!(!is_valid_date("Get-Date"));
        assert!(!is_valid_date("-Format"));
        assert!(!is_valid_date("2026-8-6")); // 非零填充
        assert!(!is_valid_date(""));
        assert!(!is_valid_date(" 2026-08-06")); // 带空格
    }

    #[test]
    fn load_filters_garbage_snapshots() {
        // 客户机那份 1600+ 条假数据的复现：坏快照必须被滤掉，不展示、不算趋势
        let sb = crate::testsandbox::enter("usage-history", &[".uking"]);
        let dir = sb.root().join(".uking");
        std::fs::write(
            dir.join("usage-history.json"),
            r#"[
              {"date":"Get-Date","time":"-Format","total_usage":6493.276,"hard_limit":5.16},
              {"date":"2026-08-05","time":"16:04","total_usage":6493.276,"hard_limit":5.16}
            ]"#,
        )
        .unwrap();
        let snaps = load().unwrap();
        assert_eq!(snaps.len(), 1, "坏快照必须被滤掉，只留合法日期");
        assert_eq!(snaps[0].date, "2026-08-05");
    }
}
