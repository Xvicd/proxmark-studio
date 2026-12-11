use clap::{Parser, Subcommand, ValueEnum};
use serde::Serialize;
use serde_json::Value;

use proxmark_studio_ops::Ops;

#[derive(Parser)]
#[command(
    name = "proxmark-studio-cli",
    version,
    about = "Command-line access to Proxmark Studio operations"
)]
struct Cli {
    /// Print machine-readable JSON instead of a human summary.
    #[arg(long, global = true)]
    json: bool,
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Show settings, serial ports and session state.
    Status,
    /// Run one Iceman command.
    Run {
        command: String,
        /// Required for writes and unknown commands.
        #[arg(long)]
        confirm: bool,
        #[arg(long)]
        timeout: Option<u64>,
    },
    /// Run hf search or lf search.
    Search {
        #[arg(value_enum)]
        band: Band,
    },
    /// Dump operations.
    Dumps {
        #[command(subcommand)]
        command: DumpCommands,
    },
    /// Audit MIFARE Classic access conditions.
    Acl { path: String },
    /// Safe Write operations.
    SafeWrite {
        #[command(subcommand)]
        command: SafeWriteCommands,
    },
    /// Dictionary operations.
    Dict {
        #[command(subcommand)]
        command: DictCommands,
    },
}

#[derive(Clone, Copy, ValueEnum)]
enum Band {
    Hf,
    Lf,
}

#[derive(Subcommand)]
enum DumpCommands {
    /// List dump files.
    List,
    /// Read a dump and its card/ACL information.
    Read { path: String },
    /// Compare two dumps.
    Compare {
        left: String,
        right: String,
        #[arg(long, default_value_t = 16)]
        block_size: u64,
        #[arg(long, default_value_t = 200)]
        max_blocks: usize,
    },
    /// Export a MIFARE Classic dump for Chameleon Ultra GUI.
    ExportCu {
        path: String,
        #[arg(long)]
        output: Option<String>,
    },
}

#[derive(Subcommand)]
enum SafeWriteCommands {
    /// Safe Write a MIFARE Classic dump.
    Mifare {
        path: String,
        #[arg(long)]
        key: Option<String>,
        #[arg(long)]
        force: bool,
        #[arg(long)]
        confirm: bool,
    },
    /// Safe Write an NDEF payload file.
    Ndef {
        path: String,
        #[arg(long)]
        confirm: bool,
    },
}

#[derive(Subcommand)]
enum DictCommands {
    /// List saved dictionaries.
    List,
    /// Read a dictionary by id.
    Read {
        id: i64,
        #[arg(long, default_value_t = 5000)]
        limit: u32,
    },
    /// Add a dictionary from 12-hex keys.
    Add { name: String, keys: Vec<String> },
}

struct Output {
    value: Value,
    human: String,
}

fn main() {
    let cli = Cli::parse();
    let ops = match Ops::open() {
        Ok(ops) => ops,
        Err(error) => {
            eprintln!("proxmark-studio-cli: {error}");
            std::process::exit(1);
        }
    };

    let result = match cli.command {
        Commands::Status => status(&ops),
        Commands::Run {
            command,
            confirm,
            timeout,
        } => run(&ops, &command, timeout, confirm),
        Commands::Search { band } => {
            let command = match band {
                Band::Hf => "hf search",
                Band::Lf => "lf search",
            };
            run(&ops, command, None, false)
        }
        Commands::Dumps { command } => match command {
            DumpCommands::List => dumps_list(&ops),
            DumpCommands::Read { path } => dumps_read(&ops, &path),
            DumpCommands::Compare {
                left,
                right,
                block_size,
                max_blocks,
            } => dumps_compare(&ops, &left, &right, block_size, max_blocks),
            DumpCommands::ExportCu { path, output } => dumps_export(&ops, &path, output.as_deref()),
        },
        Commands::Acl { path } => acl(&ops, &path),
        Commands::SafeWrite { command } => match command {
            SafeWriteCommands::Mifare {
                path,
                key,
                force,
                confirm,
            } => safe_write_mifare(&ops, &path, key.as_deref(), force, confirm),
            SafeWriteCommands::Ndef { path, confirm } => safe_write_ndef(&ops, &path, confirm),
        },
        Commands::Dict { command } => match command {
            DictCommands::List => dict_list(&ops),
            DictCommands::Read { id, limit } => dict_read(&ops, id, limit),
            DictCommands::Add { name, keys } => dict_add(&ops, &name, &keys),
        },
    };

    match result {
        Ok(output) => {
            if cli.json {
                match serde_json::to_string_pretty(&output.value) {
                    Ok(text) => println!("{text}"),
                    Err(error) => {
                        eprintln!("proxmark-studio-cli: {error}");
                        std::process::exit(1);
                    }
                }
            } else {
                println!("{}", output.human);
            }
        }
        Err(error) => {
            eprintln!("proxmark-studio-cli: {error}");
            std::process::exit(1);
        }
    }
    ops.shutdown();
}

fn status(ops: &Ops) -> Result<Output, String> {
    let status = ops.device_status();
    let value = to_value(&status)?;
    let session = status
        .session
        .as_ref()
        .map(|session| format!("{} ({})", session.status, session.port))
        .unwrap_or_else(|| "not connected".into());
    let ports = status
        .ports
        .iter()
        .map(|port| format!("{} — {}", port.name, port.description))
        .collect::<Vec<_>>()
        .join("\n");
    Ok(Output {
        value,
        human: format!(
            "data_dir: {}\nclient_found: {}\nsession: {}\nports:\n{}",
            status.data_dir, status.client_found, session, ports
        ),
    })
}

