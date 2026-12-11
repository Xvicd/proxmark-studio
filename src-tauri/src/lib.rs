mod commands;
mod state;

use state::AppState;
use tauri::Manager;

#[cfg(windows)]
mod single_instance {
    use std::sync::OnceLock;
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
    use windows_sys::Win32::System::Threading::CreateMutexW;

    static HANDLE: OnceLock<usize> = OnceLock::new();

    pub fn acquire() -> bool {
        let name: Vec<u16> = "Local\\ProxmarkStudio\0".encode_utf16().collect();
        let handle = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
        if handle as usize == 0 {
            // If the mutex cannot be created, do not block startup.
            return true;
        }
        let already_exists = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
        let _ = HANDLE.set(handle as usize);
        !already_exists
    }
}

#[cfg(not(windows))]
mod single_instance {
    pub fn acquire() -> bool {
        true
    }
}

pub fn run() {
    if !single_instance::acquire() {
        rfd::MessageDialog::new()
            .set_title("Proxmark Studio")
            .set_description(
                "Proxmark Studio уже запущен. Закройте другое окно приложения и попробуйте снова.",
            )
            .set_level(rfd::MessageLevel::Info)
            .show();
        return;
    }

    let app = tauri::Builder::default()
        .setup(|app| {
            commands::cleanup_temp_ndef();
            match AppState::new(app.handle().clone()) {
                Ok(state) => {
                    app.manage(state);
                    Ok(())
                }
                Err(error) => {
                    rfd::MessageDialog::new()
                        .set_title("Proxmark Studio")
                        .set_description(format!(
                            "Не удалось инициализировать приложение:\n{error}\n\nПроверьте права на %LOCALAPPDATA%\\Proxmark Studio."
                        ))
                        .set_level(rfd::MessageLevel::Error)
                        .show();
                    Err(std::io::Error::other(error).into())
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::save_settings,
            commands::list_ports,
            commands::pick_client_file,
            commands::get_app_info,
            commands::connect,
            commands::disconnect,
            commands::kill_session,
            commands::get_session_state,
            commands::run_command,
            commands::write_mifare_restore,
            commands::write_em410x,
            commands::write_ndef,
            commands::write_ndef_format,
            commands::write_ndef_uri,
            commands::write_ndef_record,
            commands::safe_write_ndef_file,
            commands::safe_write_ndef_record,
            commands::safe_write_mifare,
            commands::build_key_recovery_command,
            commands::audit_dump_acl,
            commands::pick_data_file,
            commands::pick_data_save_file,
        commands::save_report,
            commands::t5577_dump,
            commands::trace_save,
            commands::data_save,
            commands::short_path,
            commands::pick_ndef_file,
            commands::pick_firmware_file,
            commands::flash_firmware,
            commands::run_interactive,
            commands::send_terminal_line,
            commands::finish_interactive,
            commands::get_catalog,
            commands::refresh_catalog,
            commands::list_operations,
            commands::clear_operations,
            commands::list_dumps,
            commands::delete_dump,
            commands::read_dump,
            commands::create_demo_dump,
            commands::list_dictionaries,
            commands::add_dictionary_text,
            commands::pick_dictionary_file,
            commands::import_dictionary_file,
            commands::read_dictionary,
            commands::delete_dictionary,
            commands::list_builtin_recipes,
            commands::list_recipes,
            commands::save_recipe,
            commands::delete_recipe,
            commands::export_recipes,
            commands::import_recipes,
            commands::run_recipe,
            commands::cancel_recipe,
            commands::resume_recipe,
            commands::open_data_dir,
            commands::open_dump,
            commands::open_url,
            commands::fetch_text,
            commands::list_cards,
            commands::save_card,
            commands::delete_card,
            commands::compare_dumps,
            commands::guess_dump,
            commands::extract_dump_keys,
            commands::save_dump_keys,
            commands::export_dump_for_cu,
        ])
        .build(tauri::generate_context!())
        .expect("Ошибка сборки Tauri-приложения");

    app.run(|app_handle, event| {
        if matches!(
            event,
            tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit
        ) {
            if let Some(state) = app_handle.try_state::<AppState>() {
                state.shutdown();
            }
        }
    });
}
