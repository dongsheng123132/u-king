//! 本机时区、日期和公历换算，供用量快照与本机日志共用。
use std::time::SystemTime;

// ── 日期（纯 std，不引日期库）────────────────────────────────────────────────────
//
// 日志里的时间戳全是 **UTC**（`2026-07-31T15:34:07.221Z`），但用量统计必须按**本地日期**
// 分桶 —— 在东八区，UTC 日期会让 00:00~08:00 的用量整段算到「昨天」，
// 「今天花了多少」当场就是错的。std 没有本地时区，所以自己取一次系统的偏移量。
//
// 偏移只取一次并套用到整个窗口：跨夏令时切换的那一天会有 1 小时误差。
// 中国无夏令时；其它时区这点误差不影响「哪天用得多」的判断，不值得为它引一个日期库。

/// 本机时区相对 UTC 的偏移（秒）。拿不到就当 UTC（0）。
#[cfg(windows)]
pub(crate) fn local_offset_secs() -> i64 {
    #[repr(C)]
    struct SysTime {
        year: u16,
        month: u16,
        day_of_week: u16,
        day: u16,
        hour: u16,
        minute: u16,
        second: u16,
        ms: u16,
    }
    #[allow(non_snake_case)]
    extern "system" {
        fn GetLocalTime(t: *mut SysTime);
    }
    let mut t = SysTime {
        year: 0,
        month: 0,
        day_of_week: 0,
        day: 0,
        hour: 0,
        minute: 0,
        second: 0,
        ms: 0,
    };
    unsafe { GetLocalTime(&mut t) };
    let local_sod = (t.hour as i64) * 3600 + (t.minute as i64) * 60 + t.second as i64;
    let utc_sod = now_secs().rem_euclid(86_400);
    let mut d = local_sod - utc_sod;
    // 归一到 (-12h, +14h]：偏移量的真实取值范围。
    if d <= -12 * 3600 {
        d += 86_400;
    }
    if d > 14 * 3600 {
        d -= 86_400;
    }
    d
}

#[cfg(not(windows))]
pub(crate) fn local_offset_secs() -> i64 {
    #[repr(C)]
    struct Tm {
        sec: i32,
        min: i32,
        hour: i32,
        mday: i32,
        mon: i32,
        year: i32,
        wday: i32,
        yday: i32,
        isdst: i32,
        gmtoff: i64,
        zone: *const i8,
    }
    extern "C" {
        fn time(t: *mut i64) -> i64;
        fn localtime_r(t: *const i64, tm: *mut Tm) -> *mut Tm;
    }
    unsafe {
        let now: i64 = time(std::ptr::null_mut());
        let mut tm: Tm = std::mem::zeroed();
        if localtime_r(&now, &mut tm).is_null() {
            return 0;
        }
        tm.gmtoff
    }
}

pub(crate) fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// epoch 秒（已含本地偏移）→ `YYYY-MM-DD`。
pub(crate) fn date_string(local_epoch: i64) -> String {
    let (y, m, d) = civil_from_days(local_epoch.div_euclid(86_400));
    format!("{y:04}-{m:02}-{d:02}")
}

/// 日期和钟点来自同一时刻，避免午夜前后落到不同的桶。
pub(crate) fn local_date_time() -> (String, String) {
    let now = now_secs() + local_offset_secs();
    let minutes = now.rem_euclid(86_400) / 60;
    (
        date_string(now),
        format!("{:02}:{:02}", minutes / 60, minutes % 60),
    )
}

/// 本机今天的日期。
pub(crate) fn local_today() -> String {
    date_string(now_secs() + local_offset_secs())
}

/// 日期加减天数。
pub(crate) fn shift_date(date: &str, delta: i64) -> String {
    let b = date.as_bytes();
    if b.len() < 10 {
        return date.to_string();
    }
    let num = |from: usize, to: usize| {
        date.get(from..to)
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(1)
    };
    let days = days_from_civil(num(0, 4), num(5, 7), num(8, 10)) + delta;
    let (y, m, d) = civil_from_days(days);
    format!("{y:04}-{m:02}-{d:02}")
}

// Howard Hinnant 的公历↔天数换算（公认实现，纯整数运算，无闰年特例分支）。
pub(crate) fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

pub(crate) fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}
