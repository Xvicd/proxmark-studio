use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::adapter::{JobResult, Pm3Session};

const MAX_STEPS: usize = 100;
const MAX_PARAMS: usize = 64;
const MAX_TIMEOUT: u64 = 86_400;
const MAX_PAUSE_MS: u64 = 3_600_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RecipeStep {
    #[serde(rename = "command")]
    Command {
        command: String,
        #[serde(default)]
        timeout_secs: Option<u64>,
        #[serde(default = "default_true")]
        continue_on_error: bool,
        #[serde(default)]
        label: String,
    },
    #[serde(rename = "pause")]
    Pause {
        #[serde(alias = "ms", alias = "pause_ms", alias = "duration_ms")]
        delay_ms: u64,
        #[serde(default)]
        label: String,
    },
    #[serde(rename = "prompt", alias = "wait")]
    Prompt { message: String },
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecipeParam {
    pub name: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub default: String,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub hint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecipeBody {
    #[serde(default)]
    pub params: Vec<RecipeParam>,
    pub steps: Vec<RecipeStep>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Recipe {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub builtin: bool,
    pub body: RecipeBody,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecipeInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub category: String,
    pub body: RecipeBody,
}

#[derive(Debug, Clone)]
pub enum RenderedStep {
    Command {
        command: String,
        timeout_secs: Option<u64>,
        continue_on_error: bool,
        label: String,
    },
    Pause {
        delay_ms: u64,
        label: String,
    },
    Prompt {
        message: String,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RecipeEvent {
    Step {
        run_id: u64,
        index: usize,
        total: usize,
        status: String,
        #[serde(default)]
        label: String,
        #[serde(default)]
        command: String,
        #[serde(default)]
        message: String,
    },
    Finished {
        run_id: u64,
        status: String,
        completed: usize,
        total: usize,
        message: String,
    },
}

#[derive(Debug, Clone)]
pub struct RunSummary {
    pub run_id: u64,
    pub status: String,
    pub completed: usize,
    pub total: usize,
    pub message: String,
}

pub struct RunControl {
    cancel: AtomicBool,
    resume: (Mutex<bool>, Condvar),
}

impl Default for RunControl {
    fn default() -> Self {
        Self {
            cancel: AtomicBool::new(false),
            resume: (Mutex::new(false), Condvar::new()),
        }
    }
}

impl RunControl {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.cancel.store(true, Ordering::SeqCst);
        self.resume.1.notify_all();
    }

    pub fn resume(&self) {
        *self.resume.0.lock().unwrap() = true;
        self.resume.1.notify_all();
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }

    pub fn sleep(&self, duration: Duration) -> bool {
        let deadline = Instant::now() + duration;
        while Instant::now() < deadline {
            if self.is_cancelled() {
                return false;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        !self.is_cancelled()
    }

    fn take_resume(&self, wait: Duration) -> bool {
        let (lock, condvar) = &self.resume;
        let mut resumed = lock.lock().unwrap();
        if *resumed {
            *resumed = false;
            return true;
        }
        let (mut guard, _) = condvar.wait_timeout(resumed, wait).unwrap();
        let result = *guard;
        *guard = false;
        result
    }

    pub fn wait_resume(&self, session: &Pm3Session) -> PromptWait {
        loop {
            if self.is_cancelled() {
                return PromptWait::Cancelled;
            }
            if !session.is_running() {
                return PromptWait::SessionLost;
            }
            if self.take_resume(Duration::from_millis(100)) {
                return PromptWait::Resumed;
            }
        }
    }
}

pub enum PromptWait {
    Resumed,
    Cancelled,
    SessionLost,
}

fn valid_param_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn has_forbidden(value: &str) -> bool {
    value
        .chars()
        .any(|c| matches!(c, ';' | '\n' | '\r' | '\0' | '"' | '\''))
}

pub fn placeholders(text: &str) -> Vec<String> {
    let mut result = Vec::new();
    let mut cursor = 0usize;
    let bytes = text.as_bytes();
    while let Some(relative) = text[cursor..].find('{') {
        let start = cursor + relative;
        let Some(relative_end) = text[start + 1..].find('}') else {
            break;
        };
        let end = start + 1 + relative_end;
        let name = &text[start + 1..end];
        if valid_param_name(name) {
            result.push(name.to_string());
        }
        cursor = end + 1;
        if cursor >= bytes.len() {
            break;
        }
    }
    result
}

pub fn validate_body(body: &RecipeBody) -> Result<(), String> {
    if body.steps.is_empty() {
        return Err("Добавьте хотя бы один шаг".into());
    }
    if body.steps.len() > MAX_STEPS {
        return Err(format!("Не больше {MAX_STEPS} шагов в рецепте"));
    }
    if body.params.len() > MAX_PARAMS {
        return Err(format!("Не больше {MAX_PARAMS} параметров"));
    }

    let mut names = HashSet::new();
    for param in &body.params {
        if !valid_param_name(&param.name) {
            return Err(format!(
                "Некорректное имя параметра «{}». Используйте латиницу, цифры, _ и -.",
                param.name
            ));
        }
        if !names.insert(param.name.clone()) {
            return Err(format!("Параметр «{}» повторяется", param.name));
        }
        if has_forbidden(&param.default) {
            return Err(format!(
                "Значение по умолчанию параметра «{}» содержит запрещённые символы",
                param.name
            ));
        }
    }

    for (index, step) in body.steps.iter().enumerate() {
        match step {
            RecipeStep::Command { command, .. } => {
                if command.trim().is_empty() {
                    return Err(format!("Шаг {}: пустая команда", index + 1));
                }
                if has_forbidden(command) {
                    return Err(format!(
                        "Шаг {}: команда содержит запрещённые символы",
                        index + 1
                    ));
                }
                for name in placeholders(command) {
                    if !names.contains(&name) {
                        return Err(format!(
                            "Шаг {}: параметр «{name}» не описан в списке параметров",
                            index + 1
                        ));
                    }
                }
            }
            RecipeStep::Pause { delay_ms, .. } => {
                if *delay_ms > MAX_PAUSE_MS {
                    return Err(format!("Шаг {}: слишком большая пауза", index + 1));
                }
            }
            RecipeStep::Prompt { message } => {
                if message.trim().is_empty() {
                    return Err(format!("Шаг {}: пустое сообщение ожидания", index + 1));
                }
                if message.len() > 2000 {
                    return Err(format!("Шаг {}: слишком длинное сообщение", index + 1));
                }
            }
        }

        if let RecipeStep::Command { timeout_secs, .. } = step {
            if timeout_secs.is_some_and(|timeout| timeout == 0 || timeout > MAX_TIMEOUT) {
                return Err(format!("Шаг {}: таймаут вне диапазона", index + 1));
            }
        }
    }
    Ok(())
}

pub fn quote_arg(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if has_forbidden(trimmed) {
        return Err("Значение содержит запрещённые символы".into());
    }
    if trimmed.chars().any(char::is_whitespace) {
        let candidate = crate::paths::command_path(Path::new(trimmed));
        let candidate = candidate.to_string_lossy().into_owned();
        if candidate.chars().any(char::is_whitespace) {
            return Err(
                "Аргументы с пробелами не поддерживаются клиентом. Используйте короткий путь без пробелов."
                    .into(),
            );
        }
        return Ok(candidate);
    }
    Ok(trimmed.to_string())
}

pub fn render_steps(
    body: &RecipeBody,
    values: &HashMap<String, String>,
) -> Result<Vec<RenderedStep>, String> {
    validate_body(body)?;
    body.steps
        .iter()
        .map(|step| match step {
            RecipeStep::Command {
                command,
                timeout_secs,
                continue_on_error,
                label,
            } => {
                let mut rendered = command.clone();
                for name in placeholders(command) {
                    let value = values
                        .get(&name)
                        .map(|value| value.as_str())
                        .unwrap_or_else(|| {
                            body.params
                                .iter()
                                .find(|param| param.name == name)
                                .map(|param| param.default.as_str())
                                .unwrap_or("")
                        });
                    let Some(param) = body.params.iter().find(|param| param.name == name) else {
                        return Err(format!("Параметр «{name}» не найден"));
                    };
                    if param.required && value.trim().is_empty() {
                        return Err(format!(
                            "Параметр «{}» обязателен",
                            if param.label.is_empty() {
                                &param.name
                            } else {
                                &param.label
                            }
                        ));
                    }
                    let value = quote_arg(value)?;
                    rendered = rendered.replace(&format!("{{{name}}}"), &value);
                }
                if has_forbidden(&rendered) {
                    return Err("Итоговая команда содержит запрещённые символы".into());
                }
                Ok(RenderedStep::Command {
                    command: rendered.clone(),
                    timeout_secs: *timeout_secs,
                    continue_on_error: *continue_on_error,
                    label: if label.is_empty() {
                        rendered
                    } else {
                        label.clone()
                    },
                })
            }
            RecipeStep::Pause { delay_ms, label } => Ok(RenderedStep::Pause {
                delay_ms: *delay_ms,
                label: if label.is_empty() {
                    format!("Пауза {} мс", delay_ms)
                } else {
                    label.clone()
                },
            }),
            RecipeStep::Prompt { message } => Ok(RenderedStep::Prompt {
                message: message.clone(),
            }),
        })
        .collect()
}

fn emit_finished<E: FnMut(RecipeEvent)>(
    emit: &mut E,
    run_id: u64,
    status: &str,
    completed: usize,
    total: usize,
    message: String,
) -> RunSummary {
    emit(RecipeEvent::Finished {
        run_id,
        status: status.to_string(),
        completed,
        total,
        message: message.clone(),
    });
    RunSummary {
        run_id,
        status: status.to_string(),
        completed,
        total,
        message,
    }
}

pub fn execute<E: FnMut(RecipeEvent)>(
    session: &Pm3Session,
    run_id: u64,
    steps: &[RenderedStep],
    control: &RunControl,
    mut emit: E,
) -> RunSummary {
    let total = steps.len();
    let mut completed = 0usize;
    let mut tolerated_errors = 0usize;

    let stop = |status: &str, message: String, from: usize, completed: usize, emit: &mut E| {
        for (index, step) in steps.iter().enumerate().skip(from) {
            emit(RecipeEvent::Step {
                run_id,
                index,
                total,
                status: "skipped".into(),
                label: String::new(),
                command: command_text(step),
                message: "Пропущено".into(),
            });
        }
        emit_finished(emit, run_id, status, completed, total, message)
    };

    for (index, step) in steps.iter().enumerate() {
        if control.is_cancelled() || !session.is_running() {
            let message = if control.is_cancelled() {
                "Остановлено пользователем".to_string()
            } else {
                "Клиент отключён".to_string()
            };
            return stop("cancelled", message, index, completed, &mut emit);
        }

        match step {
            RenderedStep::Pause { delay_ms, label } => {
                emit(RecipeEvent::Step {
                    run_id,
                    index,
                    total,
                    status: "running".into(),
                    label: label.clone(),
                    command: format!("pause {}", delay_ms),
                    message: String::new(),
                });
                if !control.sleep(Duration::from_millis(*delay_ms)) {
                    return stop(
                        "cancelled",
                        "Остановлено пользователем".into(),
                        index,
                        completed,
                        &mut emit,
                    );
                }
                emit(RecipeEvent::Step {
                    run_id,
                    index,
                    total,
                    status: "success".into(),
                    label: label.clone(),
                    command: format!("pause {}", delay_ms),
                    message: String::new(),
                });
                completed += 1;
            }
            RenderedStep::Prompt { message } => {
                emit(RecipeEvent::Step {
                    run_id,
                    index,
                    total,
                    status: "waiting".into(),
                    label: message.clone(),
                    command: String::new(),
                    message: message.clone(),
                });
                match control.wait_resume(session) {
                    PromptWait::Resumed => {
                        emit(RecipeEvent::Step {
                            run_id,
                            index,
                            total,
                            status: "success".into(),
                            label: message.clone(),
                            command: String::new(),
                            message: "Продолжено пользователем".into(),
                        });
                        completed += 1;
                    }
                    PromptWait::Cancelled => {
                        return stop(
                            "cancelled",
                            "Остановлено пользователем".into(),
                            index,
                            completed,
                            &mut emit,
                        );
                    }
                    PromptWait::SessionLost => {
                        return stop(
                            "error",
                            "Клиент отключён во время ожидания".into(),
                            index,
                            completed,
                            &mut emit,
                        );
                    }
                }
            }
            RenderedStep::Command {
                command,
                timeout_secs,
                continue_on_error,
                label,
            } => {
                emit(RecipeEvent::Step {
                    run_id,
                    index,
                    total,
                    status: "running".into(),
                    label: label.clone(),
                    command: command.clone(),
                    message: String::new(),
                });
                let result = run_command_step(session, command, *timeout_secs);
                let (status, message) = match result {
                    Ok(job_result) => {
                        if job_result == JobResult::Aborted && control.is_cancelled() {
                            (
                                "cancelled".to_string(),
                                "Остановлено пользователем".to_string(),
                            )
                        } else {
                            (
                                status_of(job_result).to_string(),
                                if job_result == JobResult::Aborted {
                                    "Клиент отключён".to_string()
                                } else {
                                    String::new()
                                },
                            )
                        }
                    }
                    Err(error) => {
                        if error.starts_with("timeout") || error.starts_with("aborted") {
                            session.kill(&error);
                        }
                        (
                            if error.starts_with("timeout") {
                                "timeout"
                            } else {
                                "error"
                            }
                            .to_string(),
                            error,
                        )
                    }
                };
                emit(RecipeEvent::Step {
                    run_id,
                    index,
                    total,
                    status: status.clone(),
                    label: label.clone(),
                    command: command.clone(),
                    message: message.clone(),
                });

                if status == "timeout" {
                    session.kill("Таймаут шага рецепта");
                }

                if status == "error"
                    || status == "timeout"
                    || status == "aborted"
                    || status == "cancelled"
                {
                    if *continue_on_error && status == "error" {
                        tolerated_errors += 1;
                        completed += 1;
                    } else {
                        return stop(&status, message, index + 1, completed, &mut emit);
                    }
                } else {
                    completed += 1;
                }
            }
        }
    }

    if tolerated_errors > 0 {
        emit_finished(
            &mut emit,
            run_id,
            "warning",
            completed,
            total,
            format!("Выполнено с ошибками: {tolerated_errors}"),
        )
    } else {
        emit_finished(
            &mut emit,
            run_id,
            "success",
            completed,
            total,
            "Выполнено успешно".into(),
        )
    }
}

fn command_text(step: &RenderedStep) -> String {
    match step {
        RenderedStep::Command { command, .. } => command.clone(),
        RenderedStep::Pause { delay_ms, .. } => format!("pause {}", delay_ms),
        RenderedStep::Prompt { message } => message.clone(),
    }
}

fn run_command_step(
    session: &Pm3Session,
    command: &str,
    timeout_secs: Option<u64>,
) -> Result<JobResult, String> {
    let id = session
        .run_tracked(command, timeout_secs)
        .map_err(|error| format!("aborted: {error}"))?;
    let grace = timeout_secs.map_or(300, |value| value.max(1)) + 10;
    session.wait_job(id, Duration::from_secs(grace))
}

fn status_of(result: JobResult) -> &'static str {
    match result {
        JobResult::Success => "success",
        JobResult::Error => "error",
        JobResult::Timeout => "timeout",
        JobResult::Aborted => "aborted",
    }
}

fn command_step(command: &str, timeout_secs: u64) -> RecipeStep {
    RecipeStep::Command {
        command: command.to_string(),
        timeout_secs: Some(timeout_secs),
        continue_on_error: false,
        label: String::new(),
    }
}

fn tolerant_step(command: &str, timeout_secs: u64) -> RecipeStep {
    RecipeStep::Command {
        command: command.to_string(),
        timeout_secs: Some(timeout_secs),
        continue_on_error: true,
        label: String::new(),
    }
}

fn prompt(message: &str) -> RecipeStep {
    RecipeStep::Prompt {
        message: message.to_string(),
    }
}

fn recipe(
    id: &str,
    name: &str,
    description: &str,
    category: &str,
    steps: Vec<RecipeStep>,
) -> Recipe {
    Recipe {
        id: format!("builtin:{id}"),
        name: name.to_string(),
        description: description.to_string(),
        category: category.to_string(),
        builtin: true,
        body: RecipeBody {
            params: Vec::new(),
            steps,
        },
        updated_at: String::new(),
    }
}

fn param(name: &str, label: &str, default: &str, required: bool, hint: &str) -> RecipeParam {
    RecipeParam {
        name: name.to_string(),
        label: label.to_string(),
        default: default.to_string(),
        required,
        hint: hint.to_string(),
    }
}

pub fn builtin_recipes() -> Vec<Recipe> {
    vec![
        recipe(
            "device-check",
            "Проверка устройства",
            "Версии, статус, антенны и ping.",
            "Диагностика",
            vec![
                command_step("hw version", 60),
                command_step("hw status", 60),
                command_step("hw tune", 120),
                command_step("hw ping", 30),
            ],
        ),
        recipe(
            "search-hf-lf",
            "Поиск HF и LF меток",
            "Последовательный поиск HF и LF меток.",
            "Карты",
            vec![command_step("hf search", 90), command_step("lf search", 90)],
        ),
        Recipe {
            id: "builtin:mf-classic-dump".into(),
            name: "Дамп MIFARE Classic".into(),
            description: "Подбор ключей и дамп карты. Файл появится в библиотеке дампов.".into(),
            category: "MIFARE".into(),
            builtin: true,
            body: RecipeBody {
                params: Vec::new(),
                steps: vec![
                    prompt("Приложите MIFARE Classic к антенне и нажмите «Продолжить»."),
                    tolerant_step("hf mf info", 60),
                    command_step("hf mf autopwn --1k", 900),
                ],
            },
            updated_at: String::new(),
        },
        Recipe {
            id: "builtin:mf-chk".into(),
            name: "Проверка ключей MIFARE".into(),
            description: "Проверка ключей из словаря на карте.".into(),
            category: "MIFARE".into(),
            builtin: true,
            body: RecipeBody {
                params: vec![param(
                    "dict",
                    "Файл словаря",
                    "",
                    true,
                    "Путь к .dic. Если путь содержит пробелы, приложение попробует сократить его.",
                )],
                steps: vec![
                    prompt("Приложите MIFARE Classic к антенне и нажмите «Продолжить»."),
                    command_step("hf mf chk --1k -f {dict}", 300),
                ],
            },
            updated_at: String::new(),
        },
        Recipe {
            id: "builtin:ntag-dump".into(),
            name: "Дамп NTAG / Ultralight".into(),
            description: "Информация о метке и дамп памяти.".into(),
            category: "NTAG".into(),
            builtin: true,
            body: RecipeBody {
                params: vec![param(
                    "dump",
                    "Имя дампа",
                    "hf-mfu-dump.bin",
                    true,
                    "Файл дампа без папки.",
                )],
                steps: vec![
                    prompt("Приложите NTAG/Ultralight к антенне и нажмите «Продолжить»."),
                    tolerant_step("hf mfu info", 60),
                    command_step("hf mfu dump -f {dump}", 90),
                ],
            },
            updated_at: String::new(),
        },
        Recipe {
            id: "builtin:ntag-check".into(),
            name: "Проверка NTAG / NDEF".into(),
            description: "Информация о NTAG/Ultralight и чтение текущего NDEF.".into(),
            category: "NTAG".into(),
            builtin: true,
            body: RecipeBody {
                params: Vec::new(),
                steps: vec![
                    prompt("Приложите NTAG/Ultralight к антенне и нажмите «Продолжить»."),
                    command_step("hf mfu info", 60),
                    tolerant_step("hf mfu ndefread", 60),
                ],
            },
            updated_at: String::new(),
        },
        Recipe {
            id: "builtin:ntag-ndef".into(),
            name: "Запись NDEF-файла на NTAG".into(),
            description: "Сначала резервная копия, затем запись NDEF-файла через `nfc type2 write` и чтение обратно. Метка должна быть отформатирована под NDEF.".into(),
            category: "NTAG".into(),
            builtin: true,
            body: RecipeBody {
                params: vec![
                    param(
                        "backup",
                        "Резервная копия",
                        "ndef-backup.bin",
                        true,
                        "Файл резервной копии перед записью.",
                    ),
                    param(
                        "file",
                        "NDEF-файл",
                        "",
                        true,
                        "Сырой NDEF-файл. Используется `nfc type2 write -f` (каноническая команда — `hf mfu ndefwrite`).",
                    ),
                ],
                steps: vec![
                    prompt("Положите NTAG/Ultralight, отформатированный под NDEF, на антенну. Сначала проверим метку и сделаем резервную копию, затем запишем NDEF-файл."),
                    command_step("hf mfu info", 60),
                    command_step("hf mfu dump -f {backup}", 90),
                    command_step("nfc type2 write -f {file}", 120),
                    tolerant_step("hf mfu ndefread", 60),
                ],
            },
            updated_at: String::new(),
        },
        Recipe {
            id: "builtin:ntag-ndef-uri".into(),
            name: "NDEF-ссылка на NTAG".into(),
            description: "Записать ссылку как NDEF-запись через `nfc type2 write --uri`. Сначала резервная копия, затем проверка чтением.".into(),
            category: "NTAG".into(),
            builtin: true,
            body: RecipeBody {
                params: vec![
                    param(
                        "backup",
                        "Резервная копия",
                        "ndef-uri-backup.bin",
                        true,
                        "Файл резервной копии перед записью.",
                    ),
                    param(
                        "url",
                        "URL / URI",
                        "https://proxmark.com",
                        true,
                        "Например: https://example.com, tel:+123456789, mailto:user@example.com.",
                    ),
                ],
                steps: vec![
                    prompt("Положите NTAG/Ultralight, отформатированный под NDEF, на антенну. Сначала проверим метку и сделаем резервную копию, затем запишем ссылку."),
                    command_step("hf mfu info", 60),
                    command_step("hf mfu dump -f {backup}", 90),
                    command_step("nfc type2 write --uri {url}", 120),
                    tolerant_step("hf mfu ndefread", 60),
                ],
            },
            updated_at: String::new(),
        },
        Recipe {
            id: "builtin:ntag-format".into(),
            name: "Форматирование NTAG под NDEF".into(),
            description: "Записывает Capability Container в блок 3 и пустой NDEF. Блок 3 — OTP, операция необратима; сначала делается backup.".into(),
            category: "NTAG".into(),
            builtin: true,
            body: RecipeBody {
                params: vec![param(
                    "backup",
                    "Резервная копия",
                    "ndef-format-backup.bin",
                    true,
                    "Файл резервной копии до форматирования.",
                )],
                steps: vec![
                    prompt("Форматирование перезапишет Capability Container в блоке 3 (OTP) и очистит NDEF. Продолжайте только для чистой NTAG/Ultralight. Сначала проверим метку и сделаем backup."),
                    command_step("hf mfu info", 60),
                    command_step("hf mfu dump -f {backup}", 90),
                    command_step("hf mfu info", 60),
                    command_step("nfc type2 format", 120),
                    tolerant_step("hf mfu ndefread", 60),
                ],
            },
            updated_at: String::new(),
        },
        Recipe {
            id: "builtin:mfu-chk".into(),
            name: "Проверка ключей NTAG / Ultralight".into(),
            description: "Проверка ключей Ultralight C / Ultralight AES по словарю через `hf mfu chk`.".into(),
            category: "NTAG".into(),
            builtin: true,
            body: RecipeBody {
                params: vec![param(
                    "dict",
                    "Файл словаря",
                    "",
                    true,
                    "Путь к .dic. Без -f клиент использует mfulc_default_keys.dic.",
                )],
                steps: vec![
                    prompt("Приложите NTAG/Ultralight C/AES к антенне и нажмите «Продолжить»."),
                    command_step("hf mfu chk -f {dict}", 300),
                ],
            },
            updated_at: String::new(),
        },
        Recipe {
            id: "builtin:em410x-clone".into(),
            name: "Клонирование EM4100 на T5577".into(),
            description: "Прочитать ID EM4100 и записать на T5577.".into(),
            category: "LF".into(),
            builtin: true,
            body: RecipeBody {
                params: vec![param(
                    "id",
                    "ID карты (5 байт hex)",
                    "",
                    true,
                    "Например: 0F12345678.",
                )],
                steps: vec![
                    prompt("Положите пустой T5577 на антенну и нажмите «Продолжить»."),
                    command_step("lf em 410x clone --id {id}", 90),
                    tolerant_step("lf em 410x read", 60),
                ],
            },
            updated_at: String::new(),
        },
        recipe(
            "t55xx-detect",
            "Определить T5577",
            "Детект типа и конфигурации T5577.",
            "LF",
            vec![
                prompt("Положите T5577 на антенну и нажмите «Продолжить»."),
                command_step("lf t55xx detect", 60),
            ],
        ),
        Recipe {
            id: "builtin:t5577-dump".into(),
            name: "Дамп T5577".into(),
            description: "Детект T5577 и сохранение страницы 0 в дамп.".into(),
            category: "LF".into(),
            builtin: true,
            body: RecipeBody {
                params: vec![param(
                    "dump",
                    "Имя дампа",
                    "lf-t55xx-dump.bin",
                    true,
                    "Файл дампа без папки.",
                )],
                steps: vec![
                    prompt("Положите T5577 на антенну и нажмите «Продолжить»."),
                    command_step("lf t55xx detect", 60),
                    command_step("lf t55xx dump -f {dump}", 90),
                ],
            },
            updated_at: String::new(),
        },
    ]
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    use crate::adapter::{EventSink, Pm3Event, Pm3Session};
    use crate::models::AppSettings;

    use super::{
        builtin_recipes, execute, placeholders, quote_arg, render_steps, RecipeEvent, RecipeStep,
        RenderedStep, RunControl,
    };

    #[test]
    fn finds_placeholders() {
        assert_eq!(
            placeholders("hf mf autopwn -f {dump} --uri {uri} {bad space}"),
            vec!["dump", "uri"]
        );
    }

    #[test]
    fn quotes_arguments() {
        assert_eq!(quote_arg("abc").unwrap(), "abc");
        assert!(quote_arg("a b").is_err());
        assert!(quote_arg("a;b").is_err());
    }

    #[test]
    fn shortens_existing_paths_with_spaces() {
        let dir = std::env::temp_dir().join("pm3wb recipe path test");
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("keys.dic");
        std::fs::write(&file, "FFFFFFFFFFFF\n").unwrap();
        let rendered = quote_arg(file.to_string_lossy().as_ref()).unwrap();
        assert!(!rendered.contains(' '), "not shortened: {rendered}");
        assert!(rendered.ends_with(".dic"), "extension changed: {rendered}");
        let _ = std::fs::remove_dir_all(dir);
    }

    fn rendered_commands(id: &str, values: &[(&str, &str)]) -> Vec<String> {
        let recipe = builtin_recipes()
            .into_iter()
            .find(|recipe| recipe.id == id)
            .unwrap_or_else(|| panic!("missing recipe: {id}"));
        let values: HashMap<String, String> = values
            .iter()
            .map(|(key, value)| (key.to_string(), value.to_string()))
            .collect();
        render_steps(&recipe.body, &values)
            .expect("recipe must render")
            .into_iter()
            .filter_map(|step| match step {
                RenderedStep::Command { command, .. } => Some(command),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn builtin_ntag_recipes_use_new_commands() {
        let recipes = builtin_recipes();
        for id in [
            "builtin:ntag-ndef",
            "builtin:ntag-ndef-uri",
            "builtin:ntag-format",
            "builtin:mfu-chk",
        ] {
            assert!(
                recipes.iter().any(|recipe| recipe.id == id),
                "missing recipe: {id}"
            );
        }

        let ndef = rendered_commands(
            "builtin:ntag-ndef",
            &[("backup", "ndef-backup.bin"), ("file", "payload.bin")],
        );
        assert!(ndef.iter().any(|command| command == "hf mfu info"));
        assert!(ndef
            .iter()
            .any(|command| command == "hf mfu dump -f ndef-backup.bin"));
        assert!(ndef
            .iter()
            .any(|command| command == "nfc type2 write -f payload.bin"));
        assert!(ndef.iter().any(|command| command == "hf mfu ndefread"));

        let uri = rendered_commands(
            "builtin:ntag-ndef-uri",
            &[
                ("backup", "uri-backup.bin"),
                ("url", "https://example.com/a?b=1&c=2"),
            ],
        );
        assert!(uri
            .iter()
            .any(|command| { command == "nfc type2 write --uri https://example.com/a?b=1&c=2" }));

        let format = rendered_commands("builtin:ntag-format", &[("backup", "format-backup.bin")]);
        assert_eq!(
            format
                .iter()
                .filter(|command| *command == "hf mfu info")
                .count(),
            2,
            "format recipe must check the tag before and after the backup"
        );
        assert!(format
            .iter()
            .any(|command| command == "hf mfu dump -f format-backup.bin"));
        assert!(format.iter().any(|command| command == "nfc type2 format"));

        let chk = rendered_commands("builtin:mfu-chk", &[("dict", "keys.dic")]);
        assert!(chk
            .iter()
            .any(|command| command == "hf mfu chk -f keys.dic"));
    }

    #[test]
    fn builtins_are_valid() {
        for recipe in builtin_recipes() {
            super::validate_body(&recipe.body).expect(&recipe.id);
            for step in &recipe.body.steps {
                if let RecipeStep::Command { command, .. } = step {
                    assert!(!command.contains(';'), "{}: {command}", recipe.id);
                }
            }
        }
    }

    struct Events {
        pm3: Mutex<Vec<Pm3Event>>,
        recipes: Mutex<Vec<RecipeEvent>>,
    }

    impl EventSink for Events {
        fn emit(&self, event: Pm3Event) {
            self.pm3.lock().unwrap().push(event);
        }
    }

    fn mock_path() -> String {
        if let Ok(path) = std::env::var("CARGO_BIN_EXE_proxmark-studio-mock") {
            return path;
        }
        let exe = std::env::current_exe().expect("test exe path");
        let mut dir = exe.parent().expect("test exe dir");
        for _ in 0..8 {
            let candidate = dir.join("proxmark-studio-mock.exe");
            if candidate.is_file() {
                return candidate.to_string_lossy().into_owned();
            }
            let Some(parent) = dir.parent() else {
                break;
            };
            dir = parent;
        }
        panic!("proxmark-studio-mock.exe not found near {}", exe.display());
    }

    #[test]
    fn executes_device_recipe_on_mock() {
        let sink = Arc::new(Events {
            pm3: Mutex::new(Vec::new()),
            recipes: Mutex::new(Vec::new()),
        });
        let data_dir = std::env::temp_dir().join(format!(
            "proxmark-studio-recipe-test-{}",
            std::process::id()
        ));
        let settings = AppSettings {
            client_path: mock_path(),
            use_mock: true,
            ..AppSettings::default()
        };
        let session = Pm3Session::start(settings, data_dir.clone(), sink.clone()).unwrap();
        let recipe = builtin_recipes()
            .into_iter()
            .find(|recipe| recipe.id == "builtin:device-check")
            .unwrap();
        let steps = render_steps(&recipe.body, &HashMap::new()).unwrap();
        let events = Arc::clone(&sink);
        let control = RunControl::new();
        let summary = execute(&session, 42, &steps, &control, |event| {
            events.recipes.lock().unwrap().push(event);
        });
        session.shutdown();
        assert_eq!(summary.status, "success");
        assert_eq!(summary.completed, summary.total);
        assert!(sink.recipes.lock().unwrap().iter().any(
            |event| matches!(event, RecipeEvent::Finished { status, .. } if status == "success")
        ));
        let _ = std::fs::remove_dir_all(data_dir);
    }

    #[test]
    fn tolerates_failed_step_when_requested() {
        let sink = Arc::new(Events {
            pm3: Mutex::new(Vec::new()),
            recipes: Mutex::new(Vec::new()),
        });
        let data_dir = std::env::temp_dir().join(format!(
            "proxmark-studio-recipe-error-{}",
            std::process::id()
        ));
        let settings = AppSettings {
            client_path: mock_path(),
            use_mock: true,
            ..AppSettings::default()
        };
        let session = Pm3Session::start(settings, data_dir.clone(), sink.clone()).unwrap();
        let steps = vec![
            super::RenderedStep::Command {
                command: "definitely-not-a-command".into(),
                timeout_secs: Some(5),
                continue_on_error: true,
                label: "bad".into(),
            },
            super::RenderedStep::Command {
                command: "hw ping".into(),
                timeout_secs: Some(10),
                continue_on_error: false,
                label: "ping".into(),
            },
        ];
        let control = RunControl::new();
        let events = Arc::clone(&sink);
        let summary = execute(&session, 43, &steps, &control, |event| {
            events.recipes.lock().unwrap().push(event);
        });
        session.shutdown();
        assert_eq!(summary.status, "warning");
        assert_eq!(summary.completed, 2);
        let _ = std::fs::remove_dir_all(data_dir);
    }
}