fn run(ops: &Ops, command: &str, timeout: Option<u64>, confirm: bool) -> Result<Output, String> {
    let result = ops.run_command(command, timeout, confirm)?;
    let value = to_value(&result)?;
    let human = format!(
        "{} ({}, {} ms)\n{}",
        result.status,
        if result.success { "success" } else { "failed" },
        result.elapsed_ms,
        result.output.join("\n")
    );
    Ok(Output { value, human })
}

fn dumps_list(ops: &Ops) -> Result<Output, String> {
    let dumps = ops.list_dumps();
    let value = to_value(&dumps)?;
    let human = dumps
        .iter()
        .map(|dump| format!("{}  {} B  {}", dump.path, dump.size, dump.modified))
        .collect::<Vec<_>>()
        .join("\n");
    Ok(Output { value, human })
}

fn dumps_read(ops: &Ops, path: &str) -> Result<Output, String> {
    let details = ops.dump_details(path)?;
    let value = to_value(&details)?;
    let card = details
        .card
        .as_ref()
        .map(|card| {
            format!(
                "UID {}  SAK {}  ATQA {}  {}",
                card.uid, card.sak, card.atqa, card.kind
            )
        })
        .unwrap_or_else(|| "not a MIFARE Classic dump".into());
    let acl = details
        .acl
        .as_ref()
        .map(|acl| {
            format!(
                "ACL: bad {} / warn {} / info {}",
                acl.counts.bad, acl.counts.warn, acl.counts.info
            )
        })
        .unwrap_or_else(|| "ACL: not available".into());
    Ok(Output {
        value,
        human: format!("{}\n{} B\n{}\n{}", details.path, details.size, card, acl),
    })
}

fn dumps_compare(
    ops: &Ops,
    left: &str,
    right: &str,
    block_size: u64,
    max_blocks: usize,
) -> Result<Output, String> {
    let comparison = ops.compare_dumps(left, right, block_size, max_blocks)?;
    let value = to_value(&comparison)?;
    let human = format!(
        "identical: {}\nblocks: {} total, {} changed\nbytes: {} changed\nshown: {}{}",
        comparison.identical,
        comparison.total_blocks,
        comparison.changed_blocks,
        comparison.changed_bytes,
        comparison.blocks.len(),
        if comparison.truncated {
            " (truncated)"
        } else {
            ""
        }
    );
    Ok(Output { value, human })
}

fn dumps_export(ops: &Ops, path: &str, output: Option<&str>) -> Result<Output, String> {
    let output_path = ops.export_cu(path, output)?;
    Ok(Output {
        value: serde_json::json!({ "path": output_path }),
        human: format!("saved {output_path}"),
    })
}

fn acl(ops: &Ops, path: &str) -> Result<Output, String> {
    let audit = ops.acl_audit(path)?;
    let value = to_value(&audit)?;
    let findings = audit
        .findings
        .iter()
        .map(|finding| {
            format!(
                "sector {} block {:?}: {} ({})",
                finding.sector, finding.block, finding.kind, finding.severity
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    Ok(Output {
        value,
        human: format!(
            "bad: {}  warn: {}  info: {}\n{}",
            audit.counts.bad, audit.counts.warn, audit.counts.info, findings
        ),
    })
}

fn safe_write_mifare(
    ops: &Ops,
    path: &str,
    key: Option<&str>,
    force: bool,
    confirm: bool,
) -> Result<Output, String> {
    let report = ops.safe_write_mifare(path, key, force, confirm)?;
    let value = to_value(&report)?;
    Ok(Output {
        value,
        human: safe_write_human(&report),
    })
}

fn safe_write_ndef(ops: &Ops, path: &str, confirm: bool) -> Result<Output, String> {
    let report = ops.safe_write_ndef_file(path, confirm)?;
    let value = to_value(&report)?;
    Ok(Output {
        value,
        human: safe_write_human(&report),
    })
}

fn safe_write_human(report: &proxmark_studio_ops::SafeWriteReport) -> String {
    let steps = report
        .steps
        .iter()
        .map(|step| {
            format!(
                "{} {}: {}",
                if step.ok { "ok" } else { "FAIL" },
                step.label,
                step.message
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    format!(
        "{}\nbackup: {}\nverify: {}\nrolled_back: {}\n{}",
        report.message,
        report.backup.as_deref().unwrap_or("—"),
        report.verify.as_deref().unwrap_or("—"),
        report.rolled_back,
        steps
    )
}

fn dict_list(ops: &Ops) -> Result<Output, String> {
    let dictionaries = ops.list_dictionaries()?;
    let value = to_value(&dictionaries)?;
    let human = dictionaries
        .iter()
        .map(|item| {
            format!(
                "#{}  {}  {} keys  {}",
                item.id, item.name, item.key_count, item.path
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    Ok(Output { value, human })
}

fn dict_read(ops: &Ops, id: i64, limit: u32) -> Result<Output, String> {
    let content = ops.read_dictionary(id, limit)?;
    let value = to_value(&content)?;
    Ok(Output {
        value,
        human: content.keys.join("\n"),
    })
}

fn dict_add(ops: &Ops, name: &str, keys: &[String]) -> Result<Output, String> {
    let info = ops.add_dictionary(name, keys, "cli")?;
    let value = to_value(&info)?;
    Ok(Output {
        value,
        human: format!(
            "saved #{} {} ({} keys) to {}",
            info.id, info.name, info.key_count, info.path
        ),
    })
}

fn to_value<T: Serialize>(value: &T) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|error| error.to_string())
}
