use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use serde::Serialize;

use proxmark_studio_core::adapter::{EventSink, JobResult, Pm3Event, Pm3Session};
use proxmark_studio_core::dump::{self, DumpCardInfo, DumpComparison};
use proxmark_studio_core::models::{
    AppSettings, DictionaryContent, DictionaryInfo, DumpFile, PortInfo, SessionState,
};
use proxmark_studio_core::paths;
use proxmark_studio_core::ports;
use proxmark_studio_core::storage::Storage;

pub mod acl;
pub mod key_recovery;
pub mod safe_write;
pub mod safety;

pub use acl::DumpAcl;
pub use key_recovery::KeyRecoveryRequest;
pub use safe_write::{NdefPayload, SafeWriteReport};

#[derive(Debug, Clone, Serialize)]
pub struct DeviceStatus {
    pub settings: AppSettings,
    pub ports: Vec<PortInfo>,
    pub session: Option<SessionState>,
    pub client_found: bool,
    pub data_dir: String,
    pub dumps_dir: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct CommandResult {
    pub command: String,
    pub success: bool,
    pub status: String,
    pub output: Vec<String>,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DumpDetails {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub data_b64: Option<String>,
    pub card: Option<DumpCardInfo>,
    pub acl: Option<DumpAcl>,
}

#[derive(Default)]
struct CaptureSink {
    lines: Mutex<Vec<String>>,
}

impl CaptureSink {
    fn clear(&self) {
        if let Ok(mut lines) = self.lines.lock() {
            lines.clear();
        }
    }

    fn take(&self) -> Vec<String> {
        self.lines
            .lock()
            .map(|mut lines| std::mem::take(&mut *lines))
            .unwrap_or_default()
    }
}

impl EventSink for CaptureSink {
    fn emit(&self, event: Pm3Event) {
        if let Pm3Event::Output { line, .. } = event {
            if line.contains("__PROXMARK_STUDIO_DONE_") || line.contains("pm3 -->") {
                return;
            }
            if let Ok(mut lines) = self.lines.lock() {
                if lines.len() < 10_000 {
                    lines.push(line);
                }
            }
        }
    }
}

pub struct Ops {
    data_dir: PathBuf,
    dumps_dir: PathBuf,
    dictionaries_dir: PathBuf,
    settings: Mutex<AppSettings>,
    storage: Mutex<Storage>,
    session: Mutex<Option<Arc<Pm3Session>>>,
    sink: Arc<CaptureSink>,
    run_lock: Mutex<()>,
}

impl Ops {
    pub fn open() -> Result<Self, String> {
        let data_dir = paths::app_data_dir();
        paths::migrate_legacy_data(&data_dir);
        std::fs::create_dir_all(&data_dir)
            .map_err(|error| format!("Не удалось создать каталог данных: {error}"))?;
        let dumps_dir = paths::dumps_dir(&data_dir);
        std::fs::create_dir_all(&dumps_dir)
            .map_err(|error| format!("Не удалось создать каталог дампов: {error}"))?;
        let dictionaries_dir = data_dir.join("dictionaries");
        std::fs::create_dir_all(&dictionaries_dir)
            .map_err(|error| format!("Не удалось создать каталог словарей: {error}"))?;

        let storage = Storage::open(&data_dir.join("proxmarkstudio.db"))
            .map_err(|error| format!("Не удалось открыть базу: {error}"))?;
        if let Some(old_dir) = paths::legacy_data_prefix() {
            let _ = storage
                .rewrite_legacy_paths(&old_dir.to_string_lossy(), &data_dir.to_string_lossy());
        }
        let settings = storage
            .load_settings()
            .map_err(|error| format!("Не удалось загрузить настройки: {error}"))?
            .unwrap_or_default();

        Ok(Self {
            data_dir,
            dumps_dir,
            dictionaries_dir,
            settings: Mutex::new(settings),
            storage: Mutex::new(storage),
            session: Mutex::new(None),
            sink: Arc::new(CaptureSink::default()),
            run_lock: Mutex::new(()),
        })
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn dumps_dir(&self) -> &Path {
        &self.dumps_dir
    }

    pub fn settings(&self) -> AppSettings {
        self.settings
            .lock()
            .map(|settings| settings.clone())
            .unwrap_or_default()
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        let storage = self
            .storage
            .lock()
            .map_err(|_| "Хранилище занято".to_string())?;
        storage
            .save_settings(settings)
            .map_err(|error| format!("Не удалось сохранить настройки: {error}"))?;
        drop(storage);
        let mut guard = self
            .settings
            .lock()
            .map_err(|_| "Настройки заняты".to_string())?;
        *guard = settings.clone();
        Ok(())
    }

    pub fn list_ports(&self) -> Vec<PortInfo> {
        ports::list_ports()
    }

    pub fn device_status(&self) -> DeviceStatus {
        let settings = self.settings();
        let session = self.session.lock().ok().and_then(|guard| {
            let session = guard.as_ref()?;
            if !session.is_running() {
                return None;
            }
            let offline = session.is_offline();
            Some(SessionState {
                status: if offline { "offline" } else { "connected" }.into(),
                message: if offline {
                    "Плата не найдена — клиент работает в OFFLINE-режиме".into()
                } else {
                    "Клиент запущен".into()
                },
                port: settings.port.clone(),
                client_path: settings.client_path.clone(),
                mock: settings.use_mock,
                started_at: session.started_at().to_string(),
            })
        });
        let client_found = if settings.use_mock {
            paths::resolve_mock_path().is_some()
        } else {
            paths::resolve_client_path(&settings.client_path).is_some()
        };
        DeviceStatus {
            settings,
            ports: self.list_ports(),
            session,
            client_found,
            data_dir: self.data_dir.to_string_lossy().into_owned(),
            dumps_dir: self.dumps_dir.to_string_lossy().into_owned(),
        }
    }

    fn ensure_session(&self) -> Result<Arc<Pm3Session>, String> {
        let mut guard = self
            .session
            .lock()
            .map_err(|_| "Сессия занята".to_string())?;
        if let Some(session) = guard.as_ref() {
            if session.is_running() {
                return Ok(session.clone());
            }
        }

        let mut settings = self.settings();
        if settings.use_mock {
            let path =
                paths::resolve_mock_path().ok_or_else(|| "Mock-клиент не найден".to_string())?;
            settings.client_path = path.to_string_lossy().into_owned();
        } else {
            let path = paths::resolve_client_path(&settings.client_path).ok_or_else(|| {
                "Клиент proxmark3.exe не найден. Укажите client_path в настройках Proxmark Studio."
                    .to_string()
            })?;
            settings.client_path = path.to_string_lossy().into_owned();
        }

        if settings.port.trim().is_empty() {
            if let Some(port) = self.list_ports().into_iter().find(|port| {
                port.vid == Some(0x9AC4)
                    || port.description.to_ascii_lowercase().contains("proxmark")
            }) {
                settings.port = port.name;
            }
        }

        let session = Pm3Session::start(settings, self.data_dir.clone(), self.sink.clone())?;
        *guard = Some(session.clone());
        Ok(session)
    }

    pub fn run_command(
        &self,
        command: &str,
        timeout_secs: Option<u64>,
        confirm: bool,
    ) -> Result<CommandResult, String> {
        let command = command.trim();
        if command.is_empty() {
            return Err("Пустая команда".into());
        }
        if command.starts_with('!') {
            return Err("Shell-escape команды запрещены".into());
        }
        let class = safety::classify(command);
        if !matches!(class, safety::CommandClass::ReadOnly) && !confirm {
            return Err(format!(
                "Команда требует confirm=true ({class:?}): {command}"
            ));
        }

        let _run_guard = self
            .run_lock
            .lock()
            .map_err(|_| "Команда уже выполняется".to_string())?;
        let session = self.ensure_session()?;
        if session.is_offline() {
            return Err("Клиент в OFFLINE-режиме: плата не найдена".into());
        }

        self.sink.clear();
        let started = Instant::now();
        let configured = self.settings().command_timeout_secs;
        let timeout = timeout_secs.unwrap_or(configured).clamp(1, 3600);
        let id = session.run_tracked(command, Some(timeout))?;
        let result = session.wait_job(id, Duration::from_secs(timeout + 10));
        let output = self.sink.take();

        let (success, status, message) = match result {
            Ok(JobResult::Success) => (true, "success", None),
            Ok(JobResult::Error) => (
                false,
                "error",
                Some("Команда завершилась с ошибкой".to_string()),
            ),
            Ok(JobResult::Timeout) => {
                session.kill("Таймаут команды");
                (false, "timeout", Some("Таймаут команды".to_string()))
            }
            Ok(JobResult::Aborted) => (false, "aborted", Some("Команда прервана".to_string())),
            Err(error) => {
                session.kill("Ошибка команды");
                (false, "error", Some(error))
            }
        };

        if let Ok(storage) = self.storage.lock() {
            if let Ok(operation_id) = storage.start_operation("mcp", command) {
                let _ = storage.finish_operation(
                    operation_id,
                    status,
                    output.last().map(String::as_str),
                    message.as_deref(),
                );
            }
        }

        Ok(CommandResult {
            command: command.to_string(),
            success,
            status: status.to_string(),
            output,
            elapsed_ms: started.elapsed().as_millis() as u64,
        })
    }

    pub fn client_home(&self) -> Result<PathBuf, String> {
        let settings = self.settings();
        let client = if settings.use_mock {
            paths::resolve_mock_path()
        } else {
            paths::resolve_client_path(&settings.client_path)
        }
        .ok_or_else(|| "Клиент proxmark3.exe не найден".to_string())?;
        let dir = client
            .parent()
            .ok_or_else(|| "Не удалось определить папку клиента".to_string())?;
        Ok(dir.join(".proxmarkstudio"))
    }

    pub fn safe_write_mifare(
        &self,
        dump_path: &str,
        key_path: Option<&str>,
        force: bool,
        confirm: bool,
    ) -> Result<SafeWriteReport, String> {
        if !confirm {
            return Err("Safe Write требует confirm=true".into());
        }
        let _run_guard = self
            .run_lock
            .lock()
            .map_err(|_| "Команда уже выполняется".to_string())?;
        let session = self.ensure_session()?;
        if session.is_offline() {
            return Err("Клиент в OFFLINE-режиме: плата не найдена".into());
        }
        let home = self.client_home()?;
        safe_write::safe_write_mifare(&session, dump_path, key_path, force, &home, &self.dumps_dir)
    }

    pub fn safe_write_ndef_file(
        &self,
        payload_path: &str,
        confirm: bool,
    ) -> Result<SafeWriteReport, String> {
        if !confirm {
            return Err("Safe Write требует confirm=true".into());
        }
        let _run_guard = self
            .run_lock
            .lock()
            .map_err(|_| "Команда уже выполняется".to_string())?;
        let session = self.ensure_session()?;
        if session.is_offline() {
            return Err("Клиент в OFFLINE-режиме: плата не найдена".into());
        }
        let home = self.client_home()?;
        safe_write::safe_write_ndef_file(&session, Path::new(payload_path), &home, &self.dumps_dir)
    }

    pub fn safe_write_ndef_record(
        &self,
        payload: &NdefPayload,
        confirm: bool,
    ) -> Result<SafeWriteReport, String> {
        if !confirm {
            return Err("Safe Write требует confirm=true".into());
        }
        let _run_guard = self
            .run_lock
            .lock()
            .map_err(|_| "Команда уже выполняется".to_string())?;
        let session = self.ensure_session()?;
        if session.is_offline() {
            return Err("Клиент в OFFLINE-режиме: плата не найдена".into());
        }
        let home = self.client_home()?;
        safe_write::safe_write_ndef_record(&session, payload, &home, &self.dumps_dir)
    }

    pub fn key_recover(
        &self,
        request: &KeyRecoveryRequest,
        timeout_secs: Option<u64>,
        confirm: bool,
    ) -> Result<CommandResult, String> {
        if !confirm {
            return Err("Восстановление ключей требует confirm=true".into());
        }
        let command = key_recovery::build_command(request)?;
        self.run_command(&command, timeout_secs, true)
    }

    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.session.lock() {
            if let Some(session) = guard.take() {
                session.shutdown();
            }
        }
    }

    fn dump_roots(&self) -> Vec<PathBuf> {
        let mut roots = vec![
            self.dumps_dir.clone(),
            self.data_dir.join("traces"),
            self.data_dir.join(".proxmark3").join("dumps"),
        ];
        let settings = self.settings();
        if let Some(client_dir) = Path::new(&settings.client_path).parent() {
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

    pub fn list_dumps(&self) -> Vec<DumpFile> {
        let mut dumps = Vec::new();
        for dir in self.dump_roots() {
            if dir.is_dir() {
                dumps.extend(paths::list_dumps(&dir));
            }
        }
        dumps.sort_by(|a, b| b.modified.cmp(&a.modified));
        let mut seen = HashSet::new();
        dumps.retain(|dump| seen.insert(dump.path.clone()));
        dumps.truncate(500);
        dumps
    }

    pub fn dump_details(&self, path: &str) -> Result<DumpDetails, String> {
        let path_buf = PathBuf::from(path);
        let meta = std::fs::metadata(&path_buf)
            .map_err(|error| format!("Не удалось прочитать дамп: {error}"))?;
        if !meta.is_file() {
            return Err("Это не файл дампа".into());
        }
        if meta.len() > 8 * 1024 * 1024 {
            return Err("Дамп больше 8 МБ".into());
        }
        let data = std::fs::read(&path_buf)
            .map_err(|error| format!("Не удалось прочитать дамп: {error}"))?;
        let card = dump::guess_card(path).ok();
        let acl = acl::audit(&data);
        let data_b64 = if data.len() <= 1024 * 1024 {
            Some(base64::engine::general_purpose::STANDARD.encode(&data))
        } else {
            None
        };
        Ok(DumpDetails {
            path: path_buf.to_string_lossy().into_owned(),
            name: path_buf
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("dump.bin")
                .to_string(),
            size: meta.len(),
            data_b64,
            card,
            acl,
        })
    }

    pub fn compare_dumps(
        &self,
        left: &str,
        right: &str,
        block_size: u64,
        max_blocks: usize,
    ) -> Result<DumpComparison, String> {
        dump::compare(left, right, block_size, max_blocks)
    }

    pub fn export_cu(&self, path: &str, output: Option<&str>) -> Result<String, String> {
        let data =
            std::fs::read(path).map_err(|error| format!("Не удалось прочитать дамп: {error}"))?;
        let payload = dump::cu_json(&data)?;
        let target = match output.map(str::trim).filter(|value| !value.is_empty()) {
            Some(value) => PathBuf::from(value),
            None => PathBuf::from(path).with_extension("cu.json"),
        };
        let text = serde_json::to_string_pretty(&payload)
            .map_err(|error| format!("Не удалось сформировать JSON: {error}"))?;
        std::fs::write(&target, text)
            .map_err(|error| format!("Не удалось записать JSON: {error}"))?;
        Ok(target.to_string_lossy().into_owned())
    }

    pub fn acl_audit(&self, path: &str) -> Result<DumpAcl, String> {
        let data =
            std::fs::read(path).map_err(|error| format!("Не удалось прочитать дамп: {error}"))?;
        acl::audit(&data)
            .ok_or_else(|| "Не MIFARE Classic дамп: ожидается 320/1024/2048/4096 байт".to_string())
    }

    pub fn list_dictionaries(&self) -> Result<Vec<DictionaryInfo>, String> {
        let storage = self
            .storage
            .lock()
            .map_err(|_| "Хранилище занято".to_string())?;
        storage
            .list_dictionaries()
            .map_err(|error| format!("Не удалось прочитать словари: {error}"))
    }

    pub fn add_dictionary(
        &self,
        name: &str,
        keys: &[String],
        source: &str,
    ) -> Result<DictionaryInfo, String> {
        let mut cleaned = Vec::new();
        for key in keys {
            let key = key.trim().to_uppercase();
            if key.len() == 12
                && key.chars().all(|ch| ch.is_ascii_hexdigit())
                && !cleaned.contains(&key)
            {
                cleaned.push(key);
            }
        }
        if cleaned.is_empty() {
            return Err("Нет валидных 12-hex ключей".into());
        }
        if cleaned.len() > 1_000_000 {
            return Err("Слишком большой словарь".into());
        }
        std::fs::create_dir_all(&self.dictionaries_dir)
            .map_err(|error| format!("Не удалось создать каталог словарей: {error}"))?;
        let slug = dictionary_slug(name);
        let mut path = self.dictionaries_dir.join(format!("{slug}.dic"));
        if path.exists() {
            path = self.dictionaries_dir.join(format!(
                "{slug}-{}.dic",
                proxmark_studio_core::clock::now_millis()
            ));
        }
        let content = format!("{}\n", cleaned.join("\n"));
        std::fs::write(&path, content)
            .map_err(|error| format!("Не удалось записать словарь: {error}"))?;
        let storage = self
            .storage
            .lock()
            .map_err(|_| "Хранилище занято".to_string())?;
        storage
            .add_dictionary(name, source, &path.to_string_lossy(), cleaned.len() as i64)
            .map_err(|error| format!("Не удалось сохранить словарь: {error}"))
    }

    pub fn add_dictionary_text(
        &self,
        name: &str,
        text: &str,
        source: &str,
    ) -> Result<DictionaryInfo, String> {
        let keys = parse_keys(text);
        self.add_dictionary(name, &keys, source)
    }

    pub fn read_dictionary(&self, id: i64, limit: u32) -> Result<DictionaryContent, String> {
        let info = {
            let storage = self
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
        let keys = parse_keys(&text);
        let limit = limit.clamp(1, 20_000) as usize;
        Ok(DictionaryContent {
            keys: keys.into_iter().take(limit).collect(),
            total: info.key_count,
            info,
        })
    }
}

impl Drop for Ops {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn dictionary_slug(name: &str) -> String {
    let mut slug = String::new();
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
        } else if !slug.ends_with('-') {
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

fn parse_keys(text: &str) -> Vec<String> {
    let mut keys = Vec::new();
    for line in text.lines() {
        let line = line.split('#').next().unwrap_or_default();
        let line = line.split("//").next().unwrap_or_default();
        for token in line.split(|ch: char| ch.is_whitespace() || ch == ',' || ch == ';') {
            let token = token.trim().to_uppercase();
            if token.len() == 12
                && token.chars().all(|ch| ch.is_ascii_hexdigit())
                && !keys.contains(&token)
            {
                keys.push(token);
            }
        }
    }
    keys
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugifies_dictionary_names() {
        assert_eq!(dictionary_slug("My Keys"), "my-keys");
        assert_eq!(dictionary_slug("Ключи"), "dictionary");
        assert_eq!(dictionary_slug("a/b"), "a-b");
    }

    #[test]
    fn parses_and_deduplicates_keys() {
        let keys = parse_keys("FFFFFFFFFFFF\n# comment\nA0A1A2A3A4A5\nFFFFFFFFFFFF\nbad");
        assert_eq!(keys, vec!["FFFFFFFFFFFF", "A0A1A2A3A4A5"]);
    }
}
