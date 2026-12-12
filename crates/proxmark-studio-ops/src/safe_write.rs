use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use proxmark_studio_core::adapter::{JobResult, Pm3Session};
use proxmark_studio_core::ndef;
use proxmark_studio_core::paths;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SafeWriteStep {
    pub label: String,
    pub command: String,
    pub ok: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SafeWriteReport {
    pub success: bool,
    pub backup: Option<String>,
    pub verify: Option<String>,
    pub rolled_back: bool,
    pub message: String,
    pub steps: Vec<SafeWriteStep>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NdefPayload {
    pub kind: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub lang: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub phone: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub org: String,
    #[serde(default)]
    pub ssid: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub auth: String,
}

pub fn cli_path(path: &str) -> Result<String, String> {
    let normalized = paths::staged_command_path(Path::new(path))?;
    let text = normalized.to_string_lossy().into_owned();
    if text.chars().any(char::is_whitespace) {
        return Err(
            "Путь содержит пробелы, а клиент не понимает кавычки. Переместите файл в путь без пробелов."
                .into(),
        );
    }
    Ok(text)
}

pub fn mifare_mode(size: u64) -> Result<&'static str, String> {
    match size {
        320 => Ok("--mini"),
        1024 => Ok("--1k"),
        2048 => Ok("--2k"),
        4096 => Ok("--4k"),
        other => Err(format!(
            "Неизвестный размер дампа: {other} байт. Ожидается 320/1024/2048/4096."
        )),
    }
}

pub fn safe_write_mifare(
    session: &Pm3Session,
    dump_path: &str,
    key_path: Option<&str>,
    force: bool,
    client_home: &Path,
    dumps_dir: &Path,
) -> Result<SafeWriteReport, String> {
    let meta = std::fs::metadata(dump_path)
        .map_err(|error| format!("Не удалось прочитать дамп: {error}"))?;
    let mode = mifare_mode(meta.len())?;
    let dump = cli_path(dump_path)?;
    let (key, generated_key) = match key_path.filter(|value| !value.trim().is_empty()) {
        Some(path) => (Some(cli_path(path)?), None),
        None => {
            let path = default_mifare_key_file(client_home, mode)?;
            let key = cli_path(&path.to_string_lossy())?;
            (Some(key), Some(path))
        }
    };
    let report = safe_write_mifare_inner(
        session,
        mode,
        &dump,
        key.as_deref(),
        force,
        client_home,
        dumps_dir,
    );
    if let Some(path) = generated_key {
        let _ = std::fs::remove_file(path);
    }
    report
}

pub fn safe_write_ndef_file(
    session: &Pm3Session,
    payload_path: &Path,
    client_home: &Path,
    dumps_dir: &Path,
) -> Result<SafeWriteReport, String> {
    std::fs::create_dir_all(client_home)
        .map_err(|error| format!("Не удалось создать HOME клиента: {error}"))?;
    std::fs::create_dir_all(dumps_dir)
        .map_err(|error| format!("Не удалось создать каталог дампов: {error}"))?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| format!("Ошибка времени: {error}"))?
        .as_nanos();
    let backup_name = format!("safe-ndef-{stamp}-backup");
    let verify_name = format!("safe-ndef-{stamp}-verify");
    let backup_home = client_home.join(format!("{backup_name}.bin"));
    let verify_home = client_home.join(format!("{verify_name}.bin"));
    let backup_dump = dumps_dir.join(format!("{backup_name}.bin"));
    let payload_s = cli_path(&payload_path.to_string_lossy())?;

    let mut steps = Vec::new();
    let mut check_seq = 0u32;
    let mut tag_ctx = TagCheckCtx {
        client_home,
        stamp,
        check_seq: &mut check_seq,
    };
    let mut report = SafeWriteReport {
        success: false,
        backup: None,
        verify: Some(verify_home.to_string_lossy().into_owned()),
        rolled_back: false,
        message: String::new(),
        steps: Vec::new(),
    };

    if let Err(error) = run_safe_step(
        session,
        "backup",
        &format!("hf mfu dump -f {backup_name}"),
        180,
        &mut steps,
    ) {
        report.message = format!("Backup не удался, запись отменена: {error}");
        report.steps = steps;
        return Ok(report);
    }
    if !file_min_size(&backup_home, 16) {
        steps.push(SafeWriteStep {
            label: "backup file".into(),
            command: backup_home.to_string_lossy().into_owned(),
            ok: false,
            message: "клиент не создал корректный файл backup".into(),
        });
        report.message = "Backup не создан или слишком мал, запись отменена".into();
        report.steps = steps;
        return Ok(report);
    }
    let backup_for_report = if std::fs::copy(&backup_home, &backup_dump).is_ok() {
        backup_dump
    } else {
        backup_home.clone()
    };
    report.backup = Some(backup_for_report.to_string_lossy().into_owned());
    let backup_s = cli_path(&backup_for_report.to_string_lossy())?;

    if !ndef_tag_matches(session, &backup_home, &mut tag_ctx, &mut steps) {
        report.message = "Метка не совпадает с backup, запись отменена".into();
        report.steps = steps;
        return Ok(report);
    }

    if let Err(error) = run_safe_step(
        session,
        "write",
        &format!("nfc type2 write -f {payload_s}"),
        240,
        &mut steps,
    ) {
        let (tag_ok, rollback_ok) =
            rollback_ndef(session, &backup_s, &backup_home, &mut tag_ctx, &mut steps);
        report.rolled_back = rollback_ok;
        report.message = if tag_ok {
            format!("Запись не удалась: {error}")
        } else {
            format!("Запись не удалась: {error}. Откат отменён: метка сменилась")
        };
        report.steps = steps;
        return Ok(report);
    }

    if let Err(error) = run_safe_step(
        session,
        "verify",
        &format!("hf mfu ndefread -f {verify_name}"),
        180,
        &mut steps,
    ) {
        let (tag_ok, rollback_ok) =
            rollback_ndef(session, &backup_s, &backup_home, &mut tag_ctx, &mut steps);
        report.rolled_back = rollback_ok;
        report.message = if tag_ok {
            format!("Проверка не удалась: {error}")
        } else {
            format!("Проверка не удалась: {error}. Откат отменён: метка сменилась")
        };
        report.steps = steps;
        return Ok(report);
    }

    if !file_nonempty(&verify_home) {
        steps.push(SafeWriteStep {
            label: "verify file".into(),
            command: verify_home.to_string_lossy().into_owned(),
            ok: false,
            message: "клиент не создал файл verify".into(),
        });
        let (tag_ok, rollback_ok) =
            rollback_ndef(session, &backup_s, &backup_home, &mut tag_ctx, &mut steps);
        report.rolled_back = rollback_ok;
        report.message = if tag_ok {
            "Verify-файл не создан".into()
        } else {
            "Verify-файл не создан. Откат отменён: метка сменилась".into()
        };
        report.steps = steps;
        return Ok(report);
    }

    if ndef_files_match(payload_path, &verify_home) {
        report.success = true;
        report.message = "NDEF записан и проверен".into();
    } else {
        let (tag_ok, rollback_ok) =
            rollback_ndef(session, &backup_s, &backup_home, &mut tag_ctx, &mut steps);
        report.rolled_back = rollback_ok;
        report.message = if tag_ok {
            "Verify не совпал с записанным NDEF".into()
        } else {
            "Verify не совпал с записанным NDEF. Откат отменён: метка сменилась".into()
        };
    }
    report.steps = steps;
    Ok(report)
}

