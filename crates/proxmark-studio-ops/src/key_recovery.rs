use serde::{Deserialize, Serialize};

use crate::safe_write::cli_path;

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum KeyRecoveryMode {
    Dictionary,
    Autopwn,
    Darkside,
    Nested,
    Hardnested,
    Staticnested,
}

#[derive(Debug, Clone, Deserialize)]
pub struct KeyRecoveryRequest {
    pub mode: KeyRecoveryMode,
    #[serde(default)]
    pub size: Option<String>,
    #[serde(default)]
    pub dictionary: Option<String>,
    #[serde(default)]
    pub block: Option<String>,
    #[serde(default)]
    pub key_type: Option<String>,
    #[serde(default)]
    pub known_key: Option<String>,
    #[serde(default)]
    pub target_block: Option<String>,
    #[serde(default)]
    pub target_key_type: Option<String>,
    #[serde(default)]
    pub slow: Option<bool>,
    #[serde(default)]
    pub dump_keys: Option<bool>,
    #[serde(default)]
    pub extra: Option<String>,
}

pub fn build_command(request: &KeyRecoveryRequest) -> Result<String, String> {
    let size = normalize_size(request.size.as_deref())?;
    let size_arg = format!("--{size}");
    let key_type = normalize_key_type(request.key_type.as_deref())?;
    let target_key = normalize_target_key(request.target_key_type.as_deref())?;
    let block = normalize_block(request.block.as_deref(), "0")?;
    let target_block = normalize_block(request.target_block.as_deref(), "4")?;
    let dump_keys = request.dump_keys.unwrap_or(true);
    let slow = request.slow.unwrap_or(false);

    let mut command = match request.mode {
        KeyRecoveryMode::Dictionary => {
            let dictionary = request
                .dictionary
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(cli_path)
                .transpose()?;
            let mut command = format!("hf mf chk {size_arg}");
            if let Some(dictionary) = dictionary {
                command.push_str(&format!(" -f {dictionary}"));
            }
            if dump_keys {
                command.push_str(" --dump");
            }
            command
        }
        KeyRecoveryMode::Autopwn => format!("hf mf autopwn {size_arg}"),
        KeyRecoveryMode::Darkside => "hf mf darkside".to_string(),
        KeyRecoveryMode::Nested => format!(
            "hf mf nested {size_arg} --blk {block} {key_type} -k {} --tblk {target_block} {target_key}",
            known_key(request.known_key.as_deref())?
        ),
        KeyRecoveryMode::Hardnested => format!(
            "hf mf hardnested --blk {block} {key_type} -k {} --tblk {target_block} {target_key}{}",
            known_key(request.known_key.as_deref())?,
            if slow { " --slow" } else { "" }
        ),
        KeyRecoveryMode::Staticnested => format!(
            "hf mf staticnested {size_arg} --blk {block} {key_type} -k {}{}",
            known_key(request.known_key.as_deref())?,
            if dump_keys { " --dumpkeys" } else { "" }
        ),
    };

    if let Some(extra) = request
        .extra
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        command.push(' ');
        command.push_str(extra);
    }
    Ok(command)
}

fn normalize_size(value: Option<&str>) -> Result<&'static str, String> {
    match value.unwrap_or("1k").trim().to_ascii_lowercase().as_str() {
        "1k" | "1" => Ok("1k"),
        "2k" | "2" => Ok("2k"),
        "4k" | "4" => Ok("4k"),
        "mini" => Ok("mini"),
        other => Err(format!("Неизвестный размер: {other}")),
    }
}

fn normalize_key_type(value: Option<&str>) -> Result<&'static str, String> {
    match value.unwrap_or("A").trim().to_ascii_uppercase().as_str() {
        "A" => Ok("-a"),
        "B" => Ok("-b"),
        other => Err(format!("Неизвестный тип ключа: {other}")),
    }
}

fn normalize_target_key(value: Option<&str>) -> Result<&'static str, String> {
    match value.unwrap_or("A").trim().to_ascii_uppercase().as_str() {
        "A" => Ok("--ta"),
        "B" => Ok("--tb"),
        other => Err(format!("Неизвестный целевой ключ: {other}")),
    }
}

fn normalize_block(value: Option<&str>, default: &str) -> Result<String, String> {
    let value = value.unwrap_or(default).trim();
    if value.is_empty() || !value.chars().all(|ch| ch.is_ascii_digit()) {
        return Err(format!("Некорректный номер блока: {value}"));
    }
    Ok(value.to_string())
}

fn known_key(value: Option<&str>) -> Result<String, String> {
    let key = value.unwrap_or_default().trim().to_ascii_uppercase();
    if key.len() != 12 || !key.chars().all(|ch| ch.is_ascii_hexdigit()) {
        return Err("Известный ключ должен быть 12 hex-символов".into());
    }
    Ok(key)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(mode: KeyRecoveryMode) -> KeyRecoveryRequest {
        KeyRecoveryRequest {
            mode,
            size: None,
            dictionary: None,
            block: None,
            key_type: None,
            known_key: None,
            target_block: None,
            target_key_type: None,
            slow: None,
            dump_keys: None,
            extra: None,
        }
    }

    #[test]
    fn builds_dictionary_and_darkside() {
        assert_eq!(
            build_command(&request(KeyRecoveryMode::Dictionary)).unwrap(),
            "hf mf chk --1k --dump"
        );
        assert_eq!(
            build_command(&request(KeyRecoveryMode::Darkside)).unwrap(),
            "hf mf darkside"
        );
    }

    #[test]
    fn builds_nested_and_hardnested() {
        let mut nested = request(KeyRecoveryMode::Nested);
        nested.known_key = Some("ffffffffffff".into());
        nested.block = Some("0".into());
        nested.target_block = Some("4".into());
        assert_eq!(
            build_command(&nested).unwrap(),
            "hf mf nested --1k --blk 0 -a -k FFFFFFFFFFFF --tblk 4 --ta"
        );

        let mut hard = request(KeyRecoveryMode::Hardnested);
        hard.known_key = Some("A0A1A2A3A4A5".into());
        hard.target_block = Some("7".into());
        hard.target_key_type = Some("B".into());
        hard.slow = Some(true);
        assert_eq!(
            build_command(&hard).unwrap(),
            "hf mf hardnested --blk 0 -a -k A0A1A2A3A4A5 --tblk 7 --tb --slow"
        );
    }

    #[test]
    fn rejects_invalid_keys() {
        let mut nested = request(KeyRecoveryMode::Nested);
        nested.known_key = Some("123".into());
        assert!(build_command(&nested).is_err());
    }
}
