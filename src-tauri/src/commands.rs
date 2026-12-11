use std::collections::{HashMap, HashSet};
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use proxmark_studio_core::adapter::{JobResult, Pm3Session};
use proxmark_studio_core::catalog;
use proxmark_studio_core::dump as dump_tools;
use proxmark_studio_core::models::{
    AppSettings, Card, CatalogResult, DictionaryContent, DictionaryInfo, DumpFile, Operation,
    PortInfo, SessionState,
};
use proxmark_studio_core::ndef;
use proxmark_studio_core::paths;
use proxmark_studio_core::recipes::{self, Recipe, RecipeBody};
use serde::{Deserialize, Serialize};
use tauri::{Emitter, State};

use crate::state::{AppState, EventBridge};

#[derive(Debug, Clone, Serialize)]
pub struct DumpContent {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub data_b64: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AppInfo {
    pub version: String,
    pub data_dir: String,
    pub dumps_dir: String,
    pub catalog_source: String,
    pub catalog_count: usize,
    pub client_path: String,
    pub client_found: bool,
    pub mock_path: Option<String>,
    pub platform: String,
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    state
        .settings
        .lock()
        .map(|s| s.clone())
        .map_err(|_| "Не удалось прочитать настройки".to_string())
}

#[tauri::command]
pub fn save_settings(
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Хранилище занято".to_string())?;
        storage
            .save_settings(&settings)
            .map_err(|e| format!("Не удалось сохранить настройки: {e}"))?;
    }
    *state
        .settings
        .lock()
        .map_err(|_| "Не удалось обновить настройки".to_string())? = settings.clone();
    Ok(settings)
}

#[tauri::command]
pub fn list_ports() -> Vec<PortInfo> {
    proxmark_studio_core::ports::list_ports()
}

