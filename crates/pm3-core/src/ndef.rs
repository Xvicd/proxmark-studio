//! Small NDEF encoder used by the NDEF editor.
//!
//! The Proxmark client accepts raw NDEF bytes through
//! `nfc type2 write -f <file>` and wraps them in a Type 2 TLV when needed.
//! We build the single-record messages here so the UI does not have to know
//! the NDEF binary format.

const TNF_WELL_KNOWN: u8 = 0x01;
const TNF_MIME: u8 = 0x02;

fn record(tnf: u8, record_type: &[u8], payload: &[u8]) -> Result<Vec<u8>, String> {
    if record_type.is_empty() || record_type.len() > 255 {
        return Err("Некорректный тип NDEF-записи".into());
    }
    if payload.len() > u32::MAX as usize {
        return Err("NDEF-запись слишком большая".into());
    }

    let short = payload.len() < 256;
    let mut out = Vec::with_capacity(4 + record_type.len() + payload.len());
    // MB + ME, optional SR, TNF.
    out.push(0xC0 | if short { 0x10 } else { 0 } | (tnf & 0x07));
    out.push(record_type.len() as u8);
    if short {
        out.push(payload.len() as u8);
    } else {
        out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    }
    out.extend_from_slice(record_type);
    out.extend_from_slice(payload);
    Ok(out)
}

fn text_payload(text: &str, lang: &str) -> Result<Vec<u8>, String> {
    let lang = if lang.trim().is_empty() {
        "en"
    } else {
        lang.trim()
    };
    if !lang.is_ascii() || lang.len() > 63 {
        return Err("Языковой код должен быть ASCII и не длиннее 63 байт".into());
    }
    let mut payload = Vec::with_capacity(1 + lang.len() + text.len());
    // UTF-8 bit is 0, language length is the low 6 bits.
    payload.push(lang.len() as u8);
    payload.extend_from_slice(lang.as_bytes());
    payload.extend_from_slice(text.as_bytes());
    Ok(payload)
}

/// Encode a single NDEF Text record (TNF well-known, type `T`).
pub fn text(text: &str, lang: &str) -> Result<Vec<u8>, String> {
    if text.is_empty() {
        return Err("Текст не может быть пустым".into());
    }
    record(TNF_WELL_KNOWN, b"T", &text_payload(text, lang)?)
}

/// Encode a single NDEF URI record (TNF well-known, type `U`).
pub fn uri(uri: &str) -> Result<Vec<u8>, String> {
    let uri = uri.trim();
    if uri.is_empty() {
        return Err("URI не может быть пустым".into());
    }
    if uri.len() > 2048 {
        return Err("URI слишком длинный".into());
    }
    if uri.chars().any(char::is_whitespace) {
        return Err("URI не должен содержать пробелы".into());
    }
    // Prefix 0 means the payload contains the complete URI.
    let mut payload = Vec::with_capacity(1 + uri.len());
    payload.push(0x00);
    payload.extend_from_slice(uri.as_bytes());
    record(TNF_WELL_KNOWN, b"U", &payload)
}

fn vcard_escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            ';' => out.push_str("\\;"),
            ',' => out.push_str("\\,"),
            '\r' | '\n' => out.push(' '),
            _ => out.push(ch),
        }
    }
    out
}

/// Encode a vCard 3.0 as a `text/vcard` MIME record.
pub fn vcard(name: &str, phone: &str, email: &str, org: &str) -> Result<Vec<u8>, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Имя для vCard обязательно".into());
    }

    let mut card = String::new();
    card.push_str("BEGIN:VCARD\r\n");
    card.push_str("VERSION:3.0\r\n");
    card.push_str(&format!("FN:{}\r\n", vcard_escape(name)));
    if !phone.trim().is_empty() {
        card.push_str(&format!("TEL;TYPE=CELL:{}\r\n", vcard_escape(phone)));
    }
    if !email.trim().is_empty() {
        card.push_str(&format!("EMAIL:{}\r\n", vcard_escape(email)));
    }
    if !org.trim().is_empty() {
        card.push_str(&format!("ORG:{}\r\n", vcard_escape(org)));
    }
    card.push_str("END:VCARD\r\n");

    record(TNF_MIME, b"text/vcard", card.as_bytes())
}

fn wsc_attr(id: u16, value: &[u8]) -> Result<Vec<u8>, String> {
    if value.len() > u16::MAX as usize {
        return Err("WSC-атрибут слишком длинный".into());
    }
    let mut out = Vec::with_capacity(4 + value.len());
    out.extend_from_slice(&id.to_be_bytes());
    out.extend_from_slice(&(value.len() as u16).to_be_bytes());
    out.extend_from_slice(value);
    Ok(out)
}

