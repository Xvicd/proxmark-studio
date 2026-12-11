use std::collections::BTreeMap;
use std::path::Path;

use crate::models::{CatalogResult, CommandNode};
use crate::paths::run_client_command;

pub fn load_catalog(client_path: &Path, full_help: bool) -> Result<CatalogResult, String> {
    let dump = run_client_command(client_path, &["-t"])?;
    let mut commands = parse_command_dump(&dump);
    if commands.is_empty() {
        return Err("Клиент не вернул список команд (пустой вывод -t)".into());
    }

    if full_help {
        if let Ok(text) = run_client_command(client_path, &["--fulltext"]) {
            let help = parse_fulltext(&text);
            for command in &mut commands {
                if let Some(entry) = help.get(&command.path) {
                    command.help = Some(entry.help.clone());
                    if let Some(offline) = entry.offline {
                        command.offline = offline;
                    }
                }
            }
        }
    }

    Ok(CatalogResult {
        commands,
        source: "client".into(),
        generated_at: crate::clock::now_rfc3339(),
        client_path: client_path.to_string_lossy().into_owned(),
    })
}

pub fn builtin_catalog() -> CatalogResult {
    // Bundled snapshot of the command tree and help for the pinned client
    // version (v4.23346). It lets the UI show the full command catalog and
    // help before a client is configured, and gives a stable baseline for
    // parser/coverage tests.
    let dump = include_str!("../assets/pm3-commands-v4.23346.txt");
    let mut commands = parse_command_dump(dump);
    let mut source = "bundled-v4.23346";

    if commands.is_empty() {
        commands = builtin_commands();
        source = "builtin";
    } else {
        let help_text = include_str!("../assets/pm3-fulltext-v4.23346.txt");
        let help = parse_fulltext(help_text);
        for command in &mut commands {
            if let Some(entry) = help.get(&command.path) {
                command.help = Some(entry.help.clone());
                if let Some(offline) = entry.offline {
                    command.offline = offline;
                }
            }
        }
    }

    CatalogResult {
        commands,
        source: source.into(),
        generated_at: crate::clock::now_rfc3339(),
        client_path: String::new(),
    }
}

fn parent_of(path: &str) -> String {
    path.rsplit_once(' ')
        .map(|(parent, _)| parent.to_string())
        .unwrap_or_default()
}

fn leaf_name(path: &str) -> String {
    path.rsplit(' ').next().unwrap_or(path).to_string()
}

fn make_group(path: &str, description: &str) -> CommandNode {
    CommandNode {
        path: path.to_string(),
        name: leaf_name(path),
        category: parent_of(path),
        description: description.to_string(),
        offline: true,
        is_group: true,
        help: None,
    }
}

fn make_command(path: &str, description: &str, offline: bool) -> CommandNode {
    CommandNode {
        path: path.to_string(),
        name: leaf_name(path),
        category: parent_of(path),
        description: description.to_string(),
        offline,
        is_group: false,
        help: None,
    }
}