#[tauri::command]
pub fn pick_client_file() -> Option<String> {
    rfd::FileDialog::new()
        .add_filter("proxmark3.exe", &["exe"])
        .set_title("Выберите proxmark3.exe")
        .pick_file()
        .map(|path| path.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn get_app_info(state: State<'_, AppState>) -> Result<AppInfo, String> {
    let settings = state
        .settings
        .lock()
        .map(|s| s.clone())
        .map_err(|_| "Не удалось прочитать настройки".to_string())?;
    let catalog = state
        .catalog
        .lock()
        .map_err(|_| "Не удалось прочитать каталог".to_string())?;
    let client = paths::resolve_client_path(&settings.client_path);
    Ok(AppInfo {
        version: env!("CARGO_PKG_VERSION").into(),
        data_dir: state.data_dir.to_string_lossy().into_owned(),
        dumps_dir: state.dumps_dir.to_string_lossy().into_owned(),
        catalog_source: catalog.source.clone(),
        catalog_count: catalog.commands.len(),
        client_path: client
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default(),
        client_found: client.is_some(),
        mock_path: paths::resolve_mock_path().map(|p| p.to_string_lossy().into_owned()),
        platform: std::env::consts::OS.into(),
    })
}

#[tauri::command]
pub fn connect(
    state: State<'_, AppState>,
    settings: Option<AppSettings>,
) -> Result<SessionState, String> {
    if let Ok(mut guard) = state.session.lock() {
        if let Some(existing) = guard.take() {
            existing.shutdown();
        }
    }

    let mut settings =
        settings.unwrap_or_else(|| state.settings.lock().map(|s| s.clone()).unwrap_or_default());
    settings.use_mock = false;

    let client = paths::resolve_client_path(&settings.client_path)
        .ok_or_else(|| "proxmark3.exe не найден. Укажите путь в настройках.".to_string())?;
    settings.client_path = client.to_string_lossy().into_owned();
    if settings.port.trim().is_empty() {
        if let Some(port) = proxmark_studio_core::ports::list_ports()
            .into_iter()
            .find(|port| {
                port.vid == Some(0x9AC4)
                    || port
                        .serial_number
                        .as_deref()
                        .is_some_and(|serial| serial.eq_ignore_ascii_case("ICEMAN"))
                    || port.description.to_ascii_lowercase().contains("proxmark")
            })
        {
            settings.port = port.name;
        }
    }
    let session_settings = settings.clone();

    let bridge = Arc::new(EventBridge::new(
        state.app.clone(),
        Arc::clone(&state.storage),
        Arc::clone(&state.jobs),
    ));
    let session = Pm3Session::start(session_settings.clone(), state.data_dir.clone(), bridge)?;

    *state
        .session
        .lock()
        .map_err(|_| "Не удалось сохранить сессию".to_string())? = Some(session.clone());
    *state
        .settings
        .lock()
        .map_err(|_| "Не удалось сохранить настройки".to_string())? = settings.clone();
    if let Ok(storage) = state.storage.lock() {
        let _ = storage.save_settings(&settings);
    }

    Ok(SessionState {
        status: "connected".into(),
        message: "Клиент запущен".into(),
        port: settings.port,
        client_path: session_settings.client_path,
        mock: session_settings.use_mock,
        started_at: session.started_at().to_string(),
    })
}

#[tauri::command]
pub fn disconnect(state: State<'_, AppState>) -> Result<(), String> {
    if let Ok(mut guard) = state.session.lock() {
        if let Some(session) = guard.take() {
            session.shutdown();
        }
    }
    Ok(())
}

#[tauri::command]
pub fn kill_session(state: State<'_, AppState>, reason: Option<String>) -> Result<(), String> {
    if let Ok(mut guard) = state.session.lock() {
        if let Some(session) = guard.take() {
            session.kill(reason.as_deref().unwrap_or("Остановлено пользователем"));
        }
    }
    Ok(())
}

#[tauri::command]
pub fn get_session_state(state: State<'_, AppState>) -> Option<SessionState> {
    state.session_state()
}

#[tauri::command]
pub fn run_command(state: State<'_, AppState>, command: String) -> Result<u64, String> {
    if state.recipe_active() {
        return Err("Сейчас выполняется рецепт. Остановите его или дождитесь завершения.".into());
    }
    let session = state
        .session
        .lock()
        .map_err(|_| "Не удалось получить сессию".to_string())?
        .clone()
        .ok_or_else(|| "Нет подключения".to_string())?;
    session.run_command(&command)
}

fn write_session(state: &AppState) -> Result<Arc<Pm3Session>, String> {
    if state.recipe_active() {
        return Err("Сейчас выполняется рецепт. Остановите его или дождитесь завершения.".into());
    }
    let session = state
        .session
        .lock()
        .map_err(|_| "Не удалось получить сессию".to_string())?
        .clone()
        .ok_or_else(|| "Нет подключения".to_string())?;
    if session.is_offline() {
        return Err("Клиент в OFFLINE-режиме: плата не найдена. Подключите устройство.".into());
    }
    Ok(session)
}

fn cli_path(path: &str) -> Result<String, String> {
    let normalized = paths::command_path(std::path::Path::new(path));
    let text = normalized.to_string_lossy().into_owned();
    if text.chars().any(char::is_whitespace) {
        return Err(
            "Путь содержит пробелы, а клиент не понимает кавычки. Переместите файл в путь без пробелов."
                .into(),
        );
    }
    Ok(text)
}

#[tauri::command]
pub fn write_mifare_restore(
    state: State<'_, AppState>,
    dump_path: String,
    key_path: Option<String>,
    force: bool,
) -> Result<u64, String> {
    let meta = std::fs::metadata(&dump_path)
        .map_err(|error| format!("Не удалось прочитать дамп: {error}"))?;
    let mode = match meta.len() {
        320 => "--mini",
        1024 => "--1k",
        2048 => "--2k",
        4096 => "--4k",
        other => {
            return Err(format!(
                "Неизвестный размер дампа: {other} байт. Ожидается 320/1024/2048/4096."
            ))
        }
    };
    let dump = cli_path(&dump_path)?;
    let key = key_path
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .map(cli_path)
        .transpose()?;
    let mut command = format!("hf mf restore {mode} -f {dump}");
    if let Some(key) = key {
        command.push_str(&format!(" -k {key}"));
    }
    if force {
        command.push_str(" --force");
    }
    let session = write_session(&state)?;
    session.run_command(&command)
}

#[tauri::command]
pub fn write_em410x(state: State<'_, AppState>, id: String) -> Result<u64, String> {
    let id = id.trim().replace(' ', "").to_uppercase();
    if id.len() != 10 || !id.chars().all(|ch| ch.is_ascii_hexdigit()) {
        return Err("ID должен быть 5 байт в hex, например 0F12345678".into());
    }
    let session = write_session(&state)?;
    session.run_command(&format!("lf em 410x clone --id {id}"))
}

#[tauri::command]
pub fn write_ndef(state: State<'_, AppState>, path: String) -> Result<u64, String> {
    if !std::path::Path::new(&path).is_file() {
        return Err("Файл NDEF не найден".into());
    }
    let file = cli_path(&path)?;
    let session = write_session(&state)?;
    session.run_command(&format!("nfc type2 write -f {file}"))
}

#[tauri::command]
pub fn write_ndef_format(state: State<'_, AppState>) -> Result<u64, String> {
    let session = write_session(&state)?;
    session.run_command("nfc type2 format")
}

#[tauri::command]
pub fn write_ndef_uri(state: State<'_, AppState>, uri: String) -> Result<u64, String> {
    let uri = uri.trim();
    if uri.is_empty() {
        return Err("URI не может быть пустым".into());
    }
    if uri.len() > 2048 {
        return Err("URI слишком длинный".into());
    }
    if uri
        .chars()
        .any(|ch| ch.is_control() || ch.is_whitespace() || matches!(ch, '"' | '\'' | ';'))
    {
        return Err(
            "URI не должен содержать управляющие символы, пробелы, кавычки и точку с запятой"
                .into(),
        );
    }
    let session = write_session(&state)?;
    session.run_command(&format!("nfc type2 write --uri {uri}"))
}

#[derive(Debug, Deserialize)]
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

#[derive(Debug, Clone, Serialize)]
pub struct SafeWriteStep {
    pub label: String,
    pub command: String,
    pub ok: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SafeWriteReport {
    pub success: bool,
    pub backup: Option<String>,
    pub verify: Option<String>,
    pub rolled_back: bool,
    pub message: String,
    pub steps: Vec<SafeWriteStep>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SaveReport {
    pub success: bool,
    pub path: Option<String>,
    pub message: String,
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

fn temp_ndef_file(bytes: &[u8]) -> Result<std::path::PathBuf, String> {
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

pub(crate) fn cleanup_temp_ndef() {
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

fn mifare_mode(size: u64) -> Result<&'static str, String> {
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

fn client_home(state: &AppState) -> Result<std::path::PathBuf, String> {
    let settings = state
        .settings
        .lock()
        .map_err(|_| "Не удалось прочитать настройки".to_string())?
        .clone();
    let client = paths::resolve_client_path(&settings.client_path)
        .ok_or_else(|| "proxmark3.exe не найден".to_string())?;
    let dir = client
        .parent()
        .ok_or_else(|| "Не удалось определить папку клиента".to_string())?;
    Ok(dir.join(".proxmarkstudio"))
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

fn find_saved_files(client_home: &Path, base: &str) -> Vec<PathBuf> {
    let prefix = format!("{base}.");
    let roots = [
        client_home.to_path_buf(),
        client_home.join("dumps"),
        client_home.join("traces"),
        client_home.join(".proxmark3").join("dumps"),
        client_home.join(".proxmark3").join("traces"),
    ];
    let mut found = Vec::new();
    for root in roots {
        let Ok(entries) = std::fs::read_dir(root) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file()
                && path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.starts_with(&prefix))
            {
                found.push(path);
            }
        }
    }
    found.sort();
    found.dedup();
    found
}

fn save_client_output(
    session: &Pm3Session,
    client_home: &Path,
    target: &Path,
    base: &str,
    command: &str,
    timeout_secs: u64,
) -> Result<SaveReport, String> {
    std::fs::create_dir_all(client_home)
        .map_err(|error| format!("Не удалось создать HOME клиента: {error}"))?;
    let id = session
        .run_tracked(command, Some(timeout_secs))
        .map_err(|error| format!("Не удалось запустить сохранение: {error}"))?;
    let result = session
        .wait_job(id, Duration::from_secs(timeout_secs + 30))
        .map_err(|error| format!("Сохранение прервано: {error}"))?;
    if result != JobResult::Success {
        return Ok(SaveReport {
            success: false,
            path: None,
            message: "Клиент завершил сохранение с ошибкой. Проверьте, что буфер не пуст и метка на месте.".into(),
        });
    }

    let files = find_saved_files(client_home, base);
    if files.is_empty() {
        return Ok(SaveReport {
            success: false,
            path: None,
            message: "Клиент не создал файл. Проверьте, что буфер не пуст.".into(),
        });
    }
    let Some(primary) = files.iter().find(|path| {
        !path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
    }) else {
        return Ok(SaveReport {
            success: false,
            path: None,
            message: "Клиент создал только JSON, бинарный файл не сохранён.".into(),
        });
    };

    let target_dir = target.parent().unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(target_dir)
        .map_err(|error| format!("Не удалось создать папку для сохранения: {error}"))?;

    let primary_ext = primary
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("bin");
    let target_ext = target.extension().and_then(|ext| ext.to_str());
    let primary_dest = if target_ext.is_some_and(|ext| ext.eq_ignore_ascii_case(primary_ext)) {
        target.to_path_buf()
    } else {
        target.with_extension(primary_ext)
    };

    let mut saved = Vec::new();
    for file in &files {
        let ext = file.extension().and_then(|ext| ext.to_str()).unwrap_or("");
        let dest = if file == primary {
            primary_dest.clone()
        } else if ext.eq_ignore_ascii_case("json") {
            primary_dest.with_extension("json")
        } else {
            primary_dest.with_extension(ext)
        };
        std::fs::copy(file, &dest)
            .map_err(|error| format!("Не удалось скопировать {}: {error}", file.display()))?;
        saved.push(dest);
    }
    for file in &files {
        let _ = std::fs::remove_file(file);
    }

    let message = if saved.len() == 1 {
        format!("Сохранено: {}", primary_dest.display())
    } else {
        format!(
            "Сохранено файлов: {} (основной: {})",
            saved.len(),
            primary_dest.display()
        )
    };
    Ok(SaveReport {
        success: true,
        path: Some(primary_dest.to_string_lossy().into_owned()),
        message,
    })
}

fn safe_write_ndef_file_inner(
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

#[tauri::command]
pub fn write_ndef_record(state: State<'_, AppState>, payload: NdefPayload) -> Result<u64, String> {
    let bytes = ndef_bytes(&payload)?;
    let path = temp_ndef_file(&bytes)?;
    let file = cli_path(&path.to_string_lossy())?;
    let session = write_session(&state)?;
    session.run_command(&format!("nfc type2 write -f {file}"))
}

#[tauri::command]
pub async fn safe_write_ndef_file(
    state: State<'_, AppState>,
    path: String,
) -> Result<SafeWriteReport, String> {
    if !Path::new(&path).is_file() {
        return Err("Файл NDEF не найден".into());
    }
    let home = client_home(&state)?;
    let session = write_session(&state)?;
    let dumps_dir = state.dumps_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        safe_write_ndef_file_inner(&session, Path::new(&path), &home, &dumps_dir)
    })
    .await
    .map_err(|error| format!("Safe Write прерван: {error}"))?
}

#[tauri::command]
pub async fn safe_write_ndef_record(
    state: State<'_, AppState>,
    payload: NdefPayload,
) -> Result<SafeWriteReport, String> {
    let bytes = ndef_bytes(&payload)?;
    let path = temp_ndef_file(&bytes)?;
    let cleanup = path.clone();
    let home = client_home(&state)?;
    let session = write_session(&state)?;
    let dumps_dir = state.dumps_dir.clone();
    let report = tauri::async_runtime::spawn_blocking(move || {
        safe_write_ndef_file_inner(&session, &path, &home, &dumps_dir)
    })
    .await
    .map_err(|error| format!("Safe Write прерван: {error}"))?;
    let _ = std::fs::remove_file(cleanup);
    report
}

#[tauri::command]
pub async fn safe_write_mifare(
    state: State<'_, AppState>,
    dump_path: String,
    key_path: Option<String>,
    force: bool,
) -> Result<SafeWriteReport, String> {
    let meta = std::fs::metadata(&dump_path)
        .map_err(|error| format!("Не удалось прочитать дамп: {error}"))?;
    let mode = mifare_mode(meta.len())?;
    let dump = cli_path(&dump_path)?;
    let home = client_home(&state)?;
    let (key, generated_key) = match key_path.as_deref().filter(|value| !value.trim().is_empty()) {
        Some(path) => (Some(cli_path(path)?), None),
        None => {
            let path = default_mifare_key_file(&home, mode)?;
            let key = cli_path(&path.to_string_lossy())?;
            (Some(key), Some(path))
        }
    };
    let session = write_session(&state)?;
    let dumps_dir = state.dumps_dir.clone();
    let report = tauri::async_runtime::spawn_blocking(move || {
        safe_write_mifare_inner(
            &session,
            mode,
            &dump,
            key.as_deref(),
            force,
            &home,
            &dumps_dir,
        )
    })
    .await
    .map_err(|error| format!("Safe Write прерван: {error}"))?;
    if let Some(path) = generated_key {
        let _ = std::fs::remove_file(path);
    }
    report
}

#[tauri::command]
pub fn pick_data_file() -> Option<String> {
    rfd::FileDialog::new()
        .add_filter(
            "Data / trace",
            &["bin", "json", "txt", "trace", "trc", "pm3"],
        )
        .set_title("Выберите файл данных")
        .pick_file()
        .map(|path| path.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn short_path(path: String) -> Result<String, String> {
    cli_path(&path)
}

#[tauri::command]
pub fn pick_data_save_file(default_name: Option<String>) -> Option<String> {
    let mut dialog = rfd::FileDialog::new()
        .add_filter(
            "Data / trace",
            &["bin", "json", "txt", "trace", "trc", "pm3"],
        )
        .set_title("Сохранить файл данных");
    dialog = dialog.set_file_name(
        default_name
            .as_deref()
            .filter(|name| !name.trim().is_empty())
            .unwrap_or("pm3-data.bin"),
    );
    dialog
        .save_file()
        .map(|path| path.to_string_lossy().into_owned())
}

fn unique_save_base(prefix: &str) -> Result<String, String> {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| format!("Ошибка времени: {error}"))?
        .as_nanos();
    Ok(format!("{prefix}-{stamp}"))
}

#[tauri::command]
pub async fn t5577_dump(
    state: State<'_, AppState>,
    path: String,
    password: Option<String>,
) -> Result<SaveReport, String> {
    let session = write_session(&state)?;
    let home = client_home(&state)?;
    let target = PathBuf::from(path);
    let password = password.filter(|value| !value.trim().is_empty());
    if let Some(password) = password.as_deref() {
        if password.len() != 8 || !password.chars().all(|ch| ch.is_ascii_hexdigit()) {
            return Err("Пароль должен быть 8 hex-символов".into());
        }
    }
    tauri::async_runtime::spawn_blocking(move || {
        let base = unique_save_base("pm3-t55xx")?;
        let mut command = format!("lf t55xx dump -f {base}");
        if let Some(password) = password.as_deref() {
            command.push_str(&format!(" --pwd {password}"));
        }
        save_client_output(&session, &home, &target, &base, &command, 180)
    })
    .await
    .map_err(|error| format!("Сохранение прервано: {error}"))?
}

#[tauri::command]
pub async fn trace_save(state: State<'_, AppState>, path: String) -> Result<SaveReport, String> {
    let session = write_session(&state)?;
    let home = client_home(&state)?;
    let target = PathBuf::from(path);
    tauri::async_runtime::spawn_blocking(move || {
        let base = unique_save_base("pm3-trace")?;
        let command = format!("trace save -f {base}");
        save_client_output(&session, &home, &target, &base, &command, 180)
    })
    .await
    .map_err(|error| format!("Сохранение прервано: {error}"))?
}

#[tauri::command]
pub async fn data_save(state: State<'_, AppState>, path: String) -> Result<SaveReport, String> {
    let session = write_session(&state)?;
    let home = client_home(&state)?;
    let target = PathBuf::from(path);
    tauri::async_runtime::spawn_blocking(move || {
        let base = unique_save_base("pm3-signal")?;
        let command = format!("data save -f {base}");
        save_client_output(&session, &home, &target, &base, &command, 60)
    })
    .await
    .map_err(|error| format!("Сохранение прервано: {error}"))?
}

#[tauri::command]
pub fn pick_ndef_file() -> Option<String> {
    rfd::FileDialog::new()
        .add_filter("NDEF / binary", &["ndef", "bin", "txt"])
        .set_title("Выберите NDEF-файл")
        .pick_file()
        .map(|path| path.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn pick_firmware_file() -> Option<String> {
    rfd::FileDialog::new()
        .add_filter("Firmware image", &["elf", "bin"])
        .set_title("Выберите образ прошивки")
        .pick_file()
        .map(|path| path.to_string_lossy().into_owned())
}

fn validate_firmware_file(path: &str, label: &str) -> Result<(), String> {
    let path = Path::new(path);
    let meta = std::fs::metadata(path)
        .map_err(|error| format!("{label}: не удалось прочитать файл: {error}"))?;
    if !meta.is_file() {
        return Err(format!("{label}: это не файл"));
    }
    if meta.len() == 0 || meta.len() > 4 * 1024 * 1024 {
        return Err(format!("{label}: размер должен быть от 1 байта до 4 МБ"));
    }
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if extension != "elf" && extension != "bin" {
        return Err(format!("{label}: ожидается файл .elf или .bin"));
    }
    Ok(())
}

#[tauri::command]
pub async fn flash_firmware(
    state: State<'_, AppState>,
    firmware: String,
    bootrom: Option<String>,
    unlock_bootloader: bool,
) -> Result<String, String> {
    if state.recipe_active() {
        return Err("Сейчас выполняется рецепт. Остановите его перед прошивкой.".into());
    }
    validate_firmware_file(&firmware, "Прошивка")?;
    if let Some(path) = bootrom.as_deref().filter(|path| !path.trim().is_empty()) {
        validate_firmware_file(path, "Bootrom")?;
    }

    let settings = state
        .settings
        .lock()
        .map(|settings| settings.clone())
        .map_err(|_| "Не удалось прочитать настройки".to_string())?;
    let client = paths::resolve_client_path(&settings.client_path)
        .ok_or_else(|| "proxmark3.exe не найден. Укажите путь в настройках.".to_string())?;
    if settings.port.trim().is_empty() {
        return Err("Сначала выберите COM-порт или подключитесь к устройству.".into());
    }

    if let Ok(mut session) = state.session.lock() {
        if let Some(existing) = session.take() {
            existing.shutdown();
        }
    }

    let mut args: Vec<String> = Vec::new();
    if !settings.port.trim().is_empty() {
        args.push("-p".into());
        args.push(settings.port.trim().into());
    }
    args.push("--flash".into());
    if unlock_bootloader {
        args.push("--unlock-bootloader".into());
    }
    if let Some(bootrom) = bootrom.filter(|path| !path.trim().is_empty()) {
        args.push("--image".into());
        args.push(bootrom);
    }
    args.push("--image".into());
    args.push(firmware);

    let client = client.to_path_buf();
    let args: Vec<String> = args;
    let result = tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(std::time::Duration::from_millis(700));
        let borrowed: Vec<&str> = args.iter().map(String::as_str).collect();
        paths::run_client_command_checked(&client, &borrowed)
    })
    .await
    .map_err(|error| format!("Прошивка прервана: {error}"))?;
    result.map_err(|error| format!("Ошибка прошивки: {error}"))
}

#[tauri::command]
pub fn run_interactive(state: State<'_, AppState>, command: String) -> Result<u64, String> {
    if state.recipe_active() {
        return Err("Сейчас выполняется рецепт. Остановите его или дождитесь завершения.".into());
    }
    let session = state
        .session
        .lock()
        .map_err(|_| "Не удалось получить сессию".to_string())?
        .clone()
        .ok_or_else(|| "Нет подключения".to_string())?;
    session.run_interactive(&command)
}

#[tauri::command]
pub fn send_terminal_line(state: State<'_, AppState>, line: String) -> Result<(), String> {
    if state.recipe_active() {
        return Err("Сейчас выполняется рецепт. Остановите его или дождитесь завершения.".into());
    }
    let session = state
        .session
        .lock()
        .map_err(|_| "Не удалось получить сессию".to_string())?
        .clone()
        .ok_or_else(|| "Нет подключения".to_string())?;
    session.send_raw(&line)
}

#[tauri::command]
pub fn finish_interactive(
    state: State<'_, AppState>,
    id: u64,
    success: bool,
) -> Result<(), String> {
    let session = state
        .session
        .lock()
        .map_err(|_| "Не удалось получить сессию".to_string())?
        .clone()
        .ok_or_else(|| "Нет подключения".to_string())?;
    session.finish_interactive(id, success)
}

#[tauri::command]
pub fn get_catalog(state: State<'_, AppState>) -> Result<CatalogResult, String> {
    state
        .catalog
        .lock()
        .map(|c| c.clone())
        .map_err(|_| "Не удалось прочитать каталог".to_string())
}

#[tauri::command]
pub fn refresh_catalog(
    state: State<'_, AppState>,
    full_help: Option<bool>,
) -> Result<CatalogResult, String> {
    let settings = state
        .settings
        .lock()
        .map(|s| s.clone())
        .map_err(|_| "Не удалось прочитать настройки".to_string())?;
    let path = paths::resolve_client_path(&settings.client_path)
        .ok_or_else(|| "proxmark3.exe не найден. Укажите путь в настройках.".to_string())?;

    let mut result = catalog::load_catalog(&path, full_help.unwrap_or(false))?;

    // Keep help that was already loaded for commands that still exist, so a
    // quick `-t` refresh does not throw away the `--fulltext` data.
    if let Ok(previous) = state.catalog.lock() {
        for command in &mut result.commands {
            if command.help.is_none() {
                if let Some(previous_command) = previous
                    .commands
                    .iter()
                    .find(|candidate| candidate.path == command.path)
                {
                    command.help = previous_command.help.clone();
                }
            }
        }
    }

    *state
        .catalog
        .lock()
        .map_err(|_| "Не удалось обновить каталог".to_string())? = result.clone();
    let _ = state.app.emit("catalog-updated", &result);
    Ok(result)
}

#[tauri::command]
pub fn list_operations(
    state: State<'_, AppState>,
    limit: Option<u32>,
) -> Result<Vec<Operation>, String> {
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Хранилище занято".to_string())?;
    storage
        .list_operations(limit.unwrap_or(100).clamp(1, 1000))
        .map_err(|e| format!("Не удалось прочитать операции: {e}"))
}

#[tauri::command]
pub fn clear_operations(state: State<'_, AppState>) -> Result<(), String> {
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Хранилище занято".to_string())?;
    storage
        .clear_operations()
        .map_err(|e| format!("Не удалось очистить операции: {e}"))
}

fn dump_roots(state: &AppState) -> Vec<std::path::PathBuf> {
    let mut roots = vec![
        state.dumps_dir.clone(),
        state.data_dir.join("traces"),
        state.data_dir.join(".proxmark3").join("dumps"),
    ];

    let settings = state
        .settings
        .lock()
        .map(|settings| settings.clone())
        .unwrap_or_default();
    if let Some(client_dir) = std::path::Path::new(&settings.client_path).parent() {
        let home = client_dir.join(".proxmarkstudio");
        roots.extend([
            client_dir.join("dumps"),
            client_dir.join(".proxmark3").join("dumps"),
            home.clone(),
            home.join("dumps"),
            home.join(".proxmark3").join("dumps"),
            home.join("traces"),
            home.join(".proxmark3").join("traces"),
        ]);
    }
    roots
}

#[tauri::command]
pub fn list_dumps(state: State<'_, AppState>) -> Vec<DumpFile> {
    let mut dumps = Vec::new();
    for dir in dump_roots(&state) {
        if dir.is_dir() {
            dumps.extend(paths::list_dumps(&dir));
        }
    }

    dumps.sort_by(|a, b| b.modified.cmp(&a.modified));
    let mut seen = std::collections::HashSet::new();
    dumps.retain(|dump| seen.insert(dump.path.clone()));
    dumps.truncate(500);
    dumps
}

#[tauri::command]
pub fn delete_dump(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let file = std::path::PathBuf::from(&path);
    if !file.is_file() {
        return Err("Файл дампа не найден".into());
    }
    if file
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case("preferences.json"))
    {
        return Err("Этот файл не является дампом".into());
    }
    let extension = file
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !matches!(
        extension.as_str(),
        "bin" | "json" | "eml" | "nfc" | "rfid" | "trace" | "dic"
    ) {
        return Err("Этот файл не похож на дамп".into());
    }

    let canonical = file
        .canonicalize()
        .map_err(|error| format!("Не удалось проверить путь дампа: {error}"))?;
    let allowed = dump_roots(&state).into_iter().any(|root| {
        root.canonicalize()
            .map(|root| canonical.starts_with(root))
            .unwrap_or(false)
    });
    if !allowed {
        return Err("Удалять можно только файлы из каталогов дампов".into());
    }

    std::fs::remove_file(&canonical)
        .map_err(|error| format!("Не удалось удалить дамп: {error}"))?;
    if let Ok(storage) = state.storage.lock() {
        storage
            .clear_card_dump_path(&path)
            .map_err(|error| format!("Дамп удалён, но привязка карточки не очищена: {error}"))?;
    }
    Ok(())
}

fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let octets = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || octets[0] == 0
                || (octets[0] == 100 && (64..=127).contains(&octets[1]))
                || (octets[0] == 192 && octets[1] == 0 && octets[2] == 0)
                || (octets[0] == 198 && (18..=19).contains(&octets[1]))
                || (octets[0] == 192 && octets[1] == 0 && octets[2] == 2)
                || (octets[0] == 198 && octets[1] == 51 && octets[2] == 100)
                || (octets[0] == 203 && octets[1] == 0 && octets[2] == 113)
                || octets[0] >= 240
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_blocked_ip(IpAddr::V4(v4));
            }
            let segments = v6.segments();
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_unique_local()
                || v6.is_unicast_link_local()
                || v6.is_multicast()
                || (segments[0] == 0x2001 && segments[1] == 0x0db8)
        }
    }
}

fn host_is_blocked(host: &str) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    if host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".lan")
        || host.ends_with(".internal")
        || host.ends_with(".home")
        || host.ends_with(".corp")
    {
        return true;
    }
    let bare = host
        .strip_prefix('[')
        .and_then(|value| value.strip_suffix(']'))
        .unwrap_or(&host);
    bare.parse::<IpAddr>().map(is_blocked_ip).unwrap_or(false)
}

