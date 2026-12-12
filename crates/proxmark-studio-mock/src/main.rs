use std::env;
use std::fs;
use std::io::{self, BufRead, Write};
use std::path::PathBuf;

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.iter().any(|a| a == "-t" || a == "--text") {
        print!("{}", command_dump());
        return;
    }
    if args.iter().any(|a| a == "--fulltext") {
        print!("{}", full_help());
        return;
    }
    if args.iter().any(|a| a == "-v" || a == "--version") {
        println!("Proxmark Studio mock client v0.3.0");
        return;
    }
    if args.iter().any(|a| a == "-h" || a == "--help") {
        println!("proxmark-studio-mock [-t|--fulltext|-v]");
        return;
    }

    println!();
    println!(" [ Proxmark3 RFID instrument ]");
    println!(" [=] Proxmark Studio mock client");
    println!(" [=] Client version: v4.23346 (mock)");
    println!(" [=] Firmware:      v4.23346 (mock)");
    println!(" [=] Capabilities:  v11");
    println!(" [=] Type `help` or use the Proxmark Studio catalog.");
    println!();
    flush();

    let stdin = io::stdin();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let command = line.trim_end_matches(['\r', '\n']);
        println!("pm3 --> {command}");
        flush();

        let command = command.trim();
        if command.is_empty() {
            continue;
        }
        if command == "quit" || command == "exit" {
            break;
        }
        if let Some(remark) = command.strip_prefix("rem ") {
            println!("[+] 2026-12-10 12:00:00 remark: {remark}");
            flush();
            continue;
        }

        let output = respond(command);
        print!("{output}");
        flush();
    }
}

fn flush() {
    let _ = io::stdout().flush();
}

