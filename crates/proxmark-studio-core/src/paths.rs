use std::path::{Path, PathBuf};
use std::process::Command;

use crate::models::DumpFile;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn app_data_dir() -> PathBuf {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        return PathBuf::from(local).join("Proxmark Studio");
    }
    if let Ok(home) = std::env::var("USERPROFILE") {
        return PathBuf::from(home).join(".proxmarkstudio");
    }
    PathBuf::from(".proxmarkstudio")
}

pub fn legacy_data_prefix() -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA")?;
    Some(PathBuf::from(local).join("PM3 Workbench"))
}

pub fn legacy_data_dir() -> Option<PathBuf> {
    let dir = legacy_data_prefix()?;
    dir.is_dir().then_some(dir)
}

/// One-time migration from the old PM3 Workbench data directory.
/// Copies only user data (database, dumps, dictionaries, traces, client home),
/// never the old executable or uninstaller. The marker allows retrying a
/// partial migration; stored absolute paths are rewritten after Storage::open.
pub fn migrate_legacy_data(new_dir: &Path) {
    let Some(old_dir) = legacy_data_dir() else {
        return;
    };
    if old_dir == new_dir {
        return;
    }
    let marker = new_dir.join(".migration-complete");
    if marker.exists() {
        return;
    }
    let old_db = old_dir.join("pm3workbench.db");
    if !old_db.is_file() {
        return;
    }
    let _ = std::fs::create_dir_all(new_dir);
    let new_db = new_dir.join("proxmarkstudio.db");
    if !new_db.exists() {
        for suffix in ["", "-shm", "-wal"] {
            let source = old_dir.join(format!("pm3workbench.db{suffix}"));
            let target = new_dir.join(format!("proxmarkstudio.db{suffix}"));
            if source.is_file() && !target.exists() {
                let _ = std::fs::copy(source, target);
            }
        }
    }
    for name in [
        "dumps",
        "dictionaries",
        "traces",
        ".pm3workbench",
        ".proxmark3",
    ] {
        let source = old_dir.join(name);
        let target = new_dir.join(if name == ".pm3workbench" {
            ".proxmarkstudio"
        } else {
            name
        });
        copy_dir_all(&source, &target);
    }
    if new_db.is_file() {
        let _ = std::fs::write(marker, b"1");
    }
}

fn copy_dir_all(source: &Path, target: &Path) {
    copy_dir_all_depth(source, target, 0);
}

fn copy_dir_all_depth(source: &Path, target: &Path, depth: u8) {
    if depth > 32 || !source.is_dir() {
        return;
    }
    let _ = std::fs::create_dir_all(target);
    let Ok(entries) = std::fs::read_dir(source) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();
        let destination = target.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir_all_depth(&path, &destination, depth + 1);
        } else if file_type.is_file() && !destination.exists() {
            let _ = std::fs::copy(&path, &destination);
        }
    }
}

pub fn dumps_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("dumps")
}

pub fn resolve_mock_path() -> Option<PathBuf> {
    if let Ok(path) = std::env::var("PROXMARK_STUDIO_MOCK") {
        let path = PathBuf::from(path);
        if path.is_file() {
            return Some(path);
        }
    }

    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("proxmark-studio-mock.exe"));
            candidates.push(dir.join("proxmark-studio-mock"));
            if let Some(parent) = dir.parent() {
                candidates.push(parent.join("proxmark-studio-mock.exe"));
                candidates.push(parent.join("proxmark-studio-mock"));
            }
        }
    }

    // Workspace target directory, useful during `tauri dev`.
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    if let Some(root) = manifest.parent().and_then(|p| p.parent()) {
        candidates.push(
            root.join("target")
                .join("debug")
                .join("proxmark-studio-mock.exe"),
        );
        candidates.push(
            root.join("target")
                .join("release")
                .join("proxmark-studio-mock.exe"),
        );
    }

    candidates.into_iter().find(|p| p.is_file())
}

pub fn resolve_client_path(configured: &str) -> Option<PathBuf> {
    if let Ok(path) = std::env::var("PROXMARK_STUDIO_CLIENT") {
        let path = PathBuf::from(path);
        if path.is_file() {
            return Some(path);
        }
    }

    let configured = configured.trim();
    if !configured.is_empty() {
        let path = PathBuf::from(configured);
        if path.is_file() {
            return Some(path);
        }
    }

    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("proxmark3.exe"));
        }
    }
    if let Ok(home) = std::env::var("USERPROFILE") {
        candidates.push(
            PathBuf::from(&home)
                .join("ProxSpace")
                .join("pm3")
                .join("proxmark3.exe"),
        );
    }
    candidates.push(PathBuf::from(r"C:\ProxSpace\pm3\proxmark3.exe"));
    candidates.push(PathBuf::from(r"C:\proxmark3\proxmark3.exe"));

    if let Ok(path) = std::env::var("PATH") {
        for dir in path.split(';') {
            let dir = dir.trim();
            if dir.is_empty() {
                continue;
            }
            let candidate = PathBuf::from(dir).join("proxmark3.exe");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    candidates.into_iter().find(|p| p.is_file())
}

pub fn run_client_command(client_path: &Path, args: &[&str]) -> Result<String, String> {
    let (_, text) = run_client_output(client_path, args)?;
    Ok(text)
}

/// Like `run_client_command`, but treats a non-zero exit code as an error.
pub fn run_client_command_checked(client_path: &Path, args: &[&str]) -> Result<String, String> {
    let (status, text) = run_client_output(client_path, args)?;
    if !status.success() {
        if text.trim().is_empty() {
            return Err(format!(
                "Клиент завершился с кодом {}",
                status.code().unwrap_or(-1)
            ));
        }
        return Err(format!(
            "Клиент завершился с ошибкой (код {}):\n{text}",
            status.code().unwrap_or(-1)
        ));
    }
    Ok(text)
}

fn run_client_output(
    client_path: &Path,
    args: &[&str],
) -> Result<(std::process::ExitStatus, String), String> {
    let mut command = Command::new(client_path);
    command.args(args);
    if let Some(dir) = client_path.parent() {
        command.current_dir(dir);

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
        let home = dir.join(".proxmarkstudio");
        let _ = std::fs::create_dir_all(&home);
        command.env("HOME", &home);
    }
    command.env("PROXMARK_STUDIO", "1");
    command.stdout(std::process::Stdio::piped());
    command.stderr(std::process::Stdio::piped());
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);

    let output = command
        .output()
        .map_err(|e| format!("Не удалось запустить {}: {e}", client_path.display()))?;

    let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
    if !output.stderr.is_empty() {
        text.push_str(&String::from_utf8_lossy(&output.stderr));
    }
    Ok((output.status, text))
}