fn validate_public_url(raw: &str, require_https: bool) -> Result<reqwest::Url, String> {
    let url =
        reqwest::Url::parse(raw.trim()).map_err(|error| format!("Некорректный URL: {error}"))?;
    match url.scheme() {
        "https" => {}
        "http" if !require_https => {}
        "http" => return Err("Для загрузки нужен HTTPS".into()),
        _ => return Err("Разрешены только http(s)-ссылки".into()),
    }
    let host = url
        .host_str()
        .ok_or_else(|| "В URL нет хоста".to_string())?;
    if host_is_blocked(host) {
        return Err("Локальные и приватные адреса запрещены".into());
    }
    Ok(url)
}

#[tauri::command]
pub async fn fetch_text(url: String) -> Result<String, String> {
    let parsed = validate_public_url(&url, true)?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent(format!("Proxmark-Studio/{}", env!("CARGO_PKG_VERSION")))
        .https_only(true)
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if validate_public_url(attempt.url().as_str(), true).is_ok() {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()
        .map_err(|error| format!("HTTP-клиент: {error}"))?;
    let mut response = client
        .get(parsed)
        .header(
            reqwest::header::ACCEPT,
            "application/vnd.github+json, text/plain, */*",
        )
        .send()
        .await
        .map_err(|error| format!("Запрос не удался: {error}"))?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status()));
    }
    validate_public_url(response.url().as_str(), true)?;
    if let Some(length) = response.content_length() {
        if length > 4 * 1024 * 1024 {
            return Err("Ответ больше 4 МБ".into());
        }
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("Чтение ответа: {error}"))?
    {
        if bytes.len() + chunk.len() > 4 * 1024 * 1024 {
            return Err("Ответ больше 4 МБ".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    String::from_utf8(bytes).map_err(|_| "Ответ не является UTF-8 текстом".into())
}

#[tauri::command]
pub fn open_url(url: String) -> Result<(), String> {
    let parsed = validate_public_url(&url, false)?;
    let trimmed = parsed.as_str();
    #[cfg(windows)]
    {
        let rundll32 = std::env::var_os("SystemRoot")
            .map(|root| PathBuf::from(root).join("System32").join("rundll32.exe"))
            .unwrap_or_else(|| PathBuf::from("rundll32.exe"));
        std::process::Command::new(rundll32)
            .args(["url.dll,FileProtocolHandler", trimmed])
            .spawn()
            .map_err(|error| format!("Не удалось открыть ссылку: {error}"))?;
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|error| format!("Не удалось открыть ссылку: {error}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn open_data_dir(state: State<'_, AppState>) -> Result<(), String> {
    paths::open_path(&state.data_dir)
}

#[tauri::command]
pub fn open_dump(path: String) -> Result<(), String> {
    paths::open_path(std::path::Path::new(&path))
}

fn read_dump_inner(path: std::path::PathBuf) -> Result<DumpContent, String> {
    let meta =
        std::fs::metadata(&path).map_err(|error| format!("Не удалось прочитать дамп: {error}"))?;
    if !meta.is_file() {
        return Err("Это не файл дампа".into());
    }
    if meta.len() > 8 * 1024 * 1024 {
        return Err("Дамп больше 8 МБ — откройте его в HEX-редакторе".into());
    }
    let data =
        std::fs::read(&path).map_err(|error| format!("Не удалось прочитать дамп: {error}"))?;
    Ok(DumpContent {
        path: path.to_string_lossy().into_owned(),
        name: path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("dump.bin")
            .to_string(),
        size: meta.len(),
        data_b64: base64::engine::general_purpose::STANDARD.encode(data),
    })
}

#[tauri::command]
pub fn read_dump(path: String) -> Result<DumpContent, String> {
    read_dump_inner(std::path::PathBuf::from(path))
}

fn demo_mifare_classic_1k() -> Vec<u8> {
    let mut data = vec![0u8; 1024];
    let uid = [0x04u8, 0xA2, 0x1B, 0x2C];
    let bcc = uid.iter().fold(0u8, |acc, byte| acc ^ byte);
    data[..4].copy_from_slice(&uid);
    data[4] = bcc;
    data[5] = 0x08; // SAK: MIFARE Classic 1K
    data[6] = 0x00;
    data[7] = 0x04; // ATQA
    for byte in &mut data[8..16] {
        *byte = 0x62;
    }

    for sector in 0..16 {
        let base = sector * 64;
        for block in 1..3 {
            let offset = base + block * 16;
            for index in 0..16 {
                data[offset + index] = ((sector * 32 + block * 16 + index) % 251) as u8;
            }
        }
        let trailer = base + 48;
        data[trailer..trailer + 6].fill(0xFF);
        data[trailer + 6..trailer + 10].copy_from_slice(&[0xFF, 0x07, 0x80, 0x69]);
        data[trailer + 10..trailer + 16].fill(0xFF);
    }
    data
}

#[tauri::command]
pub fn create_demo_dump(state: State<'_, AppState>) -> Result<DumpContent, String> {
    std::fs::create_dir_all(&state.dumps_dir)
        .map_err(|error| format!("Не удалось создать каталог дампов: {error}"))?;
    let path = state.dumps_dir.join("demo-mifare-classic-1k.bin");
    std::fs::write(&path, demo_mifare_classic_1k())
        .map_err(|error| format!("Не удалось записать демо-дамп: {error}"))?;
    read_dump_inner(path)
}

fn parse_dictionary_keys(text: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut keys = Vec::new();
    for raw in text.lines() {
        let line = raw.trim().trim_start_matches('\u{feff}');
        if line.is_empty() || line.starts_with('#') || line.starts_with("//") {
            continue;
        }
        let line = line.split('#').next().unwrap_or("").trim();
        for token in line.split_whitespace() {
            if !token
                .chars()
                .all(|c| c.is_ascii_hexdigit() || c == ':' || c == '-')
            {
                continue;
            }
            let cleaned: String = token.chars().filter(|c| c.is_ascii_hexdigit()).collect();
            if cleaned.len() < 8 || cleaned.len() > 128 || !cleaned.len().is_multiple_of(2) {
                continue;
            }
            let key = cleaned.to_ascii_uppercase();
            if seen.insert(key.clone()) {
                keys.push(key);
            }
        }
    }
    keys
}

fn dictionary_slug(name: &str) -> String {
    let base = name
        .trim_end_matches(".dic")
        .trim_end_matches(".txt")
        .trim_end_matches(".DIC")
        .trim_end_matches(".TXT");
    let mut slug = String::new();
    for ch in base.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
        } else if (ch == '-' || ch == '_' || ch.is_whitespace()) && !slug.ends_with('-') {
            slug.push('-');
        }
    }
    let slug = slug.trim_matches('-');
    if slug.is_empty() {
        "dictionary".to_string()
    } else {
        slug.to_string()
    }
}

fn save_dictionary(
    state: &AppState,
    name: &str,
    source: &str,
    keys: &[String],
) -> Result<DictionaryInfo, String> {
    if keys.is_empty() {
        return Err("В словаре не найдено ни одного валидного ключа".into());
    }
    if keys.len() > 1_000_000 {
        return Err("Слишком большой словарь (больше 1 000 000 ключей)".into());
    }
    std::fs::create_dir_all(&state.dictionaries_dir)
        .map_err(|error| format!("Не удалось создать каталог словарей: {error}"))?;
    let mut path = state
        .dictionaries_dir
        .join(format!("{}.dic", dictionary_slug(name)));
    if path.exists() {
        path = state.dictionaries_dir.join(format!(
            "{}-{}.dic",
            dictionary_slug(name),
            proxmark_studio_core::clock::now_millis()
        ));
    }
    let content = format!("{}\n", keys.join("\n"));
    std::fs::write(&path, content)
        .map_err(|error| format!("Не удалось записать словарь: {error}"))?;

    let storage = state
        .storage
        .lock()
        .map_err(|_| "Хранилище занято".to_string())?;
    storage
        .add_dictionary(
            name,
            source,
            &path.to_string_lossy(),
            i64::try_from(keys.len()).unwrap_or(i64::MAX),
        )
        .map_err(|error| format!("Не удалось сохранить словарь в базе: {error}"))
}

#[tauri::command]
pub fn list_dictionaries(state: State<'_, AppState>) -> Result<Vec<DictionaryInfo>, String> {
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Хранилище занято".to_string())?;
    storage
        .list_dictionaries()
        .map_err(|error| format!("Не удалось прочитать словари: {error}"))
}

#[tauri::command]
pub fn add_dictionary_text(
    state: State<'_, AppState>,
    name: String,
    text: String,
    source: Option<String>,
) -> Result<DictionaryInfo, String> {
    if text.len() > 25 * 1024 * 1024 {
        return Err("Текст словаря больше 25 МБ".into());
    }
    let keys = parse_dictionary_keys(&text);
    let name = name.trim();
    let name = if name.is_empty() {
        "Пользовательский словарь"
    } else {
        name
    };
    save_dictionary(&state, name, source.as_deref().unwrap_or("manual"), &keys)
}

#[tauri::command]
pub fn pick_dictionary_file() -> Option<String> {
    rfd::FileDialog::new()
        .add_filter("Dictionary", &["dic", "txt"])
        .set_title("Выберите словарь ключей")
        .pick_file()
        .map(|path| path.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn import_dictionary_file(
    state: State<'_, AppState>,
    path: String,
    name: Option<String>,
) -> Result<DictionaryInfo, String> {
    let file_path = std::path::PathBuf::from(&path);
    let meta = std::fs::metadata(&file_path)
        .map_err(|error| format!("Не удалось прочитать файл словаря: {error}"))?;
    if meta.len() > 25 * 1024 * 1024 {
        return Err("Файл словаря больше 25 МБ".into());
    }
    let text = std::fs::read_to_string(&file_path)
        .map_err(|error| format!("Не удалось прочитать файл словаря: {error}"))?;
    let inferred_name = file_path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("Импортированный словарь");
    let keys = parse_dictionary_keys(&text);
    save_dictionary(
        &state,
        name.as_deref().unwrap_or(inferred_name),
        "file",
        &keys,
    )
}

#[tauri::command]
pub fn read_dictionary(
    state: State<'_, AppState>,
    id: i64,
    limit: Option<u32>,
) -> Result<DictionaryContent, String> {
    let info = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Хранилище занято".to_string())?;
        storage
            .get_dictionary(id)
            .map_err(|error| format!("Не удалось найти словарь: {error}"))?
            .ok_or_else(|| "Словарь не найден".to_string())?
    };
    let text = std::fs::read_to_string(&info.path)
        .map_err(|error| format!("Не удалось прочитать файл словаря: {error}"))?;
    let keys = parse_dictionary_keys(&text);
    let limit = limit.unwrap_or(5000).clamp(1, 20_000) as usize;
    Ok(DictionaryContent {
        keys: keys.into_iter().take(limit).collect(),
        total: info.key_count,
        info,
    })
}

#[tauri::command]
pub fn list_builtin_recipes() -> Vec<Recipe> {
    recipes::builtin_recipes()
}

#[tauri::command]
pub fn list_recipes(state: State<'_, AppState>) -> Result<Vec<Recipe>, String> {
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Хранилище занято".to_string())?;
    storage
        .list_recipes()
        .map_err(|error| format!("Не удалось прочитать рецепты: {error}"))
}

#[tauri::command]
pub fn save_recipe(state: State<'_, AppState>, recipe: Recipe) -> Result<Recipe, String> {
    let mut recipe = recipe;
    recipes::validate_body(&recipe.body)?;
    if recipe.name.trim().is_empty() {
        recipe.name = "Мой рецепт".into();
    }
    if recipe.id.trim().is_empty() {
        recipe.id = new_recipe_id();
    }
    if !recipe.id.starts_with("user:") {
        recipe.id = new_recipe_id();
    }
    recipe.builtin = false;
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Хранилище занято".to_string())?;
    storage
        .save_recipe(&recipe)
        .map_err(|error| format!("Не удалось сохранить рецепт: {error}"))
}

#[tauri::command]
pub fn delete_recipe(state: State<'_, AppState>, id: String) -> Result<(), String> {
    if !id.starts_with("user:") {
        return Err("Встроенный рецепт нельзя удалить".into());
    }
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Хранилище занято".to_string())?;
    storage
        .delete_recipe(&id)
        .map_err(|error| format!("Не удалось удалить рецепт: {error}"))
}

fn new_recipe_id() -> String {
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_millis())
        .unwrap_or(0);
    format!("user:{millis}")
}

#[derive(Serialize, Deserialize)]
struct RecipeExport {
    app: String,
    version: u32,
    recipes: Vec<Recipe>,
}

#[tauri::command]
pub fn export_recipes(state: State<'_, AppState>) -> Result<Option<String>, String> {
    let list = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Хранилище занято".to_string())?;
        storage
            .list_recipes()
            .map_err(|error| format!("Не удалось прочитать рецепты: {error}"))?
    };
    if list.is_empty() {
        return Err("Нет пользовательских рецептов для экспорта".into());
    }
    let Some(path) = rfd::FileDialog::new()
        .add_filter("PM3 recipes", &["json"])
        .set_file_name("pm3-recipes.json")
        .set_title("Экспорт рецептов")
        .save_file()
    else {
        return Ok(None);
    };
    let payload = RecipeExport {
        app: "Proxmark Studio".into(),
        version: 1,
        recipes: list,
    };
    let text = serde_json::to_string_pretty(&payload)
        .map_err(|error| format!("Не удалось сформировать JSON: {error}"))?;
    std::fs::write(&path, text).map_err(|error| format!("Не удалось записать файл: {error}"))?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[tauri::command]
pub fn import_recipes(state: State<'_, AppState>) -> Result<Option<usize>, String> {
    let Some(path) = rfd::FileDialog::new()
        .add_filter("PM3 recipes", &["json"])
        .set_title("Импорт рецептов")
        .pick_file()
    else {
        return Ok(None);
    };
    let meta =
        std::fs::metadata(&path).map_err(|error| format!("Не удалось прочитать файл: {error}"))?;
    if meta.len() > 5 * 1024 * 1024 {
        return Err("Файл рецептов больше 5 МБ".into());
    }
    let text = std::fs::read_to_string(&path)
        .map_err(|error| format!("Не удалось прочитать файл: {error}"))?;
    if text.len() > 5 * 1024 * 1024 {
        return Err("Файл рецептов больше 5 МБ".into());
    }
    let imported: Vec<Recipe> = match serde_json::from_str::<RecipeExport>(&text) {
        Ok(payload) => payload.recipes,
        Err(_) => serde_json::from_str::<Vec<Recipe>>(&text)
            .map_err(|error| format!("Файл не похож на экспорт рецептов: {error}"))?,
    };
    if imported.len() > 200 {
        return Err("В файле больше 200 рецептов".into());
    }
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Хранилище занято".to_string())?;
    let mut saved = 0usize;
    let base = new_recipe_id();
    for (index, mut recipe) in imported.into_iter().enumerate() {
        recipe.id = if index == 0 {
            base.clone()
        } else {
            format!("{base}-{index}")
        };
        recipe.builtin = false;
        recipe.updated_at = String::new();
        if recipe.name.trim().is_empty() {
            recipe.name = format!("Импортированный рецепт {}", index + 1);
        }
        recipes::validate_body(&recipe.body)
            .map_err(|error| format!("Рецепт «{}»: {error}", recipe.name))?;
        storage
            .save_recipe(&recipe)
            .map_err(|error| format!("Не удалось сохранить рецепт: {error}"))?;
        saved += 1;
    }
    Ok(Some(saved))
}

#[tauri::command]
pub fn run_recipe(
    state: State<'_, AppState>,
    body: RecipeBody,
    values: HashMap<String, String>,
    name: Option<String>,
) -> Result<u64, String> {
    if state.recipe_active() {
        return Err(
            "Уже выполняется другой рецепт. Дождитесь завершения или остановите его.".into(),
        );
    }
    let session = state
        .session
        .lock()
        .map_err(|_| "Не удалось получить сессию".to_string())?
        .clone()
        .ok_or_else(|| "Нет подключения".to_string())?;

    let title = name
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "Рецепт".into());

    let steps = recipes::render_steps(&body, &values)?;
    let run_id = state.next_recipe_run.fetch_add(1, Ordering::SeqCst) + 1;
    let control = Arc::new(recipes::RunControl::new());
    state
        .recipe_runs
        .lock()
        .map_err(|_| "Не удалось запустить рецепт".to_string())?
        .insert(run_id, Arc::clone(&control));

    let operation_id = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Хранилище занято".to_string())?;
        storage
            .start_operation("recipe", &format!("Рецепт: {title}"))
            .ok()
    };

    let runs = Arc::clone(&state.recipe_runs);
    let storage = Arc::clone(&state.storage);
    let app = state.app.clone();
    std::thread::spawn(move || {
        let summary = recipes::execute(&session, run_id, &steps, &control, |event| {
            let _ = app.emit("pm3-recipe", &event);
        });
        if let (Some(operation_id), Ok(storage)) = (operation_id, storage.lock()) {
            let (result, error) = if summary.status == "success" {
                (
                    Some(format!(
                        "Выполнено {} из {}",
                        summary.completed, summary.total
                    )),
                    None,
                )
            } else {
                (None, Some(summary.message.clone()))
            };
            let _ = storage.finish_operation(
                operation_id,
                &summary.status,
                result.as_deref(),
                error.as_deref(),
            );
        }
        let _ = app.emit("operations-updated", ());
        if let Ok(mut guard) = runs.lock() {
            guard.remove(&run_id);
        }
    });

    Ok(run_id)
}