pub fn parse_command_dump(text: &str) -> Vec<CommandNode> {
    let mut nodes: BTreeMap<String, CommandNode> = BTreeMap::new();
    let mut current_group = String::new();

    for raw in text.lines() {
        let line = raw.trim_end();
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        if let Some(rest) = trimmed.strip_prefix("### ") {
            let group = rest.trim().trim_end_matches(',').trim();
            if group.is_empty() {
                continue;
            }
            current_group = group.to_string();
            nodes
                .entry(group.to_string())
                .or_insert_with(|| make_group(group, ""));
            continue;
        }

        if trimmed.starts_with('{') && trimmed.ends_with('}') && !current_group.is_empty() {
            if let Some(node) = nodes.get_mut(&current_group) {
                node.description = trimmed
                    .trim_matches(|c| c == '{' || c == '}')
                    .trim()
                    .to_string();
            }
            continue;
        }

        if trimmed.starts_with("command") || trimmed.starts_with("-------") {
            continue;
        }
        if trimmed.starts_with("Proxmark3 command dump")
            || trimmed.starts_with("Some commands are available")
            || trimmed.starts_with("Check column")
            || trimmed.starts_with("Full help dump")
            || trimmed.starts_with('=')
        {
            continue;
        }

        if !line.contains('|') {
            continue;
        }

        let mut parts = line.splitn(3, '|');
        let path = parts.next().unwrap_or("").trim();
        let offline = parts.next().unwrap_or("").trim();
        let description = parts.next().unwrap_or("").trim();
        if path.is_empty() || path.eq_ignore_ascii_case("command") {
            continue;
        }
        // Ignore the CLI syntax header and other non-table lines that happen
        // to contain a pipe. Real command rows always carry Y/N here.
        if !offline.eq_ignore_ascii_case("y") && !offline.eq_ignore_ascii_case("n") {
            continue;
        }

        let category = parent_of(path);
        nodes
            .entry(path.to_string())
            .or_insert_with(|| CommandNode {
                path: path.to_string(),
                name: leaf_name(path),
                category,
                description: description.to_string(),
                offline: offline.eq_ignore_ascii_case("y"),
                is_group: false,
                help: None,
            });
    }

    nodes.into_values().collect()
}

#[derive(Debug, Clone)]
pub struct HelpEntry {
    pub offline: Option<bool>,
    pub help: String,
}

pub fn parse_fulltext(text: &str) -> BTreeMap<String, HelpEntry> {
    let mut result = BTreeMap::new();
    let mut block: Vec<&str> = Vec::new();

    let mut flush = |block: &mut Vec<&str>| {
        if block.is_empty() {
            return;
        }

        let mut path: Option<String> = None;
        let mut offline: Option<bool> = None;
        let mut help_start: Option<usize> = None;

        for (index, line) in block.iter().enumerate() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Some(tail) = trimmed.strip_prefix("available offline:") {
                let tail = tail.trim().to_ascii_lowercase();
                offline = if tail.starts_with("yes") {
                    Some(true)
                } else if tail.starts_with("no") {
                    Some(false)
                } else {
                    None
                };
                help_start = Some(index + 1);
                break;
            }
            if path.is_none() {
                path = Some(trimmed.to_string());
            }
        }

        let (Some(path), Some(help_start)) = (path, help_start) else {
            block.clear();
            return;
        };
        let help = block[help_start..].join("\n").trim().to_string();
        result.insert(path, HelpEntry { offline, help });
        block.clear();
    };

    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.len() >= 20 && trimmed.chars().all(|c| c == '-') {
            flush(&mut block);
            continue;
        }
        if trimmed.starts_with("Full help dump done") {
            break;
        }
        block.push(line);
    }
    flush(&mut block);
    result
}

