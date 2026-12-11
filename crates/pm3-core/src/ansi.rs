/// Strip ANSI escape sequences from client output.
///
/// The Iceman client normally disables colors when stdout is a pipe, but the
/// output can still contain escape sequences from progress rendering and some
/// branches of the client. Keeping this here means the UI never has to care.
pub fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();

    while let Some(ch) = chars.next() {
        if ch != '\x1b' {
            out.push(ch);
            continue;
        }

        match chars.peek().copied() {
            Some('[') => {
                chars.next();
                for c in chars.by_ref() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
            }
            Some(']') => {
                chars.next();
                for c in chars.by_ref() {
                    if c == '\x07' {
                        break;
                    }
                }
            }
            _ => {
                // A lone ESC or a non-CSI escape: drop it and continue.
            }
        }
    }

    out
}

#[cfg(test)]
mod tests {
    use super::strip_ansi;

    #[test]
    fn strips_color_sequences() {
        assert_eq!(strip_ansi("\x1b[32m[+] ok\x1b[0m"), "[+] ok");
    }

    #[test]
    fn keeps_plain_text() {
        assert_eq!(strip_ansi("UID: 04 A2 1B 2C"), "UID: 04 A2 1B 2C");
    }
}