#[tauri::command]
pub fn cancel_recipe(state: State<'_, AppState>, run_id: u64) -> Result<(), String> {
    let control = state
        .recipe_runs
        .lock()
        .map_err(|_| "Не удалось найти рецепт".to_string())?
        .get(&run_id)
        .cloned()
        .ok_or_else(|| "Рецепт не запущен".to_string())?;
    control.cancel();
    if let Ok(guard) = state.session.lock() {
        if let Some(session) = guard.as_ref() {
            session.kill("Рецепт остановлен");
        }
    }
    Ok(())
}

#[tauri::command]
pub fn resume_recipe(state: State<'_, AppState>, run_id: u64) -> Result<(), String> {
    let control = state
        .recipe_runs
        .lock()
        .map_err(|_| "Не удалось найти рецепт".to_string())?
        .get(&run_id)
        .cloned()
        .ok_or_else(|| "Рецепт не запущен".to_string())?;
    control.resume();
    Ok(())
}

#[tauri::command]
pub fn list_cards(state: State<'_, AppState>) -> Result<Vec<Card>, String> {
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Хранилище занято".to_string())?;
    storage
        .list_cards()
        .map_err(|error| format!("Не удалось прочитать карточки карт: {error}"))
}

#[tauri::command]
pub fn save_card(state: State<'_, AppState>, card: Card) -> Result<Card, String> {
    let mut card = card;
    if card.name.trim().is_empty() {
        card.name = "Карта".into();
    }
    if card.uid.trim().is_empty() {
        card.uid = "—".into();
    }
    if card.kind.trim().is_empty() {
        card.kind = "Неизвестно".into();
    }
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Хранилище занято".to_string())?;
    storage
        .save_card(&card)
        .map_err(|error| format!("Не удалось сохранить карточку: {error}"))
}