fn builtin_commands() -> Vec<CommandNode> {
    let mut nodes: BTreeMap<String, CommandNode> = BTreeMap::new();
    macro_rules! add_group {
        ($path:expr, $description:expr) => {
            nodes
                .entry($path.to_string())
                .or_insert_with(|| make_group($path, $description));
        };
    }
    macro_rules! add {
        ($path:expr, $description:expr, $offline:expr) => {
            nodes
                .entry($path.to_string())
                .or_insert_with(|| make_command($path, $description, $offline));
        };
    }

    add_group!("hw", "Аппаратные команды");
    add!(
        "hw version",
        "Версии клиента, прошивки, bootrom и FPGA",
        true
    );
    add!("hw status", "Состояние памяти, FPGA и standalone", false);
    add!("hw tune", "Измерение и визуализация антенн", false);
    add!("hw ping", "Проверка отклика платы", false);
    add!("hw reset", "Сброс устройства", false);
    add!("hw connect", "Переподключение к устройству", true);
    add!("hw standalone", "Управление standalone-режимом", false);
    add!("hw fpga", "Fpga commands", false);
    add!("hw fpgaoff", "Выключить FPGA и поле антенны", false);
    add!("hw factorydata", "Factory data устройства", false);

    add_group!("hf", "Высокочастотные команды, 13,56 МГц");
    add!("hf search", "Автопоиск HF-метки", false);
    add_group!("hf 14a", "ISO14443-A");
    add_group!("hf mf", "MIFARE Classic");
    add!("hf mf info", "Информация о карте: UID, ATQA, SAK", false);
    add!("hf mf chk", "Проверка ключей по словарю", false);
    add!(
        "hf mf autopwn",
        "Автоматический подбор ключей и дамп",
        false
    );
    add!("hf mf darkside", "Darkside-атака", false);
    add!("hf mf nested", "Nested-атака", false);
    add!("hf mf hardnested", "Hardnested-атака", false);
    add!("hf mf staticnested", "Static nested-атака", false);
    add!("hf mf dump", "Сохранить дамп памяти карты", false);
    add!("hf mf restore", "Записать дамп на карту", false);
    add!("hf mf rdbl", "Прочитать блок", false);
    add!("hf mf wrbl", "Записать блок", false);
    add!("hf mf sim", "Эмуляция MIFARE Classic", false);
    add!("hf mf view", "Просмотр дампа", true);

    add_group!("hf mfu", "MIFARE Ultralight / NTAG");
    add!("hf mfu info", "Информация о метке", false);
    add!("hf mfu dump", "Сохранить дамп", false);
    add!("hf mfu restore", "Записать дамп", false);
    add!("hf mfu rdbl", "Прочитать страницу", false);
    add!("hf mfu wrbl", "Записать страницу", false);
    add!("hf mfu chk", "Проверка ключей Ultralight C/AES", false);
    add!("hf mfu ndefread", "Прочитать NDEF", false);
    add!("hf mfu ndefwrite", "Записать NDEF", false);
    add!("hf mfu ndefformat", "Форматировать метку под NDEF", false);
    add!("hf mfu sim", "Эмуляция Ultralight / NTAG", false);

    add_group!("hf mfdes", "MIFARE DESFire");
    add!("hf mfdes detect", "Определить тип ключей по словарю", false);
    add!("hf mfdes info", "Информация о DESFire", false);
    add!("hf mfdes dump", "Сохранить образ карты", false);
    add!("hf mfdes view", "Просмотр образа DESFire", true);
    add!("hf mfdes chk", "Проверка ключей", false);
    add!("hf mfdes sim", "Эмуляция DESFire", false);
    add!("hf mfdes eload", "Загрузить образ в эмулятор", false);
    add!("hf mfdes esave", "Сохранить эмулятор в файл", false);
    add!("hf mfdes eview", "Просмотр эмулятора", false);
    add!("hf mfdes etest", "Тест эмуляции DESFire", false);

    add_group!("hf st25ta", "ST25TA NFC-метки");
    add!("hf st25ta info", "Информация о метке", false);
    add!("hf st25ta ndefread", "Прочитать NDEF", true);
    add!("hf st25ta eload", "Загрузить NDEF в эмулятор", false);
    add!("hf st25ta esave", "Сохранить эмулятор в файл", false);
    add!("hf st25ta eview", "Просмотр эмулятора", false);

    add_group!("hf iclass", "iCLASS / Picopass");
    add!("hf iclass info", "Информация о метке", false);
    add!("hf iclass dump", "Сохранить дамп", false);
    add!("hf iclass restore", "Записать дамп", false);
    add!("hf iclass loclass", "Атака loclass", true);
    add!("hf iclass legbrute", "Перебор ключа legbrute", true);
    add!("hf iclass sim", "Эмуляция iCLASS", false);

    add_group!("hf 15", "ISO15693");
    add!("hf 15 info", "Информация о метке", false);
    add!("hf 15 dump", "Сохранить дамп", false);
    add!("hf 15 restore", "Записать дамп", false);
    add!("hf 15 sim", "Эмуляция ISO15693", false);
    add!("hf 15 sniff", "Сниффинг ISO15693", false);
    add!("hf 15 cfinalize", "Финализировать magic ISO15693 V3", false);

    add_group!("hf thinfilm", "Thinfilm / NFC Barcode");
    add!(
        "hf thinfilm sniff",
        "Сниффинг Thinfilm / NFC Barcode",
        false
    );

    add_group!("hf emrtd", "eMRTD / паспорта");
    add!("hf emrtd test", "Тесты PACE и secure messaging", false);

    add_group!("nfc", "NFC Forum / NDEF");
    add!("nfc encode", "Кодировать NDEF-запись", true);
    add!("nfc decode", "Декодировать NDEF-запись", true);
    add_group!("nfc type2", "NFC Forum Tag Type 2 (NTAG/Ultralight)");
    add!("nfc type2 read", "Прочитать NDEF", false);
    add!("nfc type2 write", "Записать NDEF", false);
    add!("nfc type2 format", "Форматировать под NDEF (OTP)", false);

    add_group!("lf", "Низкочастотные команды, 125/134 кГц");
    add!("lf search", "Автопоиск LF-метки", false);
    add!("lf read", "Чтение сырых сэмплов", false);
    add!("lf sim", "Эмуляция LF-метки", false);
    add!("lf tune", "Настройка LF-антенны", false);
    add_group!("lf em 410x", "EM4100 / EM4102");
    add!("lf em 410x read", "Прочитать EM4100", false);
    add!("lf em 410x clone", "Клонировать EM4100 на T5577", false);
    add!("lf em 410x sim", "Эмуляция EM4100", false);
    add_group!("lf t55xx", "T5577");
    add!("lf t55xx detect", "Определить конфигурацию T5577", false);
    add!("lf t55xx dump", "Сохранить дамп", false);
    add!("lf t55xx restore", "Записать дамп", false);
    add!("lf t55xx read", "Прочитать блок", false);
    add!("lf t55xx write", "Записать блок", false);
    add!("lf t55xx sim", "Эмуляция T5577", false);
    add_group!("lf hitag", "Hitag 2");
    add!("lf hitag restore", "Записать дамп в Hitag 2", false);
    add_group!("lf hid", "HID Prox");
    add!("lf hid read", "Прочитать HID Prox", false);
    add!("lf hid clone", "Клонировать HID Prox", false);
    add!("lf hid sim", "Эмуляция HID Prox", false);
    add!("lf hid brute", "Перебор facility code / card number", false);

    add_group!("data", "Работа с буфером данных и графиками");
    add!("data plot", "Показать график", true);
    add!("data save", "Сохранить буфер в файл", true);
    add!("data load", "Загрузить буфер из файла", true);
    add!("data samples", "Параметры сэмплов", true);
    add!("data modulation", "Демодуляция сигнала", true);

    add_group!("trace", "Трассы");
    add!("trace list", "Показать трассу", true);
    add!("trace save", "Сохранить трассу", true);
    add!("trace load", "Загрузить трассу", true);
    add!("trace clear", "Очистить трассу", true);

    add_group!("script", "Скрипты клиента");
    add!("script run", "Запустить Lua-скрипт", true);
    add!("script list", "Список скриптов", true);

    add_group!("prefs", "Настройки клиента");
    add!("prefs show", "Показать настройки", true);
    add!("prefs set", "Изменить настройку", true);

    add_group!("mem", "Работа с flash-памятью");
    add!("mem info", "Информация о flash", false);
    add!("mem spiffs", "Файловая система SPIFFS", false);

    add_group!("smart", "Смарт-карты ISO7816");
    add!("smart info", "Информация о смарт-карте", false);
    add!("smart raw", "Сырой обмен APDU", false);
    add!("smart pps", "Согласование параметров протокола", false);

    add!("auto", "Автоматическое определение метки", false);
    add!("clear", "Очистить экран клиента", true);
    add!("hints", "Включить/выключить подсказки", true);
    add!("msleep", "Пауза в миллисекундах", true);
    add!("rem", "Добавить строку в лог", true);
    add!("quit", "Завершить клиент", true);
    add!("exit", "Завершить клиент", true);

    nodes.into_values().collect()
}

