use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, Weak};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::ansi::strip_ansi;
use crate::models::AppSettings;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Maximum number of bytes the Iceman client reads from stdin in one line.
/// In pipe mode `main_loop` uses a 256-byte `fgets` buffer, so anything longer
/// is split and the tail is interpreted as the next command.
pub const MAX_STDIN_LINE: usize = 250;

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Pm3Event {
    Output {
        stream: String,
        line: String,
    },
    State {
        status: String,
        message: String,
        port: String,
        client_path: String,
        mock: bool,
    },
    JobStarted {
        id: u64,
        command: String,
    },
    JobFinished {
        id: u64,
        success: bool,
        message: String,
    },
    JobTimeout {
        id: u64,
        command: String,
    },
    Error {
        message: String,
    },
}

pub trait EventSink: Send + Sync + 'static {
    fn emit(&self, event: Pm3Event);
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JobResult {
    Success,
    Error,
    Timeout,
    Aborted,
}

struct PendingJob {
    command: String,
    token: String,
    started: Instant,
    saw_error: bool,
    interactive: bool,
    timeout_secs: Option<u64>,
    watch: bool,
}

pub struct Pm3Session {
    child: Mutex<Option<Child>>,
    stdin: Mutex<Option<ChildStdin>>,
    running: AtomicBool,
    next_job: AtomicU64,
    pending: Arc<Mutex<HashMap<u64, PendingJob>>>,
    outcomes: Arc<(Mutex<HashMap<u64, JobResult>>, Condvar)>,
    sink: Arc<dyn EventSink>,
    config: AppSettings,
    started_at: String,
    data_dir: PathBuf,
    offline_reported: AtomicBool,
}

