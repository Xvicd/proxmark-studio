use std::time::SystemTime;

use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;

fn local_now() -> OffsetDateTime {
    OffsetDateTime::now_local().unwrap_or_else(|_| OffsetDateTime::now_utc())
}

pub fn format_rfc3339(value: OffsetDateTime) -> String {
    value
        .format(&Rfc3339)
        .unwrap_or_else(|_| value.unix_timestamp().to_string())
}

pub fn now_rfc3339() -> String {
    format_rfc3339(local_now())
}

pub fn now_millis() -> i64 {
    (local_now().unix_timestamp_nanos() / 1_000_000) as i64
}

pub fn system_time_rfc3339(value: SystemTime) -> String {
    let utc = OffsetDateTime::from(value);
    let offset = time::UtcOffset::current_local_offset().unwrap_or(time::UtcOffset::UTC);
    format_rfc3339(utc.to_offset(offset))
}