#[cfg(test)]
mod tests {
    use super::{parse_command_dump, parse_fulltext};

    #[test]
    fn bundled_catalog_has_full_command_set() {
        let catalog = super::builtin_catalog();
        let leaves = catalog
            .commands
            .iter()
            .filter(|command| !command.is_group)
            .count();
        let groups = catalog
            .commands
            .iter()
            .filter(|command| command.is_group)
            .count();
        assert_eq!(leaves, 1024, "unexpected number of bundled commands");
        assert_eq!(groups, 98, "unexpected number of bundled groups");
        let autopwn = catalog
            .commands
            .iter()
            .find(|command| command.path == "hf mf autopwn")
            .expect("hf mf autopwn must be present");
        assert!(autopwn.help.is_some(), "bundled help must be merged");
        assert!(catalog
            .commands
            .iter()
            .any(|command| command.path == "hf mf staticnested"));
        for path in [
            "nfc type2 write",
            "nfc type2 format",
            "hf mfu chk",
            "hf 15 cfinalize",
            "hw bwm upgrade",
        ] {
            assert!(
                catalog.commands.iter().any(|command| command.path == path),
                "missing v4.23346 command: {path}"
            );
        }
        assert!(
            !catalog.commands.iter().any(|command| {
                command.path.starts_with("syntax:") || command.path.starts_with("proxmark3.exe")
            }),
            "CLI syntax header leaked into the command catalog"
        );
    }

