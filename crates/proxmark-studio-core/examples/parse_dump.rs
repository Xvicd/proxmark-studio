use std::env;

fn main() {
    let Some(path) = env::args().nth(1) else {
        eprintln!("usage: parse_dump <commands.txt> [fulltext.txt]");
        return;
    };
    let text = std::fs::read_to_string(&path).expect("read command dump");
    let commands = proxmark_studio_core::catalog::parse_command_dump(&text);
    let leaves = commands.iter().filter(|command| !command.is_group).count();
    let groups = commands.iter().filter(|command| command.is_group).count();
    println!(
        "commands: {} (leaves: {}, groups: {})",
        commands.len(),
        leaves,
        groups
    );
    for command in commands.iter().take(12) {
        println!(
            "{:40} offline={:5} group={:5} {}",
            command.path, command.offline, command.is_group, command.description
        );
    }

    if let Some(fulltext_path) = env::args().nth(2) {
        let fulltext = std::fs::read_to_string(fulltext_path).expect("read fulltext");
        let help = proxmark_studio_core::catalog::parse_fulltext(&fulltext);
        println!("fulltext entries: {}", help.len());
        for (path, entry) in help.iter().take(8) {
            println!(
                "{:40} offline={:?} help_len={}",
                path,
                entry.offline,
                entry.help.len()
            );
        }
    }
}