fn respond(command: &str) -> String {
    let lower = command.to_ascii_lowercase();

    if lower == "hw version" || lower.starts_with("hw version ") {
        return r#"[=] -------- [ Client ] --------
[=]  Client version: v4.23346 (mock)
[=]  Compiler: MinGW-w64
[=] -------- [ Proxmark3 ] --------
[=]  Model: PM3 GENERIC (Proxmark3 Easy)
[=]  Firmware: v4.23346
[=]  Bootrom: v4.23346
[=]  FPGA: 11.12.2026
[=]  Capabilities: v11
[=]  USB: VID 0x9AC4 PID 0x4B8F, serial ICEMAN, COM8
[=]  Flash: 512 KB, 82% used
[=]  MCU: AT91SAM7S512 Rev B
[+] Version check: client and firmware match
"#
        .to_string();
    }

    if lower == "hw status" || lower.starts_with("hw status ") {
        return r#"[=] -------- [ Status ] --------
[=]  BigBuf: 38368 / 38368 bytes
[=]  USB speed: 687 KB/s
[=]  Slow clock: 31079 Hz
[=]  Max stack: 3520 / 8480 bytes
[=]  Send buffer: 2308 bytes
[=]  Standalone: LF HID26 (SamyRun)
[+] hw status: ok
"#
        .to_string();
    }

    if lower == "hw tune" || lower.starts_with("hw tune ") {
        return r#"[=] -------- [ LF ] --------
[=]  125.00 kHz: 29.36 V
[=]  134.83 kHz: 16.32 V
[=]  optimum: 121.21 kHz: 32.78 V
[=]  bandwidth / peak: 8.7 / 9.5
[+]  LF antenna: ok
[=] -------- [ HF ] --------
[=]  13.56 MHz: 15.25 V
[=]  peak: 4.4
[+]  HF antenna: ok
"#
        .to_string();
    }

    if lower == "hw ping" || lower.starts_with("hw ping ") {
        return "[+] Ping successful (41 ms)\n".to_string();
    }

    if lower == "hw reset" || lower.starts_with("hw reset ") {
        return "[+] Device reset\n".to_string();
    }

    if lower == "hf search" || lower.starts_with("hf search ") {
        return r#"[+] UID: 04 A2 1B 2C 3D 4E 5F
[+] ATQA: 00 04
[+] SAK: 08 [2]
[+] TYPE: NXP MIFARE Classic 1K
[+] Found ISO14443-A tag
"#
        .to_string();
    }

    if lower == "lf search" || lower.starts_with("lf search ") {
        return r#"[+] EM 410x ID 0F 12 34 56 78
[+] EM410x ( RF/64 )
[+] Found EM4100 tag
"#
        .to_string();
    }

    if lower.starts_with("hf mf info") {
        return r#"[=] UID: 04 A2 1B 2C 3D 4E 5F
[=] ATQA: 00 04
[=] SAK: 08
[=] TYPE: NXP MIFARE Classic 1K
[=] Memory: 1024 bytes, 16 sectors
[+] Card info: ok
"#
        .to_string();
    }

    if lower.starts_with("hf mf dump") || lower.starts_with("hf mf autopwn") {
        let file = dump_path(command);
        let _ = write_fake_dump(&file);
        return format!(
            "[=] Reading sectors...\n[=] 16/16 sectors read\n[+] Saved 1024 bytes to file {}\n[+] Dump: ok\n",
            file.display()
        );
    }

    if lower.starts_with("hf mf view") {
        return "[+] Mock MIFARE Classic dump: 1024 bytes, 16 sectors\n".to_string();
    }

    if lower.starts_with("hf mf restore") {
        return "[+] Restore: ok (mock)\n".to_string();
    }

    if lower.starts_with("hf mf chk") {
        return r#"[=] Checking sector 0 key A... FFFFFFFFFFFF
[=] Checking sector 1 key A... FFFFFFFFFFFF
[+] Found 2 keys (mock)
"#
        .to_string();
    }

    if lower.starts_with("hf mfu info") {
        return r#"[=] UID: 04 A2 1B 2C 3D 4E 5F
[=] TYPE: NTAG213
[=] Memory: 180 bytes, 45 pages
[+] NTAG info: ok
"#
        .to_string();
    }

    if lower.starts_with("hf mfu dump") {
        let file = dump_path(command);
        let _ = write_fake_dump(&file);
        return format!(
            "[+] Saved 180 bytes to file {}\n[+] Dump: ok\n",
            file.display()
        );
    }

    if lower.starts_with("nfc type2 write")
        || lower.starts_with("hf mfu ndefwrite")
        || lower.starts_with("hf 14a ndefwrite")
    {
        return "[+] NDEF written (mock)\n[+] Verify: ok\n".to_string();
    }

    if lower.starts_with("nfc type2 format") || lower.starts_with("hf mfu ndefformat") {
        return "[+] NDEF Capability Container written (mock)\n".to_string();
    }

    if lower.starts_with("nfc type2 read")
        || lower.starts_with("hf mfu ndefread")
        || lower.starts_with("hf 14a ndefread")
    {
        return "[+] NDEF record: https://example.invalid/mock\n".to_string();
    }

    if lower.starts_with("hf mfu chk") {
        return "[+] UL-C/AES key check: 0 keys found (mock)\n".to_string();
    }

    if lower.starts_with("lf t55xx detect") {
        return r#"[=] Chip type: T5577
[=] Block 0: 00148040
[=] Modulation: ASK / Manchester
[+] T5577 detected
"#
        .to_string();
    }

    if lower.starts_with("lf t55xx read") {
        return "[=] Block 0: 00148040\n[+] Read ok\n".to_string();
    }

    if lower.starts_with("lf t55xx write") {
        return "[+] Write ok (mock)\n".to_string();
    }

    if lower.starts_with("lf em 410x read") {
        return "[+] EM 410x ID 0F 12 34 56 78\n[+] Read ok\n".to_string();
    }

    if lower.starts_with("lf em 410x clone") {
        return "[+] EM4100 cloned to T5577 (mock)\n[+] Verify: ok\n".to_string();
    }

    if lower.starts_with("hf 15 info") {
        return "[+] UID: E0 04 01 02 03 04 05 06\n[+] TYPE: ISO15693\n".to_string();
    }

    if lower.starts_with("data plot") {
        return "[=] Plot data is available in the console output (mock)\n".to_string();
    }

    if lower.starts_with("trace list") {
        return "[=] trace: 14a 00 00 00 00\n".to_string();
    }

    if lower.starts_with("prefs") {
        return "[=] Mock preferences: no changes\n".to_string();
    }

    if lower.starts_with("script") {
        return "[=] Mock script runner: nothing to do\n".to_string();
    }

    if lower == "help" || lower.starts_with("help ") {
        return "Use the command catalog in Proxmark Studio. Try `hw version`, `hf search`, `lf search`.\n".to_string();
    }

    format!("[-] Unknown command: {command}\n")
}

fn dump_path(command: &str) -> PathBuf {
    let mut base = None;
    let parts: Vec<&str> = command.split_whitespace().collect();
    for (i, part) in parts.iter().enumerate() {
        if (*part == "-f" || *part == "--file") && i + 1 < parts.len() {
            base = Some(parts[i + 1].to_string());
            break;
        }
    }
    let base = base.unwrap_or_else(|| "hf-mf-04A21B2C-dump".to_string());
    let direct = base.starts_with("safe-mf-") || base.starts_with("safe-ndef-");
    let mut path = PathBuf::from(base);
    if path.extension().is_none() {
        path.set_extension("bin");
    }
    if path.is_absolute() {
        path
    } else {
        let home = env::var("HOME").unwrap_or_else(|_| ".".to_string());
        if direct {
            PathBuf::from(home).join(path)
        } else {
            PathBuf::from(home).join("dumps").join(path)
        }
    }
}

fn write_fake_dump(path: &PathBuf) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut data = vec![0u8; 1024];
    for (i, byte) in data.iter_mut().enumerate() {
        *byte = (i % 251) as u8;
    }
    fs::write(path, data)
}

fn command_dump() -> String {
    include_str!("../../proxmark-studio-core/assets/pm3-commands-v4.23346.txt").to_string()
}

fn full_help() -> String {
    include_str!("../../proxmark-studio-core/assets/pm3-fulltext-v4.23346.txt").to_string()
}