    #[test]
    fn fallback_catalog_has_new_commands() {
        let commands = super::builtin_commands();
        for path in [
            "nfc type2 write",
            "nfc type2 format",
            "hf mfu chk",
            "hf mfdes eload",
            "hf mfdes esave",
            "hf mfdes eview",
            "hf st25ta eview",
            "lf hitag restore",
            "hw factorydata",
        ] {
            assert!(
                commands.iter().any(|command| command.path == path),
                "missing fallback command: {path}"
            );
        }
        assert!(
            !commands
                .iter()
                .any(|command| command.path == "hw fpga" && command.is_group),
            "hw fpga must be a leaf command in the fallback catalog"
        );
    }

    #[test]
    fn parses_command_dump() {
        let text = r#"
command                  |offline  |description
-------                  |-------  |-----------
hw version               |Y        |Show version information
hf mf autopwn            |N        |Automatic key recovery

### hf

 { High frequency commands... }

hf search                |N        |Search for HF tags
"#;
        let commands = parse_command_dump(text);
        assert!(commands.iter().any(|c| c.path == "hw version" && c.offline));
        assert!(commands
            .iter()
            .any(|c| c.path == "hf mf autopwn" && !c.offline));
        assert!(commands.iter().any(|c| c.path == "hf" && c.is_group));
    }

    #[test]
    fn parses_fulltext() {
        let text = r#"
---------------------------------------------------------------------------------------
hf mf autopwn
available offline: no

Usage: hf mf autopwn [options]
  -h, --help  Show help
---------------------------------------------------------------------------------------
hw version
available offline: yes

Show version information
"#;
        let help = parse_fulltext(text);
        assert!(help.contains_key("hf mf autopwn"));
        assert_eq!(help["hf mf autopwn"].offline, Some(false));
        assert!(help["hf mf autopwn"].help.contains("Usage"));
        assert_eq!(help["hw version"].offline, Some(true));
    }
}