pub fn safe_write_ndef_record(
    session: &Pm3Session,
    payload: &NdefPayload,
    client_home: &Path,
    dumps_dir: &Path,
) -> Result<SafeWriteReport, String> {
    let bytes = ndef_bytes(payload)?;
    let path = temp_ndef_file(&bytes)?;
    let report = safe_write_ndef_file(session, &path, client_home, dumps_dir);
    let _ = std::fs::remove_file(path);
    report
}

fn safe_write_mifare_inner(
    session: &Pm3Session,
    mode: &str,
    dump_s: &str,
    key: Option<&str>,
    force: bool,
    client_home: &Path,
    dumps_dir: &Path,
) -> Result<SafeWriteReport, String> {
    std::fs::create_dir_all(client_home)
        .map_err(|error| format!("Не удалось создать HOME клиента: {error}"))?;
    std::fs::create_dir_all(dumps_dir)
        .map_err(|error| format!("Не удалось создать каталог дампов: {error}"))?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| format!("Ошибка времени: {error}"))?
        .as_nanos();
    let backup_name = format!("safe-mf-{stamp}-backup");
    let verify_name = format!("safe-mf-{stamp}-verify");
    let backup_home = client_home.join(format!("{backup_name}.bin"));
    let verify_home = client_home.join(format!("{verify_name}.bin"));
    let backup_dump = dumps_dir.join(format!("{backup_name}.bin"));
    let key = key_suffix(key);
    let force_arg = if force { " --force" } else { "" };

    let mut steps = Vec::new();
    let mut check_seq = 0u32;
    let mut tag_ctx = TagCheckCtx {
        client_home,
        stamp,
        check_seq: &mut check_seq,
    };
    let mut report = SafeWriteReport {
        success: false,
        backup: None,
        verify: Some(verify_home.to_string_lossy().into_owned()),
        rolled_back: false,
        message: String::new(),
        steps: Vec::new(),
    };

    if let Err(error) = run_safe_step(
        session,
        "backup",
        &format!("hf mf dump {mode} -f {backup_name}{key}"),
        360,
        &mut steps,
    ) {
        report.message = format!("Backup не удался, запись отменена: {error}");
        report.steps = steps;
        return Ok(report);
    }
    let expected_size =
        expected_mifare_size(mode).ok_or_else(|| format!("Неизвестный режим MIFARE: {mode}"))?;
    if !file_has_size(&backup_home, expected_size) {
        steps.push(SafeWriteStep {
            label: "backup file".into(),
            command: backup_home.to_string_lossy().into_owned(),
            ok: false,
            message: format!("ожидался дамп {expected_size} байт"),
        });
        report.message = "Backup неполный или неверного размера, запись отменена".into();
        report.steps = steps;
        return Ok(report);
    }
    let backup_for_report = if std::fs::copy(&backup_home, &backup_dump).is_ok() {
        backup_dump
    } else {
        backup_home.clone()
    };
    report.backup = Some(backup_for_report.to_string_lossy().into_owned());
    let backup_s = cli_path(&backup_for_report.to_string_lossy())?;

    if !mifare_tag_matches(session, mode, &key, &backup_home, &mut tag_ctx, &mut steps) {
        report.message = "Метка не совпадает с backup, запись отменена".into();
        report.steps = steps;
        return Ok(report);
    }

    if let Err(error) = run_safe_step(
        session,
        "write",
        &format!("hf mf restore {mode} -f {dump_s}{key}{force_arg}"),
        360,
        &mut steps,
    ) {
        let (tag_ok, rollback_ok) = rollback_mifare(
            session,
            mode,
            &key,
            &backup_s,
            &backup_home,
            &mut tag_ctx,
            &mut steps,
        );
        report.rolled_back = rollback_ok;
        report.message = if tag_ok {
            format!("Запись не удалась: {error}")
        } else {
            format!("Запись не удалась: {error}. Откат отменён: метка сменилась")
        };
        report.steps = steps;
        return Ok(report);
    }

    if let Err(error) = run_safe_step(
        session,
        "verify",
        &format!("hf mf dump {mode} -f {verify_name}{key}"),
        360,
        &mut steps,
    ) {
        let (tag_ok, rollback_ok) = rollback_mifare(
            session,
            mode,
            &key,
            &backup_s,
            &backup_home,
            &mut tag_ctx,
            &mut steps,
        );
        report.rolled_back = rollback_ok;
        report.message = if tag_ok {
            format!("Проверка не удалась: {error}")
        } else {
            format!("Проверка не удалась: {error}. Откат отменён: метка сменилась")
        };
        report.steps = steps;
        return Ok(report);
    }

    if !file_nonempty(&verify_home) {
        steps.push(SafeWriteStep {
            label: "verify file".into(),
            command: verify_home.to_string_lossy().into_owned(),
            ok: false,
            message: "клиент не создал файл verify".into(),
        });
        let (tag_ok, rollback_ok) = rollback_mifare(
            session,
            mode,
            &key,
            &backup_s,
            &backup_home,
            &mut tag_ctx,
            &mut steps,
        );
        report.rolled_back = rollback_ok;
        report.message = if tag_ok {
            "Verify-файл не создан".into()
        } else {
            "Verify-файл не создан. Откат отменён: метка сменилась".into()
        };
        report.steps = steps;
        return Ok(report);
    }

    if same_file(Path::new(dump_s), &verify_home) {
        report.success = true;
        report.message = "MIFARE записан и проверен".into();
    } else {
        let (tag_ok, rollback_ok) = rollback_mifare(
            session,
            mode,
            &key,
            &backup_s,
            &backup_home,
            &mut tag_ctx,
            &mut steps,
        );
        report.rolled_back = rollback_ok;
        report.message = if tag_ok {
            "Verify не совпал с записанным дампом".into()
        } else {
            "Verify не совпал с записанным дампом. Откат отменён: метка сменилась".into()
        };
    }
    report.steps = steps;
    Ok(report)
}

