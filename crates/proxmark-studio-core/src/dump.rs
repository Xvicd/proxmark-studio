use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

const MAX_FILE_SIZE: u64 = 64 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DumpCompareInfo {
    pub name: String,
    pub path: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DumpDiffBlock {
    pub block: u64,
    pub offset: u64,
    pub before: String,
    pub after: String,
    pub changed: Vec<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DumpComparison {
    pub left: DumpCompareInfo,
    pub right: DumpCompareInfo,
    pub block_size: u64,
    pub total_blocks: u64,
    pub changed_blocks: u64,
    pub changed_bytes: u64,
    pub only_left_blocks: u64,
    pub only_right_blocks: u64,
    pub identical: bool,
    pub blocks: Vec<DumpDiffBlock>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DumpCardInfo {
    pub uid: String,
    pub sak: String,
    pub atqa: String,
    pub kind: String,
    pub size: u64,
    pub block_size: u64,
    pub keys: u64,
}

fn read_file(path: &str) -> Result<Vec<u8>, String> {
    let meta = fs::metadata(path).map_err(|error| format!("Не удалось прочитать файл: {error}"))?;
    if meta.len() > MAX_FILE_SIZE {
        return Err("Файл больше 64 МБ".into());
    }
    fs::read(path).map_err(|error| format!("Не удалось прочитать файл: {error}"))
}

fn info(path: &str, data: &[u8]) -> DumpCompareInfo {
    DumpCompareInfo {
        name: Path::new(path)
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or(path)
            .to_string(),
        path: path.to_string(),
        size: data.len() as u64,
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes
        .iter()
        .map(|byte| format!("{byte:02X}"))
        .collect::<Vec<_>>()
        .join(" ")
}

fn byte_at(data: &[u8], index: u64) -> Option<u8> {
    usize::try_from(index)
        .ok()
        .and_then(|index| data.get(index).copied())
}

fn block_hex(data: &[u8], offset: u64, block_size: usize) -> String {
    if offset >= data.len() as u64 {
        return String::new();
    }
    (0..block_size)
        .map(|index| {
            byte_at(data, offset + index as u64)
                .map(|byte| format!("{byte:02X}"))
                .unwrap_or_else(|| "??".into())
        })
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn compare(
    left_path: &str,
    right_path: &str,
    block_size: u64,
    max_blocks: usize,
) -> Result<DumpComparison, String> {
    let left_data = read_file(left_path)?;
    let right_data = read_file(right_path)?;
    let block_size = block_size.clamp(1, 256) as usize;
    let left_blocks = left_data.len().div_ceil(block_size) as u64;
    let right_blocks = right_data.len().div_ceil(block_size) as u64;
    let total_blocks = left_blocks.max(right_blocks);

    let mut changed_blocks = 0u64;
    let mut changed_bytes = 0u64;
    let mut blocks = Vec::new();
    let mut truncated = false;

    for block in 0..total_blocks {
        let offset = block * block_size as u64;
        let mut changed = Vec::new();
        for index in 0..block_size as u64 {
            let left = byte_at(&left_data, offset + index);
            let right = byte_at(&right_data, offset + index);
            if left != right {
                changed.push(index);
            }
        }
        if changed.is_empty() {
            continue;
        }
        changed_blocks += 1;
        changed_bytes += changed.len() as u64;
        if blocks.len() >= max_blocks {
            truncated = true;
            continue;
        }
        let before = block_hex(&left_data, offset, block_size);
        let after = block_hex(&right_data, offset, block_size);
        blocks.push(DumpDiffBlock {
            block,
            offset,
            before,
            after,
            changed,
        });
    }

    Ok(DumpComparison {
        left: info(left_path, &left_data),
        right: info(right_path, &right_data),
        block_size: block_size as u64,
        total_blocks,
        changed_blocks,
        changed_bytes,
        only_left_blocks: left_blocks.saturating_sub(right_blocks),
        only_right_blocks: right_blocks.saturating_sub(left_blocks),
        identical: left_data == right_data,
        blocks,
        truncated,
    })
}

pub fn extract_keys(path: &str) -> Result<Vec<String>, String> {
    let data = read_file(path)?;
    if data.len() % 16 != 0 {
        return Err("Размер дампа не кратен 16 байтам".into());
    }
    let mut seen = std::collections::HashSet::new();
    let mut keys = Vec::new();
    let blocks = data.len() / 16;
    for block in 0..blocks {
        if block % 4 != 3 {
            continue;
        }
        let start = block * 16;
        for range in [start..start + 6, start + 10..start + 16] {
            let key = hex(&data[range]);
            if key == "00 00 00 00 00 00" {
                continue;
            }
            if seen.insert(key.clone()) {
                keys.push(key);
            }
        }
    }
    Ok(keys)
}

pub fn cu_json(data: &[u8]) -> Result<serde_json::Value, String> {
    if data.len() < 16 || !data.len().is_multiple_of(16) {
        return Err("Дамп MIFARE Classic должен быть кратен 16 байтам".into());
    }
    let uid = hex(&data[0..4]).replace(' ', "");
    let sak = format!("{:02X}", data[5]);
    // CU GUI treats this as two hex bytes and swaps them internally, so write
    // the high byte first (`0004` for ATQA bytes `04 00`).
    let atqa = format!("{:02X}{:02X}", data[7], data[6]);
    let mut blocks = serde_json::Map::new();
    for (index, block) in data.chunks(16).enumerate() {
        blocks.insert(
            index.to_string(),
            serde_json::Value::String(hex(block).replace(' ', "")),
        );
    }
    Ok(serde_json::json!({
        "Created": "proxmark3",
        "Card": {
            "UID": uid,
            "ATQA": atqa,
            "SAK": sak,
        },
        "blocks": blocks,
    }))
}

fn kind_for(sak: u8, size: u64) -> String {
    match (sak, size) {
        (0x08, _) => "MIFARE Classic 1K".into(),
        (0x18, _) => "MIFARE Classic 4K".into(),
        (0x09, _) => "MIFARE Classic Mini".into(),
        (0x20, _) => "ISO14443-4 / DESFire".into(),
        (0x28, _) => "SmartMX".into(),
        (0x00, 1024) => "MIFARE 1K (SAK 0x00)".into(),
        (0x00, _) => "ISO14443-A / NTAG".into(),
        (_, 1024) => "MIFARE Classic 1K".into(),
        (_, 4096) => "MIFARE Classic 4K".into(),
        (_, 320) => "MIFARE Classic Mini".into(),
        _ => format!("SAK 0x{sak:02X}"),
    }
}

pub fn guess_card(path: &str) -> Result<DumpCardInfo, String> {
    let data = read_file(path)?;
    if data.len() < 8 {
        return Err("Дамп слишком короткий для карточки карты".into());
    }
    let uid = hex(&data[0..4]);
    let sak = data[5];
    let atqa = format!("{:02X} {:02X}", data[6], data[7]);
    let kind = kind_for(sak, data.len() as u64);
    let keys = extract_keys(path)
        .map(|keys| keys.len() as u64)
        .unwrap_or(0);
    Ok(DumpCardInfo {
        uid,
        sak: format!("{sak:02X}"),
        atqa,
        kind,
        size: data.len() as u64,
        block_size: 16,
        keys,
    })
}

#[cfg(test)]
mod tests {
    use super::{compare, extract_keys, guess_card};

    fn temp_file(name: &str, data: &[u8]) -> String {
        let dir = std::env::temp_dir().join(format!("proxmark-studio-dump-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        std::fs::write(&path, data).unwrap();
        path.to_string_lossy().into_owned()
    }

    #[test]
    fn compares_dumps() {
        let left = vec![0u8; 32];
        let mut right = left.clone();
        right[20] = 0xAA;
        let a = temp_file("left.bin", &left);
        let b = temp_file("right.bin", &right);
        let diff = compare(&a, &b, 16, 100).unwrap();
        assert!(!diff.identical);
        assert_eq!(diff.changed_blocks, 1);
        assert_eq!(diff.changed_bytes, 1);
        assert_eq!(diff.blocks[0].block, 1);
        assert_eq!(diff.blocks[0].changed, vec![4]);
        assert!(diff.blocks[0].after.contains("AA"));

        let same = compare(&a, &a, 16, 100).unwrap();
        assert!(same.identical);
        assert_eq!(same.changed_blocks, 0);
    }

    #[test]
    fn compares_different_sizes() {
        let a = temp_file("small.bin", &[1u8; 16]);
        let b = temp_file("big.bin", &[1u8; 48]);
        let diff = compare(&a, &b, 16, 100).unwrap();
        assert_eq!(diff.only_right_blocks, 2);
        assert_eq!(diff.changed_blocks, 2);
        assert_eq!(diff.blocks[0].before, "");
    }

    #[test]
    fn extracts_mifare_keys() {
        let mut data = vec![0u8; 1024];
        for trailer in [3usize, 7, 11, 15] {
            let start = trailer * 16;
            data[start..start + 6].copy_from_slice(&[0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5]);
            data[start + 10..start + 16].copy_from_slice(&[0xB0, 0xB1, 0xB2, 0xB3, 0xB4, 0xB5]);
        }
        let path = temp_file("cards.bin", &data);
        let keys = extract_keys(&path).unwrap();
        assert_eq!(keys.len(), 2);
        assert!(keys.contains(&"A0 A1 A2 A3 A4 A5".to_string()));
        assert!(keys.contains(&"B0 B1 B2 B3 B4 B5".to_string()));
    }

    #[test]
    fn builds_cu_gui_json() {
        let mut data = vec![0u8; 1024];
        data[0..4].copy_from_slice(&[0x1B, 0x39, 0x98, 0x1D]);
        data[5] = 0x08;
        data[6] = 0x04;
        data[7] = 0x00;
        data[62 * 16..62 * 16 + 4].copy_from_slice(&[0x48, 0x4E, 0x31, 0x38]);
        let json = super::cu_json(&data).unwrap();
        assert_eq!(json["Created"], "proxmark3");
        assert_eq!(json["Card"]["UID"], "1B39981D");
        assert_eq!(json["Card"]["ATQA"], "0004");
        assert_eq!(json["Card"]["SAK"], "08");
        assert_eq!(json["blocks"]["63"].as_str().unwrap().len(), 32);
        assert!(json["blocks"]["62"].as_str().unwrap().contains("484E3138"));
        assert!(super::cu_json(&[0u8; 15]).is_err());
    }

    #[test]
    fn guesses_card_from_block_zero() {
        let mut data = vec![0u8; 1024];
        data[0..4].copy_from_slice(&[0x11, 0x22, 0x33, 0x44]);
        data[5] = 0x08;
        data[6] = 0x04;
        data[7] = 0x00;
        let path = temp_file("guess.bin", &data);
        let info = guess_card(&path).unwrap();
        assert_eq!(info.uid, "11 22 33 44");
        assert_eq!(info.kind, "MIFARE Classic 1K");
        assert_eq!(info.sak, "08");
        assert_eq!(info.atqa, "04 00");
    }
}