impl Pm3Session {
    pub fn start(
        config: AppSettings,
        data_dir: PathBuf,
        sink: Arc<dyn EventSink>,
    ) -> Result<Arc<Self>, String> {
        let client_path = PathBuf::from(config.client_path.trim());
        if !client_path.is_file() {
            return Err(format!("Клиент не найден: {}", client_path.display()));
        }

        std::fs::create_dir_all(&data_dir)
            .map_err(|e| format!("Не удалось создать каталог данных: {e}"))?;
        // The Iceman client tries to create `$HOME/.proxmark3` itself, but on
        // Windows that can fail for a path containing spaces. Pre-create the
        // user directory and the common subdirectories.
        for subdir in [
            ".proxmark3",
            ".proxmark3/logs",
            ".proxmark3/dumps",
            ".proxmark3/traces",
            "dumps",
            "traces",
        ] {
            let _ = std::fs::create_dir_all(data_dir.join(subdir));
        }

        let mut command = Command::new(&client_path);
        if !config.port.trim().is_empty() {
            command.arg("-p").arg(config.port.trim());
        }
        command.arg("-f");
        if config.incognito {
            command.arg("--incognito");
        }
        if config.wait_for_port {
            command.arg("-w");
        }
        if let Some(baud) = config.baud {
            command.arg("-b").arg(baud.to_string());
        }
        for arg in split_args(&config.extra_args) {
            command.arg(arg);
        }

        if let Some(dir) = client_path.parent() {
            command.current_dir(dir);

            // The Iceman Windows bundle ships Qt and MinGW runtime DLLs in
            // `libs` and `libs\shell`. Its setup.bat puts those directories on
            // PATH and points Qt at `libs`. Reproduce that here so the client
            // starts from a GUI process, where the user's shell environment is
            // not inherited from setup.bat.
            let libs = dir.join("libs");
            let shell = libs.join("shell");
            let inherited = std::env::var("PATH").unwrap_or_default();
            command.env(
                "PATH",
                format!(
                    "{};{};{};{}",
                    libs.display(),
                    shell.display(),
                    dir.display(),
                    inherited
                ),
            );
            command.env("QT_PLUGIN_PATH", &libs);
            command.env("QT_QPA_PLATFORM_PLUGIN_PATH", &libs);
            command.env("MSYSTEM", "MINGW64");
        }
        // The Windows Iceman build can only create `.proxmark3` beneath its own
        // installation (see setup.bat). Use a dedicated child directory there
        // so the user's client logs and preferences are not mixed with ours.
        if config.use_mock {
            command.env("HOME", &data_dir);
        } else if let Some(dir) = client_path.parent() {
            let home = dir.join(".proxmarkstudio");
            let _ = std::fs::create_dir_all(&home);
            command.env("HOME", &home);
        } else {
            command.env("HOME", &data_dir);
        }
        command.env("PROXMARK_STUDIO", "1");
        command.stdin(Stdio::piped());
        command.stdout(Stdio::piped());
        command.stderr(Stdio::piped());
        #[cfg(windows)]
        command.creation_flags(CREATE_NO_WINDOW);

        let mut child = command
            .spawn()
            .map_err(|e| format!("Не удалось запустить клиент: {e}"))?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Не удалось получить stdin клиента".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Не удалось получить stdout клиента".to_string())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "Не удалось получить stderr клиента".to_string())?;

        let session = Arc::new(Self {
            child: Mutex::new(Some(child)),
            stdin: Mutex::new(Some(stdin)),
            running: AtomicBool::new(true),
            next_job: AtomicU64::new(0),
            pending: Arc::new(Mutex::new(HashMap::new())),
            outcomes: Arc::new((Mutex::new(HashMap::new()), Condvar::new())),
            sink,
            config,
            started_at: crate::clock::now_rfc3339(),
            data_dir,
            offline_reported: AtomicBool::new(false),
        });

        spawn_reader(stdout, Arc::clone(&session), "stdout");
        spawn_reader(stderr, Arc::clone(&session), "stderr");
        spawn_monitor(Arc::downgrade(&session));
        session.emit_state("connected", "Клиент запущен");

        Ok(session)
    }

    pub fn started_at(&self) -> &str {
        &self.started_at
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }

    pub fn is_offline(&self) -> bool {
        self.offline_reported.load(Ordering::SeqCst)
    }

    pub fn run_command(&self, command: &str) -> Result<u64, String> {
        self.submit(command, None, false)
    }

    pub fn run_tracked(&self, command: &str, timeout_secs: Option<u64>) -> Result<u64, String> {
        self.submit(command, timeout_secs, true)
    }

    fn submit(&self, command: &str, timeout_secs: Option<u64>, watch: bool) -> Result<u64, String> {
        self.ensure_running()?;
        let command = self.validate_command(command)?;
        let id = self.next_job.fetch_add(1, Ordering::SeqCst) + 1;
        let token = format!("__PROXMARK_STUDIO_DONE_{id}__");

        self.pending.lock().unwrap().insert(
            id,
            PendingJob {
                command: command.clone(),
                token: token.clone(),
                started: Instant::now(),
                saw_error: false,
                interactive: false,
                timeout_secs,
                watch,
            },
        );
        self.sink.emit(Pm3Event::JobStarted {
            id,
            command: command.clone(),
        });

        let payload = format!("{command}\nrem {token}\n");
        if let Err(error) = self.write_payload(&payload) {
            self.pending.lock().unwrap().remove(&id);
            if watch {
                self.complete(id, JobResult::Aborted);
            }
            self.sink.emit(Pm3Event::JobFinished {
                id,
                success: false,
                message: error.clone(),
            });
            return Err(error);
        }

        Ok(id)
    }

    pub fn wait_job(&self, id: u64, timeout: Duration) -> Result<JobResult, String> {
        let deadline = Instant::now() + timeout;
        loop {
            let (lock, condvar) = &*self.outcomes;
            let mut outcomes = lock.lock().unwrap();
            if let Some(result) = outcomes.remove(&id) {
                return Ok(result);
            }
            if !self.is_running() {
                return Ok(JobResult::Aborted);
            }
            let now = Instant::now();
            if now >= deadline {
                return Err("timeout".into());
            }
            let remaining = deadline.saturating_duration_since(now);
            let wait_for = remaining.min(Duration::from_millis(100));
            let (guard, _) = condvar.wait_timeout(outcomes, wait_for).unwrap();
            outcomes = guard;
        }
    }

    /// Start a long-running command that expects further stdin input
    /// (sniff, sim, scripts). The job stays open until `finish_interactive`.
    pub fn run_interactive(&self, command: &str) -> Result<u64, String> {
        self.ensure_running()?;
        let command = self.validate_command(command)?;
        let id = self.next_job.fetch_add(1, Ordering::SeqCst) + 1;

        self.pending.lock().unwrap().insert(
            id,
            PendingJob {
                command: command.clone(),
                token: String::new(),
                started: Instant::now(),
                saw_error: false,
                interactive: true,
                timeout_secs: None,
                watch: true,
            },
        );
        self.sink.emit(Pm3Event::JobStarted {
            id,
            command: command.clone(),
        });
        if let Err(error) = self.write_payload(&format!("{command}\n")) {
            self.pending.lock().unwrap().remove(&id);
            self.sink.emit(Pm3Event::JobFinished {
                id,
                success: false,
                message: error.clone(),
            });
            return Err(error);
        }
        Ok(id)
    }

    pub fn send_raw(&self, line: &str) -> Result<(), String> {
        self.ensure_running()?;
        let line = line.trim_end_matches(['\r', '\n']);
        if line.len() > MAX_STDIN_LINE {
            return Err(format!(
                "Строка длиннее {MAX_STDIN_LINE} байт — клиент обрежет её. Используйте файл или более короткую команду."
            ));
        }
        self.write_payload(&format!("{line}\n"))
    }

    pub fn finish_interactive(&self, id: u64, success: bool) -> Result<(), String> {
        let job = self.pending.lock().unwrap().remove(&id);
        if job.is_none() {
            return Err(format!("Задача {id} не найдена"));
        }
        self.complete(
            id,
            if success {
                JobResult::Success
            } else {
                JobResult::Aborted
            },
        );
        self.sink.emit(Pm3Event::JobFinished {
            id,
            success,
            message: if success {
                "Интерактивная задача завершена".into()
            } else {
                "Интерактивная задача остановлена".into()
            },
        });
        Ok(())
    }

    pub fn shutdown(&self) {
        if !self.running.swap(false, Ordering::SeqCst) {
            return;
        }

        let _ = self.write_payload("quit\n");

        let deadline = Instant::now() + Duration::from_millis(1200);
        loop {
            let exited = {
                let mut guard = self.child.lock().unwrap();
                match guard.as_mut() {
                    Some(child) => matches!(child.try_wait(), Ok(Some(_))),
                    None => true,
                }
            };
            if exited || Instant::now() >= deadline {
                break;
            }
            thread::sleep(Duration::from_millis(50));
        }

        if let Some(mut child) = self.child.lock().unwrap().take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        self.stdin.lock().unwrap().take();
        self.fail_pending("Сессия завершена");
        self.emit_state("disconnected", "Сессия завершена");
    }

    pub fn kill(&self, reason: &str) {
        if !self.running.swap(false, Ordering::SeqCst) {
            return;
        }
        if let Some(mut child) = self.child.lock().unwrap().take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        self.stdin.lock().unwrap().take();
        self.fail_pending(reason);
        self.emit_state("disconnected", reason);
    }

    fn ensure_running(&self) -> Result<(), String> {
        if self.is_running() {
            Ok(())
        } else {
            Err("Клиент не запущен".into())
        }
    }

    fn validate_command(&self, command: &str) -> Result<String, String> {
        let command = command.trim().trim_end_matches(['\r', '\n']).to_string();
        if command.is_empty() {
            return Err("Пустая команда".into());
        }
        if command.contains('\n') || command.contains('\r') {
            return Err("Одна команда должна быть одной строкой".into());
        }
        if command.contains(';') {
            return Err(
                "Клиент трактует ';' как разделитель и выполнит только первую часть. Отправьте команды по одной."
                    .into(),
            );
        }
        if command.len() > MAX_STDIN_LINE {
            return Err(format!(
                "Команда длиннее {MAX_STDIN_LINE} байт — клиент обрежет её. Используйте файловые аргументы (-f) или режим одной команды."
            ));
        }
        Ok(command)
    }

    fn write_payload(&self, payload: &str) -> Result<(), String> {
        let mut guard = self.stdin.lock().unwrap();
        let stdin = guard
            .as_mut()
            .ok_or_else(|| "Клиент не принимает команды".to_string())?;
        stdin
            .write_all(payload.as_bytes())
            .map_err(|e| format!("Ошибка записи в stdin клиента: {e}"))?;
        stdin
            .flush()
            .map_err(|e| format!("Ошибка flush stdin клиента: {e}"))?;
        Ok(())
    }

    fn emit_state(&self, status: &str, message: &str) {
        self.sink.emit(Pm3Event::State {
            status: status.to_string(),
            message: message.to_string(),
            port: self.config.port.clone(),
            client_path: self.config.client_path.clone(),
            mock: self.config.use_mock,
        });
    }

    fn handle_line(&self, stream: &str, raw: String) {
        let clean = strip_ansi(&raw);
        let line = clean.trim_end().to_string();
        if line.trim().is_empty() {
            return;
        }

        if line.contains("pm3 -->") {
            self.sink.emit(Pm3Event::Output {
                stream: "echo".into(),
                line: line.trim_start().to_string(),
            });
            return;
        }

        if !self.config.use_mock
            && line.contains("OFFLINE mode")
            && !self.offline_reported.swap(true, Ordering::SeqCst)
        {
            self.emit_state(
                "offline",
                "Плата не найдена — клиент работает в OFFLINE-режиме",
            );
        }

        if let Some(index) = line.rfind("remark: ") {
            let token = line[(index + "remark: ".len())..].trim().to_string();
            if token.starts_with("__PROXMARK_STUDIO_DONE_") {
                self.finish_by_token(&token);
            }
        }

        if is_error_line(&line) {
            for job in self.pending.lock().unwrap().values_mut() {
                job.saw_error = true;
            }
        }

        self.sink.emit(Pm3Event::Output {
            stream: stream.to_string(),
            line,
        });
    }

    fn finish_by_token(&self, token: &str) {
        let found = {
            let mut pending = self.pending.lock().unwrap();
            let id = pending
                .iter()
                .find_map(|(id, job)| (job.token == token).then_some(*id));
            id.and_then(|id| pending.remove(&id).map(|job| (id, job)))
        };

        if let Some((id, job)) = found {
            let success = !job.saw_error;
            if job.watch {
                self.complete(
                    id,
                    if success {
                        JobResult::Success
                    } else {
                        JobResult::Error
                    },
                );
            }
            self.sink.emit(Pm3Event::JobFinished {
                id,
                success,
                message: if success {
                    "Команда завершена".into()
                } else {
                    "Команда завершилась с ошибкой".into()
                },
            });
        }
    }

    fn complete(&self, id: u64, result: JobResult) {
        let (lock, condvar) = &*self.outcomes;
        lock.lock().unwrap().insert(id, result);
        condvar.notify_all();
    }

    fn check_timeouts(&self) {
        let timeout_secs = self.config.command_timeout_secs;
        if timeout_secs == 0 {
            return;
        }
        let expired: Vec<(u64, String, Option<u64>, bool)> = {
            let mut pending = self.pending.lock().unwrap();
            let ids: Vec<u64> = pending
                .iter()
                .filter(|(_, job)| {
                    let limit = job.timeout_secs.unwrap_or(timeout_secs);
                    !job.interactive
                        && limit > 0
                        && job.started.elapsed() > Duration::from_secs(limit)
                })
                .map(|(id, _)| *id)
                .collect();
            ids.into_iter()
                .filter_map(|id| {
                    pending
                        .remove(&id)
                        .map(|job| (id, job.command, job.timeout_secs, job.watch))
                })
                .collect()
        };
        for (id, command, _, watch) in expired {
            if watch {
                self.complete(id, JobResult::Timeout);
            }
            self.sink.emit(Pm3Event::JobTimeout { id, command });
        }
    }

    fn check_child_alive(&self) {
        if !self.is_running() {
            return;
        }
        let status = {
            let mut guard = self.child.lock().unwrap();
            match guard.as_mut() {
                Some(child) => child.try_wait().ok().flatten(),
                None => None,
            }
        };
        if let Some(status) = status {
            if !self.running.swap(false, Ordering::SeqCst) {
                return;
            }
            self.stdin.lock().unwrap().take();
            self.fail_pending("Клиент завершился");
            let message = match status.code() {
                Some(code) => format!("Клиент завершился с кодом {code}"),
                None => "Клиент завершился".to_string(),
            };
            self.emit_state("disconnected", &message);
        }
    }

    fn fail_pending(&self, message: &str) {
        let jobs: Vec<(u64, PendingJob)> = {
            let mut pending = self.pending.lock().unwrap();
            pending.drain().collect()
        };
        for (id, job) in jobs {
            if job.watch {
                self.complete(id, JobResult::Aborted);
            }
            self.sink.emit(Pm3Event::JobFinished {
                id,
                success: false,
                message: message.to_string(),
            });
        }
    }
}