#[tauri::command]
pub fn delete_card(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Хранилище занято".to_string())?;
    storage
        .delete_card(id)
        .map_err(|error| format!("Не удалось удалить карточку: {error}"))
}

#[tauri::command]
pub fn compare_dumps(
    left: String,
    right: String,
    block_size: Option<u64>,
    max_blocks: Option<usize>,
) -> Result<dump_tools::DumpComparison, String> {
    let max_blocks = max_blocks.unwrap_or(200).clamp(1, 2000);
    dump_tools::compare(&left, &right, block_size.unwrap_or(16), max_blocks)
}

#[tauri::command]
pub fn guess_dump(path: String) -> Result<dump_tools::DumpCardInfo, String> {
    dump_tools::guess_card(&path)
}

#[tauri::command]
pub fn extract_dump_keys(path: String) -> Result<Vec<String>, String> {
    dump_tools::extract_keys(&path)
}

#[tauri::command]
pub fn save_dump_keys(
    state: State<'_, AppState>,
    path: String,
    name: Option<String>,
) -> Result<DictionaryInfo, String> {
    let keys = dump_tools::extract_keys(&path)?;
    if keys.is_empty() {
        return Err("В дампе не найдены ключи MIFARE (sector trailer)".into());
    }
    let stem = std::path::Path::new(&path)
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("dump");
    let name = name
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| format!("Ключи {stem}"));
    save_dictionary(&state, &name, "dump", &keys)
}