pub fn list_dumps(data_dir: &Path) -> Vec<DumpFile> {
    let mut result = Vec::new();
    collect_dumps(data_dir, &mut result, 0);
    result.sort_by(|a, b| b.modified.cmp(&a.modified));
    result.truncate(500);
    result
}

fn collect_dumps(dir: &Path, result: &mut Vec<DumpFile>, depth: usize) {
    if depth > 4 || result.len() >= 500 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_dumps(&path, result, depth + 1);
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        if path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.eq_ignore_ascii_case("preferences.json"))
        {
            continue;
        }
        if !matches!(
            ext.as_str(),
            "bin" | "json" | "eml" | "nfc" | "rfid" | "trace" | "dic"
        ) {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let modified = meta
            .modified()
            .ok()
            .map(crate::clock::system_time_rfc3339)
            .unwrap_or_default();
        result.push(DumpFile {
            name: path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("dump")
                .to_string(),
            path: path.to_string_lossy().into_owned(),
            size: meta.len(),
            modified,
            extension: ext,
        });
    }
}

/// Normalize a path for the Iceman CLI, which splits arguments on spaces and
/// does not understand quoted arguments. On Windows prefer the 8.3 short path
/// (e.g. `PM3WOR~1`) when it is available. Other paths are returned unchanged.
pub fn command_path(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::GetShortPathNameW;

        fn short_path(path: &Path) -> Option<PathBuf> {
            let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
            let mut buffer = [0u16; 32768];
            let written = unsafe {
                GetShortPathNameW(wide.as_ptr(), buffer.as_mut_ptr(), buffer.len() as u32)
            };
            if written == 0 || written as usize >= buffer.len() {
                return None;
            }
            Some(PathBuf::from(String::from_utf16_lossy(
                &buffer[..written as usize],
            )))
        }

        fn lower_extension(path: PathBuf) -> PathBuf {
            let Some(ext) = path.extension().and_then(|value| value.to_str()) else {
                return path;
            };
            let lower = ext.to_ascii_lowercase();
            if lower == ext {
                return path;
            }
            let mut fixed = path;
            fixed.set_extension(lower);
            fixed
        }

        // Prefer a short parent directory plus the original file name. This
        // keeps the original extension case: the Iceman client treats `.DIC`
        // and `.dic` differently and appends `.dic` to unknown extensions.
        if let Some(parent) = path.parent() {
            if let (Some(short_parent), Some(name)) = (short_path(parent), path.file_name()) {
                let name_text = name.to_string_lossy();
                if !name_text.chars().any(char::is_whitespace) {
                    return lower_extension(short_parent.join(name));
                }
            }
        }
        if path.exists() {
            if let Some(short) = short_path(path) {
                return lower_extension(short);
            }
        }
    }
    path.to_path_buf()
}

/// Normalize a path for the Iceman CLI. If the path still contains spaces
/// (for example because 8.3 short names are disabled), copy the file to a
/// staging directory with a space-free name so the CLI can read it.
pub fn staged_command_path(path: &Path) -> Result<PathBuf, String> {
    let normalized = command_path(path);
    if !normalized
        .to_string_lossy()
        .chars()
        .any(char::is_whitespace)
    {
        return Ok(normalized);
    }

    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| "Не удалось определить имя файла для клиента".to_string())?;
    let safe_name = file_name.replace(' ', "_");
    let staging = std::env::temp_dir().join("proxmark-studio");
    std::fs::create_dir_all(&staging)
        .map_err(|error| format!("Не удалось создать staging-каталог: {error}"))?;
    let target = staging.join(format!("{}-{safe_name}", std::process::id()));
    std::fs::copy(path, &target)
        .map_err(|error| format!("Не удалось подготовить файл для клиента: {error}"))?;

    let staged = command_path(&target);
    if staged.to_string_lossy().chars().any(char::is_whitespace) {
        return Err(
            "Не удалось подготовить путь без пробелов для клиента. Переместите файл в путь без пробелов."
                .into(),
        );
    }
    Ok(staged)
}

pub fn open_path(path: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        let explorer = std::env::var_os("SystemRoot")
            .map(|root| PathBuf::from(root).join("System32").join("explorer.exe"))
            .unwrap_or_else(|| PathBuf::from("explorer.exe"));
        let mut cmd = Command::new(explorer);
        if path.is_file() {
            cmd.arg("/select,").arg(path);
        } else {
            cmd.arg(path);
        }
        cmd.spawn()
            .map(|_| ())
            .map_err(|e| format!("Не удалось открыть {}: {e}", path.display()))
    }
    #[cfg(not(windows))]
    {
        let opener = if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        };
        Command::new(opener)
            .arg(path)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Не удалось открыть {}: {e}", path.display()))
    }
}