impl Drop for Pm3Session {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.lock().unwrap().take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn spawn_reader<R: Read + Send + 'static>(
    mut reader: R,
    session: Arc<Pm3Session>,
    stream: &'static str,
) {
    thread::spawn(move || {
        let mut buffer = [0u8; 8192];
        let mut pending = String::new();
        loop {
            match reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(n) => {
                    let text = String::from_utf8_lossy(&buffer[..n]);
                    for ch in text.chars() {
                        match ch {
                            '\n' | '\r' => {
                                if !pending.is_empty() {
                                    let line = std::mem::take(&mut pending);
                                    session.handle_line(stream, line);
                                }
                            }
                            _ => pending.push(ch),
                        }
                    }
                }
                Err(_) => break,
            }
        }
        if !pending.is_empty() {
            session.handle_line(stream, pending);
        }
    });
}

fn spawn_monitor(session: Weak<Pm3Session>) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_millis(500));
        let Some(session) = session.upgrade() else {
            break;
        };
        if !session.is_running() {
            break;
        }
        session.check_child_alive();
        session.check_timeouts();
    });
}

pub fn split_args(input: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut escaped = false;

    for ch in input.chars() {
        if escaped {
            current.push(ch);
            escaped = false;
            continue;
        }
        if ch == '\\' {
            escaped = true;
            continue;
        }
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            } else {
                current.push(ch);
            }
            continue;
        }
        if ch == '"' || ch == '\'' {
            quote = Some(ch);
            continue;
        }
        if ch.is_whitespace() {
            if !current.is_empty() {
                args.push(std::mem::take(&mut current));
            }
        } else {
            current.push(ch);
        }
    }
    if !current.is_empty() {
        args.push(current);
    }
    args
}