#[tauri::command]
pub fn export_dump_for_cu(path: String) -> Result<Option<String>, String> {
    let meta =
        std::fs::metadata(&path).map_err(|error| format!("Не удалось прочитать дамп: {error}"))?;
    if meta.len() > 64 * 1024 * 1024 {
        return Err("Дамп больше 64 МБ".into());
    }
    let data =
        std::fs::read(&path).map_err(|error| format!("Не удалось прочитать дамп: {error}"))?;
    let payload = dump_tools::cu_json(&data)?;
    let uid: String = data
        .iter()
        .take(4)
        .map(|byte| format!("{byte:02X}"))
        .collect();
    let Some(target) = rfd::FileDialog::new()
        .add_filter("Chameleon Ultra GUI", &["json"])
        .set_file_name(format!("cu-{uid}.json"))
        .set_title("Экспорт для Chameleon Ultra GUI")
        .save_file()
    else {
        return Ok(None);
    };
    let text = serde_json::to_string_pretty(&payload)
        .map_err(|error| format!("Не удалось сформировать JSON: {error}"))?;
    std::fs::write(&target, text).map_err(|error| format!("Не удалось записать JSON: {error}"))?;
    Ok(Some(target.to_string_lossy().into_owned()))
}

#[tauri::command]
pub fn delete_dictionary(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    let path = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Хранилище занято".to_string())?;
        storage
            .delete_dictionary(id)
            .map_err(|error| format!("Не удалось удалить словарь: {error}"))?
    };
    if let Some(path) = path {
        let _ = std::fs::remove_file(path);
    }
    Ok(())
}