fn ndef_bytes(payload: &NdefPayload) -> Result<Vec<u8>, String> {
    match payload.kind.as_str() {
        "text" => ndef::text(&payload.text, &payload.lang),
        "url" => ndef::uri(&payload.url),
        "vcard" => ndef::vcard(&payload.name, &payload.phone, &payload.email, &payload.org),
        "wifi" => ndef::wifi(&payload.ssid, &payload.password, &payload.auth),
        other => Err(format!("Неизвестный тип NDEF: {other}")),
    }
}

fn temp_ndef_file(bytes: &[u8]) -> Result<PathBuf, String> {
    let dir = std::env::temp_dir().join("proxmark-studio-ndef");
    std::fs::create_dir_all(&dir)
        .map_err(|error| format!("Не удалось создать временный каталог: {error}"))?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| format!("Ошибка времени: {error}"))?
        .as_nanos();
    let path = dir.join(format!("ndef-{stamp}.bin"));
    std::fs::write(&path, bytes).map_err(|error| format!("Не удалось записать NDEF: {error}"))?;
    Ok(path)
}

pub fn cleanup_temp_ndef() {
    let dir = std::env::temp_dir().join("proxmark-studio-ndef");
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let old = meta
            .modified()
            .ok()
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|age| age.as_secs() > 3600);
        if old {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

fn default_mifare_key_file(client_home: &Path, mode: &str) -> Result<PathBuf, String> {
    let sectors = match mode {
        "--mini" => 5,
        "--1k" => 16,
        "--2k" => 32,
        "--4k" => 40,
        _ => return Err(format!("Неизвестный режим MIFARE: {mode}")),
    };
    std::fs::create_dir_all(client_home)
        .map_err(|error| format!("Не удалось создать HOME клиента: {error}"))?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| format!("Ошибка времени: {error}"))?
        .as_nanos();
    let path = client_home.join(format!("safe-mf-key-{stamp}.bin"));
    std::fs::write(&path, vec![0xFFu8; sectors * 6 * 2])
        .map_err(|error| format!("Не удалось создать key-файл: {error}"))?;
    Ok(path)
}

