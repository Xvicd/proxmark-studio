use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicU64;
use std::sync::{Arc, Mutex};

use proxmark_studio_core::adapter::{EventSink, Pm3Event, Pm3Session};
use proxmark_studio_core::catalog::builtin_catalog;
use proxmark_studio_core::models::{AppSettings, CatalogResult, SessionState};
use proxmark_studio_core::paths;
use proxmark_studio_core::recipes::RunControl;
use proxmark_studio_core::storage::Storage;
use tauri::{AppHandle, Emitter};

pub struct JobRecord {
    pub operation_id: i64,
}

pub struct AppState {
    pub app: AppHandle,
    pub settings: Mutex<AppSettings>,
    pub storage: Arc<Mutex<Storage>>,
    pub session: Mutex<Option<Arc<Pm3Session>>>,
    pub catalog: Mutex<CatalogResult>,
    pub jobs: Arc<Mutex<HashMap<u64, JobRecord>>>,
    pub data_dir: PathBuf,
    pub dumps_dir: PathBuf,
    pub dictionaries_dir: PathBuf,
    pub recipe_runs: Arc<Mutex<HashMap<u64, Arc<RunControl>>>>,
    pub next_recipe_run: AtomicU64,
}

impl AppState {
    pub fn new(app: AppHandle) -> Result<Self, String> {
        let data_dir = paths::app_data_dir();
        paths::migrate_legacy_data(&data_dir);
        std::fs::create_dir_all(&data_dir)
            .map_err(|e| format!("Не удалось создать каталог данных: {e}"))?;
        let dumps_dir = paths::dumps_dir(&data_dir);
        std::fs::create_dir_all(&dumps_dir)
            .map_err(|e| format!("Не удалось создать каталог дампов: {e}"))?;
        let dictionaries_dir = data_dir.join("dictionaries");
        std::fs::create_dir_all(&dictionaries_dir)
            .map_err(|e| format!("Не удалось создать каталог словарей: {e}"))?;

        let storage = Storage::open(&data_dir.join("proxmarkstudio.db"))
            .map_err(|e| format!("Не удалось открыть базу: {e}"))?;
        if let Some(old_dir) = paths::legacy_data_prefix() {
            let _ = storage
                .rewrite_legacy_paths(&old_dir.to_string_lossy(), &data_dir.to_string_lossy());
        }
        let settings = storage
            .load_settings()
            .map_err(|e| format!("Не удалось загрузить настройки: {e}"))?
            .unwrap_or_default();

        Ok(Self {
            app,
            settings: Mutex::new(settings),
            storage: Arc::new(Mutex::new(storage)),
            session: Mutex::new(None),
            catalog: Mutex::new(builtin_catalog()),
            jobs: Arc::new(Mutex::new(HashMap::new())),
            data_dir,
            dumps_dir,
            dictionaries_dir,
            recipe_runs: Arc::new(Mutex::new(HashMap::new())),
            next_recipe_run: AtomicU64::new(0),
        })
    }

    pub fn session_state(&self) -> Option<SessionState> {
        let session = self.session.lock().ok()?.clone()?;
        if !session.is_running() {
            return None;
        }
        let settings = self.settings.lock().ok()?.clone();
        let offline = session.is_offline();
        Some(SessionState {
            status: if offline { "offline" } else { "connected" }.into(),
            message: if offline {
                "Плата не найдена — клиент работает в OFFLINE-режиме".into()
            } else {
                "Клиент запущен".into()
            },
            port: settings.port,
            client_path: settings.client_path,
            mock: false,
            started_at: session.started_at().to_string(),
        })
    }

    pub fn recipe_active(&self) -> bool {
        self.recipe_runs
            .lock()
            .map(|runs| !runs.is_empty())
            .unwrap_or(false)
    }

    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.session.lock() {
            if let Some(session) = guard.take() {
                session.shutdown();
            }
        }
        if let Ok(settings) = self.settings.lock() {
            if let Ok(storage) = self.storage.lock() {
                let _ = storage.save_settings(&settings);
            }
        }
    }
}

pub struct EventBridge {
    app: AppHandle,
    storage: Arc<Mutex<Storage>>,
    jobs: Arc<Mutex<HashMap<u64, JobRecord>>>,
}

impl EventBridge {
    pub fn new(
        app: AppHandle,
        storage: Arc<Mutex<Storage>>,
        jobs: Arc<Mutex<HashMap<u64, JobRecord>>>,
    ) -> Self {
        Self { app, storage, jobs }
    }
}

impl EventSink for EventBridge {
    fn emit(&self, event: Pm3Event) {
        match &event {
            Pm3Event::JobStarted { id, command } => {
                if let Ok(storage) = self.storage.lock() {
                    if let Ok(operation_id) = storage.start_operation("command", command) {
                        if let Ok(mut jobs) = self.jobs.lock() {
                            jobs.insert(*id, JobRecord { operation_id });
                        }
                    }
                }
            }
            Pm3Event::JobFinished {
                id,
                success,
                message,
            } => {
                let record = self.jobs.lock().ok().and_then(|mut jobs| jobs.remove(id));
                if let Some(record) = record {
                    if let Ok(storage) = self.storage.lock() {
                        let status = if *success { "success" } else { "error" };
                        let _ = storage.finish_operation(
                            record.operation_id,
                            status,
                            success.then_some(message.as_str()),
                            (!success).then_some(message.as_str()),
                        );
                    }
                }
            }
            Pm3Event::JobTimeout { id, .. } => {
                let record = self.jobs.lock().ok().and_then(|mut jobs| jobs.remove(id));
                if let Some(record) = record {
                    if let Ok(storage) = self.storage.lock() {
                        let _ = storage.finish_operation(
                            record.operation_id,
                            "timeout",
                            None,
                            Some("Превышен таймаут команды"),
                        );
                    }
                }
            }
            _ => {}
        }

        let _ = self.app.emit("pm3-event", &event);
        if matches!(
            &event,
            Pm3Event::JobFinished { .. } | Pm3Event::JobTimeout { .. }
        ) {
            let _ = self.app.emit("operations-updated", ());
        }
    }
}