#[cfg(test)]
mod security_tests {
    use super::*;

    #[test]
    fn blocks_local_and_trailing_dot_hosts() {
        assert!(host_is_blocked("localhost"));
        assert!(host_is_blocked("localhost."));
        assert!(host_is_blocked("printer.local"));
        assert!(host_is_blocked("router.lan"));
        assert!(host_is_blocked("metadata.google.internal"));
        assert!(!host_is_blocked("api.github.com"));
        assert!(!host_is_blocked("example.com."));
    }

    #[test]
    fn blocks_private_and_mapped_ips() {
        assert!(is_blocked_ip("127.0.0.1".parse().unwrap()));
        assert!(is_blocked_ip("10.0.0.1".parse().unwrap()));
        assert!(is_blocked_ip("169.254.169.254".parse().unwrap()));
        assert!(is_blocked_ip("::1".parse().unwrap()));
        assert!(is_blocked_ip("fd00::1".parse().unwrap()));
        assert!(is_blocked_ip("::ffff:127.0.0.1".parse().unwrap()));
        assert!(!is_blocked_ip("1.1.1.1".parse().unwrap()));
        assert!(!is_blocked_ip("2606:4700:4700::1111".parse().unwrap()));
    }

    #[test]
    fn rejects_private_urls() {
        assert!(validate_public_url("https://[::1]/", true).is_err());
        assert!(validate_public_url("https://127.0.0.1./", true).is_err());
        assert!(validate_public_url("http://example.com/", true).is_err());
        assert!(validate_public_url("https://example.com/", true).is_ok());
    }
}