fn key_suffix(key: Option<&str>) -> String {
    key.map(|key| format!(" -k {key}")).unwrap_or_default()
}

fn run_safe_step(
    session: &Pm3Session,
    label: &str,
    command: &str,
    timeout_secs: u64,
    steps: &mut Vec<SafeWriteStep>,
) -> Result<(), String> {
    let id = session
        .run_tracked(command, Some(timeout_secs))
        .map_err(|error| format!("{label}: {error}"))?;
    let result = session
        .wait_job(id, Duration::from_secs(timeout_secs + 30))
        .map_err(|error| format!("{label}: {error}"))?;
    let (ok, message): (bool, String) = match result {
        JobResult::Success => (true, "ok".into()),
        JobResult::Error => (false, "клиент вернул ошибку".into()),
        JobResult::Timeout => (false, "таймаут".into()),
        JobResult::Aborted => (false, "прервано".into()),
    };
    steps.push(SafeWriteStep {
        label: label.into(),
        command: command.into(),
        ok,
        message: message.clone(),
    });
    if ok {
        Ok(())
    } else {
        Err(message)
    }
}

fn file_nonempty(path: &Path) -> bool {
    std::fs::metadata(path)
        .map(|meta| meta.is_file() && meta.len() > 0)
        .unwrap_or(false)
}

fn ndef_payload(bytes: &[u8]) -> &[u8] {
    ndef::unwrap_type2_tlv(bytes).unwrap_or(bytes)
}

