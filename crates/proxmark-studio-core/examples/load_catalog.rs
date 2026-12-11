use std::env;

fn main() {
    let Some(path) = env::args().nth(1) else {
        eprintln!("usage: load_catalog <proxmark3.exe> [full]");
        return;
    };
    let full = env::args().any(|arg| arg == "full");
    let started = std::time::Instant::now();
    match proxmark_studio_core::catalog::load_catalog(std::path::Path::new(&path), full) {
        Ok(result) => {
            let with_help = result.commands.iter().filter(|c| c.help.is_some()).count();
            println!(
                "source={} commands={} help={} elapsed={:?}",
                result.source,
                result.commands.len(),
                with_help,
                started.elapsed()
            );
            for command in result.commands.iter().take(5) {
                println!(
                    "{:40} offline={:5} help={}",
                    command.path,
                    command.offline,
                    command.help.as_ref().map(|h| h.len()).unwrap_or(0)
                );
            }
        }
        Err(error) => {
            eprintln!("error: {error}");
            std::process::exit(1);
        }
    }
}
