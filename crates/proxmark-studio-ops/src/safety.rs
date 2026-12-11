#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommandClass {
    ReadOnly,
    Destructive,
    Unknown,
}

const READ_ONLY_PREFIXES: &[&str] = &[
    "hw version",
    "hw status",
    "hw tune",
    "hw ping",
    "hw fpga",
    "hw fpgaoff",
    "hw factorydata",
    "hf search",
    "hf 14a info",
    "hf mf info",
    "hf mf chk",
    "hf mf fchk",
    "hf mf dump",
    "hf mf autopwn",
    "hf mf darkside",
    "hf mf nested",
    "hf mf hardnested",
    "hf mf staticnested",
    "hf mf view",
    "hf mf rdbl",
    "hf mf list",
    "hf mf ekeyprn",
    "hf mfu info",
    "hf mfu dump",
    "hf mfu ndefread",
    "hf mfu chk",
    "hf mfu rdbl",
    "hf mfu list",
    "hf mfdes info",
    "hf mfdes view",
    "hf iclass info",
    "hf iclass dump",
    "hf 15 info",
    "hf 15 dump",
    "hf 15 read",
    "lf search",
    "lf t55xx detect",
    "lf t55xx dump",
    "lf t55xx read",
    "lf t55xx info",
    "lf hitag info",
    "lf hitag dump",
    "trace list",
    "trace save",
    "data save",
    "data load",
];

const DESTRUCTIVE_PREFIXES: &[&str] = &[
    "hf mf restore",
    "hf mf wrbl",
    "hf mf csetuid",
    "hf mf csetblk",
    "hf mf cload",
    "hf mf csave",
    "hf mfu restore",
    "hf mfu wrbl",
    "hf mfu ndefwrite",
    "hf mfu ndefformat",
    "hf mfdes create",
    "hf mfdes delete",
    "hf mfdes write",
    "hf mfdes changekey",
    "hf iclass restore",
    "hf iclass write",
    "hf 15 restore",
    "hf 15 write",
    "hf 15 cfinalize",
    "nfc type2 write",
    "nfc type2 format",
    "lf t55xx write",
    "lf t55xx restore",
    "lf em 410x clone",
    "lf hitag write",
    "lf hitag restore",
    "script",
    "flash",
    "hw factorydata --load",
    "hw standalone",
    "hw reset",
    "hw bootloader",
    "hw set",
    "hw pin",
];

pub fn classify(command: &str) -> CommandClass {
    let normalized = command.trim().to_ascii_lowercase();
    if normalized.is_empty() {
        return CommandClass::Unknown;
    }
    if normalized.starts_with('!')
        || normalized == "quit"
        || normalized == "exit"
        || normalized.starts_with("quit ")
        || normalized.starts_with("exit ")
    {
        return CommandClass::Destructive;
    }
    if DESTRUCTIVE_PREFIXES
        .iter()
        .any(|prefix| normalized.starts_with(prefix))
    {
        return CommandClass::Destructive;
    }
    if READ_ONLY_PREFIXES
        .iter()
        .any(|prefix| normalized.starts_with(prefix))
    {
        return CommandClass::ReadOnly;
    }
    CommandClass::Unknown
}

pub fn requires_confirmation(command: &str) -> bool {
    !matches!(classify(command), CommandClass::ReadOnly)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_read_only_commands() {
        assert_eq!(classify("hf search"), CommandClass::ReadOnly);
        assert_eq!(classify("hf mf chk --1k"), CommandClass::ReadOnly);
        assert_eq!(classify("hf mf dump --1k"), CommandClass::ReadOnly);
        assert_eq!(classify("lf t55xx detect"), CommandClass::ReadOnly);
        assert_eq!(classify("hw version"), CommandClass::ReadOnly);
    }

    #[test]
    fn classifies_writes_and_shell_escapes() {
        assert_eq!(
            classify("hf mf restore --1k -f x.bin"),
            CommandClass::Destructive
        );
        assert_eq!(
            classify("hf mfu wrbl --blk 4 -d 00"),
            CommandClass::Destructive
        );
        assert_eq!(classify("nfc type2 format"), CommandClass::Destructive);
        assert_eq!(classify("!ls"), CommandClass::Destructive);
        assert_eq!(classify("quit"), CommandClass::Destructive);
    }

    #[test]
    fn unknown_commands_need_confirmation() {
        assert_eq!(classify("some unknown command"), CommandClass::Unknown);
        assert!(requires_confirmation("some unknown command"));
        assert!(!requires_confirmation("hf search"));
    }
}