fn ndef_files_match(expected: &Path, actual: &Path) -> bool {
    match (std::fs::read(expected), std::fs::read(actual)) {
        (Ok(expected), Ok(actual)) => ndef_payload(&expected) == ndef_payload(&actual),
        _ => false,
    }
}

fn same_file(left: &Path, right: &Path) -> bool {
    match (std::fs::read(left), std::fs::read(right)) {
        (Ok(left), Ok(right)) => left == right,
        _ => false,
    }
}

fn expected_mifare_size(mode: &str) -> Option<u64> {
    match mode {
        "--mini" => Some(320),
        "--1k" => Some(1024),
        "--2k" => Some(2048),
        "--4k" => Some(4096),
        _ => None,
    }
}

fn file_has_size(path: &Path, expected: u64) -> bool {
    std::fs::metadata(path)
        .map(|meta| meta.is_file() && meta.len() == expected)
        .unwrap_or(false)
}

fn file_min_size(path: &Path, minimum: u64) -> bool {
    std::fs::metadata(path)
        .map(|meta| meta.is_file() && meta.len() >= minimum)
        .unwrap_or(false)
}

fn dump_uid(path: &Path) -> Option<[u8; 4]> {
    let data = std::fs::read(path).ok()?;
    if data.len() < 4 {
        return None;
    }
    Some([data[0], data[1], data[2], data[3]])
}

fn same_tag(left: &Path, right: &Path) -> bool {
    match (dump_uid(left), dump_uid(right)) {
        (Some(left), Some(right)) => left == right,
        _ => false,
    }
}

fn remove_dump_pair(path: &Path) {
    let _ = std::fs::remove_file(path);
    let _ = std::fs::remove_file(path.with_extension("json"));
}

struct TagCheckCtx<'a> {
    client_home: &'a Path,
    stamp: u128,
    check_seq: &'a mut u32,
}

fn mifare_tag_matches(
    session: &Pm3Session,
    mode: &str,
    key: &str,
    backup: &Path,
    ctx: &mut TagCheckCtx<'_>,
    steps: &mut Vec<SafeWriteStep>,
) -> bool {
    let name = format!("safe-mf-{}-check-{}", ctx.stamp, ctx.check_seq);
    *ctx.check_seq += 1;
    let path = ctx.client_home.join(format!("{name}.bin"));
    let ok = run_safe_step(
        session,
        "tag check",
        &format!("hf mf dump {mode} -f {name}{key}"),
        360,
        steps,
    )
    .is_ok()
        && same_tag(backup, &path);
    remove_dump_pair(&path);
    ok
}

fn ndef_tag_matches(
    session: &Pm3Session,
    backup: &Path,
    ctx: &mut TagCheckCtx<'_>,
    steps: &mut Vec<SafeWriteStep>,
) -> bool {
    let name = format!("safe-ndef-{}-check-{}", ctx.stamp, ctx.check_seq);
    *ctx.check_seq += 1;
    let path = ctx.client_home.join(format!("{name}.bin"));
    let ok = run_safe_step(
        session,
        "tag check",
        &format!("hf mfu dump -f {name}"),
        180,
        steps,
    )
    .is_ok()
        && same_tag(backup, &path);
    remove_dump_pair(&path);
    ok
}

fn rollback_ndef(
    session: &Pm3Session,
    backup_s: &str,
    backup: &Path,
    ctx: &mut TagCheckCtx<'_>,
    steps: &mut Vec<SafeWriteStep>,
) -> (bool, bool) {
    if !ndef_tag_matches(session, backup, ctx, steps) {
        return (false, false);
    }
    let ok = run_safe_step(
        session,
        "rollback",
        &format!("hf mfu restore -f {backup_s}"),
        240,
        steps,
    )
    .is_ok();
    (true, ok)
}

fn rollback_mifare(
    session: &Pm3Session,
    mode: &str,
    key: &str,
    backup_s: &str,
    backup: &Path,
    ctx: &mut TagCheckCtx<'_>,
    steps: &mut Vec<SafeWriteStep>,
) -> (bool, bool) {
    if !mifare_tag_matches(session, mode, key, backup, ctx, steps) {
        return (false, false);
    }
    let ok = run_safe_step(
        session,
        "rollback",
        &format!("hf mf restore {mode} -f {backup_s}{key}"),
        360,
        steps,
    )
    .is_ok();
    (true, ok)
}