fn is_error_line(line: &str) -> bool {
    let text = line.trim_start();
    if !(text.starts_with("[-]") || text.starts_with("[!]") || text.starts_with("[!!]")) {
        return false;
    }
    let lower = text.to_ascii_lowercase();
    [
        "error",
        "failed",
        "fail",
        "can't",
        "cannot",
        "couldn't",
        "not found",
        "invalid",
        "abort",
        "timeout",
        "time out",
        "unexpected",
        "unknown",
        "no known",
        "no tag",
        "no supported",
        "no ultralight",
        "no ndef",
        "nothing to write",
        "capability container",
        "partial dump",
        "not available in this mode",
        "did not take",
        "could not re-select",
        "could not read it back",
        "not detected",
        "exceeded",
        "don't know",
        "denied",
        "wrong",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

#[cfg(test)]
mod tests {
    use super::{is_error_line, split_args, MAX_STDIN_LINE};

    #[test]
    fn distinguishes_progress_from_errors() {
        assert!(!is_error_line("[-] sec 032 key B [....] 0/14597 0%"));
        assert!(!is_error_line("[-] use 015 key B [####] 64/64 100%"));
        assert!(!is_error_line("[-] signal looks like noise"));
        assert!(is_error_line("[-] Error - can't find dictionary"));
        assert!(is_error_line("[!] ERROR: invalid serial port COM8"));
        assert!(is_error_line("[-] No known/supported tag found"));
        assert!(is_error_line("[!] No Ultralight / NTAG based tag found"));
        assert!(is_error_line(
            "[-] Don't know the Capability Container for this tag type"
        ));
        assert!(is_error_line(
            "[-] Capability Container can not be written on this tag"
        ));
        assert!(is_error_line("[-] Capability Container did not take"));
        assert!(is_error_line(
            "[-] Capability Container is correct but the empty NDEF message is not"
        ));
        assert!(is_error_line(
            "[!] Wrote the tag but could not re-select it to verify"
        ));
        assert!(is_error_line(
            "[!] Wrote the tag but could not read it back to verify"
        ));
        assert!(is_error_line(
            "[!] This command is not available in this mode"
        ));
        assert!(is_error_line("[!] Partial dump created. (mock)"));
        assert!(is_error_line("[!] command execution time out"));
        assert!(is_error_line("[-] No NDEF data supplied"));
        assert!(is_error_line("[-] Nothing to write"));
    }

    #[test]
    fn splits_args() {
        assert_eq!(
            split_args(r#"-p COM8 -c "hw version" --flag"#),
            vec!["-p", "COM8", "-c", "hw version", "--flag"]
        );
    }

    #[test]
    fn line_limit_is_sane() {
        const { assert!(MAX_STDIN_LINE < 256) };
    }
}