/// Encode a Wi-Fi Simple Config credential as `application/vnd.wfa.wsc`.
///
/// `auth` is one of `open`, `wpa`, `wpa2` (default).
pub fn wifi(ssid: &str, password: &str, auth: &str) -> Result<Vec<u8>, String> {
    let ssid = ssid.trim();
    if ssid.is_empty() {
        return Err("SSID не может быть пустым".into());
    }
    if ssid.len() > 32 {
        return Err("SSID не должен быть длиннее 32 байт".into());
    }

    let auth = auth.to_ascii_lowercase();
    let (auth_code, enc_code, needs_key): (u16, u16, bool) = match auth.as_str() {
        "open" => (0x0001, 0x0001, false),
        "wpa" => (0x0002, 0x0004, true),
        "wpa2" | "" => (0x0020, 0x0008, true),
        other => return Err(format!("Неизвестный тип Wi-Fi: {other}")),
    };

    if needs_key && !(8..=63).contains(&password.len()) {
        return Err("Пароль WPA/WPA2 должен быть от 8 до 63 символов".into());
    }
    if !needs_key && !password.is_empty() {
        return Err("Для открытой сети пароль не нужен".into());
    }

    let mut credential = Vec::new();
    credential.extend(wsc_attr(0x1026, &[0x01])?); // Network Index
    credential.extend(wsc_attr(0x1045, ssid.as_bytes())?); // SSID
    credential.extend(wsc_attr(0x1003, &auth_code.to_be_bytes())?); // Auth Type
    credential.extend(wsc_attr(0x100F, &enc_code.to_be_bytes())?); // Encryption Type
    if needs_key {
        credential.extend(wsc_attr(0x1027, password.as_bytes())?); // Network Key
    }

    let payload = wsc_attr(0x100E, &credential)?; // Credential
    record(TNF_MIME, b"application/vnd.wfa.wsc", &payload)
}

/// Return the NDEF message inside a Type 2 tag TLV (`03 <len> ... FE`).
/// If the input is already a bare NDEF message, return it unchanged.
pub fn unwrap_type2_tlv(bytes: &[u8]) -> Option<&[u8]> {
    if bytes.len() < 2 || bytes[0] != 0x03 {
        return None;
    }
    let (length, header) = if bytes[1] == 0xFF {
        if bytes.len() < 4 {
            return None;
        }
        ((((bytes[2] as usize) << 8) | bytes[3] as usize), 4)
    } else {
        (bytes[1] as usize, 2)
    };
    if length == 0 || bytes.len() < header + length {
        return None;
    }
    Some(&bytes[header..header + length])
}

#[cfg(test)]
mod tests {
    use super::{text, uri, vcard, wifi};

    #[test]
    fn encodes_text() {
        let data = text("hello", "en").unwrap();
        assert_eq!(&data[..7], &[0xD1, 0x01, 0x08, b'T', 0x02, b'e', b'n']);
        assert!(data.ends_with(b"hello"));
    }

    #[test]
    fn encodes_uri() {
        let data = uri("https://example.com").unwrap();
        assert_eq!(data[0], 0xD1);
        assert_eq!(data[3], b'U');
        assert_eq!(data[4], 0x00);
        assert!(data.ends_with(b"https://example.com"));
    }

    #[test]
    fn encodes_vcard() {
        let data = vcard("Ivan", "+123", "ivan@example.com", "ACME").unwrap();
        assert_eq!(data[0], 0xD2);
        assert_eq!(&data[3..13], b"text/vcard");
        assert!(data.windows(11).any(|w| w == b"BEGIN:VCARD"));
    }

    #[test]
    fn encodes_wifi() {
        let data = wifi("Home", "password123", "wpa2").unwrap();
        assert_eq!(data[0], 0xD2);
        assert!(data.windows(23).any(|w| w == b"application/vnd.wfa.wsc"));
        // Credential attribute 0x100E and SSID attribute 0x1045.
        assert!(data.windows(2).any(|w| w == [0x10, 0x0E]));
        assert!(data.windows(2).any(|w| w == [0x10, 0x45]));
        assert!(data.windows(2).any(|w| w == [0x10, 0x27]));
    }

    #[test]
    fn unwraps_type2_tlv() {
        let bare = text("hello", "en").unwrap();
        let mut tlv = vec![0x03, bare.len() as u8];
        tlv.extend_from_slice(&bare);
        tlv.push(0xFE);
        assert_eq!(super::unwrap_type2_tlv(&tlv), Some(bare.as_slice()));
        assert_eq!(super::unwrap_type2_tlv(&bare), None);
    }

    #[test]
    fn rejects_invalid_values() {
        assert!(text("", "en").is_err());
        assert!(uri("hello world").is_err());
        assert!(vcard("", "", "", "").is_err());
        assert!(wifi("", "password123", "wpa2").is_err());
        assert!(wifi("Home", "short", "wpa2").is_err());
        assert!(wifi("Home", "password123", "open").is_err());
    }
}
